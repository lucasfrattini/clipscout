'use strict';

/**
 * 30/11 (caso real): se buscó una persona de dos palabras, el botón principal de Buscar mandó UN
 * envío con 152 fichas a su carpeta y muchas eran de otras personas que solo compartían una de las
 * dos palabras. Desde 2.36.0, con un nombre de persona lo que se manda solo es SIEMPRE lo que lleva
 * el nombre completo (criterio de Recoger), aunque sea mayoría: el botón principal de Buscar, las
 * programadas, «Seguir» y la preselección de álbumes de Fotos. Datos neutros («Ana Pérez»).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const { pareceNombre } = require('../src/lib/recoger');
const { filtrar } = require('../src/services/programadas');
const fondo = require('../src/services/busquedasFondo');
const personas = require('../src/services/personas');
const recoger = require('../src/services/recoger');

let modelo;
let fotos;
test.before(async () => {
  const js = f => pathToFileURL(path.join(__dirname, '..', 'public', 'js', f)).href;
  modelo = await import(js('buscarModelo.js'));
  fotos = await import(js('fotosModelo.js'));
});

const item = (n, title) => ({ url: `https://ejemplo.com/v/${n}`, title, durationSeconds: 300 });

test('pareceNombre: dos a cinco palabras de letras (igual en el servidor y en la interfaz)', () => {
  for (const f of [pareceNombre, modelo.pareceNombre]) {
    assert.equal(f('Ana Pérez'), true);
    assert.equal(f('Ana María Pérez'), true);
    assert.equal(f("Ana O'Neil"), true);
    assert.equal(f('Ana'), false, 'una palabra: no basta la forma');
    assert.equal(f('playa 2024'), false, 'con números');
    assert.equal(f('https://ejemplo.com/v/1'), false, 'un enlace');
    assert.equal(f('uno dos tres cuatro cinco seis'), false, 'demasiadas palabras');
  }
});

test('Buscar: con una persona, el botón principal deja fuera lo que no la lleva AUNQUE sea minoría', () => {
  // 7 de 10 llevan el nombre (la mayoría): antes el botón era «Descargar todo (10)».
  const lista = Array.from({ length: 10 }, (_, i) => ({
    url: `https://ejemplo.com/v/${i}`,
    relevancia: i < 7 ? 100 : 75, // 75: solo una de las dos palabras
  }));
  const enlaces = lista.map(r => r.url);
  const persona = modelo.repartirPorNombre(lista, enlaces, null, { persona: true });
  assert.equal(persona.dividir, true, 'con persona se divide');
  assert.equal(persona.con.length, 7);
  assert.equal(persona.sin.length, 3);
  const termino = modelo.repartirPorNombre(lista, enlaces, null, { persona: false });
  assert.equal(termino.dividir, false, 'un término que no es persona: como antes (mayoría)');
  // Todos lo llevan: no hay nada que dividir («Descargar todo (N)» como siempre).
  const todos = modelo.repartirPorNombre(lista.slice(0, 7), enlaces.slice(0, 7), null, {
    persona: true,
  });
  assert.equal(todos.dividir, false);
  assert.equal(todos.con.length, 7);
  // Ninguno lo lleva: se sigue avisando (no un botón muerto).
  const ninguno = modelo.repartirPorNombre(lista.slice(7), enlaces.slice(7), null, {
    persona: true,
  });
  assert.equal(ninguno.ninguno, true);
});

test('Buscar: el servidor dice si lo buscado es una persona (clipkeeper o forma de nombre)', async t => {
  const items = [
    item(1, 'Ana Pérez en la playa'),
    item(2, 'Ana Pérez en el lago'),
    item(3, 'Ana Gómez en la playa'), // comparte una palabra: no es ella
  ];
  t.mock.method(fondo, 'suscribir', (id, desde, fn) => {
    fn({ type: 'resultados', items });
    fn({ type: 'fin' });
    return () => {};
  });
  t.mock.method(fondo, 'lista', () => [{ id: 'b1', q: 'Ana Pérez' }]);
  t.mock.method(personas, 'aliasDe', async q =>
    q === 'Berta' ? { persona: { nombre: 'Berta' }, alias: [] } : { persona: null, alias: [] }
  );
  const r = await recoger.conNombre({ busqueda: 'b1' });
  assert.equal(r.persona, true, 'forma de nombre');
  assert.deepEqual(r.enlaces.sort(), [items[0].url, items[1].url]);
  const una = await recoger.conNombre({ busqueda: 'b1', nombre: 'Berta' });
  assert.equal(una.persona, true, 'una palabra, pero es una persona de clipkeeper');
  const playa = await recoger.conNombre({ busqueda: 'b1', nombre: 'playa' });
  assert.equal(playa.persona, false);
});

test('Programadas: con un nombre de persona nunca se manda nada sin el nombre', () => {
  const items = [
    item(1, 'Ana Pérez en la playa'),
    item(2, 'Ana Pérez en el lago'),
    item(3, 'Ana Gómez en la playa'),
    item(4, 'Luis Pérez de viaje'),
  ];
  const links = prog => filtrar(items, prog).elegidos.map(e => e.link);
  // La programada NO marcó «solo con el nombre», pero lo buscado es un nombre.
  assert.deepEqual(links({ termino: 'Ana Pérez', soloConNombre: false }), [
    items[0].url,
    items[1].url,
  ]);
  // Una de «Seguir a una persona», igual.
  assert.equal(links({ termino: 'Ana Pérez', seguida: true }).length, 2);
  // Persona de clipkeeper de una sola palabra (lo marca quien llama, que pregunta a clipkeeper).
  assert.deepEqual(
    links({ termino: 'Ana', esPersona: true }),
    items.slice(0, 3).map(i => i.url)
  );
  // Un término que no es un nombre y sin marcar: todo, como siempre.
  assert.equal(links({ termino: 'playa' }).length, 4);
});

test('Fotos: un álbum sin el nombre completo no se elige solo', () => {
  const nombres = ['Ana Pérez'];
  const album = (titulo, url = 'https://ejemplo.com/album/1') => ({ titulo, url });
  assert.equal(fotos.albumLlevaNombre(album('Ana Pérez en la playa'), nombres), true);
  assert.equal(fotos.albumLlevaNombre(album('anaperez playa'), nombres), true, 'junto');
  assert.equal(
    fotos.albumLlevaNombre(album('Playa', 'https://ejemplo.com/album/ana-perez-playa'), nombres),
    true,
    'en la dirección'
  );
  assert.equal(
    fotos.albumLlevaNombre(album('Pérez #1234'), nombres),
    false,
    'solo parte del nombre: se elige a mano'
  );
  assert.equal(fotos.albumLlevaNombre(album('Ana P. #77'), ['Ana Pérez', 'Ana P.']), true, 'alias');
});
