'use strict';

/** Con un nombre de varias palabras, «lleva el nombre» = las palabras seguidas (caso del 30/11). */

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { llevaNombre } = require('../src/lib/recoger');

const item = title => ({ title, url: 'https://ejemplo.test/v/1' });

test('seguidas, juntas o al revés: lo lleva', () => {
  for (const t of [
    'Ana Pérez en la playa',
    'AnaPerez playa',
    'ana-perez playa',
    'Pérez Ana, viaje',
  ]) {
    assert.equal(llevaNombre(item(t), 'Ana Pérez'), true, t);
  }
});

test('las palabras sueltas por el título no cuentan', () => {
  for (const t of ['Marta Ana y Luis Pérez', 'Ana con Berta Pérez en la playa']) {
    assert.equal(llevaNombre(item(t), 'Ana Pérez'), false, t);
  }
});

test('con una sola palabra basta con que esté', () => {
  assert.equal(llevaNombre(item('Viaje de Ana'), 'Ana'), true);
  assert.equal(llevaNombre(item('Viaje de Berta'), 'Ana'), false);
});
