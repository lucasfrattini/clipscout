'use strict';

const config = require('../config');
const crew = require('./crew');
const cacheFichas = require('./cacheFichas');
const { readProfiles } = require('./profiles');
const { hostDe } = require('./web');
const { parseExtensionList } = require('../lib/url');

/**
 * Fichero directo para JDownloader: cuando JDownloader no puede con la ficha de un sitio (su
 * plugin da «Server error 404», el sitio cambió…), se le manda el enlace al FICHERO que clipscout
 * sabe sacar de esa ficha, con la ficha como origen (`sourceUrl` = Referer).
 *
 * El fichero se resuelve FRESCO: muchas URLs de fichero llevan un token que caduca en minutos, así
 * que lo de una búsqueda de hace una hora ya no vale. Solo se reutiliza lo de la caché de fichas si
 * es muy reciente (`JD_DIRECTO_FRESCO_MS`).
 *
 * Opciones por sitio (por dominio, en data/crew.json `sitios`): `jdDirecto` = mandar el fichero
 * directo desde el principio, sin esperar a que JDownloader falle. Van por dominio y no dentro del
 * perfil porque el Explorador reescribe el perfil entero al guardarlo y se las llevaría por delante.
 */

const VIDEO_POR_DEFECTO = '.mp4, .webm, .m4v, .mov';

async function opcionesSitios() {
  return (await crew.datos()).sitios || {};
}

/** Cambia las opciones de un dominio. `cambios`: `{ jdDirecto, fueraPorDefecto, fichaComoFichero, personasFicha, selectorPersonas }`. */
async function guardarOpcionesSitio(dominio, cambios = {}) {
  const host = hostDe(`https://${String(dominio || '').replace(/^https?:\/\//, '')}`);
  if (!host) throw new crew.ErrorCrew('Dominio no válido.');
  return crew.cambiar(d => {
    d.sitios = d.sitios || {};
    const actual = d.sitios[host] || {};
    if ('jdDirecto' in cambios) actual.jdDirecto = cambios.jdDirecto === true;
    if ('fueraPorDefecto' in cambios) actual.fueraPorDefecto = cambios.fueraPorDefecto === true;
    // «Pasar la página a JDownloader»: el sitio firma sus ficheros y el gestor resuelve la ficha.
    if ('fichaComoFichero' in cambios) actual.fichaComoFichero = cambios.fichaComoFichero === true;
    // «Personas en la ficha»: al enviar se lee la ficha y sus personas van a clipkeeper.
    if ('personasFicha' in cambios) actual.personasFicha = cambios.personasFicha === true;
    if ('selectorPersonas' in cambios) {
      const { limpiarSelector } = require('./personasFicha');
      const crudo = String(cambios.selectorPersonas ?? '').trim();
      const limpio = limpiarSelector(crudo);
      if (crudo && !limpio) throw new crew.ErrorCrew('Ese selector CSS no es válido.');
      if (limpio) actual.selectorPersonas = limpio;
      else delete actual.selectorPersonas;
    }
    d.sitios[host] = actual;
    return { dominio: host, ...actual };
  });
}

/**
 * ¿Este sitio queda fuera de las búsquedas que no eligen sitios? Para los que traen sobre todo
 * resultados que no son lo buscado: se puede seguir buscando en él eligiéndolo a mano.
 */
function fueraPorDefecto(dominio, opciones) {
  return opciones?.[dominio]?.fueraPorDefecto === true;
}

/** ¿Este enlace es de un sitio marcado «mandar el fichero directo»? (con las opciones ya leídas) */
function esDirecto(enlace, opciones) {
  return opciones?.[hostDe(enlace)]?.jdDirecto === true;
}

/** El perfil guardado de ese dominio (para abrir la ficha como la abre la búsqueda). */
async function perfilDe(enlace) {
  const host = hostDe(enlace);
  const perfiles = await readProfiles().catch(() => []);
  return perfiles.find(p => hostDe(p.config?.searchUrl || '') === host) || null;
}

/* ── ¿Es de verdad un vídeo? ───────────────────────────────────────────── */

// Tipos que JDownloader sabe bajar como fichero (o como lista HLS).
const TIPO_VIDEO = /^(video\/|application\/(vnd\.apple\.mpegurl|x-mpegurl)|audio\/mpegurl)/i;
// Tipos que no dicen qué es: entonces mandan los primeros bytes.
const TIPO_NEUTRO = /^(application\/(octet-stream|binary)|binary\/octet-stream)?$/i;

/** ¿Estos primeros bytes son de un vídeo? (MP4/MOV, WebM/MKV, MPEG-TS, FLV, AVI o lista HLS) */
function bytesDeVideo(b) {
  if (!b || b.length < 4) return false;
  if (b.length >= 8 && b.toString('latin1', 4, 8) === 'ftyp') return true;
  if (b.readUInt32BE(0) === 0x1a45dfa3) return true;
  if (b[0] === 0x47 && (b.length < 189 || b[188] === 0x47)) return true;
  if (b.toString('latin1', 0, 3) === 'FLV') return true;
  if (b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'AVI ') return true;
  return b.toString('latin1', 0, 7) === '#EXTM3U';
}

/**
 * ¿Esta dirección da un vídeo? Se piden solo los primeros bytes (Range), con la ficha como
 * Referer, como lo pediría JDownloader. Vale un 200/206 con tipo de vídeo, o sin tipo claro y con
 * bytes de vídeo. Una página (text/html), un 403 o un 404 NO valen: mandárselo a JDownloader es
 * lo que le abría una ventana «No se ha encontrado nada» por cada enlace (el 30/11, 78).
 * Nunca lanza.
 */
async function esVideo(url, { referer = '', signal } = {}) {
  const { peticionSegura, buildHeaders } = require('../lib/http');
  let respuesta = null;
  try {
    respuesta = await peticionSegura(url, {
      method: 'get',
      headers: buildHeaders({
        Range: 'bytes=0-4095',
        Accept: '*/*',
        'Accept-Encoding': 'identity',
        'Sec-Fetch-Dest': 'video',
        'Sec-Fetch-Mode': 'no-cors',
        'Sec-Fetch-Site': 'cross-site',
        ...(referer ? { Referer: referer } : {}),
      }),
      timeout: config.jd.verificarMs,
      responseType: 'stream',
      decompress: false,
      validateStatus: s => s === 200 || s === 206,
      signal,
    });
    const tipo = String(respuesta.headers['content-type'] || '')
      .split(';')[0]
      .trim();
    if (TIPO_VIDEO.test(tipo)) return true;
    if (!TIPO_NEUTRO.test(tipo)) return false;
    const trozos = [];
    let n = 0;
    for await (const trozo of respuesta.data) {
      trozos.push(trozo);
      n += trozo.length;
      if (n >= 512) break;
    }
    return bytesDeVideo(Buffer.concat(trozos));
  } catch {
    return false;
  } finally {
    respuesta?.data?.destroy?.();
  }
}

/** De estos ficheros, los que de verdad dan un vídeo (se prueban los primeros, uno a uno). */
async function soloVideos(ficheros, { referer = '', signal } = {}) {
  const buenos = [];
  for (const f of ficheros.slice(0, config.jd.verificarMax)) {
    if (signal?.aborted) break;
    if (await esVideo(f, { referer, signal })) buenos.push(f);
  }
  return buenos;
}

/**
 * Los ficheros de una ficha, frescos. Lista vacía si no se encuentra ninguno; nunca los dudosos
 * (relevance.js): mandar a descargar la vista previa de otro vídeo es justo lo que no se quiere.
 * `verificar`: solo los que de verdad responden como vídeo (lo que va a JDownloader).
 */
async function resolverDirecto(ficha, { signal, verificar = false } = {}) {
  const sinVerificar = await resolverSinVerificar(ficha, { signal });
  return verificar ? soloVideos(sinVerificar, { referer: ficha, signal }) : sinVerificar;
}

async function resolverSinVerificar(ficha, { signal } = {}) {
  const guardada = cacheFichas.get(ficha);
  if (guardada && Date.now() - guardada.guardadaEn < config.jd.directoFrescoMs) {
    const ficheros = guardada.detalles.filter(d => !d.suspect).map(d => d.url);
    if (ficheros.length > 0) return ficheros;
  }
  // Perezoso: scraper arrastra el navegador y no hace falta cargarlo para lo demás.
  const { findFiles } = require('./scraper');
  const perfil = await perfilDe(ficha);
  const r = await findFiles([ficha], {
    extensions: parseExtensionList(perfil?.config?.fileExtensions || VIDEO_POR_DEFECTO),
    useJavaScript: perfil
      ? perfil.config.useJavaScript === true || perfil.config.useJavaScript === 'true'
      : config.browser.enabled,
    concurrency: 1,
    signal,
  });
  return (r.details || []).filter(d => !d.suspect).map(d => d.url);
}

module.exports = {
  opcionesSitios,
  guardarOpcionesSitio,
  esDirecto,
  fueraPorDefecto,
  resolverDirecto,
  esVideo,
  bytesDeVideo,
  perfilDe,
};
