'use strict';

const crypto = require('node:crypto');
const path = require('node:path');

const config = require('../config');
const logger = require('../lib/logger');
const { crearAlmacen } = require('../lib/almacen');
const { claveEnlace } = require('../lib/url');
const { calidadDe, elegir, esAlbum, llevaNombre, tituloParecido } = require('../lib/recoger');
const { puntuarConCalidad, dominioDe, puntuar } = require('../lib/puntuar');
const mejorar = require('./mejorar');

/**
 * Buscar sin estar delante (2.43), pedido por clipkeeper o por un envío que falló:
 *
 * - «Más como este» (`/mas`): una persona y unas etiquetas; con `bajar` manda lo mejor, y si no, los
 *   resultados esperan (data/mas.json) a que se elijan desde clipkeeper.
 * - «Por otro sitio» (`/otro-sitio`): la MISMA escena (nombre, título parecido y duración ±3 %) en un
 *   sitio distinto del que falló. La prudencia es la de «Mejorar calidad»: sin duración que comparar
 *   no se manda nada.
 *
 * Todo va en una sola cola, de a una búsqueda.
 */

const almacen = crearAlmacen(
  () => path.join(config.datos.dir, 'mas.json'),
  () => ({ buscas: [] })
);

const fallo = (mensaje, status, codigo) => Object.assign(new Error(mensaje), { status, codigo });
const texto = (v, max = 300) =>
  String(v ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
const entero = v =>
  v !== null && v !== undefined && v !== '' && Number.isInteger(Number(v)) ? Number(v) : null;
const nombres = (v, max) =>
  (Array.isArray(v) ? v : [])
    .map(x => texto(x?.nombre ?? x, 120))
    .filter(Boolean)
    .slice(0, max);

let buscar = null; // se cambia en las pruebas (sin sitios de verdad)
const usarBusqueda = fn => {
  buscar = fn;
};
const buscarEn = (q, o) => (buscar || mejorar.buscarPorDefecto)(q, o);

let cola = Promise.resolve();
const encolar = fn => {
  cola = cola.then(fn).catch(error => logger.warn(`Buscar más: ${error.message}`));
  return cola;
};
/** Para las pruebas: lo encolado, terminado. */
const reposo = () => cola;

/* ── Más como este ──────────────────────────────────────────────────── */

async function pedir(cuerpo = {}) {
  const personas = (Array.isArray(cuerpo.personas) ? cuerpo.personas : [])
    .map(p => ({ nombre: texto(p?.nombre ?? p, 120), alias: nombres(p?.alias, 5) }))
    .filter(p => p.nombre)
    .slice(0, 5);
  const etiquetas = nombres(cuerpo.etiquetas, 10);
  const termino = personas[0]?.nombre || etiquetas.slice(0, 2).join(' ');
  if (!termino) throw fallo('Hace falta una persona o una etiqueta.', 400, 'sin_termino');
  const busca = {
    id: crypto.randomUUID(),
    video_id: entero(cuerpo.video_id),
    titulo: texto(cuerpo.titulo),
    termino,
    personas,
    etiquetas,
    biblioteca_id: entero(cuerpo.biblioteca_id),
    carpeta: texto(cuerpo.carpeta, 500),
    bajar: cuerpo.bajar === true,
    estado: 'en_cola',
    enviados: 0,
    error: null,
    fecha: new Date().toISOString(),
    resultados: [],
  };
  await almacen.cambiar(d => {
    d.buscas = [busca, ...(d.buscas || [])].slice(0, config.mas.guardadas);
  });
  encolar(() => trabajar(busca.id));
  return { id: busca.id };
}

const actualizar = (id, cambios) =>
  almacen.cambiar(d => {
    const b = (d.buscas || []).find(x => x.id === id);
    if (b) Object.assign(b, cambios);
  });

async function obtener(id) {
  const b = ((await almacen.leer()).buscas || []).find(x => x.id === String(id));
  if (!b) throw fallo('Esa búsqueda ya no existe.', 404, 'no_existe');
  return b;
}

/** De lo encontrado, lo que sirve, lo mejor primero. `orden`: lo de gustos.paraOrdenar(). */
async function mejores(b, resultados, sitios, orden) {
  const paquetesJd = require('./paquetesJd');
  const enlaces = resultados.map(r => r.sourceUrl || r.url).filter(Boolean);
  const yaEnviados = Object.keys(paquetesJd.enviadosDe(await paquetesJd.listar(), enlaces));
  const persona = b.personas[0] || null;
  const etiquetas = b.etiquetas.map(e => e.toLowerCase());
  const nota = r => {
    const t = `${r.title || ''}`.toLowerCase();
    return (
      puntuarConCalidad(r, orden) + Math.min(4, 2 * etiquetas.filter(e => t.includes(e)).length)
    );
  };
  const { elegidos } = elegir(
    [...resultados].sort((x, y) => nota(y) - nota(x)),
    {
      nombre: persona?.nombre || '',
      alias: persona?.alias || [],
      soloConNombre: Boolean(persona),
      sinAlbumes: true,
      sinDuracion: true,
      yaEnviados,
      bloqueadas: require('./filtrosGlobales').bloqueadas(),
    }
  );
  const fiables = elegidos.filter(e => !e.item.suspect && !orden.sitios[dominioDe(e.link)]?.falla);
  const { quedan } = await require('./recoger').quitarLoQueTengo(
    fiables,
    persona?.nombre || '',
    config.mas.resultados
  );
  const { completar } = require('./duraciones');
  const items = quedan.map(e => e.item);
  await completar(items).catch(() => {});
  return items.map(r => ({
    url: r.sourceUrl || r.url,
    titulo: texto(r.title),
    sitio: sitios.get(r.sitio) || dominioDe(r.sourceUrl || r.url),
    duracion: Number.isFinite(r.durationSeconds) ? r.durationSeconds : null,
    alto: mejorar.altoDe(r) || null,
    miniatura: r.thumbnail || null,
  }));
}

async function trabajar(id) {
  const b = await obtener(id).catch(() => null);
  if (!b) return; // la quitaron mientras esperaba
  await actualizar(id, { estado: 'buscando' });
  try {
    const { resultados, sitios } = await buscarEn(b.termino, { alias: b.personas[0]?.alias || [] });
    const orden = await require('./gustos').paraOrdenar();
    const lista = await mejores(b, resultados, sitios, orden);
    await actualizar(id, { resultados: lista, estado: 'listo' });
    if (b.bajar && lista.length) {
      // Lo muy corto no se baja solo: suele ser un avance.
      const buenas = lista.filter(
        r => r.duracion === null || r.duracion >= config.mas.minimoBajarSeg
      );
      if (buenas.length) {
        await enviar(id, { urls: buenas.slice(0, config.mas.bajar).map(r => r.url) });
      }
    }
  } catch (error) {
    logger.warn(`Más como este «${b.termino}»: ${error.message}`);
    await actualizar(id, { estado: 'error', error: error.message });
  }
}

/** GET /mas. La miniatura no se entrega como dirección: se pide por /mas/{id}/{n}.jpg. */
async function listar() {
  const { buscas = [] } = await almacen.leer();
  return {
    buscas: buscas.map(b => ({
      id: b.id,
      video_id: b.video_id,
      termino: b.termino,
      estado: b.estado,
      bajar: b.bajar,
      enviados: b.enviados,
      error: b.error,
      fecha: b.fecha,
      resultados: b.resultados.map(({ miniatura, ...r }) => ({
        ...r,
        imagen: Boolean(miniatura),
      })),
    })),
  };
}

async function miniatura(id, n) {
  const url = (await obtener(id)).resultados[Number(n)]?.miniatura;
  if (!url) throw fallo('Sin imagen.', 404, 'sin_imagen');
  try {
    return await require('./thumbnails').obtenerMiniatura(url);
  } catch {
    throw fallo('Sin imagen.', 404, 'sin_imagen');
  }
}

/** Manda los elegidos (solo de los de esa búsqueda) a la carpeta del vídeo del que salió. */
async function enviar(id, cuerpo = {}) {
  const b = await obtener(id);
  const quiero = new Set((Array.isArray(cuerpo.urls) ? cuerpo.urls : []).map(claveEnlace));
  const elegidos = b.resultados.filter(r => quiero.has(claveEnlace(r.url)));
  if (!elegidos.length) throw fallo('Eso no está entre los resultados.', 400, 'no_esta');
  const r = await require('./jdownloader').enviar({
    links: elegidos.map(x => x.url),
    titulos: elegidos.map(x => x.titulo),
    duraciones: elegidos.map(x => x.duracion),
    items: elegidos.map(x => ({
      titulo: x.titulo,
      duracion: x.duracion,
      personas: b.personas.slice(0, 1).map(p => p.nombre),
    })),
    termino: b.termino,
    carpeta: b.carpeta,
    paquete: b.termino,
    bibliotecaId: b.biblioteca_id,
  });
  const fuera = new Set(elegidos.map(x => x.url));
  await almacen.cambiar(d => {
    const x = (d.buscas || []).find(y => y.id === b.id);
    if (!x) return;
    x.enviados = (x.enviados || 0) + r.enviados;
    x.resultados = x.resultados.filter(y => !fuera.has(y.url));
  });
  return { enviados: r.enviados };
}

async function quitar(id) {
  await almacen.cambiar(d => {
    d.buscas = (d.buscas || []).filter(b => b.id !== String(id));
  });
  return { ok: true };
}

/* ── Por otro sitio ─────────────────────────────────────────────────── */

/** La misma escena en otro sitio, lo más fiable primero. Pura. */
function otraFuente(item, resultados, { nombres: quien = [], orden = {}, fuera = new Set() } = {}) {
  const sitioCaido = dominioDe(item.origen_url);
  const d0 = item.duracion;
  if (!item.titulo || !(d0 > 0)) return null;
  const vistos = (resultados || []).filter(r => {
    const url = r.sourceUrl || r.url;
    return (
      url &&
      !r.suspect &&
      !esAlbum(url) &&
      !fuera.has(claveEnlace(url)) &&
      dominioDe(url) !== sitioCaido &&
      !orden.sitios?.[dominioDe(url)]?.falla &&
      (!quien.length || quien.some(n => llevaNombre(r, n))) &&
      tituloParecido(item.titulo, r.title || '') &&
      Number.isFinite(r.durationSeconds) &&
      Math.abs(r.durationSeconds - d0) <= d0 * 0.03
    );
  });
  vistos.sort((a, b) => puntuar(b, orden) - puntuar(a, orden) || calidadDe(b) - calidadDe(a));
  return vistos[0] || null;
}

/** POST /otro-sitio: se contesta ya y se busca de fondo. */
function porOtroSitio(cuerpo = {}) {
  const items = (Array.isArray(cuerpo.items) ? cuerpo.items : [])
    .slice(0, config.mas.maxOtroSitio)
    .map(it => ({
      titulo: texto(it?.titulo),
      personas: nombres(it?.personas, 10),
      etiquetas: nombres(it?.etiquetas, 20),
      duracion: Number(it?.duracion) > 0 ? Number(it.duracion) : null,
      origen_url: texto(it?.origen_url, 2000),
      biblioteca_id: entero(it?.biblioteca_id),
      carpeta: texto(it?.carpeta, 500),
      sustituye_video_id: entero(it?.sustituye_video_id),
    }))
    .filter(it => it.titulo || it.personas.length);
  if (!items.length) throw fallo('Se esperaba una lista de vídeos.', 400, 'sin_items');
  encolar(() => buscarOtros(items));
  return { pedidos: items.length };
}

async function buscarOtros(items) {
  const orden = await require('./gustos').paraOrdenar();
  const paquetesJd = require('./paquetesJd');
  const fuera = new Set(
    (await paquetesJd.listar()).flatMap(p => (p.fichas || []).map(f => claveEnlace(f)))
  );
  const { aliasDe } = require('./personas');
  // Una búsqueda por persona, no por vídeo; sin persona, por el título.
  const grupos = new Map();
  for (const it of items) {
    const q = it.personas[0] || it.titulo;
    if (!grupos.has(q)) grupos.set(q, []);
    grupos.get(q).push(it);
  }
  let mandados = 0;
  for (const [q, lista] of grupos) {
    const persona = lista[0].personas[0];
    const { alias } = persona ? await aliasDe(persona).catch(() => ({ alias: [] })) : { alias: [] };
    let resultados;
    try {
      ({ resultados } = await buscarEn(q, { alias }));
    } catch (error) {
      logger.warn(`Por otro sitio: ${error.message}`);
      continue;
    }
    for (const it of lista) {
      const r = otraFuente(it, resultados, {
        nombres: persona ? [persona, ...alias] : [],
        orden,
        fuera,
      });
      if (!r) continue;
      const url = r.sourceUrl || r.url;
      fuera.add(claveEnlace(url));
      try {
        const x = await require('./jdownloader').enviar({
          links: [url],
          titulos: [it.titulo],
          duraciones: [r.durationSeconds],
          items: [
            {
              titulo: it.titulo,
              personas: it.personas,
              etiquetas: it.etiquetas,
              duracion: r.durationSeconds,
              sustituye_video_id: it.sustituye_video_id,
              en_lugar_de: it.origen_url,
            },
          ],
          carpeta: it.carpeta,
          paquete: it.titulo,
          bibliotecaId: it.biblioteca_id,
          intento: 2,
        });
        mandados += x.enviados;
      } catch (error) {
        logger.warn(`Por otro sitio: ${error.message}`);
      }
    }
  }
  require('./avisos').anotar('otro_sitio', { pedidos: items.length, mandados });
  return mandados;
}

/** Al arrancar: lo que el reinicio dejó a medias vuelve a la cola. */
async function reanudar() {
  const { buscas = [] } = await almacen.leer();
  for (const b of [...buscas].reverse()) {
    if (['en_cola', 'buscando'].includes(b.estado)) encolar(() => trabajar(b.id));
  }
}

module.exports = {
  pedir,
  listar,
  miniatura,
  enviar,
  quitar,
  porOtroSitio,
  otraFuente,
  reanudar,
  usarBusqueda,
  reposo,
};
