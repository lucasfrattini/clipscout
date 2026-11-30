'use strict';

/**
 * S1 del recorrido: en «Fotos», sin persona elegida el botón no puede mandar el álbum a nadie.
 * Antes el valor vacío del selector se leía como 0 y salía la primera persona de la lista.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const MODULO = pathToFileURL(path.join(__dirname, '..', 'public', 'js', 'fotosModelo.js')).href;
let m;
test.before(async () => {
  m = await import(MODULO);
});

const personas = [
  { nombre: 'Ana Pérez', carpeta: 'Gente/Ana Pérez', biblioteca_id: 1 },
  { nombre: 'Berta Gil' },
];

test('selector sin elegir: nadie (nunca la primera de la lista)', () => {
  for (const valorSelect of ['', undefined, null, 'x', '-1']) {
    assert.equal(m.personaDe({ conectado: true, personas, valorSelect, textoLibre: '' }), null);
  }
});

test('índice elegido: esa persona, con su carpeta o la de por defecto', () => {
  assert.equal(
    m.personaDe({ conectado: true, personas, valorSelect: '0', textoLibre: '' }).carpeta,
    'Gente/Ana Pérez'
  );
  assert.deepEqual(m.personaDe({ conectado: true, personas, valorSelect: '1', textoLibre: '' }), {
    nombre: 'Berta Gil',
    carpeta: 'People/Berta Gil',
    carpeta_fotos: undefined,
    biblioteca_id: undefined,
  });
  assert.equal(m.personaDe({ conectado: true, personas, valorSelect: '7', textoLibre: '' }), null);
});

test('sin clipkeeper: vale lo escrito a mano (y vacío no es nadie)', () => {
  assert.deepEqual(
    m.personaDe({ conectado: false, personas: [], valorSelect: '', textoLibre: ' Ana ' }),
    { nombre: 'Ana' }
  );
  assert.equal(
    m.personaDe({ conectado: false, personas: [], valorSelect: '0', textoLibre: '  ' }),
    null
  );
});
