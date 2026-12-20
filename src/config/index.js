'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// CLIPSCOUT_ENV: otro fichero de entorno. Las instancias de prueba (e2e) lo ponen a /dev/null para no
// heredar el .env real del repo (con su JDownloader, claves y rutas de verdad).
require('dotenv').config(process.env.CLIPSCOUT_ENV ? { path: process.env.CLIPSCOUT_ENV } : {});

/**
 * Configuración central de clipscout.
 *
 * Todas las constantes que antes estaban esparcidas por server.js como números
 * mágicos viven aquí y son sobreescribibles por variable de entorno.
 */

function intFromEnv(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

/**
 * CS-16: ¿es la app de escritorio (el lanzador de Windows/Linux, en la bandeja)? Allí la memoria
 * cuenta más que en un servidor: topes más bajos y se suelta lo que no se usa.
 */
const ES_ESCRITORIO = process.env.CLIPGEIST_LANZADOR === '1';

function boolFromEnv(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  return raw.toLowerCase() === 'true' || raw === '1';
}

function listFromEnv(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  return raw
    .split(',')
    .map(item => item.trim())
    .filter(Boolean);
}

/**
 * `trust proxy` admite varios tipos y la diferencia importa: 'true' (cadena)
 * y true (booleano) significan "confía en cualquiera", que es justo lo que no
 * queremos por defecto. Un número es "confía en N saltos"; el resto se pasa
 * tal cual a Express.
 */
function trustProxyFromEnv(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;

  const limpio = raw.trim();
  if (limpio.toLowerCase() === 'false') return false;
  if (limpio.toLowerCase() === 'true') return true;

  const saltos = Number.parseInt(limpio, 10);
  if (String(saltos) === limpio && Number.isFinite(saltos)) return saltos;

  return limpio;
}

/**
 * Carpeta de los datos (CS-26): búsquedas en curso, estadísticas, paquetes de JDownloader,
 * respaldos y, por defecto, también `crew.json` (contraseña, claves, conexiones) y
 * `profiles.json`. Fuera de git.
 *
 * - `DATA_DIR` definido: es la carpeta de TODO; `CREW_PATH` y `PROFILES_PATH` siguen mandando si
 *   se dan. Antes `crew.json` se quedaba en el `data/` del programa, y una segunda instancia
 *   arrancada con otro `DATA_DIR` escribía en los ajustes de la primera.
 * - Sin `DATA_DIR`: nada cambia. La carpeta es la de `CREW_PATH` y, sin él, `data/` del programa
 *   (Docker: /app/data). En los tests, sin `CREW_PATH`, una temporal.
 *
 * Pura (recibe el entorno y la raíz del programa) para poder probarla.
 */
function rutasDatos(env = process.env, raiz = path.join(__dirname, '..', '..')) {
  const programa = path.join(raiz, 'data');
  let dir;
  if (env.DATA_DIR) dir = env.DATA_DIR;
  else if (env.CREW_PATH) dir = path.dirname(env.CREW_PATH);
  else if (env.NODE_TEST_CONTEXT) dir = path.join(os.tmpdir(), `clipscout-test-${process.pid}`);
  else dir = programa;
  const base = env.DATA_DIR ? env.DATA_DIR : programa;
  return {
    dir,
    crew: env.CREW_PATH || path.join(base, 'crew.json'),
    profiles: env.PROFILES_PATH || path.join(base, 'profiles.json'),
    programa,
  };
}

/**
 * Migración de CS-26: con `DATA_DIR` definido, si el `data/` del programa tiene `crew.json` (o
 * `profiles.json`) y la carpeta nueva no, NO se copia ni se mueve nada (podría ser de otra
 * instancia): solo se avisa en el registro. Devuelve los avisos.
 */
function avisosMigracionDatos(env = process.env, raiz, existe = fs.existsSync) {
  if (!env.DATA_DIR) return [];
  const r = rutasDatos(env, raiz);
  const avisos = [];
  for (const [nombre, ruta, variable] of [
    ['crew.json', r.crew, 'CREW_PATH'],
    ['profiles.json', r.profiles, 'PROFILES_PATH'],
  ]) {
    if (env[variable]) continue;
    const viejo = path.join(r.programa, nombre);
    if (path.resolve(viejo) !== path.resolve(ruta) && existe(viejo) && !existe(ruta)) {
      avisos.push(
        `DATA_DIR está definido y ${nombre} ya no se lee de ${viejo}, sino de ${ruta} (que no ` +
          `existe: se empieza de cero). Si es el de esta instancia, cópialo tú a mano, o define ` +
          `${variable}=${viejo} para seguir usándolo. No se ha copiado ni movido nada.`
      );
    }
  }
  return avisos;
}

const RUTAS = rutasDatos();

const config = {
  datos: {
    dir: RUTAS.dir,
  },

  // Copias de seguridad diarias de data/*.json en data/respaldos/ (services/respaldos.js)
  respaldos: {
    dias: intFromEnv('RESPALDOS_DIAS', 7),
  },

  // No asumir 3000: esta máquina corre en 3001 vía .env
  port: intFromEnv('PORT', 3000),
  // Interfaz en la que escucha. Vacío = todas (Docker); el lanzador de escritorio pone 127.0.0.1.
  host: (process.env.HOST || '').trim(),
  env: process.env.NODE_ENV || 'development',

  http: {
    // Timeout de descarga de una página en fase 1
    pageTimeoutMs: intFromEnv('HTTP_PAGE_TIMEOUT_MS', 8000),
    // Timeout de descarga en fase 2 (búsqueda de ficheros)
    fileScanTimeoutMs: intFromEnv('HTTP_FILE_SCAN_TIMEOUT_MS', 8000),
    // Timeout del HEAD para obtener el tamaño de un fichero
    headTimeoutMs: intFromEnv('HTTP_HEAD_TIMEOUT_MS', 5000),
    maxRedirects: intFromEnv('HTTP_MAX_REDIRECTS', 5),
    // Tope de bytes por respuesta: evita que una sola página agote la RAM
    maxResponseBytes: intFromEnv('HTTP_MAX_RESPONSE_BYTES', 10 * 1024 * 1024),
    retries: intFromEnv('HTTP_RETRIES', 3),
    retryBaseDelayMs: intFromEnv('HTTP_RETRY_BASE_DELAY_MS', 1000),
    /**
     * Espera propia para el 429, porque no es un fallo pasajero.
     *
     * El backoff lineal genérico (1s/2s/3s) reintenta DENTRO del bloqueo: el
     * sitio nos está frenando por volumen y la recuperación real medida es de
     * unos dos minutos, así que cada reintento rápido solo suma al contador
     * que provocó el bloqueo.
     */
    retry429BaseDelayMs: intFromEnv('HTTP_RETRY_429_BASE_DELAY_MS', 5000),
    // Tope de la espera de un 429, incluido lo que pida `Retry-After`: una
    // cabecera de una hora dejaría el crawl colgado sin decir nada.
    retry429MaxDelayMs: intFromEnv('HTTP_RETRY_429_MAX_DELAY_MS', 30000),
  },

  crawl: {
    // Límites duros: el cliente puede pedir menos, nunca más
    maxPages: intFromEnv('CRAWL_MAX_PAGES', 50),
    // Direcciones que se pueden explorar en un mismo lote (multi-URL). Cada
    // una es un crawl completo con su fase 1 y su fase 2, así que el tope
    // acota el trabajo total que una sola petición puede desencadenar.
    maxUrls: intFromEnv('CRAWL_MAX_URLS', 10),
    maxLinks: intFromEnv('CRAWL_MAX_LINKS', 5000),
    maxFiles: intFromEnv('CRAWL_MAX_FILES', 5000),
    defaultConcurrency: intFromEnv('CRAWL_DEFAULT_CONCURRENCY', 4),
    maxConcurrency: intFromEnv('CRAWL_MAX_CONCURRENCY', 12),
    // Pausa entre páginas de la paginación (fase 1)
    pageDelayMs: intFromEnv('CRAWL_PAGE_DELAY_MS', 500),
    // Duración máxima total de un crawl antes de abortar
    maxDurationMs: intFromEnv('CRAWL_MAX_DURATION_MS', 10 * 60 * 1000),
  },

  // Búsqueda en todos los sitios guardados a la vez (pestaña Buscar)
  busqueda: {
    // Sitios que se recorren en paralelo (cada uno es otro dominio: el freno por dominio ya va
    // aparte). Con 3, una búsqueda en 19 sitios tardaba minutos. Editable en Ajustes.
    sitiosALaVez: intFromEnv('BUSQUEDA_SITIOS_A_LA_VEZ', 6),
    // Páginas de resultados por sitio: es una búsqueda rápida, no un barrido
    paginas: intFromEnv('BUSQUEDA_PAGINAS', 2),
    // Lo máximo que se puede elegir en la pantalla
    maxPaginas: intFromEnv('BUSQUEDA_MAX_PAGINAS', 50),
    // Fichas que se abren como mucho por sitio Y POR PÁGINA pedida (cada una es una visita)
    maxEnlaces: intFromEnv('BUSQUEDA_MAX_ENLACES', 30),
    // Sitio con al menos estas búsquedas y ningún resultado: se salta (0 = nunca)
    minBusquedasMuerto: intFromEnv('BUSQUEDA_MIN_BUSQUEDAS_MUERTO', 20),
    // Búsqueda web («site:») con SearXNG; vacío = desactivada
    searxngUrl: (process.env.SEARXNG_URL || '').trim(),
    webPaginas: intFromEnv('BUSQUEDA_WEB_PAGINAS', 2),
    // Buscadores que consulta SearXNG (los que no bloquean); se cambia en Ajustes
    webMotores: (
      process.env.BUSQUEDA_WEB_MOTORES || 'startpage,duckduckgo,bing,qwant,yahoo,yandex'
    ).trim(),
    webTimeoutMs: intFromEnv('BUSQUEDA_WEB_TIMEOUT_MS', 20000),
    // Buscador por API además de SearXNG («serper» = resultados de Google, «brave»), con su
    // clave; vacío = solo SearXNG. Se cambia en Ajustes. La API se paga por consulta: solo se le
    // piden estas páginas por sitio (el resto, a SearXNG).
    apiProveedor: (process.env.BUSQUEDA_API || '').trim().toLowerCase(),
    apiClave: (process.env.BUSQUEDA_API_CLAVE || '').trim(),
    apiPaginas: intFromEnv('BUSQUEDA_API_PAGINAS', 1),
    // Páginas de listado (perfil, etiqueta…) halladas en la web que se recorren por sitio
    webListados: intFromEnv('BUSQUEDA_WEB_LISTADOS', 3),
    // Imágenes para clipkeeper: fichas por sitio y tiempo máximo de la búsqueda
    imagenesPorSitio: intFromEnv('BUSQUEDA_IMAGENES_POR_SITIO', 8),
    imagenesMs: intFromEnv('BUSQUEDA_IMAGENES_MS', 60000),
    // «En toda la web»: resultados del buscador que se abren buscando vídeo, y dominios distintos
    webAbiertoFichas: intFromEnv('BUSQUEDA_WEB_ABIERTO_FICHAS', 24),
    webAbiertoPorDominio: intFromEnv('BUSQUEDA_WEB_ABIERTO_POR_DOMINIO', 4),
    // Búsquedas en segundo plano (siguen aunque se cierre la página): a la vez, tope de
    // duración de cada una, y cuánto se conservan sus resultados tras terminar
    fondoMaxActivas: intFromEnv('BUSQUEDA_FONDO_MAX_ACTIVAS', 2),
    // Las que pasan de ese tope esperan en cola (y arrancan solas); esto acota cuántas esperan
    fondoMaxEnCola: intFromEnv('BUSQUEDA_FONDO_MAX_EN_COLA', 50),
    // Enlaces que se pueden pegar a la vez en la caja de Buscar
    maxEnlacesPegados: intFromEnv('BUSQUEDA_MAX_ENLACES_PEGADOS', 10),
    fondoMaxMs: intFromEnv('BUSQUEDA_FONDO_MAX_MS', 20 * 60 * 1000),
    fondoConservarMs: intFromEnv('BUSQUEDA_FONDO_CONSERVAR_MS', 60 * 60 * 1000),
    // Búsquedas en curso y en cola guardadas en disco (data/busquedas.json) para retomarlas tras
    // un reinicio. Cada cuánto se guarda como mucho mientras hay cambios.
    persistirMs: intFromEnv('BUSQUEDA_PERSISTIR_MS', 3000),
    // Repetidos en vivo (CS-08): como mucho una agrupación cada tanto mientras llegan resultados
    agruparCadaMs: intFromEnv('BUSQUEDA_AGRUPAR_CADA_MS', 2000),
  },

  /**
   * Caché de fichas de Buscar (services/cacheFichas.js): lo que la fase 2 sacó de cada ficha se
   * reutiliza entre búsquedas parecidas sin volver a abrirla. EN MEMORIA. 0 entradas = apagada.
   */
  cacheFichas: {
    ttlMs: intFromEnv('CACHE_FICHAS_TTL_MS', 6 * 60 * 60 * 1000),
    maxEntradas: intFromEnv('CACHE_FICHAS_MAX', 3000),
  },

  /**
   * Duración que falta (services/duraciones.js): se pide la ficha por HTTP, sin navegador, a los
   * resultados que llegaron sin duración. Pocas a la vez y con tope por búsqueda: es un extra.
   */
  duraciones: {
    aLaVez: intFromEnv('DURACIONES_A_LA_VEZ', 2),
    maxPorBusqueda: intFromEnv('DURACIONES_MAX_POR_BUSQUEDA', 60),
    timeoutMs: intFromEnv('DURACIONES_TIMEOUT_MS', 8000),
    // Lo que espera el final de la búsqueda a las que van en vuelo
    esperaFinalMs: intFromEnv('DURACIONES_ESPERA_FINAL_MS', 30000),
  },

  /**
   * Seguimiento de lo mandado a JDownloader (services/paquetesJd.js): estado de cada paquete,
   * fichero directo cuando JDownloader no puede con la ficha y aviso a clipkeeper al terminar.
   */
  // Vista previa de un resultado (services/vistaPrevia.js): fotogramas sacados del fichero con ffmpeg.
  vistaPrevia: {
    ffmpeg: process.env.FFMPEG_PATH || 'ffmpeg',
    ffprobe: process.env.FFPROBE_PATH || 'ffprobe',
    fotogramas: intFromEnv('VISTA_PREVIA_FOTOGRAMAS', 6),
    columnas: intFromEnv('VISTA_PREVIA_COLUMNAS', 3),
    ancho: intFromEnv('VISTA_PREVIA_ANCHO', 320),
    alto: intFromEnv('VISTA_PREVIA_ALTO', 180),
    concurrencia: intFromEnv('VISTA_PREVIA_CONCURRENCIA', 2),
    vigenciaMs: intFromEnv('VISTA_PREVIA_VIGENCIA_MS', 60 * 60 * 1000),
    maxCache: intFromEnv('VISTA_PREVIA_MAX_CACHE', 60),
    userAgent:
      process.env.VISTA_PREVIA_UA ||
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36',
  },

  jd: {
    // Cada cuánto se mira el estado de los paquetes mientras queda alguno sin terminar
    vigilarCadaMs: intFromEnv('JD_VIGILAR_CADA_MS', 20000),
    // Hasta cuándo se vigila un paquete (desde que se mandó); pasado eso se deja como esté
    vigilarMaxMs: intFromEnv('JD_VIGILAR_MAX_MS', 6 * 60 * 60 * 1000),
    // Un envío que ya no está ni en el capturador ni en descargas se da por terminado pasado esto
    // (JDownloader puede borrar de la lista lo terminado). Margen para que acabe de analizarlo.
    desaparecidoTerminadoMs: intFromEnv('JD_DESAPARECIDO_TERMINADO_MS', 3 * 60 * 1000),
    // Paquetes que se recuerdan (los más viejos se olvidan)
    maxPaquetes: intFromEnv('JD_MAX_PAQUETES', 300),
    // Un fichero de la caché de fichas vale para mandarlo directo si es así de reciente
    directoFrescoMs: intFromEnv('JD_DIRECTO_FRESCO_MS', 10 * 60 * 1000),
    // Intentos de avisar a clipkeeper de un paquete terminado (si no responde)
    avisosClipkeeper: intFromEnv('JD_AVISOS_CLIPKEEPER', 10),
    // CS-10: revisiones SEGUIDAS con el enlace caído antes de mandar el fichero directo. Un caído
    // claro (404, OFFLINE) espera menos que uno que puede ser pasajero («reintentando»,
    // «temporalmente no disponible»…), que muchas veces se arregla solo.
    revisionesCaidoClaro: intFromEnv('JD_REVISIONES_CAIDO_CLARO', 2),
    revisionesCaidoDudoso: intFromEnv('JD_REVISIONES_CAIDO_DUDOSO', 4),
    // «Personas en la ficha» (Ajustes → Sitios): fichas leídas a la vez al enviar y plazo de cada una
    personasFichaConcurrencia: intFromEnv('JD_PERSONAS_FICHA_CONCURRENCIA', 3),
    personasFichaPlazoMs: intFromEnv('JD_PERSONAS_FICHA_PLAZO_MS', 20000),
    // Antes de mandar un fichero directo (rescate, caídos) se comprueba que responde como vídeo:
    // tiempo de cada comprobación y cuántos candidatos de una ficha se prueban como mucho.
    verificarMs: intFromEnv('JD_VERIFICAR_MS', 10000),
    verificarMax: intFromEnv('JD_VERIFICAR_MAX', 3),
    // Rescate de lo que JDownloader no abrió: fichas como mucho por paquete, y cuánto se recuerda
    // que el rescate de un sitio no funcionó (mientras, sus fichas no se rescatan solas).
    rescateMax: intFromEnv('JD_RESCATE_MAX', 20),
    rescateOlvidoMs: intFromEnv('JD_RESCATE_OLVIDO_MS', 7 * 24 * 60 * 60 * 1000),
  },

  /**
   * Fase 7: fotos por persona (FO-1…FO-5), personas de clipkeeper (C1) y lo que se pide desde
   * clipkeeper para completar por persona (seguir, mejorar calidad, recuento).
   */
  fotos: {
    // Carpeta de fotos dentro de la de la persona si clipkeeper no dice otra (C1 `carpeta_fotos`)
    carpetaFotos: (process.env.FOTOS_CARPETA || 'Fotos').trim() || 'Fotos',
    // La lista de personas de clipkeeper se recuerda este rato (se mira en cada envío)
    personasCacheMs: intFromEnv('FOTOS_PERSONAS_CACHE_MS', 60000),
    // Álbumes que se sacan como mucho de cada sitio en una búsqueda, y tiempo máximo por sitio
    albumesPorSitio: intFromEnv('FOTOS_ALBUMES_POR_SITIO', 24),
    porSitioMs: intFromEnv('FOTOS_POR_SITIO_MS', 60000),
    // Páginas de un álbum que se recorren como mucho, y fotos por álbum
    paginasAlbum: intFromEnv('FOTOS_PAGINAS_ALBUM', 10),
    maxFotosAlbum: intFromEnv('FOTOS_MAX_POR_ALBUM', 500),
    // Lado mínimo (px, si la página lo dice) para no tomar una miniatura por una foto
    ladoMinimo: intFromEnv('FOTOS_LADO_MINIMO', 300),
    // Fuente «Web» (FO-4, SearXNG de imágenes): resultados como mucho
    webMax: intFromEnv('FOTOS_WEB_MAX', 60),
    // Álbumes que se mandan como mucho de una vez
    maxMandar: intFromEnv('FOTOS_MAX_MANDAR', 30),
    // Palabra que se añade a la búsqueda de fotos en la web (FO-4). Ajuste: de fábrica, ninguna.
    palabraWeb: (process.env.FOTOS_PALABRA_WEB || '').trim(),
  },

  /** Lo que se manda solo (seguir, mejorar): qué ruta delata la página de un álbum. */
  recoger: {
    patronAlbum:
      process.env.RECOGER_PATRON_ALBUM || '/(a|album|albums|gallery|galleries|set|sets)/[^/]+/?$',
  },

  /** NU-6 «Mejorar calidad» (C5): una búsqueda por persona (o título), con tope de tiempo. */
  mejorar: {
    busquedaMs: intFromEnv('MEJORAR_BUSQUEDA_MS', 3 * 60 * 1000),
    paginas: intFromEnv('MEJORAR_PAGINAS', 2),
    candidatos: intFromEnv('MEJORAR_CANDIDATOS', 3),
    // Trabajos que se recuerdan (en memoria; los más viejos se olvidan)
    maxTrabajos: intFromEnv('MEJORAR_MAX_TRABAJOS', 20),
  },

  /** Orden «mejores primero» (services/gustos.js). */
  orden: {
    gustosCacheMs: intFromEnv('ORDEN_GUSTOS_CACHE_MS', 10 * 60 * 1000),
    // Con menos envíos que estos, un sitio ni suma ni resta
    minEnviados: intFromEnv('ORDEN_MIN_ENVIADOS', 5),
  },

  /** «Más como este» y «por otro sitio» (services/mas.js). */
  mas: {
    guardadas: intFromEnv('MAS_GUARDADAS', 30),
    resultados: intFromEnv('MAS_RESULTADOS', 20),
    // Cuántos baja solo cuando se pide bajar, y desde qué duración (menos suele ser un avance)
    bajar: intFromEnv('MAS_BAJAR', 3),
    minimoBajarSeg: intFromEnv('MAS_MINIMO_BAJAR_SEG', 180),
    maxOtroSitio: intFromEnv('MAS_MAX_OTRO_SITIO', 200),
  },

  /** NU-8 «Huecos» (C7): cuántos resultados dice cada sitio que tiene. Mejor esfuerzo. */
  recuento: {
    cacheMs: intFromEnv('RECUENTO_CACHE_MS', 24 * 60 * 60 * 1000),
    timeoutMs: intFromEnv('RECUENTO_TIMEOUT_MS', 15000),
  },

  // Alta de un sitio con solo su dirección (services/autoSitio.js)
  autoSitio: {
    // Enlaces internos mínimos para dar una página por «listado de resultados»
    minEnlaces: intFromEnv('AUTO_SITIO_MIN_ENLACES', 8),
    // Fichas que abre la búsqueda de prueba
    fichasDePrueba: intFromEnv('AUTO_SITIO_FICHAS_DE_PRUEBA', 4),
    // Tiempo máximo por sitio; pasado, se da por fallido
    maxMs: intFromEnv('AUTO_SITIO_MAX_MS', 180000),
  },

  throttle: {
    // Espacio mínimo entre dos peticiones al MISMO dominio
    minIntervalMs: intFromEnv('THROTTLE_MIN_INTERVAL_MS', 250),
    // Peticiones simultáneas máximas contra un mismo dominio
    maxConcurrentPerHost: intFromEnv('THROTTLE_MAX_CONCURRENT_PER_HOST', 4),
    /**
     * Freno reactivo por host (circuit breaker).
     *
     * El intervalo mínimo es fijo y no sabe nada de cómo está respondiendo el
     * sitio: si empieza a devolver 429 se le sigue pidiendo al mismo ritmo.
     * Estas cuatro constantes son lo que convierte esa señal en menos ritmo
     * contra ESE host, sin tocar a los demás.
     */
    // 429 consecutivos que se toleran antes de penalizar al host
    circuitBreakerThreshold: intFromEnv('THROTTLE_CIRCUIT_BREAKER_THRESHOLD', 5),
    // Cuánto se multiplica el intervalo mínimo mientras dura la penalización
    circuitBreakerFactor: intFromEnv('THROTTLE_CIRCUIT_BREAKER_FACTOR', 8),
    // Tope del intervalo penalizado: separar más no ayuda y alarga el crawl
    circuitBreakerMaxMs: intFromEnv('THROTTLE_CIRCUIT_BREAKER_MAX_MS', 5000),
    // Cuánto dura la penalización. Dos minutos es la recuperación real medida
    // sobre un sitio que bloquea por volumen, no un número redondo.
    circuitBreakerCooldownMs: intFromEnv('THROTTLE_CIRCUIT_BREAKER_COOLDOWN_MS', 120000),
  },

  // Proxy de salida opcional (p. ej. el Privoxy de un contenedor con VPN: http://192.168.1.10:8118).
  // Sirve cuando el operador bloquea un sitio. Lo usan el cliente HTTP y el navegador.
  // En los tests (node --test pone NODE_TEST_CONTEXT) nunca: el .env local no debe colarse ahí.
  outboundProxy: process.env.NODE_TEST_CONTEXT ? '' : (process.env.OUTBOUND_PROXY || '').trim(),
  // Dominios que NO salen por el proxy (bloquean la VPN): «ejemplo.com,otro.net»
  outboundProxyBypass: (process.env.OUTBOUND_PROXY_BYPASS || '')
    .split(',')
    .map(d =>
      d
        .trim()
        .toLowerCase()
        .replace(/^\*?\./, '')
    )
    .filter(Boolean),
  // Salud por sitio (CS-17): búsquedas seguidas sin nada (o con error) antes de avisar.
  // G2: espacio libre del disco de datos (umbrales en Ajustes → Sistema; ver services/disco.js).
  disco: {
    cadaMs: intFromEnv('DISCO_CADA_MS', 60 * 1000),
    statfs: null, // las pruebas ponen aquí un statfs falso
  },
  salud: {
    cerosAviso: intFromEnv('SALUD_CEROS_AVISO', 2),
    // S7/S8: un sitio que nunca dio nada en N búsquedas, o cuyas descargas fallan más de la
    // proporción dada (con un mínimo de envíos), se señala en Ajustes y Actividad y se propone
    // apagarlo. Nunca se apaga solo.
    nuncaBusquedas: intFromEnv('SALUD_NUNCA_BUSQUEDAS', 10),
    fallosJdMinEnviados: intFromEnv('SALUD_FALLOS_JD_MIN', 10),
    fallosJdProporcion: Number(process.env.SALUD_FALLOS_JD_PROPORCION) || 0.5,
  },
  // Avisos (CS-N5): programada con resultados o errores, paquete terminado o fallido, sitio roto
  // y búsqueda larga terminada. Se guardan los últimos `max` en data/avisos.json.
  avisos: {
    max: intFromEnv('AVISOS_MAX', 100),
    // Una búsqueda a mano que dura más que esto avisa al terminar (se suele dejar de mirar).
    busquedaLargaMs: intFromEnv('AVISOS_BUSQUEDA_LARGA_MS', 60000),
  },
  // ¿Responde el proxy de salida? (services/proxySalida.js). Se le pide un túnel hacia
  // `destinoPrueba` (host:puerto); si no lo abre en `timeoutMs`, las búsquedas no esperan a cada
  // sitio: fallan al momento con «el proxy de salida no responde».
  proxySalida: {
    destinoPrueba: (process.env.OUTBOUND_PROXY_PRUEBA || 'example.com:443').trim(),
    // «Probar» en Ajustes enseña la dirección de salida: se pide a este servicio (solo al pulsar;
    // responde «ip=…» o {"ip": "…"}). Vacío = no se pregunta.
    urlIp: (process.env.OUTBOUND_PROXY_URL_IP ?? 'https://1.1.1.1/cdn-cgi/trace').trim(),
    timeoutMs: intFromEnv('OUTBOUND_PROXY_PRUEBA_TIMEOUT_MS', 5000),
    // Una prueba más reciente que esto vale antes de una búsqueda
    vigenciaMs: intFromEnv('OUTBOUND_PROXY_PRUEBA_VIGENCIA_MS', 30000),
    // Comprobación periódica mientras la app está en marcha
    cadaMs: intFromEnv('OUTBOUND_PROXY_PRUEBA_CADA_MS', 60000),
  },

  browser: {
    enabled: boolFromEnv('BROWSER_ENABLED', true),
    // Ruta a un Chromium del sistema. En Docker se usa el de apt y se evita
    // que Puppeteer descargue el suyo (~300 MB y suele desincronizarse con
    // las librerías de la imagen). Vacío = el Chromium que trae Puppeteer.
    executablePath: process.env.PUPPETEER_EXECUTABLE_PATH || undefined,
    // Directorio de perfil de Chromium. Debe ser escribible aunque el resto
    // del sistema de ficheros esté en solo lectura.
    userDataDir: process.env.BROWSER_USER_DATA_DIR || path.join(os.tmpdir(), 'chromium-data'),
    // Tamaño del pool: se reutilizan páginas en vez de lanzar un Chromium
    // por cada URL, que era el mayor coste de la versión anterior.
    poolSize: intFromEnv('BROWSER_POOL_SIZE', 4),
    navigationTimeoutMs: intFromEnv('BROWSER_NAVIGATION_TIMEOUT_MS', 30000),
    // Tope para CUALQUIER orden del protocolo DevTools. Sin esto, un
    // page.evaluate que no vuelve (páginas con scripts que bloquean el hilo)
    // deja la pestaña colgada indefinidamente y agota el pool.
    protocolTimeoutMs: intFromEnv('BROWSER_PROTOCOL_TIMEOUT_MS', 45000),
    // Tope propio del scroll: es la operación que más se cuelga.
    scrollTimeoutMs: intFromEnv('BROWSER_SCROLL_TIMEOUT_MS', 10000),
    // 'networkidle2' espera a que la red se calme, y en páginas con anuncios
    // y trackers eso no pasa nunca: agotaban el timeout entero una por una.
    // Con 'domcontentloaded' + el scroll y la espera posteriores ya tenemos
    // el DOM que necesitamos, y cada página tarda segundos en vez de 30.
    waitUntil: process.env.BROWSER_WAIT_UNTIL || 'domcontentloaded',
    // Espera tras el scroll para que cargue el contenido diferido
    settleMs: intFromEnv('BROWSER_SETTLE_MS', 2500),
    // Fichas de vídeo (fase 2): sin scroll, solo esta espera a que el reproductor ponga su fuente
    fichaSettleMs: intFromEnv('BROWSER_FICHA_SETTLE_MS', 700),
    scrollStepPx: intFromEnv('BROWSER_SCROLL_STEP_PX', 500),
    maxScrollPx: intFromEnv('BROWSER_MAX_SCROLL_PX', 10000),
    // Se cierra el navegador tras este tiempo sin uso
    idleShutdownMs: intFromEnv('BROWSER_IDLE_SHUTDOWN_MS', 60000),
  },

  /**
   * Scroll infinito (modo de paginación "scroll").
   *
   * Todos estos son TOPES DUROS, no sugerencias. Una sola exploración de este
   * tipo ocupa una pestaña del pool durante toda la fase 1, y el pool tiene
   * dos: un sitio con scroll sin fin bloquearía la aplicación entera para
   * todo el mundo. Cada tope corta por un motivo distinto y hacen falta los
   * tres, porque un sitio puede ser lento sin cargar nada, rápido cargando
   * sin parar, o quedarse a medias.
   */
  scroll: {
    // Cargas máximas por exploración
    maxRounds: intFromEnv('SCROLL_MAX_ROUNDS', 50),
    // Tiempo máximo de la fase de scroll, pase lo que pase
    maxDurationMs: intFromEnv('SCROLL_MAX_DURATION_MS', 120000),
    // Enlaces acumulados a partir de los cuales se para
    maxElements: intFromEnv('SCROLL_MAX_ELEMENTS', 3000),
    // Espera tras cada scroll para que cargue el lote siguiente
    settleMs: intFromEnv('SCROLL_SETTLE_MS', 1200),
    // Rondas seguidas sin enlaces nuevos que se consideran "ya no hay más".
    // Con 1 sola se cortaría en el primer lote que tarde un poco de más.
    stableRounds: intFromEnv('SCROLL_STABLE_ROUNDS', 3),
  },

  security: {
    // Contraseña OPCIONAL para toda la interfaz (HTTP Basic). Vacía = sin contraseña, como hasta
    // ahora. El protocolo Clipgeist (/api/crew/v1) y /api/health no la piden: el primero se
    // protege con su propia clave de API y el segundo lo usa el healthcheck del contenedor.
    adminUser: process.env.ADMIN_USER || 'admin',
    adminPassword: process.env.ADMIN_PASSWORD || '',
    // Lo que tarda en contestar un login fallido (como en las otras apps): frena los intentos a ciegas
    loginRetrasoFalloMs: intFromEnv('LOGIN_RETRASO_FALLO_MS', 600),
    // Protección SSRF. Desactivar SOLO en tests contra fixtures locales.
    blockPrivateAddresses: boolFromEnv('SECURITY_BLOCK_PRIVATE_ADDRESSES', true),
    allowedProtocols: listFromEnv('SECURITY_ALLOWED_PROTOCOLS', ['http:', 'https:']),
    // Allowlist opcional de hosts. Vacía = cualquier host público.
    allowedHosts: listFromEnv('SECURITY_ALLOWED_HOSTS', []),
    maxUrlLength: intFromEnv('SECURITY_MAX_URL_LENGTH', 2048),
    /**
     * En quién se confía para leer `X-Forwarded-For`.
     *
     * Estaba en `true`, que significa "confía en CUALQUIERA". Como `req.ip`
     * sale de esa cabecera y el rate limiting va por `req.ip`, cualquier
     * cliente podía mandar una X-Forwarded-For distinta en cada petición y
     * saltarse el límite por completo. Medido: 0 bloqueos en 40 peticiones rotando la
     * cabecera, frente a 10 de 40 con la misma IP.
     *
     * Por defecto `false`: no se cree la cabecera a nadie.
     *
     * Se probó 'loopback' y NO sirve aquí: significa "confía si quien conecta
     * es loopback", y en este despliegue los clientes conectan justamente
     * desde localhost (Docker publica el 3001 en la propia máquina), así que
     * seguían pudiendo falsificarla. El test de regresión lo cazó.
     *
     * Detrás de un proxy inverso real, poner aquí SU dirección; nunca 'true'.
     * Acepta lo mismo que Express: 'loopback', 'uniquelocal', una lista de
     * IPs/CIDR, un número de saltos, o false.
     */
    trustProxy: trustProxyFromEnv('TRUST_PROXY', false),
    rateLimit: {
      windowMs: intFromEnv('RATE_LIMIT_WINDOW_MS', 60 * 1000),
      // Lo barato (ajustes, perfiles, estado): abrir Ajustes ya son ~10 peticiones.
      maxRequests: intFromEnv('RATE_LIMIT_MAX_REQUESTS', 300),
      // Lo caro (crawls, análisis de vídeo, búsquedas en todos los sitios), por separado.
      maxPesadas: intFromEnv('RATE_LIMIT_MAX_HEAVY', 30),
    },
  },

  crew: {
    // Conexión con las otras apps de Clipgeist (clonbuster, clipkeeper): clave de
    // API propia, nombre, URL y conexiones. Fuera del control de versiones.
    path: RUTAS.crew,
    // Tiempo máximo para hablar con otra app de la familia.
    timeoutMs: intFromEnv('CREW_TIMEOUT_MS', 6000),
  },

  profiles: {
    // Configuraciones guardadas, FUERA del control de versiones: cada
    // instalación tiene las suyas y no acaban en el repositorio.
    path: RUTAS.profiles,
    // Tope de perfiles: el body ya está limitado a 64kb, esto acota además
    // lo que se acepta persistir.
    maxProfiles: intFromEnv('MAX_PROFILES', 100),
  },

  /**
   * Miniaturas. Las sirve el BACKEND, nunca el navegador del usuario: ver
   * services/thumbnails.js para el porqué (privacidad y CSP).
   */
  /** Reproducir en el buscador: el vídeo pasa por el servidor (/api/media), sin caché. */
  media: {
    // Hasta que el sitio EMPIEZA a responder; el streaming en sí no tiene tope
    timeoutMs: intFromEnv('MEDIA_TIMEOUT_MS', 20000),
    // CS-S8: tope por petición (con Range el reproductor pide trozos): bytes y tiempo
    maxBytes: intFromEnv('MEDIA_MAX_BYTES', 4 * 1024 * 1024 * 1024),
    maxMs: intFromEnv('MEDIA_MAX_MS', 2 * 60 * 60 * 1000),
    // Cada salto en el vídeo es una petición: va con su propio límite
    rateLimit: {
      windowMs: intFromEnv('MEDIA_RATE_WINDOW_MS', 60 * 1000),
      maxRequests: intFromEnv('MEDIA_RATE_MAX', 300),
    },
  },

  thumbnails: {
    // Desactivadas por defecto: son peticiones extra a los sitios explorados
    enabled: boolFromEnv('THUMBNAILS_ENABLED', true),
    timeoutMs: intFromEnv('THUMBNAILS_TIMEOUT_MS', 6000),
    // Tope por imagen: una miniatura legítima no llega ni de lejos
    maxBytes: intFromEnv('THUMBNAILS_MAX_BYTES', 2 * 1024 * 1024),
    // Caché EN MEMORIA: muere con el proceso y no deja rastro en disco
    // (CS-16: en escritorio 64 MB y se vacía tras 10 minutos sin pedir ninguna; en servidor, 256 MB)
    cacheMaxEntries: intFromEnv('THUMBNAILS_CACHE_MAX_ENTRIES', ES_ESCRITORIO ? 1000 : 3000),
    cacheMaxBytes: intFromEnv(
      'THUMBNAILS_CACHE_MAX_BYTES',
      (ES_ESCRITORIO ? 64 : 256) * 1024 * 1024
    ),
    // Vaciar la caché tras este rato sin usarla; 0 = nunca
    cacheVaciarTrasMs: intFromEnv('THUMBNAILS_CACHE_VACIAR_TRAS_MS', ES_ESCRITORIO ? 600000 : 0),
    // Cuánto se recuerda que una miniatura falló (no se vuelve a pedir al sitio); 0 = nada
    negativeTtlMs: intFromEnv('THUMBNAILS_NEGATIVE_TTL_MS', 5 * 60 * 1000),
    // Cuánto puede cachear el navegador lo que ya servimos nosotros
    browserCacheSeconds: intFromEnv('THUMBNAILS_BROWSER_CACHE_SECONDS', 3600),
    /**
     * Límite PROPIO, mucho más alto que el general.
     *
     * El de /api son 30 peticiones por minuto, pensado para operaciones
     * caras: un crawl, un análisis de vídeo. Una miniatura no es eso —es una
     * imagen pequeña y cacheada— y una sola lista de resultados necesita
     * decenas. Compartiendo el límite general, las primeras 30 cargaban y el
     * resto salía con el icono de imagen rota. Reproducido: de 50 peticiones
     * seguidas, 30 con 200 y 20 con 429.
     */
    rateLimit: {
      windowMs: intFromEnv('THUMBNAILS_RATE_WINDOW_MS', 60 * 1000),
      maxRequests: intFromEnv('THUMBNAILS_RATE_MAX', 600),
    },
  },

  /**
   * Exploraciones frenadas a medias, para poder continuarlas.
   *
   * EN MEMORIA: si el proceso se reinicia, lo pendiente se pierde. Es el
   * precio de no persistir y está elegido; ver services/jobs.js.
   */
  jobs: {
    // Cuánto se guarda un trabajo frenado antes de tirarlo
    ttlMs: intFromEnv('JOBS_TTL_MS', 30 * 60 * 1000),
    // Tope de trabajos vivos: al llenarse se tira el más viejo
    maxJobs: intFromEnv('JOBS_MAX', 20),
  },

  video: {
    /**
     * Peticiones de peso simultáneas.
     *
     * Sustituye a la pausa fija que había entre HEADs: la cortesía por
     * dominio ya la garantiza HostThrottle (intervalo mínimo y máximo
     * simultáneas por hostname), así que esperar además entre vídeos de CDN
     * distintos solo hacía la petición más lenta sin proteger a nadie.
     */
    metadataConcurrency: intFromEnv('VIDEO_METADATA_CONCURRENCY', 4),
    maxMetadataLookups: intFromEnv('VIDEO_MAX_METADATA_LOOKUPS', 100),
    maxResults: intFromEnv('VIDEO_MAX_RESULTS', 500),
  },

  sse: {
    /**
     * Comentario periódico de los streams de progreso.
     *
     * No es cosmético: un proxy sin datos que reenviar cierra la conexión, y
     * un análisis con navegador puede pasar minutos sin emitir nada.
     */
    heartbeatMs: intFromEnv('SSE_HEARTBEAT_MS', 15000),
  },

  logging: {
    level: process.env.LOG_LEVEL || 'info',
    // Registro en fichero con rotación (SU-11): <datos>/registro/clipscout.log, y al pasar de
    // `maxBytes` se rota a .1 y .2 (tres ficheros como mucho). `LOG_FILE=0` lo apaga.
    fichero: process.env.LOG_FILE !== '0',
    maxBytes: intFromEnv('LOG_FILE_MAX_BYTES', 5 * 1024 * 1024),
    ficheros: intFromEnv('LOG_FILE_COUNT', 3),
    // G1: freno. Un mismo mensaje (con números, direcciones y nombres «…» igualados) se escribe
    // como mucho `frenoLibres` veces por ventana; el resto se cuenta y sale en una línea
    // («(repetido 523 veces más en 60 s)»). Así una ráfaga no llena el registro ni lo rota.
    frenoLibres: intFromEnv('LOG_FRENO_LIBRES', 5),
    frenoVentanaMs: intFromEnv('LOG_FRENO_VENTANA_MS', 60 * 1000),
  },

  // Diagnóstico (SU-11): tiempos máximos de cada comprobación y cuánto vale la del navegador.
  diagnostico: {
    timeoutMs: intFromEnv('DIAGNOSTICO_TIMEOUT_MS', 8000),
    navegadorVigenciaMs: intFromEnv('DIAGNOSTICO_NAVEGADOR_VIGENCIA_MS', 5 * 60 * 1000),
  },

  // Errores guardados (paso 4): cada cuánto se escribe lo apuntado en <datos>/errores.jsonl, y
  // cuántos errores de la interfaz se aceptan por minuto (los demás se tiran sin decir nada).
  errores: {
    escrituraMs: intFromEnv('ERRORES_ESCRITURA_MS', 1000),
    interfazPorMinuto: intFromEnv('ERRORES_INTERFAZ_POR_MINUTO', 30),
  },

  // Servicios de fuera (paso 3): tiempo máximo de «Probar», y primera comprobación tras arrancar
  // (0 = no comprobar al arrancar; así las pruebas no llaman a nada).
  servicios: {
    probarMs: intFromEnv('SERVICIOS_PROBAR_MS', 10000),
    arranqueMs: intFromEnv('SERVICIOS_ARRANQUE_MS', process.env.NODE_TEST_CONTEXT ? 0 : 15000),
    // El estado se escribe como mucho así de seguido (se usa en cada llamada al gestor, al buscador…)
    guardarMs: intFromEnv('SERVICIOS_GUARDAR_MS', 5000),
    // Sitios: cuántos se prueban a la vez en «Probar» y tiempo de cada uno
    sitiosConcurrencia: intFromEnv('SERVICIOS_SITIOS_CONCURRENCIA', 4),
    sitiosMs: intFromEnv('SERVICIOS_SITIOS_MS', 8000),
  },

  // Actualizaciones (SU-13): el fichero de versiones de la web. Una vez al día como mucho, sin
  // enviar nada. `CLIPGEIST_VERSIONES_URL` solo para pruebas.
  actualizaciones: {
    url: (process.env.CLIPGEIST_VERSIONES_URL || 'https://clipgeist.com/versiones.json').trim(),
    cadaMs: intFromEnv('CLIPGEIST_VERSIONES_CADA_MS', 24 * 60 * 60 * 1000),
    timeoutMs: intFromEnv('CLIPGEIST_VERSIONES_TIMEOUT_MS', 10000),
    // En Docker se enseña la orden para actualizar (la imagen se construye desde el repositorio).
    comandoDocker: (
      process.env.CLIPGEIST_COMANDO_ACTUALIZAR || 'git pull && docker compose up -d --build'
    ).trim(),
  },
};

module.exports = config;
module.exports.rutasDatos = rutasDatos;
module.exports.avisosMigracionDatos = avisosMigracionDatos;
