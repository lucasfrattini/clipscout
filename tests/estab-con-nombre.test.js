'use strict';

/**
 * 2.34.1 (S3): «Descargar todo» reparte con EXACTAMENTE el criterio de Recoger (`llevaNombre`, con
 * el nombre y los alias de la persona), sobre la búsqueda entera; y si ninguno lo lleva, el botón
 * grande sigue siendo «Descargar todo (N)» (con aviso), nunca un botón muerto.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const { llevaNombre } = require('../src/lib/recoger');
const fondo = require('../src/services/busquedasFondo');
const personas = require('../src/services/personas');
const recoger = require('../src/services/recoger');

let m;
test.before(async () => {
  m = await import(
    pathToFileURL(path.join(__dirname, '..', 'public', 'js', 'buscarModelo.js')).href
  );
});

const it = (n, title, ruta = `/v/${n}`) => ({ url: `https://ejemplo.com${ruta}`, title });

test('llevaNombre: nombre compuesto en cualquier forma razonable', () => {
  const q = 'Ana María Pérez';
  assert.equal(
    llevaNombre(it(1, 'Playa con ana maria perez'), q),
    true,
    'sin tildes ni mayúsculas'
  );
  assert.equal(llevaNombre(it(2, 'Pérez, Ana María en la playa'), q), true, 'otro orden');
  assert.equal(llevaNombre(it(3, 'AnaMariaPerez en la playa'), q), true, 'todo junto');
  assert.equal(
    llevaNombre(it(4, 'Clip de playa', '/v/4/ana-maria-perez-playa'), q),
    true,
    'en la ruta'
  );
  assert.equal(llevaNombre(it(5, 'Ana en la playa'), q), false, 'falta parte del nombre');
});

test('conNombre: nombre o alias, sobre todos los resultados de la búsqueda', async t => {
  const items = [
    it(1, 'Ana Pérez en la playa'),
    it(2, 'Clip de Anita P en el lago'), // solo por el alias
    it(3, 'Viaje a la montaña'),
    ...Array.from({ length: 200 }, (_, i) => it(100 + i, `Ana Pérez vuelve ${i}`)),
  ];
  t.mock.method(fondo, 'suscribir', (id, desde, fn) => {
    fn({ type: 'resultados', items });
    fn({ type: 'fin' });
    return () => {};
  });
  t.mock.method(fondo, 'lista', () => [{ id: 'b1', q: 'Ana Pérez' }]);
  t.mock.method(personas, 'aliasDe', async () => ({ alias: ['Anita P'] }));
  const r = await recoger.conNombre({ busqueda: 'b1' });
  assert.equal(r.total, 203);
  assert.equal(
    r.enlaces.length,
    202,
    'todos menos la montaña (también más allá de los 60 pintados)'
  );
  assert.ok(r.enlaces.includes('https://ejemplo.com/v/2'));
  assert.ok(!r.enlaces.includes('https://ejemplo.com/v/3'));
});

test('repartirPorNombre: con lo del servidor manda eso, aunque la relevancia diga otra cosa', () => {
  const lista = [
    { url: 'https://ejemplo.com/v/1', relevancia: 35 },
    { url: 'https://ejemplo.com/v/2', relevancia: 35 },
    { url: 'https://ejemplo.com/v/3', relevancia: 35 },
  ];
  const enlaces = lista.map(x => x.url);
  const conServidor = new Set(['https://ejemplo.com/v/1', 'https://ejemplo.com/v/2']);
  const a = m.repartirPorNombre(lista, enlaces, conServidor);
  assert.deepEqual(a.con, ['https://ejemplo.com/v/1', 'https://ejemplo.com/v/2']);
  assert.equal(a.dividir, false);
  assert.equal(a.ninguno, false);
});

test('repartirPorNombre: si ninguno lo lleva, no se divide (Descargar todo con aviso)', () => {
  const lista = [1, 2, 3].map(n => ({ url: `https://ejemplo.com/v/${n}`, relevancia: 10 }));
  const r = m.repartirPorNombre(
    lista,
    lista.map(x => x.url),
    new Set()
  );
  assert.equal(r.ninguno, true);
  assert.equal(r.dividir, false);
  assert.equal(r.sin.length, 3);
});
