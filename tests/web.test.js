'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');

const { consultaSite, hostDe } = require('../src/services/web');

test('búsqueda web: dominio y «site:» desde la configuración guardada', () => {
  assert.equal(hostDe('https://www.ejemplo.com/search?q={q}&p={page:02}'), 'ejemplo.com');
  // Con un prefijo literal de ruta se afina a las fichas
  assert.equal(
    consultaSite('Ana', 'https://www.ejemplo.com/search?q={q}', '/a/'),
    'site:ejemplo.com/a/ Ana'
  );
  // Con una expresión regular, solo el dominio
  assert.equal(
    consultaSite('Ana', 'https://ejemplo.com/m/{q}', '/\\/[0-9a-f]{8}-/'),
    'site:ejemplo.com Ana'
  );
  assert.equal(consultaSite('Ana', 'https://ejemplo.com/?s={q}', ''), 'site:ejemplo.com Ana');
});

test('ajustes de búsqueda: dominios y buscadores se limpian', () => {
  const { limpiarDominios, limpiarMotores } = require('../src/services/ajustesBusqueda');
  assert.deepEqual(limpiarDominios('https://www.ejemplo.com/x, *.otro.net  basura'), [
    'ejemplo.com',
    'otro.net',
  ]);
  assert.equal(limpiarMotores(' Bing, yahoo ;drop'), 'bing');
  // Un motor con espacio en el nombre se queda entero (antes quedaba «google,cse»).
  assert.equal(limpiarMotores('google cse, Bing,\n yahoo'), 'google cse,bing,yahoo');
});
