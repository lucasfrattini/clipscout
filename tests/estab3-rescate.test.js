'use strict';

/**
 * El «rescate» de lo que JDownloader no supo abrir mandaba enlaces que tampoco iba a poder abrir, y
 * cada uno le abría una ventana «No se ha encontrado nada» (el 30/11, 78). Desde 2.36.0:
 *
 * - el fichero directo solo se manda si responde como vídeo (tipo o primeros bytes);
 * - un sitio cuyo rescate no funcionó no se vuelve a rescatar solo durante unos días;
 * - un salto se manda tal cual solo si JDownloader tiene módulo para su sitio;
 * - si JDownloader rechaza en silencio lo rescatado, el paquete queda «incompleto» y el sitio,
 *   apuntado.
 *
 * Todo contra un JDownloader y unos sitios FALSOS en 127.0.0.x.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { after, before, beforeEach, test } = require('node:test');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clipscout-rescate3-'));
process.env.CREW_PATH = path.join(dir, 'crew.json');
process.env.DATA_DIR = dir;
process.env.SECURITY_BLOCK_PRIVATE_ADDRESSES = 'false';
process.env.BROWSER_ENABLED = 'false';
process.env.THROTTLE_MIN_INTERVAL_MS = '0';

const config = require('../src/config');
const jd = require('../src/services/jdownloader');
const paquetes = require('../src/services/paquetesJd');
const directo = require('../src/services/directo');

const anadidos = [];
let conPlugin = false;
const jdFalso = http.createServer((req, res) => {
  const [ruta, query = ''] = req.url.split('?');
  const responder = data => res.end(JSON.stringify({ data }));
  if (ruta === '/jd/version') return responder(1);
  if (ruta === '/config/get') return responder('/output');
  if (ruta === '/plugins/getPluginRegex') return responder(conPlugin ? ['.*'] : []);
  if (ruta === '/linkgrabberv2/addLinks') {
    anadidos.push(JSON.parse(decodeURIComponent(query)).links);
    return responder({ id: 900 + anadidos.length });
  }
  // Nunca enseña nada: el paquete «desaparece» (lo bajó y lo quitó, o no supo abrirlo).
  return responder([]);
});

/**
 * Un sitio con fichas /v/<n> que enlazan su vídeo /m/<n>.mp4. `video`: qué da ese «vídeo»:
 * 'mp4' (vídeo de verdad), 'html' (una página: lo que pasaba el 30/11) o 'octeto' (sin tipo y con
 * bytes de MP4).
 */
function crearSitio(video) {
  const lecturas = [];
  const srv = http.createServer((req, res) => {
    lecturas.push(req.url);
    if (req.url.startsWith('/v/')) {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      return res.end(`<html><body><video src="/m${req.url.slice(2)}.mp4"></video></body></html>`);
    }
    if (video === 'html') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      return res.end('<html><body>Inicia sesión para ver el vídeo</body></html>');
    }
    if (video === 'octeto') {
      res.writeHead(206, { 'Content-Type': 'application/octet-stream' });
      const b = Buffer.alloc(64);
      b.write('ftypisom', 4, 'latin1');
      return res.end(b);
    }
    res.writeHead(206, { 'Content-Type': 'video/mp4' });
    return res.end(Buffer.alloc(64));
  });
  return { srv, lecturas };
}

const pagina = crearSitio('html');
const video = crearSitio('mp4');
const octeto = crearSitio('octeto');
const escuchar = (srv, host) => new Promise(r => srv.listen(0, host, r));
const url = (s, host) => `http://${host}:${s.srv.address().port}`;

before(async () => {
  await escuchar(jdFalso, '127.0.0.1');
  await escuchar(pagina.srv, '127.0.0.2');
  await escuchar(video.srv, '127.0.0.3');
  await escuchar(octeto.srv, '127.0.0.4');
  await jd.guardar({ url: `http://127.0.0.1:${jdFalso.address().port}`, autostart: false });
  config.jd.desaparecidoTerminadoMs = 0;
});

beforeEach(async () => {
  anadidos.length = 0;
  conPlugin = false;
  await paquetes.almacen.cambiar(d => {
    d.paquetes = [];
    d.rescateFallido = {};
  });
});

after(() => {
  paquetes.parar();
  for (const s of [jdFalso, pagina.srv, video.srv, octeto.srv]) s.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

/** Manda las fichas y deja el paquete como «JDownloader nunca enseñó nada de su sitio». */
async function enviarSinVer(fichas, paquete, { tal = false } = {}) {
  await jd.enviar({ links: fichas, carpeta: `Viajes/${paquete}`, paquete });
  anadidos.length = 0; // el envío normal no cuenta: solo lo del rescate
  await paquetes.almacen.cambiar(d => {
    for (const p of d.paquetes) {
      if (p.nombre !== paquete) continue;
      p.hostsVistos = ['otro.ejemplo.test'];
      // `tal`: las fichas como se apuntaban antes de desenvolver los saltos al enviar.
      if (tal) p.fichas = fichas;
    }
  });
  await new Promise(r => setTimeout(r, 5));
}
const paqueteDe = async nombre => (await paquetes.listar()).find(p => p.nombre === nombre);

test('bytesDeVideo: MP4, WebM, MPEG-TS, HLS sí; una página no', () => {
  const mp4 = Buffer.alloc(16);
  mp4.write('ftypmp42', 4, 'latin1');
  assert.equal(directo.bytesDeVideo(mp4), true);
  assert.equal(directo.bytesDeVideo(Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0, 0])), true);
  assert.equal(directo.bytesDeVideo(Buffer.from('#EXTM3U\n#EXT-X-VERSION:3')), true);
  assert.equal(directo.bytesDeVideo(Buffer.from('<!doctype html><html>')), false);
});

test('el «vídeo» que es una página no se manda a JDownloader, y su sitio no se vuelve a rescatar', async () => {
  const base = url(pagina, '127.0.0.2');
  await enviarSinVer([`${base}/v/1`, `${base}/v/2`], 'Playa');
  await paquetes.revisar();
  assert.equal(anadidos.length, 0, 'nada del rescate llegó a JDownloader');
  const p = await paqueteDe('Playa');
  assert.equal(p.estado, 'incompleto', 'se dice que faltan, no «terminado»');
  assert.equal(p.faltan.length, 2);
  const { rescateFallido } = await paquetes.almacen.leer();
  assert.ok(rescateFallido['127.0.0.2'], 'el sitio queda apuntado');

  // Otro envío del mismo sitio: ni se leen sus fichas ni se le manda nada.
  const leidasAntes = pagina.lecturas.length;
  await enviarSinVer([`${base}/v/3`], 'Lago');
  await paquetes.revisar();
  assert.equal(pagina.lecturas.length, leidasAntes, 'no se intentó el rescate');
  assert.equal(anadidos.length, 0);
  assert.equal((await paqueteDe('Lago')).estado, 'incompleto');
});

test('«Reintentar» (a mano) sí intenta un sitio apuntado', async () => {
  const base = url(pagina, '127.0.0.2');
  await paquetes.almacen.cambiar(d => {
    d.rescateFallido = { '127.0.0.2': { cuando: new Date().toISOString(), veces: 1 } };
  });
  await enviarSinVer([`${base}/v/7`], 'Monte');
  const leidasAntes = pagina.lecturas.length;
  const p = await paqueteDe('Monte');
  await paquetes.revisar({ soloId: p.id, forzar: true });
  assert.ok(pagina.lecturas.length > leidasAntes, 'se leyó la ficha');
  assert.equal(anadidos.length, 0, 'pero la página sigue sin ir a JDownloader');
});

test('un vídeo de verdad sí se rescata (por tipo o por sus primeros bytes)', async () => {
  const a = url(video, '127.0.0.3');
  const b = url(octeto, '127.0.0.4');
  await enviarSinVer([`${a}/v/1`, `${b}/v/2`], 'Río');
  await paquetes.revisar();
  assert.deepEqual(anadidos.sort(), [`${a}/m/1.mp4`, `${b}/m/2.mp4`].sort());
  const p = await paqueteDe('Río');
  assert.equal(p.estado, 'enviado', 'esperando a JDownloader');
});

test('lo rescatado que JDownloader rechaza en silencio: incompleto y el sitio apuntado', async () => {
  const a = url(video, '127.0.0.3');
  await enviarSinVer([`${a}/v/4`], 'Costa');
  await paquetes.revisar(); // rescate: manda el fichero
  assert.equal(anadidos.length, 1);
  await new Promise(r => setTimeout(r, 5));
  await paquetes.revisar(); // JDownloader no enseñó nada del fichero
  const p = await paqueteDe('Costa');
  assert.equal(p.estado, 'incompleto');
  assert.deepEqual(p.faltan, [`${a}/v/4`]);
  const { rescateFallido } = await paquetes.almacen.leer();
  assert.ok(rescateFallido['127.0.0.3']);
});

test('un salto: tal cual solo si JDownloader tiene módulo para el sitio de dentro', async () => {
  const a = url(video, '127.0.0.3');
  const salto = `http://127.0.0.5:9/go?url=${encodeURIComponent(`${a}/v/8`)}`;
  conPlugin = true;
  await enviarSinVer([salto], 'Bosque', { tal: true });
  await paquetes.revisar();
  assert.deepEqual(anadidos, [`${a}/v/8`], 'con módulo: la ficha de dentro');

  conPlugin = false;
  anadidos.length = 0;
  await enviarSinVer([salto.replace('%2Fv%2F8', '%2Fv%2F9')], 'Prado', { tal: true });
  await paquetes.revisar();
  assert.deepEqual(anadidos, [`${a}/m/9.mp4`], 'sin módulo: su fichero, comprobado');
});

test('como mucho JD_RESCATE_MAX fichas por paquete', async () => {
  const a = url(video, '127.0.0.3');
  const antes = config.jd.rescateMax;
  config.jd.rescateMax = 2;
  try {
    await enviarSinVer(
      [1, 2, 3, 4].map(n => `${a}/v/2${n}`),
      'Duna'
    );
    await paquetes.revisar();
    assert.equal(anadidos.length, 2);
  } finally {
    config.jd.rescateMax = antes;
  }
});
