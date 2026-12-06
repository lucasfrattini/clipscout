'use strict';

/** C8 · «En camino» de clipkeeper: GET /api/crew/v1/descargas y reintentar, con la clave. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clipscout-descargas-'));
process.env.CREW_PATH = path.join(dir, 'crew.json');
process.env.DATA_DIR = dir;

const config = require('../src/config');
config.datos.dir = dir;
const crew = require('../src/services/crew');
const { createApp } = require('../src/app');

test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

test('clipkeeper ve lo que está bajando (últimos 14 días) y no sin clave', async t => {
  const ahora = Date.now();
  const paquete = (id, dias, estado) => ({
    id,
    nombre: `Paquete ${id}`,
    carpeta: 'Gente/Ana',
    estado,
    creado: ahora - dias * 86400000,
    fichas: ['https://x.example/v/1', 'https://x.example/v/2'],
    jobIds: [],
    sustituidas: [],
    sinDirecto: [],
    directos: {},
    caidas: { 'https://x.example/v/2': 1 },
    hostsVistos: [],
    contadores: { estado, total: 2, terminados: 1, bajando: 0, fallidos: 1, enCapturador: 0 },
  });
  fs.writeFileSync(
    path.join(dir, 'jd-paquetes.json'),
    JSON.stringify({
      paquetes: [paquete('reciente', 1, 'incompleto'), paquete('viejo', 30, 'terminado')],
    })
  );
  const app = createApp().listen(0, '127.0.0.1');
  await new Promise(r => app.once('listening', r));
  t.after(() => app.close());
  const base = `http://127.0.0.1:${app.address().port}/api/crew/v1/descargas`;
  const clave = (await crew.datos()).api_key;
  assert.equal((await fetch(base)).status, 401);
  const r = await (await fetch(base, { headers: { 'X-Api-Key': clave } })).json();
  assert.deepEqual(
    r.paquetes.map(p => p.id),
    ['reciente']
  );
  assert.equal(r.paquetes[0].caidas, 1);
  assert.equal(r.paquetes[0].contadores.terminados, 1);
  const no = await fetch(`${base}/inventado/reintentar`, {
    method: 'POST',
    headers: { 'X-Api-Key': clave },
  });
  assert.equal(no.status, 404);
  const q = await fetch(`${base}/quitar`, {
    method: 'POST',
    headers: { 'X-Api-Key': clave, 'Content-Type': 'application/json' },
    body: JSON.stringify({ ids: ['reciente'] }),
  });
  assert.deepEqual(await q.json(), { quitados: 1 });
  const despues = await (await fetch(base, { headers: { 'X-Api-Key': clave } })).json();
  assert.deepEqual(despues.paquetes, [], 'quitado de la lista (el registro sigue)');
});

test('un envío caducado recibe una última pasada: si JDownloader ya no lo tiene, se cierra', async t => {
  const jd = require('../src/services/jdownloader');
  const paquetesJd = require('../src/services/paquetesJd');
  const archivo = path.join(dir, 'jd-paquetes.json');
  const antes = { a: jd.ajustes, l: jd.llamar };
  const viejo = Date.now() - 3 * 86400000;
  const base = {
    fichas: ['https://x.example/v/1'],
    jobIds: [],
    directos: {},
    destino: null,
    biblioteca: null,
  };
  fs.writeFileSync(
    archivo,
    JSON.stringify({
      paquetes: [
        {
          ...base,
          id: 'v1',
          nombre: 'Viejo',
          estado: 'enviado',
          creado: viejo,
          hostsVistos: ['x.example'],
        },
      ],
    })
  );
  t.after(() => {
    jd.ajustes = antes.a;
    jd.llamar = antes.l;
  });
  jd.ajustes = async () => ({ url: 'http://jd.test' });
  const llamadas = [];
  jd.llamar = async (_u, ruta) => {
    llamadas.push(ruta);
    return [];
  };
  await paquetesJd.revisar();
  const [p] = JSON.parse(fs.readFileSync(archivo, 'utf8')).paquetes;
  assert.equal(p.estado, 'terminado');
  assert.ok(p.ultimaPasada);
  assert.ok(!llamadas.some(r => /add|remove|move/i.test(r)), 'no reenvía nada');
  llamadas.length = 0;
  await paquetesJd.revisar();
  assert.equal(llamadas.length, 0, 'ya no se vuelve a mirar');
});

test('con un gemelo en JDownloader (mismo nombre y carpeta), el caducado sin enlaces propios se cierra', async t => {
  const jd = require('../src/services/jdownloader');
  const paquetesJd = require('../src/services/paquetesJd');
  const archivo = path.join(dir, 'jd-paquetes.json');
  const antes = { a: jd.ajustes, l: jd.llamar };
  t.after(() => {
    jd.ajustes = antes.a;
    jd.llamar = antes.l;
  });
  const viejo = Date.now() - 3 * 86400000;
  const base = {
    jobIds: [],
    directos: {},
    destino: '/o/A',
    biblioteca: null,
    hostsVistos: ['x.example'],
  };
  fs.writeFileSync(
    archivo,
    JSON.stringify({
      paquetes: [
        {
          ...base,
          id: 'g1',
          nombre: 'A',
          estado: 'enviado',
          creado: viejo,
          fichas: ['https://x.example/1'],
        },
        {
          ...base,
          id: 'g2',
          nombre: 'A',
          estado: 'enviado',
          creado: Date.now(),
          fichas: ['https://x.example/2'],
        },
      ],
    })
  );
  jd.ajustes = async () => ({ url: 'http://jd.test' });
  jd.llamar = async (_u, ruta) => {
    if (ruta === '/downloadsV2/queryPackages') return [{ uuid: 1, name: 'A', saveTo: '/o/A' }];
    if (ruta === '/downloadsV2/queryLinks') {
      return [{ url: 'https://x.example/2', status: '', finished: false }];
    }
    return [];
  };
  await paquetesJd.revisar();
  const ps = JSON.parse(fs.readFileSync(archivo, 'utf8')).paquetes;
  assert.equal(ps.find(p => p.id === 'g1').estado, 'terminado');
  assert.notEqual(ps.find(p => p.id === 'g2').estado, 'terminado');
});

test('borrar quita el paquete de JDownloader aunque siga en cola, y limpiar vacía JDownloader', async t => {
  const jd = require('../src/services/jdownloader');
  const paquetesJd = require('../src/services/paquetesJd');
  const antes = { a: jd.ajustes, l: jd.llamar };
  t.after(() => {
    jd.ajustes = antes.a;
    jd.llamar = antes.l;
  });
  const ahora = Date.now();
  const p = (id, nombre, estado) => ({
    id,
    nombre,
    carpeta: 'Gente/Ana',
    destino: '/descargas/Gente/Ana',
    estado,
    creado: ahora - 86400000,
    fichas: [],
    jobIds: [],
    directos: {},
  });
  fs.writeFileSync(
    path.join(dir, 'jd-paquetes.json'),
    JSON.stringify({
      paquetes: [p('a', 'Atascado', 'cola'), p('b', 'Otro', 'cola'), p('c', 'Listo', 'terminado')],
    })
  );
  const llamadas = [];
  jd.ajustes = async () => ({ url: 'http://jd.example' });
  jd.llamar = async (_url, ruta, params) => {
    llamadas.push([ruta, params]);
    if (ruta === '/downloadsV2/queryPackages') {
      return [
        { uuid: 1, name: 'Atascado', saveTo: '/descargas/Gente/Ana' },
        { uuid: 2, name: 'Atascado', saveTo: '/otra' },
        { uuid: 3, name: 'Ajeno', saveTo: '/x' },
      ];
    }
    if (ruta === '/linkgrabberv2/queryPackages') {
      return [{ uuid: 9, name: 'Atascado', saveTo: '/descargas/Gente/Ana' }];
    }
    return null;
  };
  assert.deepEqual(await paquetesJd.borrar(['a']), { quitados: 1, enJd: 2 });
  assert.deepEqual(
    llamadas.filter(([r]) => r.endsWith('removeLinks')),
    [
      ['/downloadsV2/removeLinks', [[], [1]]],
      ['/linkgrabberv2/removeLinks', [[], [9]]],
    ]
  );
  llamadas.length = 0;
  assert.deepEqual(await paquetesJd.limpiarJd(), { quitados: 1, enJd: 4 });
  const quedan = (await paquetesJd.listar()).filter(x => !x.quitado).map(x => x.id);
  assert.deepEqual(quedan, ['c'], 'lo terminado sigue en la lista');
});
