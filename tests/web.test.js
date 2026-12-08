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

test('buscador por API: se junta con SearXNG (API primero, sin repetir) y solo en la página 1', async () => {
  const config = require('../src/config');
  const { buscarEnWeb, motoresConfigurados, webActiva } = require('../src/services/web');
  const antes = { ...config.busqueda };
  const fetchAntes = global.fetch;
  const pedidas = [];
  global.fetch = async (url, opciones = {}) => {
    const u = new URL(url);
    pedidas.push({ u, opciones });
    if (u.hostname === 'google.serper.dev') {
      return {
        ok: true,
        json: async () => ({
          organic: [
            { link: 'https://ejemplo.com/a/1', title: 'uno' },
            { link: 'https://ejemplo.com/a/2', title: 'dos' },
          ],
        }),
      };
    }
    const pagina = Number(u.searchParams.get('pageno'));
    const results =
      pagina === 1
        ? [{ url: 'https://ejemplo.com/a/2' }, { url: 'https://ejemplo.com/a/3' }]
        : [{ url: 'https://ejemplo.com/a/4' }];
    return { ok: true, json: async () => ({ results }) };
  };
  try {
    config.busqueda.searxngUrl = 'http://searx.ejemplo.com';
    config.busqueda.webMotores = 'bing,yandex';
    config.busqueda.webPaginas = 2;
    config.busqueda.apiPaginas = 1;
    config.busqueda.apiProveedor = 'serper';
    config.busqueda.apiClave = '';
    // Sin clave no cuenta
    assert.deepEqual(motoresConfigurados(), ['bing', 'yandex']);
    config.busqueda.apiClave = 'clave-de-prueba';
    assert.deepEqual(motoresConfigurados(), ['bing', 'yandex', 'serper']);

    const perfil = { searchUrl: 'https://ejemplo.com/?s={q}', linkPattern: '/a/' };
    const r = await buscarEnWeb('Ana', perfil);
    assert.deepEqual(r.fichas, [
      'https://ejemplo.com/a/1',
      'https://ejemplo.com/a/2',
      'https://ejemplo.com/a/3',
      'https://ejemplo.com/a/4',
    ]);
    const serper = pedidas.filter(p => p.u.hostname === 'google.serper.dev');
    assert.equal(serper.length, 1, 'la API solo en la primera página');
    assert.equal(serper[0].opciones.headers['X-API-KEY'], 'clave-de-prueba');
    assert.equal(JSON.parse(serper[0].opciones.body).q, 'site:ejemplo.com/a/ Ana');

    // Elegido «serper» en la pantalla: solo la API, sin SearXNG
    pedidas.length = 0;
    await buscarEnWeb('Ana', perfil, { motor: 'serper' });
    assert.ok(pedidas.every(p => p.u.hostname === 'google.serper.dev'));
    // Elegido otro: solo SearXNG con ese motor
    pedidas.length = 0;
    await buscarEnWeb('Ana', perfil, { motor: 'yandex' });
    assert.ok(pedidas.every(p => p.u.hostname === 'searx.ejemplo.com'));
    assert.equal(pedidas[0].u.searchParams.get('engines'), 'yandex');

    // Sin SearXNG, con API: la búsqueda web sigue activa
    config.busqueda.searxngUrl = '';
    assert.equal(webActiva(), true);
    assert.deepEqual(motoresConfigurados(), ['serper']);
  } finally {
    Object.assign(config.busqueda, antes);
    global.fetch = fetchAntes;
  }
});

test('ajustes: la clave de la API se guarda pero nunca se devuelve', async () => {
  const config = require('../src/config');
  const ajustes = require('../src/services/ajustesBusqueda');
  const antes = { ...config.busqueda };
  try {
    let d = await ajustes.guardar({ apiProveedor: 'brave', apiClave: 'clave-secreta-123' });
    assert.equal(d.apiClave, undefined);
    assert.equal(d.apiClaveGuardada, true);
    assert.equal(config.busqueda.apiClave, 'clave-secreta-123');
    // Clave vacía al guardar = la de antes
    d = await ajustes.guardar({ apiProveedor: 'serper', apiClave: '' });
    assert.equal(d.apiProveedor, 'serper');
    assert.equal(config.busqueda.apiClave, 'clave-secreta-123');
    // Sin proveedor se borra
    d = await ajustes.guardar({ apiProveedor: '' });
    assert.equal(d.apiClaveGuardada, false);
    assert.equal(config.busqueda.apiClave, '');
    await assert.rejects(ajustes.guardar({ apiProveedor: 'brave', apiClave: 'mal' }));
  } finally {
    await ajustes.guardar({ apiProveedor: '' });
    Object.assign(config.busqueda, antes);
  }
});
