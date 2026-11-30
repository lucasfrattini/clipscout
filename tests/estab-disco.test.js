'use strict';

/**
 * G2 del recorrido: el disco de datos se llenó y clipscout siguió aceptando búsquedas que no podía
 * guardar, sin decir nada. Ahora: umbrales (de fábrica 5 GB / 5 % / 1 GB), aviso, nada de
 * búsquedas con el disco crítico y un ENOSPC dicho claro (507 `disco_lleno`), nunca un 500 mudo.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clipscout-disco-'));
process.env.DATA_DIR = dir;
process.env.PROFILES_PATH = path.join(dir, 'profiles.json');

const config = require('../src/config');
const disco = require('../src/services/disco');
const avisos = require('../src/services/avisos');
const { createApp } = require('../src/app');

const GB = 1024 ** 3;
let libre = 100 * GB;
config.disco.statfs = async () => ({ bsize: 1, bavail: libre, blocks: 200 * GB });

let srv;
let api;
test.before(async () => {
  srv = createApp().listen(0, '127.0.0.1');
  await new Promise(r => srv.once('listening', r));
  api = `http://127.0.0.1:${srv.address().port}/api`;
});
test.after(() => {
  srv.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('umbrales de fábrica y nivel', () => {
  const u = disco.umbralesDe();
  assert.deepEqual(u, { avisoGb: 5, avisoPct: 5, criticoGb: 1 });
  assert.equal(disco.nivelDe({ libre: 100 * GB, total: 200 * GB }, u), 'ok');
  assert.equal(disco.nivelDe({ libre: 4 * GB, total: 20 * GB }, u), 'bajo');
  // 6 GB de 200: más de 5 GB pero menos del 5 %
  assert.equal(disco.nivelDe({ libre: 6 * GB, total: 200 * GB }, u), 'bajo');
  assert.equal(disco.nivelDe({ libre: 0.5 * GB, total: 200 * GB }, u), 'critico');
  // El crítico nunca por encima del aviso; lo que no vale, de fábrica.
  assert.deepEqual(disco.umbralesDe({ avisoGb: 2, criticoGb: 9, avisoPct: 'x' }), {
    avisoGb: 2,
    avisoPct: 5,
    criticoGb: 2,
  });
});

test('disco crítico: la búsqueda no arranca (507 disco_lleno) y hay aviso', async () => {
  libre = 0.4 * GB;
  await disco.medir();
  test.after(async () => {
    libre = 100 * GB;
    await disco.medir();
  });
  const r = await fetch(`${api}/buscar/iniciar`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ q: 'playa' }),
  });
  assert.equal(r.status, 507);
  const cuerpo = await r.json();
  assert.equal(cuerpo.codigo, 'disco_lleno');
  assert.match(cuerpo.detail, /disco de datos/);
  const { avisos: lista } = await avisos.listar();
  assert.ok(lista.some(a => a.tipo === 'disco_critico'));
  const estado = await (await fetch(`${api}/disco`)).json();
  assert.equal(estado.nivel, 'critico');
  libre = 100 * GB;
  await disco.medir();
});

test('los umbrales se guardan desde Ajustes', async () => {
  const r = await fetch(`${api}/ajustes/disco`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ avisoGb: 150, avisoPct: 5, criticoGb: 1 }),
  });
  assert.equal(r.status, 200);
  const d = await r.json();
  assert.equal(d.umbrales.avisoGb, 150);
  assert.equal(d.nivel, 'bajo', '100 GB libres por debajo del nuevo aviso de 150');
});

test('un ENOSPC al escribir es 507 disco_lleno con una frase clara', () => {
  const errores = require('../src/lib/errores');
  let estado = 0;
  let cuerpo = null;
  const res = {
    status(n) {
      estado = n;
      return this;
    },
    json(c) {
      cuerpo = c;
      return this;
    },
  };
  errores.responder(
    { method: 'POST', path: '/x' },
    res,
    { status: 500, message: 'ENOSPC: no space left on device, write' },
    null
  );
  assert.equal(estado, 507);
  assert.equal(cuerpo.codigo, 'disco_lleno');
  assert.doesNotMatch(cuerpo.detail, /ENOSPC/);
});
