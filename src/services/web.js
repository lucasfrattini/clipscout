'use strict';

const config = require('../config');
const logger = require('../lib/logger');
const { createLinkMatcher, looksLikeRegex } = require('../lib/pattern');

/**
 * Búsqueda «tipo Google» con SearXNG (metabuscador self-hosted, ver README): `site:<sitio> <nombre>`.
 *
 * Sirve para los sitios donde los vídeos se suben con títulos que no dicen el nombre: el buscador
 * web los encuentra igual por la descripción, las etiquetas, el usuario o los comentarios. Devuelve
 * las fichas del sitio que coinciden con su patrón de enlace; la fase 2 del crawl hace el resto.
 *
 * La URL de SearXNG la pone el administrador (SEARXNG_URL, normalmente en la red local), así que se
 * llama con `fetch` directo, sin la protección SSRF del scraping: igual que las conexiones de crew.
 */

/** Dominio del sitio a partir de su dirección de búsqueda guardada (con {q}, {page}…). */
function hostDe(searchUrl) {
  try {
    return new URL(String(searchUrl).replace(/\{[^}]*\}/g, 'x')).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}

/** `site:` más preciso si el patrón es un prefijo literal de ruta («/a/», «/video/»). */
function consultaSite(q, searchUrl, linkPattern = '') {
  const host = hostDe(searchUrl);
  const p = String(linkPattern || '').trim();
  const prefijo = p.startsWith('/') && !looksLikeRegex(p) && /^[\w/.-]+$/.test(p) ? p : '';
  return `site:${host}${prefijo} ${q}`;
}

/** Minúsculas, sin acentos ni nada que no sea letra o número. */
function plano(texto) {
  return String(texto || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

/** Buscadores por API que se saben consultar (el nombre es el de Ajustes y el del selector). */
const PROVEEDORES = ['serper', 'brave'];

/** El buscador por API de Ajustes, si tiene clave; si no, ''. */
function proveedorApi() {
  const p = config.busqueda.apiProveedor;
  return PROVEEDORES.includes(p) && config.busqueda.apiClave ? p : '';
}

/** ¿Hay con qué buscar en la web (SearXNG o un buscador por API)? */
function webActiva() {
  return Boolean(config.busqueda.searxngUrl || proveedorApi());
}

/** Los buscadores de Ajustes → Búsqueda, en lista («google cse», «bing», «yandex»…), más el de
 *  la API si hay uno (así también se puede elegir solo ese en la pantalla de Buscar). */
function motoresConfigurados() {
  const lista = config.busqueda.searxngUrl
    ? String(config.busqueda.webMotores || '')
        .split(',')
        .map(m => m.trim())
        .filter(Boolean)
    : [];
  const api = proveedorApi();
  return api && !lista.includes(api) ? [...lista, api] : lista;
}

/**
 * El buscador elegido en la pantalla de Buscar, si es uno de los de Ajustes; si no (vacío, «todos»
 * o uno que ya se quitó de Ajustes), '' = todos los configurados. Solo los de la lista: es lo que
 * el administrador comprobó que no bloquea.
 */
function motorValido(motor) {
  const m = String(motor || '')
    .trim()
    .toLowerCase();
  return m && motoresConfigurados().includes(m) ? m : '';
}

const senal = signal =>
  AbortSignal.any([AbortSignal.timeout(config.busqueda.webTimeoutMs), ...(signal ? [signal] : [])]);

/**
 * Una página del buscador por API, en la forma de SearXNG (`{ results: [{ url, title }] }`), o
 * null si no hay o no responde (sin crédito, clave mala…: se sigue con SearXNG).
 */
async function consultarApi(consulta, pagina, { signal } = {}) {
  const p = proveedorApi();
  if (!p) return null;
  try {
    let r;
    if (p === 'serper') {
      r = await fetch('https://google.serper.dev/search', {
        method: 'POST',
        headers: { 'X-API-KEY': config.busqueda.apiClave, 'Content-Type': 'application/json' },
        body: JSON.stringify({ q: consulta, page: pagina, num: 20 }),
        signal: senal(signal),
      });
    } else {
      const params = new URLSearchParams({ q: consulta, count: '20', offset: String(pagina - 1) });
      r = await fetch(`https://api.search.brave.com/res/v1/web/search?${params}`, {
        headers: { 'X-Subscription-Token': config.busqueda.apiClave, Accept: 'application/json' },
        signal: senal(signal),
      });
    }
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const d = await r.json();
    const lista =
      p === 'serper'
        ? (d.organic || []).map(x => ({ url: x.link, title: x.title || '' }))
        : (d.web?.results || []).map(x => ({ url: x.url, title: x.title || '' }));
    return {
      results: lista.filter(x => typeof x.url === 'string').map(x => ({ ...x, engines: [p] })),
    };
  } catch (error) {
    if (!signal?.aborted) logger.warn(`Búsqueda web: ${p} no respondió (${error.message})`);
    return null;
  }
}

/**
 * Una página de resultados: SearXNG y el buscador por API a la vez, juntos (los de la API primero,
 * sin repetir), o null si ninguno responde. Con un buscador elegido en la pantalla, solo ese. La
 * API solo en las primeras `apiPaginas` páginas: se paga por consulta.
 */
async function consultar(consulta, pagina, { signal, motor = '' } = {}) {
  const elegido = motorValido(motor);
  const api = proveedorApi();
  const conApi = api && (!elegido || elegido === api) && pagina <= config.busqueda.apiPaginas;
  const conSearx = Boolean(config.busqueda.searxngUrl) && (!api || elegido !== api);
  const [a, s] = await Promise.all([
    conApi ? consultarApi(consulta, pagina, { signal }) : null,
    conSearx ? consultarSearx(consulta, pagina, { signal, motor: elegido }) : null,
  ]);
  if (!a && !s) return null;
  const vistas = new Set();
  const results = [...(a?.results || []), ...(s?.results || [])].filter(x => {
    if (vistas.has(x.url)) return false;
    vistas.add(x.url);
    return true;
  });
  return { results };
}

/** Una página de resultados de SearXNG en JSON, o null si no responde. */
async function consultarSearx(consulta, pagina, { signal, motor = '' } = {}) {
  const base = config.busqueda.searxngUrl;
  if (!base) return null;
  const params = new URLSearchParams({ q: consulta, format: 'json', pageno: String(pagina) });
  const motores = (motor && motor !== proveedorApi() && motor) || config.busqueda.webMotores;
  if (motores) params.set('engines', motores);
  const url = `${base.replace(/\/+$/, '')}/search?${params}`;
  try {
    const r = await fetch(url, {
      signal: AbortSignal.any([
        AbortSignal.timeout(config.busqueda.webTimeoutMs),
        ...(signal ? [signal] : []),
      ]),
    });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const datos = await r.json();
    require('./servicios').anotarOk('searxng');
    return datos;
  } catch (error) {
    // Parar la búsqueda a mano no dice nada del buscador.
    if (!signal?.aborted) require('./servicios').anotarFallo('searxng', error);
    logger.warn(`Búsqueda web: SearXNG no respondió (${error.message})`);
    return null;
  }
}

/**
 * Devuelve `{ fichas, listados }`:
 * - fichas: páginas de vídeo del sitio (coinciden con su patrón de enlace);
 * - listados: otras páginas del MISMO sitio cuya ruta nombra lo buscado (perfil de la modelo,
 *   etiqueta, canal…): se recorren como una búsqueda más para sacar sus fichas.
 */
async function buscarEnWeb(q, perfilConfig, { signal, motor = '' } = {}) {
  const vacio = { fichas: [], listados: [] };
  if (!webActiva()) return vacio;
  const host = hostDe(perfilConfig.searchUrl);
  if (!host) return vacio;
  const termino = plano(q);
  let canonico = host;
  try {
    canonico = new URL(String(perfilConfig.searchUrl).replace(/\{[^}]*\}/g, 'x')).hostname;
  } catch {
    // se queda el dominio sin www
  }
  const listados = new Set();
  const coincide = createLinkMatcher(perfilConfig.linkPattern || '');
  const consulta = consultaSite(q, perfilConfig.searchUrl, perfilConfig.linkPattern);
  const vistas = new Set();
  for (let pagina = 1; pagina <= config.busqueda.webPaginas; pagina++) {
    if (signal?.aborted) break;
    const datos = await consultar(consulta, pagina, { signal, motor });
    if (!datos) break;
    const antes = vistas.size;
    for (const res of datos.results || []) {
      let u;
      try {
        u = new URL(res.url);
      } catch {
        continue;
      }
      if (!/^https?:$/.test(u.protocol)) continue;
      const h = u.hostname.replace(/^www\./, '');
      if (h !== host && !h.endsWith(`.${host}`)) continue;
      // es.sitio.com, de.sitio.com… son la misma ficha: se usa el dominio de la configuración.
      u.hostname = canonico;
      if (coincide.test(u.href)) vistas.add(u.href);
      else if (termino.length >= 4 && plano(decodeURIComponent(u.pathname)).includes(termino)) {
        listados.add(u.href);
      }
    }
    if (vistas.size === antes) break; // esta página no trajo nada nuevo
  }
  return { fichas: [...vistas], listados: [...listados].slice(0, config.busqueda.webListados) };
}

/** Rutas que nunca son la página de un vídeo (portadas, buscadores, perfiles de redes…). */
const NO_ES_FICHA = /^\/?$|^\/(?:search|tag|tags|category|categories|login|signup)(?:\/|$)/i;

/**
 * «En toda la web»: lo que el buscador encuentra con ese nombre en CUALQUIER sitio, quitando los
 * que ya están configurados (esos ya se buscan por su cuenta). Devuelve las páginas a abrir,
 * limitadas por dominio para que un solo sitio no se lleve toda la búsqueda, y en el orden del
 * buscador (lo más relevante primero).
 */
async function buscarEnLaWebAbierta(q, { excluir = new Set(), signal, motor = '' } = {}) {
  if (!webActiva()) return [];
  const porDominio = new Map();
  const elegidas = [];
  const vistas = new Set();
  for (let pagina = 1; pagina <= config.busqueda.webPaginas; pagina++) {
    if (signal?.aborted || elegidas.length >= config.busqueda.webAbiertoFichas) break;
    const datos = await consultar(`${q} video`, pagina, { signal, motor });
    if (!datos) break;
    const antes = vistas.size;
    for (const res of datos.results || []) {
      let u;
      try {
        u = new URL(res.url);
      } catch {
        continue;
      }
      if (!/^https?:$/.test(u.protocol) || vistas.has(u.href)) continue;
      vistas.add(u.href);
      const host = u.hostname.replace(/^www\./, '');
      if ([...excluir].some(h => host === h || host.endsWith(`.${h}`))) continue;
      if (NO_ES_FICHA.test(u.pathname)) continue;
      const n = porDominio.get(host) || 0;
      if (n >= config.busqueda.webAbiertoPorDominio) continue;
      porDominio.set(host, n + 1);
      elegidas.push(u.href);
      if (elegidas.length >= config.busqueda.webAbiertoFichas) break;
    }
    if (vistas.size === antes) break;
  }
  return elegidas;
}

module.exports = {
  buscarEnWeb,
  buscarEnLaWebAbierta,
  consultaSite,
  consultarApi,
  hostDe,
  PROVEEDORES,
  proveedorApi,
  webActiva,
  motoresConfigurados,
  motorValido,
};
