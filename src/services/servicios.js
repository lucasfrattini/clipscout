'use strict';

const path = require('node:path');

const config = require('../config');
const logger = require('../lib/logger');
const { escribirJson, leerJson } = require('../lib/ficheroJson');
const erroresGuardados = require('./erroresGuardados');

/**
 * Servicios de fuera (paso 3 de la estabilización; contrato común en docs/CREW.md):
 * `GET /api/servicios` y `POST /api/servicios/{id}/probar`.
 *
 * clipscout depende de: JDownloader (descarga lo que se manda), SearXNG (búsqueda en toda la web y
 * fotos de la web), el proxy de salida, clipkeeper (y cualquier otra app conectada), el navegador
 * interno (Chromium, para los sitios que necesitan JavaScript), los sitios configurados, el aviso
 * de versiones de clipgeist.com y el disco de datos. SerpApi no se usa.
 *
 * El estado sale de lo que de verdad pasa: cada vez que la app usa un servicio apunta el éxito o
 * el fallo (`anotarOk`, `anotarFallo`), y eso se guarda en `<datos>/servicios.json` para poder
 * decir «falla desde hace 2 h» tras un reinicio y sin llamar a nada al abrir la pantalla. Abrir
 * la pantalla NO prueba nada; «Probar» sí, con tiempo máximo. Al arrancar (y al cambiar un
 * ajuste) se prueba una vez lo configurado de lo que aún no se sabe nada.
 */

// id → { ultimo_ok, ultimo_error, motivo, tecnico }
let memoria = null;
let cargando = null;
let relojGuardar = null;
const probando = new Map(); // id → promesa de la prueba en curso

const ruta = () => path.join(config.datos.dir, 'servicios.json');

async function cargar() {
  if (memoria) return memoria;
  if (!cargando) {
    cargando = leerJson(ruta())
      .then(r => r.datos || {})
      .catch(() => ({}))
      .then(d => {
        memoria = { ...(d.servicios || {}), ...(memoria || {}) };
        return memoria;
      });
  }
  return cargando;
}

function programarGuardado() {
  if (relojGuardar) return;
  relojGuardar = setTimeout(() => {
    relojGuardar = null;
    guardar().catch(() => {});
  }, config.servicios.guardarMs);
  relojGuardar.unref?.();
}

async function guardar() {
  if (!memoria) return;
  try {
    if (require('./disco').critico()) return;
  } catch {
    // sin medida del disco: se intenta igual
  }
  await escribirJson(ruta(), { servicios: memoria }, { copia: false }).catch(() => {});
}

const entrada = id => {
  memoria = memoria || {};
  memoria[id] = memoria[id] || {};
  return memoria[id];
};

/* ── Por qué falla, dicho claro ──────────────────────────────────────── */

/** Clasifica un error técnico en un motivo con texto propio (sin jerga en la pantalla). */
function motivoDe(error) {
  const texto = `${error?.name || ''} ${error?.code || ''} ${error?.cause?.code || ''} ${
    error?.message || error || ''
  }`;
  if (/Timeout|ETIMEDOUT|tiempo agotado|timed out|Sin respuesta/i.test(texto)) return 'tiempo';
  if (/ENOTFOUND|EAI_AGAIN|getaddrinfo/i.test(texto)) return 'nombre';
  if (/ECONNREFUSED|rechaz|refused/i.test(texto)) return 'rechaza';
  if (/\b(401|403)\b|clave|forbidden|unauthori/i.test(texto)) return 'clave';
  if (/\b5\d\d\b|respondió con un error|HTTP \d{3}|t[úu]nel/i.test(texto)) return 'error_http';
  if (/ECONNRESET|EHOSTUNREACH|ENETUNREACH|fetch failed|No se pudo conectar|socket/i.test(texto)) {
    return 'red';
  }
  return 'otro';
}

const TEXTOS = {
  es: {
    estado: {
      ok: 'Funciona',
      falla: 'Falla',
      sin_configurar: 'Sin configurar',
      desactivado: 'Desactivado',
      comprobando: 'Comprobando',
    },
    motivo: {
      tiempo: 'No responde (tarda demasiado)',
      nombre: 'No se encuentra esa dirección',
      rechaza: 'No acepta la conexión',
      red: 'No se puede conectar',
      clave: 'Rechaza la clave',
      error_http: 'Responde con un error',
      otro: 'No funciona',
    },
    desde: 'desde {cuando}',
    hace: {
      ahora: 'hace un momento',
      min: 'hace {n} min',
      h: 'hace {n} h',
      dias: 'hace {n} días',
    },
    sinUso: 'Aún no se ha usado desde que arrancó.',
    jdownloader: {
      nombre: 'JDownloader',
      para_que: 'Descarga lo que mandas desde Buscar, Fotos y las programadas.',
      pierde: 'Lo que mandes no se descarga y Actividad → Descargas no puede seguirlo.',
      arreglo:
        'Comprueba que JDownloader está abierto en ese equipo y con la API local activada, y que la dirección de Ajustes → Descargas es la buena.',
      sinConf: 'Sin JDownloader no se puede descargar nada desde clipscout.',
      arregloSinConf: 'Pon su dirección en Ajustes → Descargas.',
      accion: 'Abrir ajustes de descargas',
      en: 'en {donde}',
    },
    searxng: {
      nombre: 'Buscador web (SearXNG)',
      para_que: 'Busca también en toda la web y trae fotos de la web en Fotos.',
      pierde: 'Las búsquedas «en toda la web» y las fotos de la web no traen nada.',
      arreglo:
        'Comprueba que el SearXNG está encendido y responde en formato JSON (Ajustes → Búsqueda → Probar).',
      sinConf:
        'Sin buscador web: no se busca «en toda la web» ni salen fotos de la web. Lo demás funciona.',
      arregloSinConf: 'Si tienes un SearXNG, pon su dirección en Ajustes → Búsqueda.',
      accion: 'Abrir ajustes de búsqueda',
    },
    proxy: {
      nombre: 'Proxy de salida',
      para_que: 'Las búsquedas en los sitios salen por él (por ejemplo, por una VPN).',
      pierde: 'Las búsquedas en los sitios que salen por el proxy fallan hasta que vuelva.',
      arreglo:
        'Comprueba que el proxy (y la VPN que tenga detrás) está encendido, o quítalo en Ajustes → Sistema → Proxy de salida.',
      desactivado: 'Sin proxy: se sale directamente a internet.',
      accion: 'Abrir ajustes del proxy',
    },
    app: {
      para_que: {
        clipkeeper:
          'Dice qué tienes ya, propone carpetas y personas, y cataloga lo que termina de bajar.',
        clonbuster: 'La otra app de Clipgeist conectada (inicio de sesión común).',
        clipcut: 'La otra app de Clipgeist conectada (inicio de sesión común).',
      },
      pierde: {
        clipkeeper:
          'No se sabe qué tienes ya, no salen tus carpetas ni personas, y lo descargado no se cataloga solo.',
        otra: 'No se puede entrar desde ella con la misma sesión.',
      },
      arreglo:
        'Comprueba que la app está encendida y que su dirección es la buena en Ajustes → Clipgeist (Probar).',
      sinConf: {
        clipkeeper:
          'Sin clipkeeper no se sabe qué tienes ya ni se cataloga solo lo descargado. Lo demás funciona.',
      },
      arregloSinConf: 'Conéctala en Ajustes → Clipgeist.',
      desactivada: 'La conexión está desactivada.',
      accion: 'Abrir conexiones',
    },
    navegador: {
      nombre: 'Navegador interno',
      para_que: 'Abre los sitios que necesitan JavaScript para enseñar sus vídeos.',
      pierde: 'Los sitios que necesitan JavaScript no dan resultados.',
      arreglo:
        'Reinicia clipscout. Si sigue, descarga el informe en Diagnóstico y mándalo a soporte.',
      desactivado:
        'Desactivado en esta instalación: los sitios que necesitan JavaScript no dan resultados.',
      arregloDesactivado: 'Se activa con BROWSER_ENABLED=true al arrancar clipscout.',
    },
    sitios: {
      nombre: 'Sitios de búsqueda',
      para_que: 'Los sitios donde busca clipscout.',
      pierde: 'Esos sitios no dan resultados en Buscar ni en las programadas.',
      arreglo:
        'Abre cada uno en Ajustes → Búsqueda: «Volver a configurar» si cambió, o apágalo si ya no sirve.',
      sinConf: 'Aún no hay sitios: Buscar no tiene dónde buscar.',
      arregloSinConf: 'Añade uno en Ajustes → Búsqueda.',
      bien: '{n} sitios, todos responden.',
      fallan: '{n} de {total} con problemas: {lista}',
      nunca: 'no da resultados',
      ceros: 'sin resultados en las últimas búsquedas',
      fallosJd: 'JDownloader no puede con muchos de sus vídeos',
      noResponde: 'no responde',
      accion: 'Abrir sitios',
    },
    actualizaciones: {
      nombre: 'Aviso de versiones (clipgeist.com)',
      para_que: 'Avisa cuando hay una versión nueva de las apps.',
      pierde: 'No te enterarás de las versiones nuevas hasta que vuelva.',
      arreglo: 'No hace falta hacer nada: se vuelve a mirar solo cada día.',
      desactivado: 'Apagado en Ajustes → Sistema → Acerca de.',
      unaVezAlDia: 'Se mira una vez al día; aún no ha tocado.',
      accion: 'Abrir «Acerca de»',
    },
    disco: {
      nombre: 'Disco de datos',
      para_que: 'Donde clipscout guarda sus ajustes, búsquedas y registro.',
      pierde: 'Las búsquedas no arrancan y no se puede guardar nada nuevo.',
      arreglo: 'Libera espacio en ese disco. El límite se cambia en Ajustes → Diagnóstico.',
      libres: 'Libres {gb} GB ({pct} %).',
      bajo: 'Queda poco: {gb} GB ({pct} %).',
      sinDato: 'No se pudo medir el espacio libre.',
    },
  },
  en: {
    estado: {
      ok: 'Working',
      falla: 'Failing',
      sin_configurar: 'Not set up',
      desactivado: 'Off',
      comprobando: 'Checking',
    },
    motivo: {
      tiempo: 'Not responding (too slow)',
      nombre: 'That address cannot be found',
      rechaza: 'Refuses the connection',
      red: 'Cannot connect',
      clave: 'Rejects the key',
      error_http: 'Answers with an error',
      otro: 'Not working',
    },
    desde: 'since {cuando}',
    hace: {
      ahora: 'a moment ago',
      min: '{n} min ago',
      h: '{n} h ago',
      dias: '{n} days ago',
    },
    sinUso: 'Not used yet since it started.',
    jdownloader: {
      nombre: 'JDownloader',
      para_que: 'Downloads what you send from Search, Photos and scheduled searches.',
      pierde: 'What you send is not downloaded and Activity → Downloads cannot follow it.',
      arreglo:
        'Check that JDownloader is open on that computer with its local API enabled, and that the address in Settings → Downloads is right.',
      sinConf: 'Without JDownloader nothing can be downloaded from clipscout.',
      arregloSinConf: 'Enter its address in Settings → Downloads.',
      accion: 'Open download settings',
      en: 'at {donde}',
    },
    searxng: {
      nombre: 'Web search (SearXNG)',
      para_que: 'Also searches the whole web and brings web photos in Photos.',
      pierde: '“Whole web” searches and web photos bring nothing.',
      arreglo: 'Check that SearXNG is running and answers in JSON (Settings → Search → Test).',
      sinConf: 'No web search: no “whole web” searches or web photos. Everything else works.',
      arregloSinConf: 'If you have a SearXNG, enter its address in Settings → Search.',
      accion: 'Open search settings',
    },
    proxy: {
      nombre: 'Outbound proxy',
      para_que: 'Searches on the sites go out through it (for example, through a VPN).',
      pierde: 'Searches on the sites that use the proxy fail until it is back.',
      arreglo:
        'Check that the proxy (and the VPN behind it) is running, or remove it in Settings → System → Outbound proxy.',
      desactivado: 'No proxy: connecting directly.',
      accion: 'Open proxy settings',
    },
    app: {
      para_que: {
        clipkeeper:
          'Tells what you already have, suggests folders and people, and catalogues what finishes downloading.',
        clonbuster: 'The other connected Clipgeist app (shared sign-in).',
        clipcut: 'The other connected Clipgeist app (shared sign-in).',
      },
      pierde: {
        clipkeeper:
          'It is not known what you already have, your folders and people do not show up, and downloads are not catalogued.',
        otra: 'You cannot come in from it with the same session.',
      },
      arreglo:
        'Check that the app is running and that its address is right in Settings → Clipgeist (Test).',
      sinConf: {
        clipkeeper:
          'Without clipkeeper it is not known what you already have and downloads are not catalogued. Everything else works.',
      },
      arregloSinConf: 'Connect it in Settings → Clipgeist.',
      desactivada: 'The connection is disabled.',
      accion: 'Open connections',
    },
    navegador: {
      nombre: 'Built-in browser',
      para_que: 'Opens the sites that need JavaScript to show their videos.',
      pierde: 'Sites that need JavaScript bring no results.',
      arreglo:
        'Restart clipscout. If it persists, download the report in Diagnostics and send it to support.',
      desactivado: 'Off in this installation: sites that need JavaScript bring no results.',
      arregloDesactivado: 'Turned on with BROWSER_ENABLED=true when starting clipscout.',
    },
    sitios: {
      nombre: 'Search sites',
      para_que: 'The sites clipscout searches.',
      pierde: 'Those sites bring no results in Search or in scheduled searches.',
      arreglo:
        'Open each one in Settings → Search: “Set up again” if it changed, or turn it off if it is no longer useful.',
      sinConf: 'No sites yet: Search has nowhere to search.',
      arregloSinConf: 'Add one in Settings → Search.',
      bien: '{n} sites, all responding.',
      fallan: '{n} of {total} with problems: {lista}',
      nunca: 'brings no results',
      ceros: 'no results in the last searches',
      fallosJd: 'JDownloader fails with many of its videos',
      noResponde: 'not responding',
      accion: 'Open sites',
    },
    actualizaciones: {
      nombre: 'Version notices (clipgeist.com)',
      para_que: 'Tells you when there is a new version of the apps.',
      pierde: 'You will not hear about new versions until it is back.',
      arreglo: 'Nothing to do: it is checked again every day.',
      desactivado: 'Turned off in Settings → System → About.',
      unaVezAlDia: 'Checked once a day; not yet.',
      accion: 'Open “About”',
    },
    disco: {
      nombre: 'Data disk',
      para_que: 'Where clipscout keeps its settings, searches and log.',
      pierde: 'Searches do not start and nothing new can be saved.',
      arreglo: 'Free some space on that disk. The limit is set in Settings → Diagnostics.',
      libres: '{gb} GB free ({pct} %).',
      bajo: 'Running low: {gb} GB ({pct} %).',
      sinDato: 'Could not measure the free space.',
    },
  },
};

const rellenar = (plantilla, params = {}) =>
  String(plantilla).replace(/\{(\w+)\}/g, (c, k) => (k in params ? String(params[k]) : c));

const textos = idioma => TEXTOS[idioma] || TEXTOS.es;

/** «hace 2 h» en el idioma pedido. */
function hace(iso, idioma = 'es') {
  const t = textos(idioma).hace;
  const ms = Date.now() - Date.parse(iso);
  if (!Number.isFinite(ms) || ms < 60 * 1000) return t.ahora;
  const min = Math.round(ms / 60000);
  if (min < 60) return rellenar(t.min, { n: min });
  const h = Math.round(min / 60);
  if (h < 48) return rellenar(t.h, { n: h });
  return rellenar(t.dias, { n: Math.round(h / 24) });
}

/** El host:puerto de una URL, sin usuario ni contraseña (para decir dónde). */
function dondeDe(url) {
  try {
    return new URL(url).host;
  } catch {
    return '';
  }
}

/* ── Apuntar lo que pasa ─────────────────────────────────────────────── */

// Nombres para el mensaje de los errores guardados (que no dependen del idioma de quien mira).
const NOMBRE_ERROR = {
  jdownloader: 'JDownloader',
  searxng: 'SearXNG',
  proxy: 'Proxy de salida',
  navegador: 'Navegador interno',
  actualizaciones: 'clipgeist.com',
  clipkeeper: 'clipkeeper',
  clonbuster: 'clonbuster',
  clipcut: 'clipcut',
};

/** El servicio respondió bien. */
function anotarOk(id) {
  const e = entrada(id);
  const venia = esFalla(e);
  e.ultimo_ok = new Date().toISOString();
  if (venia) logger.info(`Servicio «${id}»: vuelve a responder`);
  cargar().catch(() => {});
  programarGuardado();
}

/** El servicio falló al usarlo. `error`: el Error o el texto técnico. */
function anotarFallo(id, error) {
  const e = entrada(id);
  const motivo = motivoDe(error);
  const tecnico = String(error?.message || error || '').slice(0, 500);
  const ahora = new Date().toISOString();
  // El principio de esta racha de fallos: para decir «falla desde hace 2 h».
  if (!esFalla(e)) e.desde_fallo = ahora;
  e.ultimo_error = ahora;
  e.motivo = motivo;
  e.tecnico = tecnico;
  const nombre = NOMBRE_ERROR[id] || id;
  // ACT-1: que clipgeist.com no conteste «no molesta»: se ve en Servicios, no en Errores recientes.
  if (id !== 'actualizaciones') {
    erroresGuardados.anotar({
      origen: 'servicio',
      donde: id,
      mensaje: `${nombre}: ${TEXTOS.es.motivo[motivo].toLowerCase()}`,
      mensajeEn: `${nombre}: ${TEXTOS.en.motivo[motivo].toLowerCase()}`,
      detalle: tecnico,
    });
  }
  cargar().catch(() => {});
  programarGuardado();
}

/** Olvida lo apuntado de un servicio (se cambió su dirección: lo de antes ya no dice nada). */
function olvidar(id) {
  // Vacío y no borrado: si aún no se había leído el fichero, lo de memoria manda al leerlo.
  memoria = memoria || {};
  memoria[id] = {};
  programarGuardado();
}

const esFalla = e =>
  Boolean(e?.ultimo_error) &&
  (!e.ultimo_ok || Date.parse(e.ultimo_error) > Date.parse(e.ultimo_ok));

/* ── Describir cada servicio ─────────────────────────────────────────── */

/** Lo común: estado según lo apuntado, y los textos de «si falla». */
function segunLoApuntado(id, base, idioma) {
  const e = (memoria || {})[id] || {};
  const t = textos(idioma);
  const r = {
    ...base,
    ultimo_ok: e.ultimo_ok || null,
    ultimo_error: e.ultimo_error || null,
  };
  if (probando.has(id)) return { ...r, estado: 'comprobando' };
  if (esFalla(e)) {
    const motivo = t.motivo[e.motivo] || t.motivo.otro;
    const donde = base._donde ? ` ${base._donde}` : '';
    const desde = rellenar(t.desde, { cuando: hace(e.desde_fallo || e.ultimo_error, idioma) });
    return {
      ...r,
      estado: 'falla',
      detalle: `${motivo}${donde} ${desde}.`,
      detalle_tecnico: e.tecnico || '',
    };
  }
  if (e.ultimo_ok) return { ...r, estado: 'ok' };
  return { ...r, estado: 'comprobando', detalle: t.sinUso };
}

/** Quita lo interno y deja los campos del contrato (los de «si falla», solo si falla). */
function final(s) {
  const { _donde, ...resto } = s;
  void _donde;
  // Sin configurar, «qué se pierde» ya lo dice todo: no repetirlo en el detalle.
  if (resto.detalle && resto.detalle === resto.que_se_pierde) resto.detalle = '';
  if (resto.estado === 'ok' || resto.estado === 'comprobando') {
    resto.que_se_pierde = null;
    resto.como_arreglarlo = null;
  }
  return {
    detalle: '',
    detalle_tecnico: '',
    que_se_pierde: null,
    como_arreglarlo: null,
    accion: null,
    diario: false,
    ultimo_ok: null,
    ultimo_error: null,
    ...resto,
  };
}

async function describirJd(idioma) {
  const t = textos(idioma).jdownloader;
  const { url } = await require('./jdownloader').ajustes();
  const accion = { texto: t.accion, ruta: '#/ajustes/descargas' };
  const base = { id: 'jdownloader', nombre: t.nombre, para_que: t.para_que, accion, diario: true };
  if (!url) {
    return {
      ...base,
      estado: 'sin_configurar',
      detalle: t.sinConf,
      que_se_pierde: t.sinConf,
      como_arreglarlo: t.arregloSinConf,
    };
  }
  return {
    ...segunLoApuntado(
      'jdownloader',
      { ...base, _donde: rellenar(t.en, { donde: dondeDe(url) }) },
      idioma
    ),
    que_se_pierde: t.pierde,
    como_arreglarlo: t.arreglo,
  };
}

function describirSearxng(idioma) {
  const t = textos(idioma).searxng;
  const accion = { texto: t.accion, ruta: '#/ajustes/busqueda' };
  const base = { id: 'searxng', nombre: t.nombre, para_que: t.para_que, accion };
  if (!config.busqueda.searxngUrl) {
    return {
      ...base,
      estado: 'sin_configurar',
      detalle: t.sinConf,
      que_se_pierde: t.sinConf,
      como_arreglarlo: t.arregloSinConf,
    };
  }
  return {
    ...segunLoApuntado('searxng', base, idioma),
    que_se_pierde: t.pierde,
    como_arreglarlo: t.arreglo,
  };
}

function describirProxy(idioma) {
  const t = textos(idioma).proxy;
  const proxy = require('./proxySalida');
  const accion = { texto: t.accion, ruta: '#/ajustes/sistema' };
  const base = { id: 'proxy', nombre: t.nombre, para_que: t.para_que, accion, diario: true };
  if (!proxy.configurado()) return { ...base, estado: 'desactivado', detalle: t.desactivado };
  // El proxy se vigila cada minuto (proxySalida.js), que apunta cada resultado aquí.
  return {
    ...segunLoApuntado('proxy', base, idioma),
    que_se_pierde: t.pierde,
    como_arreglarlo: t.arreglo,
  };
}

async function describirApps(idioma) {
  const t = textos(idioma).app;
  const { conexiones = [] } = await require('./crew')
    .datos()
    .catch(() => ({}));
  const accion = { texto: t.accion, ruta: '#/ajustes/clipgeist' };
  const lista = [];
  const apps = [
    'clipkeeper',
    ...new Set(conexiones.map(c => c.app).filter(a => a !== 'clipkeeper')),
  ];
  for (const app of apps) {
    const c = conexiones.find(x => x.app === app);
    const base = {
      id: app,
      nombre: app,
      para_que: t.para_que[app] || t.para_que.clonbuster,
      accion,
      diario: app === 'clipkeeper',
    };
    if (!c) {
      lista.push({
        ...base,
        estado: 'sin_configurar',
        detalle: t.sinConf[app] || '',
        que_se_pierde: t.sinConf[app] || t.pierde.otra,
        como_arreglarlo: t.arregloSinConf,
      });
      continue;
    }
    if (c.activa === false) {
      lista.push({
        ...base,
        estado: 'desactivado',
        detalle: t.desactivada,
        que_se_pierde: t.pierde[app] || t.pierde.otra,
        como_arreglarlo: t.arreglo,
      });
      continue;
    }
    lista.push({
      ...segunLoApuntado(app, { ...base, _donde: '' }, idioma),
      que_se_pierde: t.pierde[app] || t.pierde.otra,
      como_arreglarlo: t.arreglo,
    });
  }
  return lista;
}

function describirNavegador(idioma) {
  const t = textos(idioma).navegador;
  const base = { id: 'navegador', nombre: t.nombre, para_que: t.para_que, diario: true };
  if (!config.browser.enabled) {
    return {
      ...base,
      estado: 'desactivado',
      detalle: t.desactivado,
      que_se_pierde: t.pierde,
      como_arreglarlo: t.arregloDesactivado,
    };
  }
  return {
    ...segunLoApuntado('navegador', base, idioma),
    que_se_pierde: t.pierde,
    como_arreglarlo: t.arreglo,
  };
}

/** Los sitios con problemas (S7/S8): sin resultados, nunca nada, o JDownloader no puede. */
async function problemasSitios(idioma) {
  const t = textos(idioma).sitios;
  const { readProfiles } = require('./profiles');
  const estadisticas = require('./estadisticas');
  const { hostDe } = require('./web');
  const perfiles = await readProfiles().catch(() => []);
  const salud = await estadisticas.leerSalud().catch(() => ({}));
  const cifras = await estadisticas.leer().catch(() => ({}));
  const opciones = await require('./directo')
    .opcionesSitios()
    .catch(() => ({}));
  const prueba = (memoria || {}).sitios?.prueba || null;
  const pruebaVigente = prueba && Date.now() - Date.parse(prueba.cuando) < 30 * 60 * 1000;
  const dominios = [
    ...new Set(perfiles.map(p => hostDe(p.config?.searchUrl || '')).filter(Boolean)),
  ];
  const activos = dominios.filter(d => opciones?.[d]?.fueraPorDefecto !== true);
  const problemas = [];
  let ultimoOk = null;
  let ultimoError = null;
  for (const d of activos) {
    const s = salud[d];
    const p = estadisticas.problemaDe(cifras[d]);
    let motivo = '';
    if (pruebaVigente && prueba.caidos?.includes(d)) motivo = t.noResponde;
    else if (p?.tipo === 'nunca') motivo = t.nunca;
    else if (s?.aviso) motivo = t.ceros;
    else if (p?.tipo === 'fallosJd') motivo = t.fallosJd;
    if (s?.ultimaConResultados && (!ultimoOk || s.ultimaConResultados > ultimoOk)) {
      ultimoOk = s.ultimaConResultados;
    }
    if (motivo) {
      problemas.push({ dominio: d, motivo });
      if (s?.ultimaBusqueda && (!ultimoError || s.ultimaBusqueda > ultimoError)) {
        ultimoError = s.ultimaBusqueda;
      }
    }
  }
  return { activos, problemas, ultimoOk, ultimoError };
}

async function describirSitios(idioma) {
  const t = textos(idioma).sitios;
  const accion = { texto: t.accion, ruta: '#/ajustes/busqueda' };
  const base = { id: 'sitios', nombre: t.nombre, para_que: t.para_que, accion };
  const { activos, problemas, ultimoOk, ultimoError } = await problemasSitios(idioma);
  if (activos.length === 0) {
    return {
      ...base,
      estado: 'sin_configurar',
      detalle: t.sinConf,
      que_se_pierde: t.sinConf,
      como_arreglarlo: t.arregloSinConf,
    };
  }
  const r = { ...base, ultimo_ok: ultimoOk, ultimo_error: ultimoError, sitios: problemas };
  if (probando.has('sitios')) return { ...r, estado: 'comprobando' };
  if (problemas.length === 0) {
    return { ...r, estado: 'ok', detalle: rellenar(t.bien, { n: activos.length }) };
  }
  return {
    ...r,
    estado: 'falla',
    detalle: rellenar(t.fallan, {
      n: problemas.length,
      total: activos.length,
      lista: problemas
        .slice(0, 5)
        .map(p => `${p.dominio} (${p.motivo})`)
        .join(', ')
        .concat(problemas.length > 5 ? '…' : ''),
    }),
    que_se_pierde: t.pierde,
    como_arreglarlo: t.arreglo,
  };
}

async function describirActualizaciones(idioma) {
  const t = textos(idioma).actualizaciones;
  const act = require('./actualizaciones');
  const accion = { texto: t.accion, ruta: '#/ajustes/sistema' };
  const base = { id: 'actualizaciones', nombre: t.nombre, para_que: t.para_que, accion };
  if (!(await act.activo().catch(() => true))) {
    return { ...base, estado: 'desactivado', detalle: t.desactivado };
  }
  // Sin nada apuntado (antes de 2.36, o recién instalada): lo que guardó la última consulta diaria.
  const e = entrada('actualizaciones');
  if (!e.ultimo_ok && !e.ultimo_error) {
    const guardado = await act.estado().catch(() => null);
    if (guardado?.comprobado) {
      if (guardado.error) {
        e.ultimo_error = guardado.comprobado;
        e.desde_fallo = guardado.comprobado;
        e.motivo = motivoDe(
          { tiempo: 'Timeout', sin_red: 'fetch failed' }[guardado.error] || guardado.error
        );
      } else e.ultimo_ok = guardado.comprobado;
    }
  }
  if (!e.ultimo_ok && !e.ultimo_error) {
    return { ...base, estado: 'ok', detalle: t.unaVezAlDia };
  }
  return {
    ...segunLoApuntado('actualizaciones', base, idioma),
    que_se_pierde: t.pierde,
    como_arreglarlo: t.arreglo,
  };
}

async function describirDisco(idioma) {
  const t = textos(idioma).disco;
  const base = {
    id: 'disco',
    nombre: t.nombre,
    para_que: t.para_que,
    accion: null,
    diario: true,
    ultimo_ok: null,
    ultimo_error: null,
  };
  // Medir el disco es local y barato (statfs): no cuenta como «llamar a un servicio».
  const d = await require('./disco')
    .estado()
    .catch(() => null);
  if (!d || d.libre === null) return { ...base, estado: 'ok', detalle: t.sinDato };
  const gb = Math.round((10 * d.libre) / 1024 ** 3) / 10;
  const cuando = new Date(d.cuando).toISOString();
  if (d.nivel === 'critico') {
    return {
      ...base,
      estado: 'falla',
      ultimo_error: cuando,
      detalle: rellenar(t.bajo, { gb, pct: d.pct }),
      que_se_pierde: t.pierde,
      como_arreglarlo: t.arreglo,
    };
  }
  return {
    ...base,
    estado: 'ok',
    ultimo_ok: cuando,
    detalle: rellenar(d.nivel === 'bajo' ? t.bajo : t.libres, { gb, pct: d.pct }),
  };
}

/** GET /api/servicios: sin llamar a nada de fuera. */
async function listar({ idioma = 'es' } = {}) {
  await cargar();
  const lista = [
    await describirJd(idioma),
    describirSearxng(idioma),
    describirProxy(idioma),
    ...(await describirApps(idioma)),
    describirNavegador(idioma),
    await describirSitios(idioma),
    await describirActualizaciones(idioma),
    await describirDisco(idioma),
  ];
  return {
    servicios: lista.map(s => ({ ...final(s), estado_texto: textos(idioma).estado[s.estado] })),
  };
}

/* ── Probar ──────────────────────────────────────────────────────────── */

/** Los sitios activos, uno a uno (con tope): ¿responde su portada? */
async function probarSitios() {
  const { activos } = await problemasSitios('es');
  const { peticionSegura, buildHeaders } = require('../lib/http');
  const caidos = [];
  let i = 0;
  const trabajador = async () => {
    while (i < activos.length) {
      const d = activos[i++];
      try {
        const { readProfiles } = require('./profiles');
        const perfil = (await readProfiles()).find(p =>
          String(p.config?.searchUrl || '').includes(d)
        );
        const base = new URL(
          String(perfil?.config?.searchUrl || `https://${d}/`).replace(/\{[^}]*\}/g, 'x')
        );
        const r = await peticionSegura(`${base.protocol}//${base.host}/`, {
          method: 'get',
          headers: buildHeaders(),
          timeout: config.servicios.sitiosMs,
          responseType: 'stream',
          validateStatus: () => true,
        });
        r.data?.destroy?.();
        if (r.status >= 500) caidos.push(d);
      } catch {
        caidos.push(d);
      }
    }
  };
  await Promise.all(
    Array.from(
      { length: Math.min(config.servicios.sitiosConcurrencia, activos.length) },
      trabajador
    )
  );
  const e = entrada('sitios');
  e.prueba = { cuando: new Date().toISOString(), caidos, total: activos.length };
  programarGuardado();
}

/** Lo que hace «Probar» en cada servicio (sustituible en las pruebas). */
const probadores = {
  async jdownloader() {
    const jd = require('./jdownloader');
    const { url } = await jd.ajustes();
    if (url) await jd.probar(url); // jdownloader.llamar apunta el éxito o el fallo
  },
  async searxng() {
    if (!config.busqueda.searxngUrl) return;
    const r = await require('./ajustesBusqueda').probar(config.busqueda.searxngUrl, '');
    if (r.ok) anotarOk('searxng');
    else anotarFallo('searxng', r.error);
  },
  async proxy() {
    await require('./proxySalida').probar(); // proxySalida apunta el resultado
  },
  async navegador() {
    if (!config.browser.enabled) return;
    await require('./diagnostico').probadores.navegador();
  },
  sitios: probarSitios,
  async actualizaciones() {
    await require('./actualizaciones').comprobar({ forzar: true });
  },
  async disco() {
    await require('./disco').medir();
  },
  async app(id) {
    const crew = require('./crew');
    const { conexiones = [] } = await crew.datos();
    const c = conexiones.find(x => x.app === id && x.activa !== false);
    if (c) await crew.probar(c.app, c.url, c.api_key); // crew.llamar apunta el resultado
  },
};

const APPS = new Set(['clipkeeper', 'clonbuster', 'clipcut']);

/** POST /api/servicios/{id}/probar: prueba ese servicio (con tope) y lo devuelve descrito. */
async function probar(id, { idioma = 'es' } = {}) {
  const fn = APPS.has(id) ? () => probadores.app(id) : probadores[id];
  if (!fn) {
    const error = new Error('No existe ese servicio.');
    error.status = 404;
    throw error;
  }
  await cargar();
  if (!probando.has(id)) {
    const { conTiempo } = require('./diagnostico');
    const p = conTiempo(Promise.resolve().then(fn), config.servicios.probarMs)
      .catch(error => {
        // Se agotó el tiempo (o la prueba se cayó): eso también es un fallo del servicio.
        if (id !== 'sitios' && id !== 'disco') anotarFallo(id, error?.message ? error : 'Timeout');
      })
      .finally(() => probando.delete(id));
    probando.set(id, p);
  }
  await probando.get(id);
  const { servicios } = await listar({ idioma });
  return servicios.find(s => s.id === id) || null;
}

/** En segundo plano y sin esperar (al arrancar o al cambiar un ajuste). Nunca lanza. */
function probarEnFondo(id) {
  probar(id).catch(() => {});
}

let relojArranque = null;
/** Al arrancar: prueba una vez lo configurado de lo que aún no se sabe nada. */
function arrancar() {
  if (!config.servicios.arranqueMs || relojArranque) return;
  relojArranque = setTimeout(async () => {
    relojArranque = null;
    try {
      const { servicios } = await listar();
      for (const s of servicios) {
        // La web de versiones, no: se consulta como mucho una vez al día (ACT-1), por su cuenta.
        if (
          s.estado === 'comprobando' &&
          !s.ultimo_ok &&
          !s.ultimo_error &&
          s.id !== 'actualizaciones'
        ) {
          probarEnFondo(s.id);
        }
      }
    } catch {
      // nada: la pantalla dirá «comprobando» hasta que se use
    }
  }, config.servicios.arranqueMs);
  relojArranque.unref?.();
}

function parar() {
  clearTimeout(relojArranque);
  relojArranque = null;
  clearTimeout(relojGuardar);
  relojGuardar = null;
}

/** Para las pruebas: olvidar lo apuntado (otra carpeta de datos). */
function _reiniciar() {
  parar();
  memoria = null;
  cargando = null;
  probando.clear();
}

module.exports = {
  anotarOk,
  anotarFallo,
  olvidar,
  motivoDe,
  listar,
  probar,
  probarEnFondo,
  probadores,
  arrancar,
  parar,
  guardar,
  hace,
  _reiniciar,
};
