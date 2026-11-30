'use strict';

const config = require('../config');
const registro = require('./registro');

const LEVELS = { error: 0, warn: 1, info: 2, debug: 3 };
const activeLevel = LEVELS[config.logging.level] ?? LEVELS.info;

/**
 * G1: el mismo mensaje en ráfaga (738 «Búsqueda parada», 713 «ENOSPC» en un minuto) llenaba el
 * registro y, al rotar, borraba el historial. Se iguala lo que cambia de una vez a otra (números,
 * direcciones, nombres entre «») y, pasado `frenoLibres` en la ventana, solo se cuenta.
 */
const freno = new Map(); // clave → { desde, n, callados, nivel, stream, ejemplo }
let relojFreno = null;

function claveDe(level, message) {
  return `${level} ${String(message)
    .replace(/https?:\/\/\S+/g, '<url>')
    .replace(/«[^»]*»/g, '«»')
    .replace(/\d+/g, '#')
    .slice(0, 200)}`;
}

function escribirLinea(level, stream, texto) {
  const linea = `${new Date().toISOString()} [${level.toUpperCase()}] ${texto}`;
  stream(linea);
  registro.escribir(linea);
}

/** Cierra las ventanas pasadas: una línea por mensaje callado con cuántas veces se repitió. */
function cerrarVentanas(ahora = Date.now(), todas = false) {
  for (const [clave, f] of freno) {
    if (!todas && ahora - f.desde < config.logging.frenoVentanaMs) continue;
    freno.delete(clave);
    if (f.callados > 0) {
      const segundos = Math.max(1, Math.round((ahora - f.desde) / 1000));
      escribirLinea(
        f.nivel,
        f.stream,
        `${f.ejemplo} (repetido ${f.callados} veces más en ${segundos} s)`
      );
    }
  }
  if (freno.size === 0 && relojFreno) {
    clearInterval(relojFreno);
    relojFreno = null;
  }
}

function emit(level, stream, message, meta) {
  if (LEVELS[level] > activeLevel) return;
  const suffix = meta === undefined ? '' : ` ${format(meta)}`;
  const texto = `${message}${suffix}`;
  const ahora = Date.now();
  const clave = claveDe(level, texto);
  let f = freno.get(clave);
  if (f && ahora - f.desde >= config.logging.frenoVentanaMs) {
    cerrarVentanas(ahora);
    f = null;
  }
  if (!f) {
    f = { desde: ahora, n: 0, callados: 0, nivel: level, stream, ejemplo: String(message) };
    freno.set(clave, f);
    if (!relojFreno) {
      relojFreno = setInterval(() => cerrarVentanas(), config.logging.frenoVentanaMs);
      relojFreno.unref?.();
    }
  }
  f.n += 1;
  if (f.n > config.logging.frenoLibres) {
    f.callados += 1;
    return;
  }
  escribirLinea(level, stream, texto);
}

function format(meta) {
  if (meta instanceof Error) return meta.stack || meta.message;
  if (typeof meta === 'string') return meta;
  try {
    return JSON.stringify(meta);
  } catch {
    return String(meta);
  }
}

const logger = {
  error: (message, meta) => emit('error', console.error, message, meta),
  warn: (message, meta) => emit('warn', console.warn, message, meta),
  info: (message, meta) => emit('info', console.log, message, meta),
  debug: (message, meta) => emit('debug', console.log, message, meta),
};

/** Escribe ya los «repetido N veces» pendientes (al apagar y en las pruebas). */
logger.vaciarFreno = () => cerrarVentanas(Date.now(), true);

module.exports = logger;
