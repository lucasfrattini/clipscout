'use strict';

/**
 * G1 del recorrido: un mismo error en ráfaga no puede inundar el registro (ni rotarlo y borrar el
 * historial): las repeticiones se cuentan y salen en una línea.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clipscout-freno-'));
process.env.DATA_DIR = dir;
process.env.LOG_FRENO_LIBRES = '3';
process.env.LOG_FRENO_VENTANA_MS = '60000';

const logger = require('../src/lib/logger');
const registro = require('../src/lib/registro');

test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

test('500 veces el mismo aviso (con números y direcciones distintos): 3 líneas y un resumen', () => {
  const avisar = console.warn;
  console.warn = () => {};
  try {
    for (let i = 0; i < 500; i++) {
      logger.warn(`No se pudo guardar el fichero ${i}: ENOSPC en https://ejemplo.com/v/${i}`);
    }
    logger.warn('Otro aviso distinto');
    logger.vaciarFreno();
  } finally {
    console.warn = avisar;
  }
  const lineas = registro.ultimas(1000);
  assert.equal(lineas.filter(l => l.includes('No se pudo guardar el fichero')).length, 4);
  assert.ok(lineas.some(l => /\(repetido 497 veces más en \d+ s\)/.test(l)));
  assert.ok(
    lineas.some(l => l.includes('Otro aviso distinto')),
    'lo distinto se escribe'
  );
});
