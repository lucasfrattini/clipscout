'use strict';

const path = require('node:path');

const config = require('../config');
const { crearAlmacen } = require('../lib/almacen');
const { normalizar } = require('../lib/filtros');
const crew = require('./crew');
const estadisticas = require('./estadisticas');

/**
 * Con qué se ordenan los resultados (2.43): lo fiable que es cada sitio al descargar (estadísticas),
 * lo que más se mira en clipkeeper (`GET /api/crew/v1/gustos`) y lo que aquí se quita de la lista una
 * y otra vez. De lo quitado y lo mandado a mano solo se cuentan palabras del título y el sitio, en
 * data/gustos.json; «Poner a cero» las estadísticas también lo olvida.
 */

const MAX_PALABRAS = 3000;
const VACIAS = new Set(
  'para como esta este estos estas desde hasta sobre entre video videos parte part with from that this full'.split(
    ' '
  )
);

const almacen = crearAlmacen(
  () => path.join(config.datos.dir, 'gustos.json'),
  () => ({ palabras: {}, sitios: {} })
);

const plano = s =>
  normalizar(s)
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

/** Palabras de un título que dicen algo, sin las de la propia búsqueda (esas no distinguen). */
function palabrasDe(titulo, termino = '') {
  const fuera = new Set(plano(termino).split(' '));
  return [
    ...new Set(
      plano(titulo)
        .split(' ')
        .filter(p => p.length >= 4 && !/^\d+$/.test(p) && !VACIAS.has(p) && !fuera.has(p))
    ),
  ].slice(0, 25);
}

/** Apunta lo quitado (`quitado`), lo devuelto a la lista (`devuelto`) o lo mandado (`enviado`). */
async function anotar(que, items, termino = '') {
  const lista = (Array.isArray(items) ? items : []).slice(0, 200);
  if (!lista.length || !['quitado', 'devuelto', 'enviado'].includes(que)) return;
  const campo = que === 'enviado' ? 'si' : 'no';
  const paso = que === 'devuelto' ? -1 : 1;
  await almacen.cambiar(d => {
    d.palabras = d.palabras || {};
    d.sitios = d.sitios || {};
    const sumar = (mapa, k) => {
      if (!k) return;
      const x = Object.hasOwn(mapa, k) ? mapa[k] : { no: 0, si: 0 };
      x[campo] = Math.max(0, (x[campo] || 0) + paso);
      mapa[k] = x;
    };
    for (const it of lista) {
      for (const p of palabrasDe(it?.titulo, termino)) sumar(d.palabras, p);
      sumar(d.sitios, estadisticas.dominioDe(it?.url));
    }
    const claves = Object.keys(d.palabras);
    if (claves.length > MAX_PALABRAS) {
      // Se olvida lo que menos veces salió.
      claves
        .sort((a, b) => d.palabras[a].no + d.palabras[a].si - d.palabras[b].no - d.palabras[b].si)
        .slice(0, claves.length - MAX_PALABRAS)
        .forEach(k => delete d.palabras[k]);
    }
  });
}

const olvidar = () =>
  almacen.cambiar(d => {
    d.palabras = {};
    d.sitios = {};
  });

/** De −1 a 0: cuánto se rechaza algo. Con menos de 3 rechazos, o mandado a menudo, 0. Pura. */
function rechazo({ no = 0, si = 0 } = {}) {
  return no < 3 ? 0 : Math.min(0, (si * 2 - no) / (si + no + 2));
}

const rechazos = mapa =>
  Object.fromEntries(
    Object.entries(mapa || {})
      .map(([k, v]) => [k, Math.round(rechazo(v) * 100) / 100])
      .filter(([, v]) => v < 0)
  );

let cache = null; // { en, datos }: lo de clipkeeper se pide como mucho cada 10 minutos
async function deClipkeeper() {
  if (cache && Date.now() - cache.en < config.orden.gustosCacheMs) return cache.datos;
  let datos = { personas: [], etiquetas: [] };
  try {
    const { conexiones = [] } = await crew.datos();
    const destino = conexiones.find(c => c.app === 'clipkeeper' && c.activa);
    if (destino) {
      const r = await crew.llamar(`${destino.url}/api/crew/v1/gustos`, {
        headers: { 'X-Api-Key': destino.api_key },
      });
      // 404: un clipkeeper anterior; se ordena sin eso.
      if (r.status === 200) datos = await r.json();
    }
  } catch {
    // clipkeeper no responde: se ordena sin sus gustos
  }
  cache = { en: Date.now(), datos };
  return datos;
}
const olvidarCache = () => (cache = null);

/**
 * Lo necesario para puntuar un resultado: `sitios` (dominio → {exito 0–1, falla}), `gustos`
 * ([{nombres, puntos −1…1}]), `palabras` y `quitados` (dominio) con su rechazo (−1…0).
 */
async function paraOrdenar() {
  const cifras = await estadisticas.leer();
  const sitios = {};
  for (const [dominio, e] of Object.entries(cifras)) {
    const enviados = e.enviadosJd || 0;
    const problema = estadisticas.problemaDe(e);
    if (enviados < config.orden.minEnviados) continue;
    sitios[dominio] = {
      exito: Math.max(0, Math.round(100 * (1 - (e.fallidosJd || 0) / enviados)) / 100),
      falla: problema?.tipo === 'fallosJd',
    };
  }
  const { personas = [], etiquetas = [] } = await deClipkeeper();
  const gustos = [...personas, ...etiquetas]
    .map(x => ({
      nombres: [x?.nombre, ...(Array.isArray(x?.alias) ? x.alias : [])]
        .map(plano)
        .filter(n => n.length >= 3),
      puntos: Math.max(-1, Math.min(1, (Number(x?.puntos) || 0) / 6)),
    }))
    .filter(x => x.nombres.length && x.puntos);
  const propio = await almacen.leer();
  return {
    sitios,
    gustos,
    palabras: rechazos(propio.palabras),
    quitados: rechazos(propio.sitios),
  };
}

module.exports = { anotar, olvidar, olvidarCache, paraOrdenar, palabrasDe, rechazo, plano };
