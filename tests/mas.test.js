'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { after, before, test } = require('node:test');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clipscout-mas-'));
process.env.CREW_PATH = path.join(dir, 'crew.json');
process.env.PROFILES_PATH = path.join(dir, 'profiles.json');
process.env.SECURITY_BLOCK_PRIVATE_ADDRESSES = 'false';
process.env.BROWSER_ENABLED = 'false';

const crew = require('../src/services/crew');
const jd = require('../src/services/jdownloader');
const mas = require('../src/services/mas');
const paquetes = require('../src/services/paquetesJd');
const { createApp } = require('../src/app');
const { crearClipkeeper, crearJd } = require('./_fase7Falsos');

/** «Más como este» y lo que falla, por otro sitio (2.43). Todo contra dobles. */

const ck = crearClipkeeper({ personas: [{ id: 1, nombre: 'Ana Pérez', alias: ['Anita P'] }] });
const jdFalso = crearJd();
let app;
let servidor;
let conexion;

const pedir = (ruta, cuerpo) =>
  fetch(`${app}/api/crew/v1${ruta}`, {
    method: cuerpo ? 'POST' : 'GET',
    headers: { 'X-Api-Key': conexion, ...(cuerpo ? { 'Content-Type': 'application/json' } : {}) },
    body: cuerpo ? JSON.stringify(cuerpo) : undefined,
  });
const enlacesMandados = () => jdFalso.estado.anadidos.map(a => a.links).join(' ');

const r = (sitio, n, title, durationSeconds, mas = {}) => ({
  url: `https://${sitio}/v/${n}`,
  sourceUrl: `https://${sitio}/v/${n}`,
  title,
  durationSeconds,
  relevancia: 100,
  sitio: 1,
  ...mas,
});

before(async () => {
  await jd.guardar({ url: await jdFalso.arrancar(), autostart: false, biblioteca: 3 });
  servidor = createApp().listen(0, '127.0.0.1');
  await new Promise(ok => servidor.once('listening', ok));
  app = `http://127.0.0.1:${servidor.address().port}`;
  const alta = await crew.registrarConexion(
    {
      app: 'clipkeeper',
      url: await ck.arrancar(),
      clave: 'cgc_de-clipscout-para-clipkeeper-xxxxxxxxx',
    },
    { admin: true }
  );
  conexion = alta.clave;
});

after(async () => {
  paquetes.parar();
  mas.usarBusqueda(null);
  servidor.close();
  await Promise.all([ck.cerrar(), jdFalso.cerrar()]);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('más como este: los resultados esperan, primero los que llevan las etiquetas', async () => {
  let buscado;
  mas.usarBusqueda(async (q, { alias }) => {
    buscado = { q, alias };
    return {
      sitios: new Map([[1, 'Uno']]),
      resultados: [
        r('a.example', 1, 'Ana Pérez en casa', 900),
        r('a.example', 2, 'Anita P en la Playa', 900, { thumbnail: 'https://a.example/2.jpg' }),
        r('a.example', 3, 'Otra persona en la playa', 900),
      ],
    };
  });
  const res = await pedir('/mas', {
    video_id: 7,
    titulo: 'Uno',
    personas: [{ nombre: 'Ana Pérez', alias: ['Anita P'] }],
    etiquetas: ['Playa'],
    biblioteca_id: 3,
    carpeta: 'Viajes',
  });
  assert.equal(res.status, 202);
  const { id } = await res.json();
  await mas.reposo();
  assert.deepEqual(buscado, { q: 'Ana Pérez', alias: ['Anita P'] });
  const b = (await (await pedir('/mas')).json()).buscas[0];
  assert.equal(b.estado, 'listo');
  assert.deepEqual(
    b.resultados.map(x => x.titulo),
    ['Anita P en la Playa', 'Ana Pérez en casa']
  );
  assert.equal(b.resultados[0].imagen, true);
  assert.equal(b.resultados[0].miniatura, undefined, 'la dirección de la imagen no sale');
  assert.equal(jdFalso.estado.anadidos.length, 0);

  // Solo se manda lo de esa búsqueda, y sale de la lista.
  assert.equal((await pedir(`/mas/${id}/enviar`, { urls: ['https://x.example/z'] })).status, 400);
  const e = await pedir(`/mas/${id}/enviar`, { urls: ['https://a.example/v/2'] });
  assert.deepEqual(await e.json(), { enviados: 1 });
  assert.match(enlacesMandados(), /a\.example\/v\/2/);
  assert.equal((await mas.listar()).buscas[0].resultados.length, 1);
  assert.equal((await pedir(`/mas/${id}/quitar`, {})).status, 200);
  assert.equal((await mas.listar()).buscas.length, 0);
});

test('con «bajar» manda los mejores; lo muy corto no', async () => {
  jdFalso.estado.anadidos.length = 0;
  mas.usarBusqueda(async () => ({
    sitios: new Map(),
    resultados: [
      r('b.example', 1, 'Ana Pérez avance', 40),
      ...[2, 3, 4, 5].map(n => r('b.example', n, `Ana Pérez paseo ${n} largo`, 900 + n * 50)),
    ],
  }));
  await pedir('/mas', { personas: ['Ana Pérez'], bajar: true });
  await mas.reposo();
  const b = (await mas.listar()).buscas[0];
  assert.equal(b.enviados, 3);
  assert.doesNotMatch(enlacesMandados(), /b\.example\/v\/1\b/);
});

test('sin persona ni etiquetas: 400', async () => {
  assert.equal((await pedir('/mas', { titulo: 'x' })).status, 400);
  assert.equal((await pedir('/otro-sitio', { items: [] })).status, 400);
});

const CAIDO = {
  titulo: 'Ana Pérez pasea por la playa',
  duracion: 1000,
  origen_url: 'https://roto.example/v/1',
};

test('la misma escena en otro sitio: duración, título y sitio distinto', () => {
  const t = 'Ana Pérez pasea por la playa';
  const elige = lista => mas.otraFuente(CAIDO, lista, { nombres: ['Ana Pérez'] })?.url ?? null;
  assert.equal(elige([r('otro.example', 1, t, 1010)]), 'https://otro.example/v/1');
  assert.equal(elige([r('roto.example', 2, t, 1000)]), null, 'el mismo sitio no');
  assert.equal(elige([r('otro.example', 1, t, 1500)]), null, 'otra duración no');
  assert.equal(elige([r('otro.example', 1, t, undefined)]), null, 'sin duración no');
  assert.equal(elige([r('otro.example', 1, 'Ana Pérez cocina un guiso', 1000)]), null);
  const orden = { sitios: { 'malo.example': { exito: 0, falla: true } } };
  assert.equal(mas.otraFuente(CAIDO, [r('malo.example', 1, t, 1000)], { orden }), null);
});

test('por otro sitio: manda la otra fuente y clipkeeper deja de esperar la caída', async () => {
  jdFalso.estado.anadidos.length = 0;
  ck.estado.esperados.length = 0;
  mas.usarBusqueda(async () => ({
    sitios: new Map(),
    resultados: [r('otro.example', 9, 'Ana Pérez pasea por la playa HD', 1005)],
  }));
  const res = await pedir('/otro-sitio', {
    items: [
      {
        ...CAIDO,
        personas: ['Ana Pérez'],
        etiquetas: ['Playa'],
        biblioteca_id: 3,
        carpeta: 'Viajes',
      },
    ],
  });
  assert.equal(res.status, 202);
  await mas.reposo();
  assert.match(enlacesMandados(), /otro\.example\/v\/9/);
  const item = ck.estado.esperados[0].items[0];
  assert.equal(item.en_lugar_de, CAIDO.origen_url);
  assert.deepEqual(item.etiquetas, ['Playa']);
  const p = (await paquetes.listar())[0];
  assert.equal(p.intento, 2, 'si también falla, no se persigue más');
});

test('un paquete se busca en otro sitio cuando ya no queda nada por intentar', () => {
  const f = 'https://roto.example/v/1';
  const p = {
    estado: 'enviado',
    fichas: [f],
    directos: {},
    sinDirecto: [],
    detalles: { [f]: { titulo: 'Playa', duracion: 60, personas: [] } },
    esperadosEn: { biblioteca_id: 3, carpeta: 'Viajes' },
  };
  const caido = [{ url: f, ficha: f }];
  const error = { estado: 'error' };
  assert.deepEqual(paquetes.paraOtroSitio(p, error, caido), [], 'aún falta probar el directo');
  const sin = { ...p, sinDirecto: [f] };
  assert.deepEqual(paquetes.paraOtroSitio(sin, error, caido), [
    {
      titulo: 'Playa',
      duracion: 60,
      personas: [],
      origen_url: f,
      biblioteca_id: 3,
      carpeta: 'Viajes',
    },
  ]);
  assert.deepEqual(paquetes.paraOtroSitio(sin, { estado: 'cola' }, caido), []);
  assert.deepEqual(paquetes.paraOtroSitio({ ...sin, intento: 2 }, error, caido), []);
  assert.deepEqual(paquetes.paraOtroSitio({ ...sin, otroSitio: {} }, error, caido), []);
  // El fichero directo también cayó.
  const d = { ...p, directos: { 'https://cdn.example/1.mp4': f } };
  const r2 = paquetes.paraOtroSitio(d, error, [{ url: 'https://cdn.example/1.mp4', ficha: null }]);
  assert.equal(r2.length, 1);
});
