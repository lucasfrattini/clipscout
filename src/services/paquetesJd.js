'use strict';

const crypto = require('node:crypto');
const path = require('node:path');

const config = require('../config');
const logger = require('../lib/logger');
const { crearAlmacen } = require('../lib/almacen');
const directo = require('./directo');

/**
 * Lo que clipscout mandó a JDownloader, y qué fue de ello.
 *
 * Cada envío queda apuntado como un paquete (data/jd-paquetes.json, fuera de git): nombre,
 * carpeta, fichas mandadas y los trabajos del capturador. Mientras quede alguno sin terminar se
 * mira su estado cada `JD_VIGILAR_CADA_MS` (solo consultas), con tope de `JD_VIGILAR_MAX_MS`.
 *
 * Si JDownloader marca un enlace como caído (su plugin da «Server error 404», el capturador lo da
 * por OFFLINE…) en varias revisiones SEGUIDAS (CS-10: menos si es claro, más si puede ser pasajero,
 * como «reintentando»), la ficha se vuelve a resolver FRESCA y se le manda el fichero directo, con
 * la ficha como origen, al mismo paquete y carpeta; el enlace caído se DESACTIVA (no se borra: si
 * se recupera, se puede volver a activar en JDownloader). Una vez por ficha (a mano,
 * «Reintentar», se puede repetir y no espera).
 *
 * JDownloader no devuelve el id del paquete al añadir: se reconoce por nombre y carpeta de
 * destino, que es justo lo que clipscout fija en cada envío.
 */

const almacen = crearAlmacen(
  () => path.join(config.datos.dir, 'jd-paquetes.json'),
  () => ({ paquetes: [] })
);

// Lo que JDownloader escribe en `status` cuando un enlace no va a bajar.
const ESTADO_FALLIDO =
  /error|offline|not found|404|403|410|fail|unavailable|temporarily|skipped|plugin|retry|reintent/i;

// De esos, los que dicen claramente que el fichero no está (no se va a arreglar esperando).
const ESTADO_CLARO = /offline|not found|404|410/i;

/** ¿Este enlace de JDownloader está caído? (sin terminar, sin bajar y con estado de error). */
function fallido(l) {
  if (!l || l.finished || l.running || l.enabled === false) return false;
  return l.availability === 'OFFLINE' || ESTADO_FALLIDO.test(String(l.status || ''));
}

/** ¿Caído sin duda (404, OFFLINE…) o puede ser pasajero? Para saber cuánto esperar. */
function caidoClaro(l) {
  return l.availability === 'OFFLINE' || ESTADO_CLARO.test(String(l.status || ''));
}

/**
 * CS-10: cuenta las revisiones seguidas que lleva caído cada enlace (`p.caidas`, por uuid) y
 * devuelve los que ya toca sustituir. Un enlace que deja de estar caído vuelve a cero. Pura.
 */
function caidosParaSustituir(p, caidos, { forzar = false } = {}) {
  const antes = p.caidas || {};
  const ahora = {};
  const listos = [];
  for (const l of caidos) {
    const n = (antes[l.uuid] || 0) + 1;
    ahora[l.uuid] = n;
    const espera = caidoClaro(l) ? config.jd.revisionesCaidoClaro : config.jd.revisionesCaidoDudoso;
    if (forzar || n >= espera) listos.push(l);
  }
  p.caidas = ahora;
  return listos;
}

/** Estado resumido de un paquete a partir de sus enlaces. Pura, para poder probarla. */
function resumir(enlacesDescarga, enlacesCapturador) {
  const total = enlacesDescarga.length + enlacesCapturador.length;
  const terminados = enlacesDescarga.filter(l => l.finished).length;
  const bajando = enlacesDescarga.filter(l => l.running).length;
  const caidos =
    enlacesDescarga.filter(fallido).length +
    enlacesCapturador.filter(l => l.availability === 'OFFLINE' && l.enabled !== false).length;
  let estado;
  if (total === 0) estado = 'enviado';
  else if (terminados === total) estado = 'terminado';
  else if (bajando > 0) estado = 'bajando';
  else if (caidos > 0 && terminados + caidos === total) estado = 'error';
  else estado = 'cola';
  return {
    estado,
    total,
    terminados,
    bajando,
    fallidos: caidos,
    enCapturador: enlacesCapturador.length,
  };
}

/**
 * S2: cuando JDownloader quita el paquete de su lista («borrar al terminar»), sus enlaces ya no se
 * pueden contar y las cifras se quedaban en «0 de 0». Se guardan las últimas vistas (y el máximo de
 * enlaces que llegó a tener), marcadas como `desaparecido`. Pura, para poder probarla.
 */
function conservarCuentas(r, antes) {
  const vistos = Math.max(r.total, antes?.vistos || 0, antes?.total || 0);
  if (r.total > 0 || !antes || !(antes.total > 0 || antes.vistos > 0)) {
    return { ...r, vistos };
  }
  return {
    ...r,
    total: antes.total || 0,
    terminados: antes.terminados || 0,
    fallidos: antes.fallidos || 0,
    vistos,
    desaparecido: r.desaparecido ?? true,
  };
}

// «incompleto»: terminó, pero alguna ficha nunca entró en JDownloader (ni con el rescate).
const FINALES = new Set(['terminado', 'incompleto']);

/** Terminado y aún sin avisar a clipkeeper (que tenga a quién avisar y queden intentos). */
function faltaAviso(p) {
  return (
    FINALES.has(p.estado) &&
    p.biblioteca !== null &&
    p.biblioteca !== undefined &&
    !p.escaneado &&
    !p.sinClipkeeper &&
    (p.avisos || 0) < config.jd.avisosClipkeeper
  );
}

/** Pasada la ventana de vigilancia sin cerrarse: se le da una última revisión (sin reenviar
 *  nada) para que no quede «enviado» para siempre si JDownloader ya lo quitó de su lista. */
function caducado(p, ahora = Date.now()) {
  return !FINALES.has(p.estado) && ahora - p.creado >= config.jd.vigilarMaxMs;
}

function vigilable(p, ahora = Date.now()) {
  return (
    (!FINALES.has(p.estado) && ahora - p.creado < config.jd.vigilarMaxMs) ||
    (caducado(p, ahora) && !p.ultimaPasada) ||
    faltaAviso(p)
  );
}

/**
 * Un paquete terminado → clipkeeper escanea su carpeta (una vez por paquete). La carpeta es la
 * subcarpeta relativa a la de descargas de JDownloader, que es la raíz de la biblioteca elegida
 * en Ajustes → JDownloader. Sin clipkeeper conectado no se hace nada (ni se reintenta).
 */
async function avisarClipkeeper(p, enEstaPasada = new Map()) {
  const crew = require('./crew');
  // S9: dos envíos a la misma carpeta (gemelos) comparten la respuesta de esta pasada: una sola
  // petición y, si falla, una sola línea en el registro.
  const clave = `${p.biblioteca}\u0000${p.carpeta || ''}`;
  const repetida = enEstaPasada.has(clave);
  if (!repetida) {
    enEstaPasada.set(
      clave,
      await crew.escanearClipkeeper({ bibliotecaId: p.biblioteca, carpeta: p.carpeta || '' })
    );
  }
  const r = enEstaPasada.get(clave);
  if (!r.conectado) p.sinClipkeeper = true;
  else if (r.ok) p.escaneado = Date.now();
  else if (r.definitivo) {
    // No se reintenta: clipkeeper ha dicho que no puede (carpeta o biblioteca que no existe).
    p.avisos = config.jd.avisosClipkeeper;
    p.escaneoError = { codigo: r.codigo, cuando: Date.now() };
    if (!repetida) {
      logger.warn(
        `clipkeeper no escanea «${p.carpeta || '/'}» (biblioteca ${p.biblioteca}): ${textoEscaneo(r.codigo)} No se reintenta.`
      );
    }
  } else {
    p.avisos = (p.avisos || 0) + 1;
    if (!repetida) {
      logger.warn(
        `clipkeeper no pudo escanear «${p.carpeta || '/'}»: ${r.error} (intento ${p.avisos} de ${config.jd.avisosClipkeeper})`
      );
    }
  }
}

/** Frase del registro para un `codigo` de /escanear de clipkeeper (la pantalla usa la suya). */
function textoEscaneo(codigo) {
  return (
    {
      carpeta_no_existe: 'esa carpeta no existe en la biblioteca.',
      no_encontrado:
        'la biblioteca no existe (o ese clipkeeper no sabe escanear carpetas): revisa Ajustes → Descargas.',
      fuera_de_biblioteca: 'la carpeta queda fuera de la biblioteca.',
    }[codigo] || `respondió «${codigo}».`
  );
}

/** Apunta un envío. Devuelve su id. */
async function registrar({
  nombre,
  carpeta = '',
  destino = null,
  biblioteca = null,
  fichas = [],
  jobIds = [],
  intento = 1,
  detalles = {},
  esperadosEn = null,
}) {
  const id = crypto.randomUUID();
  await almacen.cambiar(d => {
    d.paquetes = d.paquetes || [];
    d.paquetes.unshift({
      id,
      nombre,
      carpeta,
      destino,
      biblioteca,
      fichas: fichas.slice(0, 500),
      jobIds: jobIds.filter(Boolean),
      creado: Date.now(),
      estado: 'enviado',
      contadores: null,
      sustituidas: [],
      sinDirecto: [],
      directos: {},
      intento,
      detalles,
      esperadosEn,
    });
    d.paquetes = d.paquetes.slice(0, config.jd.maxPaquetes);
  });
  arrancar();
  return id;
}

/** Suma un trabajo del capturador a un paquete (los envíos de fichero directo van aparte). */
async function anotarTrabajo(id, jobId, directos = {}) {
  if (!jobId) return;
  await almacen.cambiar(d => {
    const p = (d.paquetes || []).find(x => x.id === id);
    if (!p) return;
    p.jobIds.push(jobId);
    Object.assign(p.directos, directos);
  });
}

/** La ficha de la que salió un enlace de JDownloader (o null si no se puede saber). */
function fichaDe(p, enlace) {
  if (p.fichas.includes(enlace.url)) return enlace.url;
  // Un fichero directo que ya mandamos nosotros: si vuelve a caer no se insiste solo.
  if (p.directos[enlace.url]) return null;
  return p.fichas.length === 1 ? p.fichas[0] : null;
}

/**
 * Sustituye por el fichero directo los enlaces caídos de un paquete. `forzar`: también las fichas
 * que ya se sustituyeron una vez (botón «Reintentar»). Devuelve cuántas fichas se mandaron.
 */
async function sustituir(jdUrl, p, caidos, { forzar = false, autostart = true } = {}) {
  const jd = require('./jdownloader');
  const porFicha = new Map();
  for (const l of caidos) {
    const ficha = l.ficha;
    if (!ficha || (!forzar && p.sustituidas.includes(ficha))) continue;
    if (!porFicha.has(ficha)) porFicha.set(ficha, []);
    porFicha.get(ficha).push(l);
  }
  let mandadas = 0;
  for (const [ficha, enlaces] of porFicha) {
    let ficheros = [];
    try {
      // Solo lo que de verdad responde como vídeo: una página o un 403 mandados a JDownloader le
      // abren una ventana «No se ha encontrado nada» y no bajan nada.
      ficheros = await directo.resolverDirecto(ficha, { verificar: true });
    } catch (error) {
      logger.warn(`Fichero directo de ${ficha}: ${error.message}`);
    }
    if (!p.sustituidas.includes(ficha)) {
      p.sustituidas.push(ficha);
      // La primera vez que JDownloader no puede con ella: cuenta como fallo de ese sitio.
      require('./estadisticas').sumarEnlace(ficha, { fallidosJd: 1 });
    }
    if (ficheros.length === 0) {
      if (!p.sinDirecto.includes(ficha)) p.sinDirecto.push(ficha);
      continue;
    }
    const trabajo = await jd.anadir(jdUrl, {
      links: ficheros,
      paquete: p.nombre,
      destino: p.destino,
      origen: ficha,
      autostart,
    });
    if (trabajo?.id) p.jobIds.push(trabajo.id);
    for (const f of ficheros) p.directos[f] = ficha;
    p.sinDirecto = p.sinDirecto.filter(x => x !== ficha);
    // Los caídos se DESACTIVAN (CS-10; antes se borraban): ya hay un sustituto y, activos, darían
    // el paquete por fallido para siempre; desactivados no se pierden por si se recuperan.
    const enDescarga = enlaces.filter(l => l.lista === 'descarga').map(l => l.uuid);
    const enCapturador = enlaces.filter(l => l.lista === 'capturador').map(l => l.uuid);
    if (enDescarga.length) {
      await jd.llamar(jdUrl, '/downloadsV2/setEnabled', [false, enDescarga, []]);
    }
    if (enCapturador.length) {
      await jd.llamar(jdUrl, '/linkgrabberv2/setEnabled', [false, enCapturador, []]);
    }
    if (autostart && trabajo?.id) {
      jd.descargarCuandoEste(jdUrl, trabajo.id).catch(error =>
        logger.warn(`JDownloader: no se pudo arrancar el fichero directo: ${error.message}`)
      );
    }
    mandadas += 1;
  }
  return mandadas;
}

function hostSinWww(enlace) {
  try {
    return new URL(enlace).hostname.replace(/^www\./i, '').toLowerCase();
  } catch {
    return '';
  }
}

/**
 * Fichas de un paquete de cuyo sitio JDownloader nunca enseñó ningún enlace (ni las mandamos ya
 * como fichero directo): no supo abrirlas. Una ficha rescatada con su fichero directo cuenta como
 * no vista si JDownloader nunca enseñó nada del sitio de ese fichero (lo rechazó en silencio, con
 * su ventana «No se ha encontrado nada»). Pura, para poder probarla.
 */
function fichasNoVistas(p) {
  const { desenvolver } = require('../lib/redireccion');
  const vistos = new Set(p.hostsVistos || []);
  // Si JDownloader nunca enseñó NADA del paquete puede que lo bajara y lo quitara de la lista antes
  // de la primera revisión: entonces solo cuentan los saltos, que seguro que no supo abrir.
  const algoVisto = vistos.size > 0;
  const conDirecto = new Set();
  for (const [fichero, ficha] of Object.entries(p.directos || {})) {
    // Un fichero del rescate solo deja de contar cuando ya se miró si JDownloader lo enseñó.
    const delRescate = (p.rescateEnviado || {})[ficha];
    const rechazado =
      delRescate && p.rescateRevisado && algoVisto && !vistos.has(hostSinWww(fichero));
    if (!rechazado) conDirecto.add(ficha);
  }
  return (p.fichas || []).filter(
    f =>
      !conDirecto.has(f) &&
      !(p.rescatadas || []).includes(f) &&
      !vistos.has(hostSinWww(f)) &&
      (algoVisto || desenvolver(f) !== f)
  );
}

/**
 * Lo que se recuerda de los rescates que no funcionaron, por sitio (`rescateFallido` en
 * jd-paquetes.json: `{sitio: {cuando, veces}}`). Mientras dure, las fichas de ese sitio no se
 * rescatan solas: el 30/11 un rescate de 45 fichas que no podía salir abrió 78 ventanas en
 * JDownloader. «Reintentar» (a mano) sí lo intenta.
 */
function rescateVetado(memoria, host, ahora = Date.now()) {
  const m = memoria?.[host];
  return Boolean(m) && ahora - Date.parse(m.cuando) < config.jd.rescateOlvidoMs;
}

function anotarRescateFallido(memoria, host) {
  if (!host) return;
  const antes = memoria[host];
  memoria[host] = { cuando: new Date().toISOString(), veces: (antes?.veces || 0) + 1 };
  if (!antes) {
    logger.warn(
      `JDownloader: el rescate de ${host} no funciona; sus fichas no se rescatan solas en ${Math.round(
        config.jd.rescateOlvidoMs / 86400000
      )} días`
    );
  }
}

/**
 * Segunda oportunidad para lo que JDownloader no abrió, con cuidado de no mandarle nada que no
 * vaya a poder abrir (cada cosa así le abre una ventana «No se ha encontrado nada»):
 * - una ficha que es un salto con la de verdad dentro: esa, si JDownloader tiene un módulo para su
 *   sitio; si no, su fichero directo;
 * - si no, el fichero directo, solo si responde como vídeo (`directo.esVideo`);
 * - nunca las de un sitio cuyo rescate ya falló hace poco (salvo `forzar`, el «Reintentar»);
 * - como mucho `config.jd.rescateMax` fichas por paquete.
 * Devuelve cuántas salieron. `memoria`: los rescates fallidos por sitio (se actualiza en sitio).
 */
async function rescatar(jdUrl, p, fichas, { autostart = true, memoria = {}, forzar = false } = {}) {
  const jd = require('./jdownloader');
  const { desenvolver } = require('../lib/redireccion');
  let salieron = 0;
  let saltadas = 0;
  for (const ficha of fichas.slice(0, config.jd.rescateMax)) {
    const real = desenvolver(ficha);
    const host = hostSinWww(real);
    if (!forzar && rescateVetado(memoria, host)) {
      saltadas += 1;
      continue;
    }
    if (real !== ficha && (await jd.tienePlugin(real))) {
      const trabajo = await jd.anadir(jdUrl, {
        links: [real],
        paquete: p.nombre,
        destino: p.destino,
        origen: real,
        autostart,
      });
      if (trabajo?.id) p.jobIds.push(trabajo.id);
      if (!p.fichas.includes(real)) p.fichas.push(real);
      p.rescatadas = [...(p.rescatadas || []), ficha];
      salieron += 1;
      continue;
    }
    let ficheros = [];
    try {
      ficheros = await directo.resolverDirecto(real, { verificar: true });
    } catch (error) {
      logger.warn(`Fichero directo de ${ficha}: ${error.message}`);
    }
    if (!p.sustituidas.includes(ficha)) {
      p.sustituidas.push(ficha);
      require('./estadisticas').sumarEnlace(ficha, { fallidosJd: 1 });
    }
    if (ficheros.length === 0) {
      if (!p.sinDirecto.includes(ficha)) p.sinDirecto.push(ficha);
      anotarRescateFallido(memoria, host);
      continue;
    }
    delete memoria[host];
    const trabajo = await jd.anadir(jdUrl, {
      links: ficheros,
      paquete: p.nombre,
      destino: p.destino,
      origen: real,
      autostart,
    });
    if (trabajo?.id) p.jobIds.push(trabajo.id);
    for (const f of ficheros) p.directos[f] = ficha;
    p.rescateEnviado = { ...(p.rescateEnviado || {}), [ficha]: ficheros.slice(0, 5) };
    p.sinDirecto = p.sinDirecto.filter(x => x !== ficha);
    if (autostart && trabajo?.id) {
      jd.descargarCuandoEste(jdUrl, trabajo.id).catch(error =>
        logger.warn(`JDownloader: no se pudo arrancar el fichero directo: ${error.message}`)
      );
    }
    salieron += 1;
  }
  if (salieron) logger.info(`JDownloader: ${salieron} fichas rescatadas de ${p.nombre}`);
  if (saltadas) {
    logger.info(`JDownloader: ${saltadas} fichas de ${p.nombre} sin rescatar (su sitio ya falló)`);
  }
  return salieron;
}

/**
 * Tras un rescate: los ficheros directos que JDownloader no llegó a enseñar nunca (los rechazó en
 * silencio). Su sitio queda apuntado como «rescate fallido». Se mira cuando el paquete ya no está
 * en JDownloader. Devuelve los sitios apuntados.
 */
function rescatesSinEfecto(p, memoria) {
  const vistos = new Set(p.hostsVistos || []);
  if (vistos.size === 0) return [];
  const apuntados = [];
  for (const [ficha, ficheros] of Object.entries(p.rescateEnviado || {})) {
    if (ficheros.some(f => vistos.has(hostSinWww(f)))) continue;
    const host = hostSinWww(require('../lib/redireccion').desenvolver(ficha));
    if (!apuntados.includes(host)) {
      anotarRescateFallido(memoria, host);
      apuntados.push(host);
    }
  }
  return apuntados;
}

/**
 * Lo que este paquete ya no va a bajar y se puede buscar en otro sitio: ni JDownloader ni el fichero
 * directo pudieron. Una vez por paquete y solo en el primer intento (lo que llegó de otro sitio y
 * también falla no se sigue persiguiendo). Hace falta la duración para saber que es la misma. Pura.
 */
function paraOtroSitio(p, r, caidos) {
  if (p.otroSitio || (p.intento || 1) > 1 || !['error', 'incompleto'].includes(r.estado)) return [];
  const directoCaido = caidos.map(l => p.directos[l.url]).filter(Boolean);
  const muertas = new Set([...(p.sinDirecto || []), ...directoCaido, ...(p.faltan || [])]);
  // Aún queda algo por intentar en este paquete: se espera a saberlo todo.
  if (caidos.some(l => l.ficha && !muertas.has(l.ficha))) return [];
  return [...muertas]
    .filter(f => p.detalles?.[f]?.titulo && p.detalles[f].duracion > 0)
    .map(f => ({ ...p.detalles[f], origen_url: f, ...p.esperadosEn }));
}

/**
 * Consulta a JDownloader el estado de los paquetes vigilados (o de `soloId`) y aplica lo que
 * toque: estado, contadores y fichero directo para lo caído. `forzar`: reintentar también lo ya
 * sustituido (botón «Reintentar»).
 */
// Una revisión cada vez: la vigilancia periódica, abrir Actividad → Descargas y clipkeeper la piden
// por su cuenta, y dos a la vez veían el mismo paquete sin rescatar y lo rescataban DOS veces (el
// 30/11 a las 05:35 UTC: 2 × 45 enlaces a JDownloader en 4 s → 78 ventanas de «No se ha encontrado
// nada» en su pantalla). La segunda espera a la primera y ya ve lo rescatado.
let revisionEnCurso = Promise.resolve();
function revisar(opciones = {}) {
  const turno = revisionEnCurso.then(
    () => revisarUnaVez(opciones),
    () => revisarUnaVez(opciones)
  );
  revisionEnCurso = turno.catch(() => {});
  return turno;
}

async function revisarUnaVez({ soloId = null, forzar = false } = {}) {
  const jd = require('./jdownloader');
  const { url: jdUrl, autostart = true, otroSitio = true } = await jd.ajustes();
  if (!jdUrl) return { revisados: 0 };
  const datos = await almacen.leer();
  const ahora = Date.now();
  const objetivo = (datos.paquetes || []).filter(p =>
    soloId ? p.id === soloId : vigilable(p, ahora)
  );
  if (objetivo.length === 0) return { revisados: 0 };

  const paquetesJd = await jd.llamar(jdUrl, '/downloadsV2/queryPackages', [
    { saveTo: true, status: true, finished: true, running: true, childCount: true },
  ]);
  // También los del capturador, por nombre y carpeta: hay versiones de JDownloader que no
  // filtran por `jobUUIDs` (devuelven []), y sin esto lo atascado allí no se vería.
  const capturadorJd = await jd
    .llamar(jdUrl, '/linkgrabberv2/queryPackages', [{ saveTo: true, childCount: true }])
    .catch(() => []);
  const cambios = new Map();
  const escaneos = new Map(); // carpeta → respuesta de clipkeeper en esta pasada (S9)
  const memoriaRescate = { ...(datos.rescateFallido || {}) };
  let sustituidas = 0;
  const pedirOtroSitio = [];
  for (const p0 of objetivo) {
    const p = structuredClone(p0);
    // «Reintentar» vuelve a intentar también las fichas que JDownloader nunca llegó a ver.
    if (forzar) {
      p.rescatado = null;
      p.rescateRevisado = null;
    }
    // Última pasada de uno caducado: solo mirar, nada de sustituir ni rescatar (eso es «Reintentar»).
    const ultima = !forzar && caducado(p, ahora);
    if (ultima) {
      p.ultimaPasada = ahora;
      p.rescatado = p.rescatado || ahora;
    }
    const coinciden = (Array.isArray(paquetesJd) ? paquetesJd : []).filter(
      k => k.name === p.nombre && (!p.destino || k.saveTo === p.destino)
    );
    // CS-11: otro envío con el mismo nombre y carpeta acaba en el mismo paquete de JDownloader.
    // Entonces cada uno cuenta solo SUS enlaces (sus fichas y sus ficheros directos); sin otro
    // envío así, todo el paquete es suyo (JDownloader puede cambiar la dirección de un enlace).
    const gemelo = (datos.paquetes || []).some(
      o => o.id !== p.id && o.nombre === p.nombre && (o.destino || null) === (p.destino || null)
    );
    const esNuestro = l => !gemelo || p.fichas.includes(l.url) || Boolean(p.directos[l.url]);
    const enlacesDescarga = coinciden.length
      ? await jd.llamar(jdUrl, '/downloadsV2/queryLinks', [
          {
            packageUUIDs: coinciden.map(k => k.uuid),
            url: true,
            status: true,
            finished: true,
            running: true,
            availability: true,
            enabled: true,
          },
        ])
      : [];
    const enCapturador = (Array.isArray(capturadorJd) ? capturadorJd : []).filter(
      k => k.name === p.nombre && (!p.destino || k.saveTo === p.destino)
    );
    let enlacesCapturador = p.jobIds.length
      ? await jd.llamar(jdUrl, '/linkgrabberv2/queryLinks', [
          { jobUUIDs: p.jobIds, url: true, availability: true, enabled: true },
        ])
      : [];
    if (!(Array.isArray(enlacesCapturador) && enlacesCapturador.length) && enCapturador.length) {
      enlacesCapturador = await jd.llamar(jdUrl, '/linkgrabberv2/queryLinks', [
        {
          packageUUIDs: enCapturador.map(k => k.uuid),
          url: true,
          availability: true,
          enabled: true,
        },
      ]);
    }
    const descarga = (Array.isArray(enlacesDescarga) ? enlacesDescarga : []).filter(esNuestro);
    const capturador = (Array.isArray(enlacesCapturador) ? enlacesCapturador : []).filter(
      esNuestro
    );
    const caidos = [
      ...descarga.filter(fallido).map(l => ({ ...l, lista: 'descarga' })),
      ...capturador
        .filter(l => l.availability === 'OFFLINE' && l.enabled !== false)
        .map(l => ({ ...l, lista: 'capturador' })),
    ].map(l => ({ ...l, ficha: fichaDe(p, l) }));
    const listos = ultima ? [] : caidosParaSustituir(p, caidos, { forzar });
    if (listos.length > 0) {
      try {
        sustituidas += await sustituir(jdUrl, p, listos, { forzar, autostart });
      } catch (error) {
        logger.warn(`JDownloader: no se pudo mandar el fichero directo: ${error.message}`);
      }
    }
    const r = resumir(descarga, capturador);
    const sinEnlaces = r.total === 0;
    // De qué sitios ha visto JDownloader enlaces en este paquete (para saber qué fichas no entraron).
    p.hostsVistos = [
      ...new Set([
        ...(p.hostsVistos || []),
        ...[...descarga, ...capturador].map(l => hostSinWww(l.url)).filter(Boolean),
      ]),
    ];
    // JDownloader puede quitar de la lista lo terminado («borrar al terminar»): un envío que ya no
    // está en ninguna de las dos listas, pasado un rato, se da por terminado.
    if (
      sinEnlaces &&
      // con un gemelo (mismo nombre y carpeta), el paquete de JDownloader sigue ahí por el otro:
      // cuenta que ninguno de SUS enlaces esté (r.total ya solo cuenta los suyos)
      (coinciden.length === 0 || gemelo) &&
      (enCapturador.length === 0 || gemelo) &&
      ahora - p.creado > config.jd.desaparecidoTerminadoMs &&
      // Tras mandar un rescate se le da a JDownloader el mismo margen para que lo enseñe.
      !(
        p.rescateEnviado &&
        !p.rescateRevisado &&
        ahora - p.rescatado <= config.jd.desaparecidoTerminadoMs
      )
    ) {
      r.estado = 'terminado';
      r.desaparecido = true;
      // Lo que se rescató y JDownloader rechazó en silencio: su sitio no se vuelve a rescatar solo
      // (y esas fichas cuentan como no vistas, abajo).
      if (p.rescatado && p.rescateEnviado && !p.rescateRevisado) {
        p.rescateRevisado = ahora;
        rescatesSinEfecto(p, memoriaRescate);
      }
      // …salvo las fichas de las que nunca se vio nada: JDownloader no supo abrirlas. Se intenta
      // una vez salvarlas (la ficha de dentro de un salto, o el fichero directo); si no, el paquete
      // queda incompleto y se avisa, en vez de darlo por bueno en silencio.
      const noVistas = fichasNoVistas(p);
      if (noVistas.length > 0 && !p.rescatado) {
        p.rescatado = ahora;
        const rescatadas = await rescatar(jdUrl, p, noVistas, {
          autostart,
          memoria: memoriaRescate,
          forzar,
        }).catch(error => {
          logger.warn(`JDownloader: rescate de ${p.nombre}: ${error.message}`);
          return 0;
        });
        if (rescatadas > 0) {
          r.estado = 'enviado';
          r.desaparecido = false;
        }
      }
      if (r.estado === 'terminado' && noVistas.length > 0) {
        r.estado = 'incompleto';
        r.faltan = noVistas.length;
        p.faltan = noVistas;
      }
    }
    // CS-N5: aviso al pasar a terminado, fallido o incompleto (una vez: solo cuando cambia).
    const tipoAviso = {
      terminado: 'paquete_terminado',
      error: 'paquete_fallido',
      incompleto: 'paquete_incompleto',
    }[r.estado];
    if (r.estado !== p.estado && tipoAviso && !ultima) {
      require('./avisos').anotar(tipoAviso, {
        nombre: p.nombre,
        carpeta: p.carpeta || '',
        ...(r.faltan ? { faltan: r.faltan, total: p.fichas.length } : {}),
      });
    }
    const otras = ultima || forzar || otroSitio === false ? [] : paraOtroSitio(p, r, caidos);
    if (otras.length > 0) {
      p.otroSitio = { cuando: ahora, pedidos: otras.length };
      pedirOtroSitio.push(...otras);
    }
    // Qué fichas fallan ahora (para decir en Actividad qué falló, no solo «error»).
    const fallan = [...new Set(caidos.map(l => l.ficha || l.url).filter(Boolean))];
    if (fallan.length) p.fallan = fallan.slice(0, 50);
    else if (r.estado === 'terminado') delete p.fallan;
    p.estado = r.estado;
    p.contadores = conservarCuentas(r, p.contadores);
    p.revisado = ahora;
    if (r.estado === 'terminado' && !p.terminadoEn) p.terminadoEn = ahora;
    if (faltaAviso(p)) await avisarClipkeeper(p, escaneos);
    cambios.set(p.id, p);
  }
  await almacen.cambiar(d => {
    d.rescateFallido = memoriaRescate;
    d.paquetes = (d.paquetes || []).map(p => {
      const nuevo = cambios.get(p.id);
      // jobIds/directos pudieron crecer mientras se revisaba (otro envío al mismo paquete)
      return nuevo
        ? {
            ...nuevo,
            jobIds: [...new Set([...p.jobIds, ...nuevo.jobIds])],
            directos: { ...p.directos, ...nuevo.directos },
          }
        : p;
    });
  });
  // Después de guardar: la búsqueda va aparte y manda un paquete nuevo.
  if (pedirOtroSitio.length > 0) {
    try {
      require('./mas').porOtroSitio({ items: pedirOtroSitio });
    } catch (error) {
      logger.warn(`Por otro sitio: ${error.message}`);
    }
  }
  return { revisados: objetivo.length, sustituidas };
}

let reloj = null;
let revisando = false;

/** Arranca la vigilancia (si hay algo que vigilar). Se para sola cuando no queda nada. */
/** «Quitar de la lista»: marca esos envíos como quitados (no salen en «En camino»). */
async function quitar(ids) {
  const lista = new Set((Array.isArray(ids) ? ids : []).map(String).slice(0, 1000));
  let n = 0;
  await almacen.cambiar(d => {
    for (const p of d.paquetes || []) {
      if (lista.has(p.id) && !p.quitado) {
        p.quitado = Date.now();
        n++;
      }
    }
  });
  return n;
}

/**
 * Borrar de verdad (de «En camino», también lo que sigue «bajando» o en cola): quita de
 * JDownloader los paquetes de esos envíos (lista de descargas y capturador, por nombre y carpeta,
 * como en `revisar`) y los saca de la lista. Los ficheros ya bajados no se tocan: JDownloader solo
 * olvida los enlaces. Si JDownloader no responde, igual salen de la lista.
 */
async function borrar(ids) {
  const lista = new Set((Array.isArray(ids) ? ids : []).map(String).slice(0, 1000));
  const jd = require('./jdownloader');
  const { url: jdUrl } = await jd.ajustes();
  const datos = await almacen.leer();
  const elegidos = (datos.paquetes || []).filter(p => lista.has(p.id));
  let enJd = 0;
  if (jdUrl && elegidos.length) {
    const coincide = k =>
      elegidos.some(p => k.name === p.nombre && (!p.destino || k.saveTo === p.destino));
    for (const [consulta, quitarRuta] of [
      ['/downloadsV2/queryPackages', '/downloadsV2/removeLinks'],
      ['/linkgrabberv2/queryPackages', '/linkgrabberv2/removeLinks'],
    ]) {
      const paquetes = await jd.llamar(jdUrl, consulta, [{ saveTo: true }]).catch(() => []);
      const uuids = (Array.isArray(paquetes) ? paquetes : []).filter(coincide).map(k => k.uuid);
      if (uuids.length) {
        await jd.llamar(jdUrl, quitarRuta, [[], uuids]);
        enJd += uuids.length;
      }
    }
  }
  let quitados = 0;
  await almacen.cambiar(d => {
    for (const p of d.paquetes || []) {
      if (lista.has(p.id) && !p.quitado) {
        p.quitado = Date.now();
        quitados++;
      }
    }
  });
  return { quitados, enJd };
}

/**
 * Limpiar JDownloader entero: todo lo que tiene en la lista de descargas y en el capturador sale
 * (los ficheros ya bajados se quedan en el disco) y los envíos que no terminaron salen de «En
 * camino». Para cuando se acumulan paquetes que llevan días sin bajar nada.
 */
async function limpiarJd() {
  const jd = require('./jdownloader');
  const { url: jdUrl } = await jd.ajustes();
  if (!jdUrl) {
    const e = new Error('JDownloader no está configurado.');
    e.status = 409;
    throw e;
  }
  let enJd = 0;
  for (const [consulta, quitarRuta] of [
    ['/downloadsV2/queryPackages', '/downloadsV2/removeLinks'],
    ['/linkgrabberv2/queryPackages', '/linkgrabberv2/removeLinks'],
  ]) {
    const paquetes = await jd.llamar(jdUrl, consulta, [{}]);
    const uuids = (Array.isArray(paquetes) ? paquetes : []).map(k => k.uuid);
    if (uuids.length) {
      await jd.llamar(jdUrl, quitarRuta, [[], uuids]);
      enJd += uuids.length;
    }
  }
  let quitados = 0;
  await almacen.cambiar(d => {
    for (const p of d.paquetes || []) {
      if (p.estado !== 'terminado' && !p.quitado) {
        p.quitado = Date.now();
        quitados++;
      }
    }
  });
  return { quitados, enJd };
}

/** Pone en marcha las descargas de JDownloader si están paradas. */
async function arrancarDescargas() {
  const jd = require('./jdownloader');
  const { url } = await jd.ajustes();
  if (!url) return false;
  const estado = await jd.llamar(url, '/downloadcontroller/getCurrentState');
  if (estado === 'RUNNING_STATE') return false;
  await jd.llamar(url, '/downloadcontroller/start');
  return true;
}

function arrancar() {
  if (reloj) return;
  reloj = setInterval(async () => {
    if (revisando) return;
    revisando = true;
    try {
      const d = await almacen.leer();
      if (!(d.paquetes || []).some(p => vigilable(p))) {
        clearInterval(reloj);
        reloj = null;
        return;
      }
      await revisar();
    } catch (error) {
      logger.warn(`JDownloader: no se pudo revisar el estado: ${error.message}`);
      // Si es que JDownloader no responde, ya lo dice Servicios: aquí solo lo que no es eso.
      if (!(error instanceof require('./jdownloader').ErrorJd)) {
        require('./erroresGuardados').anotarTrabajo(
          'descargas',
          'No se pudo revisar el estado de las descargas.',
          error
        );
      }
    } finally {
      revisando = false;
    }
  }, config.jd.vigilarCadaMs);
  reloj.unref?.();
}

function parar() {
  clearInterval(reloj);
  reloj = null;
}

async function listar() {
  return (await almacen.leer()).paquetes || [];
}

/** Se pueden descartar los que acabaron mal: con error o incompletos. Lo demás aún sirve. */
const DESCARTABLES = new Set(['error', 'incompleto']);

/**
 * Descartar envíos que acabaron mal: salen de la lista de Actividad → Descargas (y sus fichas
 * dejan de contar como «ya enviadas» en Buscar). En JDownloader no se toca nada. `ids`: esos; sin
 * `ids`, todos los descartables. Lo descartado se guarda para poder deshacerlo (solo lo último).
 */
async function descartar(ids = null) {
  return almacen.cambiar(d => {
    const lista = d.paquetes || [];
    const quiero = ids ? new Set(ids.map(String)) : null;
    const fuera = lista.filter(p => DESCARTABLES.has(p.estado) && (!quiero || quiero.has(p.id)));
    if (quiero && fuera.length < quiero.size) {
      const noSe = [...quiero].filter(id => !fuera.some(p => p.id === id));
      const existen = noSe.filter(id => lista.some(p => p.id === id));
      if (existen.length) {
        const error = new Error('Solo se pueden descartar los envíos con error o incompletos.');
        error.status = 409;
        throw error;
      }
    }
    const salen = new Set(fuera.map(p => p.id));
    d.paquetes = lista.filter(p => !salen.has(p.id));
    d.descartados = fuera;
    return { descartados: fuera.length };
  });
}

/** Vuelve a la lista lo último descartado (el «Deshacer» del aviso). */
async function deshacerDescarte() {
  return almacen.cambiar(d => {
    const vuelven = (d.descartados || []).filter(p => !(d.paquetes || []).some(x => x.id === p.id));
    d.paquetes = [...(d.paquetes || []), ...vuelven].sort(
      (a, b) => (b.creado || 0) - (a.creado || 0)
    );
    d.descartados = [];
    return { restaurados: vuelven.length };
  });
}

/**
 * Memoria de lo ya enviado (CS-N7): de estas fichas, cuáles van en algún paquete y cuándo se
 * mandaron por última vez. Pura, para poder probarla. Una ficha con o sin «/» final es la misma.
 */
function enviadosDe(paquetes, enlaces) {
  const normal = u => String(u || '').replace(/\/+$/, '');
  const pedidos = new Map();
  for (const e of enlaces || []) pedidos.set(normal(e), e);
  const r = {};
  for (const p of paquetes || []) {
    for (const f of p.fichas || []) {
      const original = pedidos.get(normal(f));
      if (original === undefined) continue;
      if (!r[original] || r[original] < p.creado) r[original] = p.creado;
    }
  }
  return r;
}

module.exports = {
  paraOtroSitio,
  borrar,
  limpiarJd,
  descartar,
  deshacerDescarte,
  quitar,
  arrancarDescargas,
  registrar,
  anotarTrabajo,
  revisar,
  listar,
  enviadosDe,
  arrancar,
  parar,
  resumir,
  conservarCuentas,
  fallido,
  caidoClaro,
  caidosParaSustituir,
  faltaAviso,
  fichasNoVistas,
  rescatesSinEfecto,
  rescateVetado,
  almacen,
};
