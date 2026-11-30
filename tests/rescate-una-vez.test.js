'use strict';

/**
 * Dos revisiones a la vez (la vigilancia y abrir Actividad → Descargas) rescataban DOS veces las
 * mismas fichas: el 30/11, 2 × 45 enlaces a JDownloader en 4 s y 78 ventanas de «No se ha
 * encontrado nada» en su pantalla. Las revisiones van de una en una.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { after, before, test } = require('node:test');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clipscout-rescate-'));
process.env.CREW_PATH = path.join(dir, 'crew.json');
process.env.DATA_DIR = dir;
process.env.SECURITY_BLOCK_PRIVATE_ADDRESSES = 'false'; // el sitio falso está en 127.0.0.1

const config = require('../src/config');
const jd = require('../src/services/jdownloader');
const paquetes = require('../src/services/paquetesJd');

const anadidos = [];
const jdFalso = http.createServer((req, res) => {
  const [ruta, query = ''] = req.url.split('?');
  const responder = data => res.end(JSON.stringify({ data }));
  if (ruta === '/jd/version') return responder(1);
  if (ruta === '/config/get') return responder('/output');
  if (ruta === '/linkgrabberv2/addLinks') {
    anadidos.push(decodeURIComponent(query));
    return responder({ id: anadidos.length });
  }
  return responder([]);
});

// Un sitio con fichas que llevan su vídeo: el rescate lee cada ficha y manda el fichero directo.
const lecturas = {};
const sitio = http.createServer((req, res) => {
  lecturas[req.url] = (lecturas[req.url] || 0) + 1;
  if (req.url.startsWith('/v/')) {
    res.setHeader('Content-Type', 'text/html');
    return res.end(`<html><body><video src="/media${req.url}.mp4"></video></body></html>`);
  }
  res.setHeader('Content-Type', 'video/mp4');
  res.setHeader('Content-Length', '1024');
  return res.end(req.method === 'HEAD' ? undefined : Buffer.alloc(1024));
});

before(async () => {
  jdFalso.listen(0, '127.0.0.1');
  sitio.listen(0, '127.0.0.1');
  await Promise.all([jdFalso, sitio].map(s => new Promise(r => s.once('listening', r))));
  await jd.guardar({ url: `http://127.0.0.1:${jdFalso.address().port}`, autostart: false });
  config.jd.desaparecidoTerminadoMs = 0;
});

after(() => {
  paquetes.parar();
  jdFalso.close();
  sitio.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('dos revisiones a la vez no rescatan dos veces las mismas fichas', async () => {
  // Fichas que JDownloader no supo abrir: el rescate manda su fichero directo.
  const base = `http://127.0.0.1:${sitio.address().port}`;
  const fichas = [1, 2, 3].map(n => `${base}/v/${n}`);
  await jd.enviar({ links: fichas, carpeta: 'Viajes/Playa', paquete: 'Playa' });
  const antes = anadidos.length;
  await paquetes.almacen.cambiar(d => {
    for (const p of d.paquetes) p.hostsVistos = ['otro.ejemplo.com'];
  });
  await new Promise(r => setTimeout(r, 5));
  await Promise.all([paquetes.revisar(), paquetes.revisar(), paquetes.revisar()]);
  const rescates = anadidos.length - antes;
  const p = (await paquetes.listar()).find(x => x.nombre === 'Playa');
  assert.ok(rescates > 0, `hubo rescate (${JSON.stringify(p.contadores)})`);
  for (const n of [1, 2, 3]) {
    assert.equal(lecturas[`/v/${n}`], 1, `la ficha ${n} se leyó una sola vez`);
  }
  assert.equal(rescates, 3, 'un envío por ficha, no dos');
});
