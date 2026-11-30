'use strict';

/** Descartar envíos que acabaron mal (Actividad → Descargas), con «Deshacer». */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { after, beforeEach, test } = require('node:test');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clipscout-descartar-'));
process.env.CREW_PATH = path.join(dir, 'crew.json');
process.env.DATA_DIR = dir;

const paquetes = require('../src/services/paquetesJd');

const paquete = (id, estado, creado) => ({ id, nombre: `Viaje ${id}`, estado, creado, fichas: [] });

beforeEach(async () => {
  await paquetes.almacen.cambiar(d => {
    d.paquetes = [
      paquete('a', 'error', 5),
      paquete('b', 'terminado', 4),
      paquete('c', 'incompleto', 3),
      paquete('d', 'enviado', 2),
    ];
    d.descartados = [];
  });
});

after(() => {
  paquetes.parar();
  fs.rmSync(dir, { recursive: true, force: true });
});

const ids = async () => (await paquetes.listar()).map(p => p.id);

test('sin ids descarta todos los que acabaron mal, y «Deshacer» los devuelve en su sitio', async () => {
  assert.deepEqual(await paquetes.descartar(), { descartados: 2 });
  assert.deepEqual(await ids(), ['b', 'd']);
  assert.deepEqual(await paquetes.deshacerDescarte(), { restaurados: 2 });
  assert.deepEqual(await ids(), ['a', 'b', 'c', 'd']);
});

test('con ids descarta solo esos', async () => {
  assert.deepEqual(await paquetes.descartar(['c']), { descartados: 1 });
  assert.deepEqual(await ids(), ['a', 'b', 'd']);
});

test('un envío que sigue en curso o terminó bien no se puede descartar', async () => {
  await assert.rejects(paquetes.descartar(['d']), e => e.status === 409);
  await assert.rejects(paquetes.descartar(['b']), e => e.status === 409);
  assert.deepEqual(await ids(), ['a', 'b', 'c', 'd']);
});
