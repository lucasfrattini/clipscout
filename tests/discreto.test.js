'use strict';

const test = require('node:test');
const assert = require('node:assert');
const crew = require('../src/services/crew');
const discreto = require('../src/services/discreto');

test('modo discreto: tapa lo que nombra a una persona oculta en clipkeeper', async t => {
  const leer = crew.leer;
  const llamar = crew.llamar;
  t.after(() => {
    crew.leer = leer;
    crew.llamar = llamar;
    discreto.olvidar();
  });
  crew.leer = async () => ({
    conexiones: [{ app: 'clipkeeper', activa: true, url: 'http://ck', api_key: 'k' }],
  });
  let activo = true;
  crew.llamar = async () => ({
    status: 200,
    json: async () =>
      activo ? { activo: true, personas: ['Ana Ejemplo', 'anita'] } : { activo: false },
  });
  const req = h => ({ get: n => (h || {})[n] });
  let tapa = await discreto.tapador(req());
  assert.equal(tapa('ana ejemplo hd'), true);
  assert.equal(tapa('Anaejemplo'), true, 'pegado, como en los usuarios de las webs');
  assert.equal(tapa('Otra Persona'), false);
  tapa = await discreto.tapador(req({ 'X-Ver-Todo': '1' }));
  assert.equal(tapa('ana ejemplo'), false, 'con la cortina abierta, todo');
  discreto.olvidar();
  activo = false;
  tapa = await discreto.tapador(req());
  assert.equal(tapa('ana ejemplo'), false, 'modo apagado: nada tapado');
});
