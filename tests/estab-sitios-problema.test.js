'use strict';

/**
 * S7/S8 del recorrido: un sitio que nunca da resultados, o cuyas descargas fallan más de la
 * mitad, se señala (con la propuesta de apagarlo) y nunca se apaga solo.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clipscout-problema-'));
process.env.DATA_DIR = dir;
process.env.PROFILES_PATH = path.join(dir, 'profiles.json');

const estadisticas = require('../src/services/estadisticas');
const { createApp } = require('../src/app');

test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

test('problemaDe: nunca, fallos de descarga o nada', () => {
  assert.deepEqual(estadisticas.problemaDe({ busquedas: 86, resultados: 0 }), {
    tipo: 'nunca',
    busquedas: 86,
  });
  assert.equal(estadisticas.problemaDe({ busquedas: 3, resultados: 0 }), null, 'pocas aún');
  assert.deepEqual(
    estadisticas.problemaDe({ busquedas: 50, resultados: 400, enviadosJd: 100, fallidosJd: 91 }),
    {
      tipo: 'fallosJd',
      enviados: 100,
      fallidos: 91,
      pct: 91,
    }
  );
  assert.equal(
    estadisticas.problemaDe({ busquedas: 50, resultados: 400, enviadosJd: 100, fallidosJd: 13 }),
    null
  );
  assert.equal(estadisticas.problemaDe({ enviadosJd: 4, fallidosJd: 4 }), null, 'pocos envíos');
  assert.equal(estadisticas.problemaDe(null), null);
});

test('/api/ajustes/sitios lleva el problema y el sitio sigue encendido', async () => {
  fs.writeFileSync(
    process.env.PROFILES_PATH,
    JSON.stringify({
      profiles: [{ name: 'Viajes', config: { searchUrl: 'https://viajes.example/s?q={q}' } }],
    })
  );
  fs.writeFileSync(
    path.join(dir, 'estadisticas.json'),
    JSON.stringify({ sitios: { 'viajes.example': { busquedas: 20, resultados: 0 } } })
  );
  const srv = createApp().listen(0, '127.0.0.1');
  await new Promise(r => srv.once('listening', r));
  try {
    const r = await fetch(`http://127.0.0.1:${srv.address().port}/api/ajustes/sitios`);
    const { sitios } = await r.json();
    assert.deepEqual(sitios[0].problema, { tipo: 'nunca', busquedas: 20 });
    assert.equal(sitios[0].fueraPorDefecto, false);
  } finally {
    srv.close();
  }
});
