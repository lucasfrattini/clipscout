'use strict';

const fs = require('node:fs');

const config = require('../config');
const logger = require('../lib/logger');

/**
 * G2: espacio libre en el disco de la carpeta de datos. El 29/11 el disco del servidor se llenó y
 * clipscout siguió aceptando búsquedas que no podía guardar (713 «ENOSPC» en el registro) sin
 * decir nada en pantalla.
 *
 * - Se mide al arrancar y cada `config.disco.cadaMs` (y al pedirlo la interfaz, con caché corta).
 * - Umbrales en Ajustes → Sistema (crew.json `disco`): aviso por debajo de `avisoGb` o de
 *   `avisoPct` % libre; crítico por debajo de `criticoGb`. De fábrica 5 GB / 5 % / 1 GB.
 * - Con el disco crítico, los trabajos pesados (búsquedas, programadas, exploraciones) no arrancan
 *   y lo dicen (`disco_lleno`, 507). Al pasar a bajo o crítico, un aviso (Actividad → Avisos).
 */

const GB = 1024 ** 3;
const DEFECTO = Object.freeze({ avisoGb: 5, avisoPct: 5, criticoGb: 1 });

let ultimo = null; // { libre, total, pct, nivel, umbrales, cuando }
let nivelAvisado = 'ok';
let reloj = null;

/** Umbrales válidos a partir de lo guardado (lo que falte o no valga, de fábrica). */
function umbralesDe(guardados = {}) {
  const num = (v, def, min, max) => {
    const n = Number(v);
    return Number.isFinite(n) && n >= min && n <= max ? n : def;
  };
  const avisoGb = num(guardados.avisoGb, DEFECTO.avisoGb, 0, 100000);
  const criticoGb = Math.min(num(guardados.criticoGb, DEFECTO.criticoGb, 0, 100000), avisoGb);
  return { avisoGb, avisoPct: num(guardados.avisoPct, DEFECTO.avisoPct, 0, 99), criticoGb };
}

/** 'ok' | 'bajo' | 'critico'. Pura. */
function nivelDe({ libre, total }, u) {
  if (!Number.isFinite(libre)) return 'ok';
  if (libre < u.criticoGb * GB) return 'critico';
  const pct = total > 0 ? (100 * libre) / total : 100;
  if (libre < u.avisoGb * GB || pct < u.avisoPct) return 'bajo';
  return 'ok';
}

async function umbrales() {
  try {
    const d = await require('./crew').datos();
    return umbralesDe(d.disco);
  } catch {
    return umbralesDe();
  }
}

/** Mide ahora. Nunca lanza: sin poder medir (sistema sin statfs), nivel 'ok' y `libre` null. */
async function medir() {
  const u = await umbrales();
  let libre = null;
  let total = null;
  try {
    fs.mkdirSync(config.datos.dir, { recursive: true });
    const s = await (config.disco.statfs || fs.promises.statfs)(config.datos.dir);
    libre = Number(s.bavail) * Number(s.bsize);
    total = Number(s.blocks) * Number(s.bsize);
  } catch (error) {
    logger.debug(`Disco: no se pudo medir el espacio libre: ${error.message}`);
  }
  const pct = libre !== null && total > 0 ? Math.round((1000 * libre) / total) / 10 : null;
  ultimo = {
    libre,
    total,
    pct,
    nivel: nivelDe({ libre, total }, u),
    umbrales: u,
    cuando: Date.now(),
  };
  await avisarSiCambia();
  return ultimo;
}

async function avisarSiCambia() {
  const nivel = ultimo.nivel;
  if (nivel === nivelAvisado) return;
  const peor = { ok: 0, bajo: 1, critico: 2 };
  if (peor[nivel] > peor[nivelAvisado]) {
    const gb = Math.round((10 * ultimo.libre) / GB) / 10;
    await require('./avisos').anotar(nivel === 'critico' ? 'disco_critico' : 'disco_bajo', { gb });
    logger.warn(
      `Disco de datos ${nivel === 'critico' ? 'casi lleno' : 'con poco espacio'}: quedan ${gb} GB`
    );
  }
  nivelAvisado = nivel;
}

/** El último estado (midiendo si no hay o si tiene más de `maxEdadMs`). */
async function estado({ maxEdadMs = 30 * 1000 } = {}) {
  if (!ultimo || Date.now() - ultimo.cuando > maxEdadMs) await medir();
  return ultimo;
}

/** ¿Está crítico según la última medida? Síncrono: para los sitios que arrancan trabajos. */
const critico = () => ultimo?.nivel === 'critico';

/** Error con el que se rechaza un trabajo pesado con el disco crítico. */
function errorDiscoLleno() {
  const gb = ultimo?.libre !== null && ultimo?.libre !== undefined ? ultimo.libre / GB : 0;
  const error = new Error(
    `El disco de datos está casi lleno (quedan ${Math.round(gb * 10) / 10} GB): libera espacio antes de buscar. El límite se cambia en Ajustes → Sistema.`
  );
  error.status = 507;
  error.codigo = 'disco_lleno';
  error.params = { gb: Math.round(gb * 10) / 10 };
  return error;
}

/** Lanza `disco_lleno` si el disco está crítico (según la última medida). */
function exigirEspacio() {
  if (critico()) throw errorDiscoLleno();
}

/** ¿Es un fallo de disco lleno? (ENOSPC en Node, en el mensaje o en el código) */
function esDiscoLleno(error) {
  return (
    error?.code === 'ENOSPC' || /ENOSPC|no space left on device/i.test(String(error?.message || ''))
  );
}

async function guardarUmbrales(entrada = {}) {
  const u = umbralesDe(entrada);
  await require('./crew').cambiar(d => {
    d.disco = u;
  });
  await medir();
  return ultimo;
}

function arrancar() {
  if (reloj) return;
  medir().catch(() => {});
  reloj = setInterval(() => medir().catch(() => {}), config.disco.cadaMs);
  reloj.unref?.();
}

function parar() {
  clearInterval(reloj);
  reloj = null;
}

/** Para las pruebas. */
function _reiniciar() {
  ultimo = null;
  nivelAvisado = 'ok';
}

module.exports = {
  DEFECTO,
  GB,
  umbralesDe,
  nivelDe,
  medir,
  estado,
  critico,
  exigirEspacio,
  errorDiscoLleno,
  esDiscoLleno,
  guardarUmbrales,
  arrancar,
  parar,
  _reiniciar,
};
