// Lo de fuera, simulado en 127.0.0.x: sitios de vídeo, un JDownloader con su cola y un clipkeeper
// con el protocolo crew. Nada sale a internet. Datos neutros («Ana Pérez», «Playa», «Viajes»).
import http from 'node:http';
import { png } from '../../tests/e2e/_comun.mjs';

const esperar = ms => new Promise(r => setTimeout(r, ms));

/** Escucha en `host` (127.0.0.x: cada sitio es un «dominio» distinto) y puerto libre. */
export const escuchar = (srv, host = '127.0.0.1') =>
  new Promise((resolver, rechazar) => {
    srv.once('error', rechazar);
    srv.listen(0, host, () => resolver(`http://${host}:${srv.address().port}`));
  });

/** Cierra sin esperar a las peticiones colgadas. */
export function cerrar(srv) {
  srv.closeAllConnections?.();
  srv.close();
}

const COLORES = [
  [220, 80, 80],
  [80, 160, 220],
  [90, 190, 120],
  [230, 170, 60],
  [150, 100, 210],
  [60, 180, 180],
];

/**
 * Un sitio de vídeos con buscador, listado paginado (`?page=`), fichas con vídeo, miniatura y
 * duración, y (si `albumes`) una sección de álbumes de fotos. Un tercio de los títulos lleva «Ana
 * Pérez» y el resto no (S3: no todo lo encontrado es de quien se busca). «lento» deja el listado colgado; `roto` contesta 500 a todo.
 */
export function crearSitio({
  letra = 'A',
  porPagina = 24,
  paginas = 2,
  albumes = false,
  roto = false,
  mayoriaConNombre = false,
  videoEsPagina = false,
} = {}) {
  const estado = { peticiones: 0, roto, media: 0 };
  // Un tercio lleva el nombre (S3: la mayoría NO es de quien se busca). Con `mayoriaConNombre`, al
  // revés: dos de cada tres lo llevan y el resto es de otra persona que comparte el apellido
  // (2.36: con una persona, el botón principal deja fuera a esa otra aunque sea minoría).
  const titulo = n =>
    mayoriaConNombre
      ? n % 3 === 0
        ? `Luis Pérez en la playa ${letra}${n}`
        : `Ana Pérez en el lago ${letra}${n}`
      : n % 3 === 1
        ? `Ana Pérez en la playa ${letra}${n}`
        : `Viaje de prueba ${letra}${n}`;
  // Duración distinta por sitio: así lo repetido es solo lo repetido de verdad (mismo enlace).
  const desfase = letra.charCodeAt(0) - 64;
  const srv = http.createServer(async (req, res) => {
    estado.peticiones += 1;
    const url = new URL(req.url, 'http://x');
    const html = (cuerpo, codigo = 200) => {
      res.writeHead(codigo, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html><html><body>${cuerpo}</body></html>`);
    };
    if (estado.roto) return html('<h1>Error interno</h1>', 500);
    if (url.pathname === '/') {
      return html('<a href="/ayuda">ayuda</a><form action="/resultados"><input name="q"></form>');
    }
    if (url.pathname === '/resultados') {
      const q = url.searchParams.get('q') || '';
      if (q === 'lento') await esperar(30000);
      const pagina = Number(url.searchParams.get('page') || '1');
      const numeros =
        q && pagina <= paginas
          ? Array.from({ length: porPagina }, (_, i) => i + 1 + (pagina - 1) * porPagina)
          : [];
      const siguientes = Array.from({ length: paginas - 1 }, (_, i) => i + 2);
      return html(`<h1>Resultados</h1>
        ${numeros.map(n => `<div class="item"><a href="/v/${n}/clip-${letra}-${n}"><img src="/img/${n}.png" alt="">${titulo(n)}</a></div>`).join('')}
        <a href="/ayuda">ayuda</a>
        <nav>${siguientes.map(p => `<a href="/resultados?q=${encodeURIComponent(q)}&page=${p}">${p}</a>`).join('')}</nav>`);
    }
    if (url.pathname.startsWith('/v/')) {
      const n = Number(url.pathname.split('/')[2]);
      const t = titulo(n);
      return html(
        `<title>${t}</title><h1>${t}</h1><video src="/media/clip-${letra}-${n}.mp4" poster="/img/${n}.png" data-duration="${120 + n * 13 + desfase * 41}"></video>`
      );
    }
    if (url.pathname === '/albumes' && albumes) {
      return html(`<div class="item"><a href="/album/playa" title="Playa"><img src="/img/1.png" alt="Playa"></a> 3 fotos</div>
        <div class="item"><a href="/album/viajes" title="Viajes"><img src="/img/2.png" alt="Viajes"></a> 2 fotos</div>`);
    }
    if (url.pathname.startsWith('/album/') && albumes) {
      const nombre = url.pathname.split('/')[2];
      const n = nombre === 'playa' ? 3 : 2;
      return html(
        Array.from(
          { length: n },
          (_, i) => `<a href="/fotos/${nombre}-${i + 1}.jpg"><img src="/img/${i + 3}.png"></a>`
        ).join('')
      );
    }
    if (url.pathname.startsWith('/img/') || url.pathname.startsWith('/fotos/')) {
      const n = Number.parseInt(url.pathname.replace(/\D+/g, ''), 10) || 0;
      res.writeHead(200, { 'Content-Type': 'image/png' });
      return res.end(png(COLORES[n % COLORES.length]));
    }
    if (url.pathname.startsWith('/media/')) {
      estado.media += 1;
      // `videoEsPagina`: el «vídeo» es una página (pide iniciar sesión): no se puede descargar.
      if (videoEsPagina) return html('<p>Inicia sesión para ver el vídeo</p>');
      res.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': '1024' });
      return res.end(req.method === 'HEAD' ? undefined : Buffer.alloc(1024));
    }
    res.writeHead(404);
    return res.end('no');
  });
  return { srv, estado };
}

/** Configuración de un sitio falso para profiles.json. */
export const perfilSitio = (nombre, base, { albumes = false } = {}) => ({
  name: nombre,
  config: {
    searchUrl: `${base}/resultados?q={q}`,
    pageParam: 'page',
    paginationMode: 'auto',
    linkPattern: '/v/',
    fileExtensions: '.mp4',
    useJavaScript: false,
    startPage: 1,
    endPage: 3,
    ...(albumes ? { albumSearchUrl: `${base}/albumes?q={q}` } : {}),
  },
});

/**
 * JDownloader falso (su «Deprecated API» local). Lleva el capturador y la lista de descargas de
 * verdad: `addLinks` crea un trabajo y su paquete en el capturador, `moveToDownloadlist` lo pasa a
 * descargas, y cada enlace baja `bajandoMs` y queda terminado a los `terminaMs`. Así Actividad →
 * Descargas puede verse pasar de «en cola» a «terminado» con sus cifras.
 */
export function crearJd({
  bajandoMs = 1000,
  terminaMs = 4000,
  noSabe = null,
  quitarTerminados = false,
} = {}) {
  // `quitarTerminados`: como JDownloader con «borrar lo terminado de la lista».
  // `noSabe`: los enlaces que JDownloader «no sabe abrir» (RegExp): no entran en ninguna lista y
  // se apuntan en `ventanas` (en el de verdad, cada uno abre «No se ha encontrado nada»).
  const estado = {
    anadidos: [],
    capturador: [],
    descargas: [],
    llamadas: [],
    ventanas: [],
    arrancado: false,
  };
  let siguiente = 1;
  const uuid = () => siguiente++;
  const paquete = (lista, nombre, saveTo) => {
    let p = lista.find(x => x.name === nombre && x.saveTo === saveTo);
    if (!p) {
      p = { uuid: uuid(), name: nombre, saveTo, enlaces: [] };
      lista.push(p);
    }
    return p;
  };
  const vistaEnlace = (l, ahora = Date.now()) => {
    const t = l.movido ? ahora - l.movido : -1;
    const finished = estado.arrancado && t >= terminaMs;
    const running = estado.arrancado && !finished && t >= bajandoMs;
    return {
      uuid: l.uuid,
      url: l.url,
      name: l.url.split('/').pop(),
      packageUUID: l.paquete,
      availability: 'ONLINE',
      enabled: true,
      finished,
      running,
      status: finished ? 'Finished' : running ? 'Downloading' : '',
      bytesTotal: 1024,
      bytesLoaded: finished ? 1024 : 0,
    };
  };
  const srv = http.createServer((req, res) => {
    const [ruta, query = ''] = req.url.split('?');
    let params = [];
    try {
      params = query ? query.split('&').map(p => JSON.parse(decodeURIComponent(p))) : [];
    } catch {
      params = [];
    }
    // `mudo`: JDownloader cerrado (corta la conexión sin contestar).
    if (estado.mudo) return req.socket.destroy();
    estado.llamadas.push(ruta);
    const responder = data => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data }));
    };
    const filtro = params[0] || {};
    if (quitarTerminados) {
      for (const p of estado.descargas) p.enlaces = p.enlaces.filter(l => !vistaEnlace(l).finished);
      estado.descargas = estado.descargas.filter(p => p.enlaces.length);
    }
    switch (ruta) {
      case '/jd/version':
        return responder(48637);
      case '/config/get':
        return responder('/descargas');
      case '/linkgrabberv2/addLinks': {
        const c = filtro;
        estado.anadidos.push(c);
        const job = uuid();
        const p = paquete(
          estado.capturador,
          c.packageName || 'Varios',
          c.destinationFolder || '/descargas'
        );
        for (const url of String(c.links || '')
          .split(/\s+/)
          .filter(Boolean)) {
          if (noSabe?.test(url)) {
            estado.ventanas.push(url);
            continue;
          }
          p.enlaces.push({ uuid: uuid(), url, job, paquete: p.uuid });
        }
        estado.capturador = estado.capturador.filter(x => x.enlaces.length);
        return responder({ id: job });
      }
      case '/linkgrabberv2/queryLinkCrawlerJobs':
        return responder(
          (filtro.jobIds || []).map(id => ({ jobId: id, crawling: false, checking: false }))
        );
      case '/linkgrabberv2/queryPackages':
        return responder(
          estado.capturador.map(p => ({
            uuid: p.uuid,
            name: p.name,
            saveTo: p.saveTo,
            childCount: p.enlaces.length,
          }))
        );
      case '/linkgrabberv2/queryLinks': {
        const todos = estado.capturador.flatMap(p => p.enlaces);
        const elegidos = filtro.jobUUIDs
          ? todos.filter(l => filtro.jobUUIDs.includes(l.job))
          : filtro.packageUUIDs
            ? todos.filter(l => filtro.packageUUIDs.includes(l.paquete))
            : todos;
        return responder(elegidos.map(l => vistaEnlace(l)));
      }
      case '/linkgrabberv2/moveToDownloadlist': {
        const ids = params[0] || [];
        for (const p of estado.capturador) {
          const mover = p.enlaces.filter(l => ids.includes(l.uuid));
          if (!mover.length) continue;
          const destino = paquete(estado.descargas, p.name, p.saveTo);
          for (const l of mover)
            destino.enlaces.push({ ...l, paquete: destino.uuid, movido: Date.now() });
          p.enlaces = p.enlaces.filter(l => !ids.includes(l.uuid));
        }
        estado.capturador = estado.capturador.filter(p => p.enlaces.length);
        return responder(true);
      }
      case '/downloadsV2/queryPackages':
        return responder(
          estado.descargas.map(p => {
            const vistas = p.enlaces.map(l => vistaEnlace(l));
            return {
              uuid: p.uuid,
              name: p.name,
              saveTo: p.saveTo,
              childCount: p.enlaces.length,
              finished: vistas.every(v => v.finished),
              running: vistas.some(v => v.running),
              status: '',
            };
          })
        );
      case '/downloadsV2/queryLinks': {
        const todos = estado.descargas.flatMap(p => p.enlaces);
        const elegidos = filtro.packageUUIDs
          ? todos.filter(l => filtro.packageUUIDs.includes(l.paquete))
          : todos;
        return responder(elegidos.map(l => vistaEnlace(l)));
      }
      case '/downloadcontroller/getCurrentState':
        return responder(estado.arrancado ? 'RUNNING' : 'IDLE');
      case '/downloadcontroller/start':
        estado.arrancado = true;
        return responder(true);
      case '/plugins/getPluginRegex':
        return responder(null);
      default:
        if (
          ruta.startsWith('/linkgrabberv2/') ||
          ruta.startsWith('/downloadsV2/') ||
          ruta.startsWith('/downloadcontroller/')
        ) {
          return responder(true);
        }
        if (ruta.endsWith('/query')) return responder([]);
        res.writeHead(404);
        return res.end('{}');
    }
  });
  return { srv, estado };
}

/**
 * clipkeeper falso con el protocolo crew (docs/CREW.md): status, alta y renovación de la conexión,
 * sesiones (ninguna válida), personas, lo esperado, «¿lo tengo?», destinos, reglas y escaneo.
 * `admin` es su clave de administración (la que se pega en Ajustes → Apps).
 */
export function crearClipkeeper({ admin = 'clave-admin-clipkeeper-de-prueba', personas } = {}) {
  const estado = {
    admin,
    entradas: new Set(),
    paraLlamar: null,
    llamadas: [],
    esperados: [],
    escaneos: [],
    reglas: [],
    personas: personas || [
      {
        id: 1,
        nombre: 'Ana Pérez',
        rol: 'actriz',
        alias: ['Ana P.'],
        biblioteca_id: 3,
        carpeta: 'Personas/Ana Pérez',
        carpeta_fotos: 'Fotos',
      },
      {
        id: 2,
        nombre: 'Berta Gómez',
        rol: 'actriz',
        alias: [],
        biblioteca_id: 3,
        carpeta: 'Personas/Berta Gómez',
        carpeta_fotos: 'Fotos',
      },
    ],
  };
  let n = 0;
  const srv = http.createServer((req, res) => {
    let cuerpo = '';
    req.on('data', c => (cuerpo += c));
    req.on('end', () => {
      let datos = {};
      try {
        datos = cuerpo ? JSON.parse(cuerpo) : {};
      } catch {
        datos = {};
      }
      const url = new URL(req.url, 'http://x');
      const ruta = url.pathname;
      const clave = req.headers['x-api-key'];
      estado.llamadas.push({ metodo: req.method, ruta, datos });
      const responder = (codigo, json) => {
        res.writeHead(codigo, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(json));
      };
      if (!(clave === estado.admin || estado.entradas.has(clave))) {
        return responder(401, { detail: 'clave' });
      }
      const clipkeeper = {
        crew: 'Clipgeist',
        protocolo: 1,
        app: 'clipkeeper',
        instancia: 'clipkeeper de prueba',
        version: '0.56.0',
      };
      if (ruta === '/api/crew/v1/status') return responder(200, clipkeeper);
      if (ruta === '/api/crew/v1/conexiones' && req.method === 'POST') {
        estado.paraLlamar = datos.clave || datos.api_key;
        n += 1;
        const nueva = `cgc_clipkeeper_${n}`.padEnd(47, 'x');
        estado.entradas.add(nueva);
        return responder(200, { id: n, creada: true, clave: nueva });
      }
      if (ruta === '/api/crew/v1/conexiones/renovar') {
        estado.paraLlamar = datos.clave;
        n += 1;
        const nueva = `cgc_clipkeeper_${n}`.padEnd(47, 'x');
        estado.entradas.add(nueva);
        return responder(200, { clave: nueva });
      }
      if (ruta === '/api/crew/v1/sesion/validar') return responder(401, { valida: false });
      if (ruta === '/api/crew/v1/sesion/cerrar') return responder(200, { ok: true });
      if (ruta === '/api/crew/v1/personas') return responder(200, { personas: estado.personas });
      if (ruta === '/api/crew/v1/esperados' && req.method === 'POST') {
        estado.esperados.push(datos);
        return responder(201, {
          ids: (datos.items || []).map((_, i) => estado.esperados.length * 1000 + i),
        });
      }
      if (ruta === '/api/crew/v1/esperados') return responder(200, { esperados: [] });
      if (ruta === '/api/crew/v1/tengo')
        return responder(200, { total: 0, truncado: false, personas: [], videos: [] });
      if (ruta === '/api/crew/v1/buscar') return responder(200, { resultados: [] });
      if (ruta === '/api/crew/v1/destinos') {
        return responder(200, {
          bibliotecas: [
            {
              id: 3,
              nombre: 'Vídeos',
              ruta: '/srv/videos',
              carpetas: estado.personas.map(p => ({
                carpeta: p.carpeta,
                personas: [p.nombre],
                etiquetas: [],
              })),
            },
          ],
        });
      }
      if (ruta === '/api/crew/v1/reglas') {
        estado.reglas.push(datos);
        return responder(200, { ok: true });
      }
      if (ruta === '/api/crew/v1/escanear') {
        estado.escaneos.push(datos);
        return responder(202, { ok: true });
      }
      if (ruta === '/api/crew/v1/discreto') return responder(200, { discreto: false });
      if (ruta === '/api/crew/v1/imagenes') return responder(200, { imagenes: [] });
      return responder(404, { detail: 'Not Found' });
    });
  });
  return { srv, estado };
}
