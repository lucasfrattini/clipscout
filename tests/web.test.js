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

test('buscador web elegido: solo uno de Ajustes, y va como «engines» a SearXNG', async () => {
  const config = require('../src/config');
  const { motorValido, buscarEnLaWebAbierta } = require('../src/services/web');
  const antes = { ...config.busqueda };
  const fetchAntes = global.fetch;
  const pedidas = [];
  global.fetch = async url => {
    pedidas.push(new URL(url));
    return { ok: true, json: async () => ({ results: [] }) };
  };
  try {
    config.busqueda.searxngUrl = 'http://searx.ejemplo.com';
    config.busqueda.webMotores = 'google cse,bing,yandex';
    assert.equal(motorValido(' Yandex '), 'yandex');
    assert.equal(motorValido('google cse'), 'google cse');
    // Uno que no está en Ajustes (o vacío) = todos los configurados
    assert.equal(motorValido('baidu'), '');
    assert.equal(motorValido(''), '');

    await buscarEnLaWebAbierta('Ana', { motor: 'yandex' });
    assert.equal(pedidas.at(-1).searchParams.get('engines'), 'yandex');
    await buscarEnLaWebAbierta('Ana', { motor: 'baidu' });
    assert.equal(pedidas.at(-1).searchParams.get('engines'), 'google cse,bing,yandex');
  } finally {
    Object.assign(config.busqueda, antes);
    global.fetch = fetchAntes;
  }
});
