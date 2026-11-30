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
});
