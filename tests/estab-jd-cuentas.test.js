'use strict';

/**
 * S2 del recorrido: las cifras de un paquete no se pierden cuando JDownloader lo quita de su lista
 * («0 de 0 terminados» en las 300 filas). Y Actividad agrupa los envíos seguidos con el mismo
 * nombre (S10) y nunca enseña «0 de 0».
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { after, before, test } = require('node:test');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clipscout-jdcuentas-'));
process.env.CREW_PATH = path.join(dir, 'crew.json');
process.env.DATA_DIR = dir;

const config = require('../src/config');
const jd = require('../src/services/jdownloader');
const paquetes = require('../src/services/paquetesJd');

let terminado = false;
let quitado = false;
let caido = false;
const jdFalso = http.createServer((req, res) => {
  const [ruta, query = ''] = req.url.split('?');
  const params = query ? query.split('&').map(p => JSON.parse(decodeURIComponent(p))) : [];
  const responder = data => res.end(JSON.stringify({ data }));
  if (ruta === '/jd/version') return responder(1);
  if (ruta === '/config/get') return responder('/output');
  if (ruta === '/linkgrabberv2/addLinks') return responder({ id: 7 });
  if (ruta === '/downloadsV2/queryPackages') {
    if (quitado) return responder([]);
    return responder([{ uuid: 1, name: 'Playa', saveTo: '/output/Viajes/Playa' }]);
  }
  if (ruta === '/downloadsV2/queryLinks' && params[0].packageUUIDs.includes(1)) {
    return responder([
      { uuid: 10, url: 'https://ejemplo.com/v/1', ...(terminado ? { finished: true } : {}) },
      {
        uuid: 11,
        url: 'https://ejemplo.com/v/2',
        ...(caido ? { status: 'File not found', availability: 'OFFLINE' } : {}),
        ...(terminado ? { finished: true } : {}),
      },
    ]);
  }
  return responder([]);
});

let unaMano;
before(async () => {
  unaMano = await import(
    pathToFileURL(path.join(__dirname, '..', 'public', 'js', 'unaMano.js')).href
  );
  jdFalso.listen(0, '127.0.0.1');
  await new Promise(r => jdFalso.once('listening', r));
  await jd.guardar({ url: `http://127.0.0.1:${jdFalso.address().port}`, autostart: false });
});

after(() => {
  paquetes.parar();
  jdFalso.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('conservarCuentas: guarda las últimas cifras vistas al desaparecer', () => {
  const vivo = paquetes.conservarCuentas({ estado: 'cola', total: 4, terminados: 3 }, null);
  assert.deepEqual(vivo, { estado: 'cola', total: 4, terminados: 3, vistos: 4 });
  const fuera = paquetes.conservarCuentas(
    { estado: 'terminado', total: 0, terminados: 0, fallidos: 0, desaparecido: true },
    vivo
  );
  assert.equal(fuera.total, 4);
  assert.equal(fuera.terminados, 3);
  assert.equal(fuera.vistos, 4);
  assert.equal(fuera.desaparecido, true);
  assert.equal(fuera.estado, 'terminado');
  // Sin nada visto antes: tal cual (cero de verdad).
  assert.equal(paquetes.conservarCuentas({ total: 0, terminados: 0 }, null).total, 0);
});

test('revisar: las cifras sobreviven a que JDownloader quite el paquete', async () => {
  const antes = config.jd.desaparecidoTerminadoMs;
  config.jd.desaparecidoTerminadoMs = 0;
  try {
    await jd.enviar({
      links: ['https://ejemplo.com/v/1', 'https://ejemplo.com/v/2'],
      carpeta: 'Viajes/Playa',
      paquete: 'Playa',
    });
    await paquetes.revisar();
    let [p] = await paquetes.listar();
    assert.equal(p.contadores.total, 2);
    terminado = true;
    await paquetes.revisar();
    [p] = await paquetes.listar();
    assert.equal(p.contadores.terminados, 2);
    quitado = true;
    await new Promise(r => setTimeout(r, 5));
    await paquetes.revisar({ soloId: p.id });
    [p] = await paquetes.listar();
    assert.equal(p.estado, 'terminado');
    assert.equal(p.contadores.total, 2, 'no vuelve a 0');
    assert.equal(p.contadores.terminados, 2);
    assert.equal(p.contadores.desaparecido, true);
  } finally {
    config.jd.desaparecidoTerminadoMs = antes;
    terminado = false;
    quitado = false;
  }
});

test('revisar: un enlace caído deja apuntado qué ficha falla', async () => {
  caido = true;
  try {
    await jd.enviar({
      links: ['https://ejemplo.com/v/1', 'https://ejemplo.com/v/2'],
      carpeta: 'Viajes/Playa',
      paquete: 'Playa',
    });
    const [nuevo] = await paquetes.listar();
    await paquetes.revisar({ soloId: nuevo.id });
    const p = (await paquetes.listar()).find(x => x.id === nuevo.id);
    assert.deepEqual(p.fallan, ['https://ejemplo.com/v/2']);
  } finally {
    caido = false;
  }
});

test('cuentaPaquete: nunca «0 de 0»', () => {
  const { cuentaPaquete } = unaMano;
  assert.deepEqual(
    cuentaPaquete({ estado: 'cola', fichas: 2, contadores: { total: 4, terminados: 1 } }),
    { clave: 'aj.paq.cuenta', plural: false, params: { hechos: 1, total: 4 } }
  );
  // Fila antigua con todo a cero: las fichas que se mandaron.
  assert.deepEqual(
    cuentaPaquete({
      estado: 'terminado',
      fichas: 3,
      contadores: { total: 0, terminados: 0, desaparecido: true },
    }),
    { clave: 'aj.paq.cuenta.fichas', plural: true, n: 3, params: {} }
  );
  assert.equal(
    cuentaPaquete({
      estado: 'terminado',
      fichas: 2,
      contadores: { total: 4, terminados: 4, vistos: 4, desaparecido: true },
    }).clave,
    'aj.paq.cuenta.fuera'
  );
  assert.deepEqual(cuentaPaquete({ estado: 'incompleto', fichas: 5, faltan: 2 }).params, {
    n: 2,
    total: 5,
  });
  assert.equal(cuentaPaquete({ estado: 'enviado', fichas: 0, contadores: null }), null);
});

test('agruparSeguidos: solo los seguidos con la misma clave', () => {
  const g = unaMano.agruparSeguidos(['a', 'a', 'b', 'a', 'a', 'a'], x => x);
  assert.deepEqual(
    g.map(x => [x.clave, x.items.length]),
    [
      ['a', 2],
      ['b', 1],
      ['a', 3],
    ]
  );
  assert.equal(unaMano.agruparSeguidos([1, 2], () => null).length, 2, 'clave nula no agrupa');
});
