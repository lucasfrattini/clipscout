'use strict';

/**
 * S9 del recorrido: clipkeeper contestó 404 a «escanear esta carpeta» y clipscout lo repitió 20
 * veces en un minuto (dos envíos a la misma carpeta × 10 intentos). Un 404/400 es definitivo
 * (CREW.md): una sola petición, una línea en el registro y el motivo guardado para Actividad.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { after, before, test } = require('node:test');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clipscout-escanear-'));
process.env.CREW_PATH = path.join(dir, 'crew.json');
process.env.DATA_DIR = dir;

const config = require('../src/config');
const crew = require('../src/services/crew');
const jd = require('../src/services/jdownloader');
const paquetes = require('../src/services/paquetesJd');

const jdFalso = http.createServer((req, res) => {
  const [ruta] = req.url.split('?');
  const responder = data => res.end(JSON.stringify({ data }));
  if (ruta === '/jd/version') return responder(1);
  if (ruta === '/config/get') return responder('/output');
  if (ruta === '/linkgrabberv2/addLinks') return responder({ id: 7 });
  // «Borrar al terminar»: JDownloader ya no lo tiene en ninguna lista
  return responder([]);
});

let respuesta = { status: 404, cuerpo: { codigo: 'carpeta_no_existe', detail: 'No existe' } };
const peticiones = [];
const clipkeeper = http.createServer((req, res) => {
  req.resume();
  req.on('end', () => {
    peticiones.push(req.url);
    res.statusCode = respuesta.status;
    res.end(JSON.stringify(respuesta.cuerpo));
  });
});

before(async () => {
  jdFalso.listen(0, '127.0.0.1');
  clipkeeper.listen(0, '127.0.0.1');
  await Promise.all([jdFalso, clipkeeper].map(s => new Promise(r => s.once('listening', r))));
  await jd.guardar({
    url: `http://127.0.0.1:${jdFalso.address().port}`,
    autostart: false,
    biblioteca: 1,
  });
  await crew.guardarConexion({
    app: 'clipkeeper',
    url: `http://127.0.0.1:${clipkeeper.address().port}`,
    api_key: 'clave',
  });
  config.jd.desaparecidoTerminadoMs = 0;
});

after(() => {
  paquetes.parar();
  jdFalso.close();
  clipkeeper.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('404 de clipkeeper: una petición para los dos envíos a la misma carpeta, y no se reintenta', async () => {
  for (const n of [1, 2]) {
    await jd.enviar({
      links: [`https://ejemplo.com/v/${n}`],
      carpeta: 'Viajes/Playa',
      paquete: 'Playa',
    });
  }
  // Las fichas «se vieron» (si no, el paquete quedaría incompleto y se intentaría rescatar).
  await paquetes.almacen.cambiar(d => {
    for (const p of d.paquetes) p.hostsVistos = ['ejemplo.com'];
  });
  await new Promise(r => setTimeout(r, 5));
  await paquetes.revisar();
  await paquetes.revisar();
  await paquetes.revisar();
  assert.equal(peticiones.filter(u => u.endsWith('/escanear')).length, 1, 'una sola petición');
  const lista = await paquetes.listar();
  for (const p of lista) {
    assert.equal(p.estado, 'terminado');
    assert.equal(p.escaneoError.codigo, 'carpeta_no_existe');
    assert.equal(paquetes.faltaAviso(p), false);
  }
});

test('202 sin encolar (ya catalogado) cuenta como hecho', async () => {
  respuesta = { status: 202, cuerpo: { encolado: false, motivo: 'ya_catalogado', movidos: 2 } };
  await jd.enviar({ links: ['https://ejemplo.com/v/9'], carpeta: 'Viajes/Rio', paquete: 'Rio' });
  await paquetes.almacen.cambiar(d => {
    for (const p of d.paquetes) p.hostsVistos = ['ejemplo.com'];
  });
  await new Promise(r => setTimeout(r, 5));
  await paquetes.revisar();
  const p = (await paquetes.listar()).find(x => x.nombre === 'Rio');
  assert.ok(p.escaneado);
});

test('si clipkeeper no responde (500), se reintenta', async () => {
  respuesta = { status: 500, cuerpo: {} };
  const r = await crew.escanearClipkeeper({ bibliotecaId: 1, carpeta: 'X' });
  assert.equal(r.ok, false);
  assert.notEqual(r.definitivo, true);
});
