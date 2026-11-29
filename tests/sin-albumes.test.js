'use strict';

// Lo que se manda solo (seguir, mejorar) no puede ser la ficha de un álbum: JDownloader baja el
// álbum entero y llegaban decenas de vídeos de golpe.

const test = require('node:test');
const assert = require('node:assert/strict');
const { elegir, esAlbum } = require('../src/lib/recoger');
const { candidatosPara } = require('../src/services/mejorar');

test('esAlbum reconoce las rutas de álbum y no las de un vídeo', () => {
  for (const u of [
    'https://sitio.example.com/a/Ab12Cd34',
    'https://sitio.example.com/album/123/',
    'https://sitio.example.com/gallery/nombre-del-album',
  ]) {
    assert.equal(esAlbum(u), true, u);
  }
  for (const u of [
    'https://sitio.example.com/video/123/titulo/',
    'https://sitio.example.com/videos/a-b-c',
    'https://sitio.example.com/watch?v=a',
    'no es una url',
  ]) {
    assert.equal(esAlbum(u), false, u);
  }
});

test('elegir con sinAlbumes deja fuera los álbumes y lo cuenta', () => {
  const items = [
    {
      url: 'https://cdn.example.net/1.mp4',
      sourceUrl: 'https://sitio.example.com/a/X1',
      title: 'Ana uno',
    },
    {
      url: 'https://cdn.example.net/2.mp4',
      sourceUrl: 'https://sitio.example.com/video/2',
      title: 'Ana dos',
    },
  ];
  const con = elegir(items, { nombre: 'Ana', sinAlbumes: true });
  assert.deepEqual(
    con.elegidos.map(e => e.link),
    ['https://sitio.example.com/video/2']
  );
  assert.equal(con.descartes.album, 1);
  // A mano («Recoger») el álbum sí entra.
  assert.equal(elegir(items, { nombre: 'Ana' }).elegidos.length, 2);
});

test('mejorar no propone la ficha de un álbum', () => {
  const item = { titulo: '', duracion: 100, alto: 360 };
  const resultados = [
    { sourceUrl: 'https://sitio.example.com/a/X1', durationSeconds: 100, title: '1080p' },
    { sourceUrl: 'https://sitio.example.com/video/9', durationSeconds: 100, title: '1080p' },
  ];
  assert.deepEqual(
    candidatosPara(item, resultados).map(c => c.url),
    ['https://sitio.example.com/video/9']
  );
});
