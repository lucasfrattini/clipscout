'use strict';

/**
 * S3 del recorrido: si la mayoría de lo encontrado no lleva el nombre buscado, «Descargar todo» no
 * puede ofrecerlo todo: el botón grande, solo lo que lo lleva; lo demás, aparte.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

let m;
test.before(async () => {
  m = await import(
    pathToFileURL(path.join(__dirname, '..', 'public', 'js', 'buscarModelo.js')).href
  );
});

const r = (n, relevancia) => ({ url: `https://ejemplo.com/v/${n}`, relevancia });

test('llevaElNombre: la regla de Recoger (sin relevancia = sí; 80 o más = sí)', () => {
  assert.equal(m.llevaElNombre(r(1, undefined)), true);
  assert.equal(m.llevaElNombre(r(1, 100)), true);
  assert.equal(m.llevaElNombre(r(1, 80)), true);
  assert.equal(m.llevaElNombre(r(1, 35)), false);
});

test('repartirPorNombre: divide solo si la mayoría no lo lleva', () => {
  const lista = [r(1, 100), r(2, 30), r(3, 0), r(4, 35)];
  const enlaces = lista.map(x => x.url);
  const a = m.repartirPorNombre(lista, enlaces);
  assert.deepEqual(a.con, ['https://ejemplo.com/v/1']);
  assert.equal(a.sin.length, 3);
  assert.equal(a.dividir, true);
  const b = m.repartirPorNombre(
    [r(1, 100), r(2, 100), r(3, 10)],
    [1, 2, 3].map(n => r(n).url)
  );
  assert.equal(b.dividir, false);
  // Lo que no está en `enlaces` (ya lo tengo, ya enviado) no cuenta.
  const c = m.repartirPorNombre(lista, ['https://ejemplo.com/v/1', 'https://ejemplo.com/v/2']);
  assert.equal(c.dividir, false);
});
