'use strict';

const config = require('../config');
const crew = require('./crew');

/**
 * Ajustes de la búsqueda web y de la red, editables desde Ajustes (nada fijo en el código):
 *
 * - `searxngUrl`: el SearXNG propio para la búsqueda «site:» (vacío = sin búsqueda web).
 * - `motores`: qué buscadores consulta SearXNG (los que bloquean, fuera). Lista separada por comas.
 * - `webPaginas`: páginas de resultados del buscador por sitio.
 * - `sitiosALaVez`: cuántos sitios se recorren a la vez al buscar (1–10).
 * - `sinProxy`: dominios que van directos, sin la VPN (bloquean su salida).
 * - `palabraFotos`: palabra que se añade al buscar fotos en la web (FO-4); de fábrica, ninguna.
 *
 * Los valores del entorno (.env) son solo los de partida: lo guardado en Ajustes manda. Se
 * guardan en data/crew.json junto al resto de ajustes, y se aplican en caliente: el cliente HTTP lee
 * `config.outboundProxyBypass` en cada petición, y el navegador se reinicia para coger la lista.
 */

const DEFECTO = () => ({
  searxngUrl: config.busqueda.searxngUrl,
  motores: config.busqueda.webMotores,
  webPaginas: config.busqueda.webPaginas,
  sitiosALaVez: config.busqueda.sitiosALaVez,
  sinProxy: [...config.outboundProxyBypass],
  // FO-4: palabra extra para buscar fotos en la web (de fábrica, ninguna).
  palabraFotos: config.fotos.palabraWeb,
});

function limpiarDominios(lista) {
  const valores = Array.isArray(lista) ? lista : String(lista || '').split(/[\s,]+/);
  return [
    ...new Set(
      valores
        .map(d =>
          String(d)
            .trim()
            .toLowerCase()
            .replace(/^https?:\/\//, '')
            .replace(/\/.*$/, '')
            .replace(/^\*?\./, '')
            .replace(/^www\./, '')
        )
        .filter(d => /^[a-z0-9.-]+\.[a-z]{2,}$/.test(d))
    ),
  ];
}

// Los motores van separados por comas (o líneas): un nombre puede llevar espacios («google cse»,
// «brave.images» no, pero sí los de SearXNG con espacio). Antes también se partía por espacios y
// «google cse» quedaba en «google,cse», que SearXNG no conoce.
function limpiarMotores(texto) {
  return String(texto || '')
    .split(/[,\n]+/)
    .map(m => m.trim().replace(/\s+/g, ' ').toLowerCase())
    .filter(m => /^[a-z0-9 ._-]+$/.test(m))
    .join(',');
}

/** Aplica a la configuración en memoria lo que usan los demás módulos. */
function aplicar(a) {
  config.busqueda.searxngUrl = a.searxngUrl;
  config.busqueda.webMotores = a.motores;
  config.busqueda.webPaginas = a.webPaginas;
  config.busqueda.sitiosALaVez = a.sitiosALaVez;
  config.outboundProxyBypass.splice(0, config.outboundProxyBypass.length, ...a.sinProxy);
  config.fotos.palabraWeb = a.palabraFotos || '';
}

async function leer() {
  const d = await crew.datos();
  return { ...DEFECTO(), ...(d.busqueda || {}) };
}

/** Al arrancar: lo guardado en Ajustes pasa a la configuración en memoria. */
async function cargar() {
  aplicar(await leer());
}

async function guardar(cambios = {}) {
  const actual = await leer();
  const nuevo = {
    searxngUrl:
      cambios.searxngUrl === undefined
        ? actual.searxngUrl
        : String(cambios.searxngUrl).trim()
          ? crew.normalizarUrl(cambios.searxngUrl)
          : '',
    motores: cambios.motores === undefined ? actual.motores : limpiarMotores(cambios.motores),
    webPaginas:
      cambios.webPaginas === undefined
        ? actual.webPaginas
        : Math.min(5, Math.max(1, Number.parseInt(cambios.webPaginas, 10) || 1)),
    sitiosALaVez:
      cambios.sitiosALaVez === undefined
        ? actual.sitiosALaVez
        : Math.min(10, Math.max(1, Number.parseInt(cambios.sitiosALaVez, 10) || 1)),
    sinProxy: cambios.sinProxy === undefined ? actual.sinProxy : limpiarDominios(cambios.sinProxy),
    palabraFotos:
      cambios.palabraFotos === undefined
        ? actual.palabraFotos || ''
        : String(cambios.palabraFotos)
            .replace(/[\u0000-\u001f]/g, '')
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, 60),
  };
  const cambiaProxy = nuevo.sinProxy.join(',') !== actual.sinProxy.join(',');
  await crew.cambiar(d => {
    d.busqueda = nuevo;
  });
  aplicar(nuevo);
  if (cambiaProxy) cerrarNavegadorCuandoLibre();
  // Otro SearXNG: lo apuntado del anterior ya no vale (Servicios) y se mira ya si responde.
  if (nuevo.searxngUrl !== actual.searxngUrl) {
    const servicios = require('./servicios');
    servicios.olvidar('searxng');
    if (nuevo.searxngUrl) servicios.probarEnFondo('searxng');
  }
  return nuevo;
}

/**
 * El navegador lee la lista «sin proxy» al arrancar: hay que cerrarlo para que el siguiente uso lo
 * abra con la nueva. CS-11: no en plena búsqueda (la cortaba); se espera a que no quede ninguna en
 * marcha, mirando cada `ESPERA_MS`.
 */
const ESPERA_MS = 10000;
let esperandoCierre = null;
function cerrarNavegadorCuandoLibre() {
  if (esperandoCierre) return;
  const intentar = async () => {
    const { curso } = require('./busquedasFondo').contar();
    if (curso > 0) {
      esperandoCierre = setTimeout(intentar, ESPERA_MS);
      esperandoCierre.unref?.();
      return;
    }
    esperandoCierre = null;
    const { pool } = require('../lib/browser');
    await pool.close().catch(() => {});
  };
  esperandoCierre = true;
  intentar().catch(() => {
    esperandoCierre = null;
  });
}

/** Prueba el SearXNG: ¿responde en JSON y con qué buscadores? Nunca lanza. */
async function probar(url, motores) {
  let base;
  try {
    base = crew.normalizarUrl(url);
  } catch (error) {
    return { ok: false, error: error.message };
  }
  try {
    const q = new URLSearchParams({ q: 'test', format: 'json' });
    if (motores) q.set('engines', limpiarMotores(motores));
    // Paso 3: solo cuenta para Servicios si es el SearXNG guardado (no una dirección a medias).
    const esElGuardado = base === String(config.busqueda.searxngUrl || '').replace(/\/+$/, '');
    const servicios = require('./servicios');
    let r;
    try {
      r = await fetch(`${base}/search?${q}`, { signal: AbortSignal.timeout(20000) });
    } catch (error) {
      if (esElGuardado) servicios.anotarFallo('searxng', error);
      throw error;
    }
    if (!r.ok) {
      if (esElGuardado) servicios.anotarFallo('searxng', `HTTP ${r.status}`);
      return { ok: false, error: `HTTP ${r.status}` };
    }
    const d = await r.json();
    if (esElGuardado) servicios.anotarOk('searxng');
    return {
      ok: true,
      resultados: (d.results || []).length,
      sinRespuesta: (d.unresponsive_engines || []).map(e => `${e[0]}: ${e[1]}`),
    };
  } catch (error) {
    return { ok: false, error: error.message };
  }
}

module.exports = {
  leer,
  cargar,
  guardar,
  probar,
  limpiarDominios,
  limpiarMotores,
  cerrarNavegadorCuandoLibre,
};
