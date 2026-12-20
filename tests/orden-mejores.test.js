'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { before, test } = require('node:test');

process.env.CREW_PATH = path.join(
  fs.mkdtempSync(path.join(os.tmpdir(), 'clipscout-orden-')),
  'crew.json'
);

const gustos = require('../src/services/gustos');
const estadisticas = require('../src/services/estadisticas');
const servidor = require('../src/lib/puntuar');
const { completar } = require('../src/services/duraciones');

let front;
let pase;
before(async () => {
  front = await import('../public/js/buscarModelo.js');
  pase = await import('../public/js/fotogramas.js');
});

const ORDEN = {
  sitios: {
    'bueno.example': { exito: 1, falla: false },
    'malo.example': { exito: 0.1, falla: true },
  },
  gustos: [
    { nombres: ['ana perez', 'anita'], puntos: 1 },
    { nombres: ['montana'], puntos: -0.5 },
  ],
  palabras: { resumen: -0.6 },
  quitados: { 'raro.example': -0.4 },
};
const r = (url, title, mas = {}) => ({ url, title, relevancia: 100, ...mas });
const BATERIA = [
  r('https://bueno.example/1', 'Ana Pérez en la playa'),
  r('https://otro.example/2', 'Ana Pérez en la playa'),
  r('https://malo.example/3', 'Ana Pérez en la playa'),
  r('https://otro.example/4', 'Resumen de la montaña'),
  r('https://www.raro.example/5', 'Playa'),
  r('https://otro.example/6', 'Nada que ver', { relevancia: 20 }),
  r('no es una dirección', ''),
];

test('la nota es la misma en el servidor y en la pantalla', () => {
  for (const x of BATERIA) {
    assert.equal(front.puntuar(x, ORDEN), servidor.puntuar(x, ORDEN), x.url);
  }
});

test('mejores primero: sitio fiable y lo que gusta, antes; lo que falla, aparte', () => {
  const base = {
    orden: 'mejores',
    nota: x => front.puntuar(x, ORDEN),
    enPestana: () => true,
    copias: new Map(),
    albumesAbiertos: new Set(),
    filtros: {
      enBiblioteca: new Map(),
      enviados: new Map(),
      contener: [],
      excluir: [],
      minDuracion: 0,
      textoNormal: () => '',
      sitiosFallan: new Set(['malo.example']),
    },
  };
  const p = front.calcularLista([...BATERIA].reverse(), base);
  const orden = p.lista.map(x => x.url);
  assert.equal(orden[0], 'https://bueno.example/1');
  assert.equal(orden.at(-1), 'https://otro.example/6');
  assert.equal(p.ocultos.get('falla'), 1);
  // Con la lista a medio recorrer, lo pintado no se mueve: lo nuevo va detrás.
  const lugares = new Map([['https://otro.example/6', 0]]);
  assert.equal(
    front.calcularLista(BATERIA, { ...base, lugares }).lista[0].url,
    'https://otro.example/6'
  );
});

test('lo que se quita tres veces baja; «Deshacer» y mandarlo lo compensan', async () => {
  const item = { titulo: 'Ana Pérez: resumen corto', url: 'https://raro.example/x' };
  for (let i = 0; i < 3; i += 1) await gustos.anotar('quitado', [item], 'ana perez');
  let o = await gustos.paraOrdenar();
  assert.ok(o.palabras.resumen < 0);
  assert.equal(o.palabras.perez, undefined, 'lo buscado no cuenta');
  assert.ok(o.quitados['raro.example'] < 0);
  await gustos.anotar('devuelto', [item], 'ana perez');
  o = await gustos.paraOrdenar();
  assert.equal(o.palabras.resumen, undefined);
  await gustos.olvidar();
});

test('un sitio con pocos envíos no puntúa; uno que falla más de la mitad se marca', async () => {
  estadisticas.sumar('nuevo.example', { enviadosJd: 2, fallidosJd: 2 });
  estadisticas.sumar('malo.example', { enviadosJd: 20, fallidosJd: 15 });
  const { sitios } = await gustos.paraOrdenar();
  assert.equal(sitios['nuevo.example'], undefined);
  assert.deepEqual(sitios['malo.example'], { exito: 0.25, falla: true });
});

test('completar la duración de unos pocos resultados', async () => {
  const items = [
    { url: 'https://s.example/a.mp4', sourceUrl: 'https://s.example/a' },
    { url: 'https://s.example/b.mp4', sourceUrl: 'https://s.example/b', durationSeconds: 5 },
  ];
  const hechos = await completar(items, {
    buscar: async () => '<meta property="video:duration" content="600">',
  });
  assert.equal(items[0].durationSeconds, 600);
  assert.equal(items[1].durationSeconds, 5);
  assert.equal(hechos.length, 1);
});

test('el fotograma i de la tira', () => {
  const t = { ancho: 968, alto: 364, n: 6, columnas: 3 };
  assert.deepEqual(pase.recorte(t, 0), { x: 0, y: 0, w: 320, h: 180 });
  assert.deepEqual(pase.recorte(t, 4), { x: 324, y: 184, w: 320, h: 180 });
});
