'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const config = require('../config');
const { escribirTextoSync } = require('../lib/ficheroJson');

/**
 * Errores guardados (paso 4 de la estabilización, contrato común en docs/CREW.md).
 *
 * Cada 5xx, excepción sin controlar, trabajo de fondo que falla, fallo de un servicio de fuera y
 * error que ve el usuario en la interfaz se apunta en `<datos>/errores.jsonl`, AGRUPADO: mismo
 * origen + dónde + mensaje = una sola entrada con `veces` y `ultima`. Así Ajustes → Diagnóstico
 * enseña «JDownloader no responde · 37 veces» en vez de 37 líneas, y sobrevive a un reinicio (el
 * registro de texto rota y se pierde).
 *
 * - Como mucho `MAX_ENTRADAS` entradas y `MAX_BYTES` en disco: salen las que hace más que no pasan.
 * - Apuntar NUNCA lanza ni hace esperar a la petición: se guarda en memoria y se escribe al poco
 *   (síncrono y atómico: temporal + rename, un fichero pequeño). Con el disco crítico o tras un
 *   ENOSPC no se escribe (lo que se apunte se queda en memoria hasta que haya sitio).
 * - Todo es local: no sale de este equipo salvo que lo pida otra app conectada con su clave
 *   (`GET /api/crew/v1/errores`) o la persona lo copie para soporte.
 */

const MAX_ENTRADAS = 500;
const MAX_BYTES = 2 * 1024 * 1024;
const MAX_DETALLE = 2000;
const MAX_MENSAJE = 300;
const MAX_DONDE = 160;
const ORIGENES = new Set(['servidor', 'interfaz', 'trabajo', 'servicio']);

let entradas = null; // [{id, fecha, origen, donde, mensaje, detalle, veces, ultima}]
let reloj = null;
let sinDiscoHasta = 0;

const ruta = () => path.join(config.datos.dir, 'errores.jsonl');

function cargar() {
  if (entradas) return entradas;
  entradas = [];
  let texto = '';
  try {
    texto = fs.readFileSync(ruta(), 'utf8');
  } catch {
    return entradas;
  }
  for (const linea of texto.split('\n')) {
    if (!linea.trim()) continue;
    try {
      const e = JSON.parse(linea);
      if (e && typeof e === 'object' && e.mensaje && ORIGENES.has(e.origen)) entradas.push(e);
    } catch {
      // una línea cortada (apagón a medias) no se lleva las demás
    }
  }
  return entradas;
}

const recortar = (texto, max) => {
  const s = String(texto ?? '').trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
};

/** Lo que no debe guardarse nunca, ni siquiera en local: claves, testigos y contraseñas. */
function sinSecretos(texto) {
  return String(texto ?? '')
    .replace(/(\/\/)[^/\s:@]+:[^/\s@]+@/g, '$1***@')
    .replace(/cgc_[A-Za-z0-9_-]+/g, '<clave>')
    .replace(/\b[a-f0-9]{32,}\b/gi, '<clave>')
    .replace(
      /((?:api[_-]?key|x-api-key|clave|token|testigo|password|contrase(?:ñ|n)a|cookie)["'=:\s]+)[^\s"',}&]+/gi,
      '$1<clave>'
    );
}

/**
 * Para lo que llega de la interfaz: las direcciones sin su consulta (`?q=lo buscado`) ni su
 * fragmento, que pueden llevar lo que se escribió.
 */
function sinConsulta(texto) {
  return String(texto ?? '').replace(/(\bhttps?:\/\/[^\s?#"'<>]*)[?#][^\s"'<>)]*/gi, '$1');
}

const idDe = clave => crypto.createHash('sha1').update(clave).digest('hex').slice(0, 12);

/** Deja la lista dentro de los topes: fuera las que hace más que no pasan. */
function ajustarTopes() {
  entradas.sort((a, b) => String(a.ultima).localeCompare(String(b.ultima)));
  if (entradas.length > MAX_ENTRADAS) entradas.splice(0, entradas.length - MAX_ENTRADAS);
  let bytes = entradas.reduce((n, e) => n + Buffer.byteLength(JSON.stringify(e)) + 1, 0);
  while (bytes > MAX_BYTES && entradas.length > 1) {
    bytes -= Buffer.byteLength(JSON.stringify(entradas.shift())) + 1;
  }
}

/**
 * Apunta un error. `origen`: servidor | interfaz | trabajo | servicio. `donde`: la ruta, la tarea
 * o el servicio. `mensaje`: claro, para la persona (`mensajeEn`, el mismo en inglés si se sabe).
 * `detalle`: técnico (se recorta). Nunca lanza.
 */
function anotar({
  origen = 'servidor',
  donde = '',
  mensaje = '',
  mensajeEn = '',
  detalle = '',
} = {}) {
  try {
    if (!ORIGENES.has(origen)) origen = 'servidor';
    const m = recortar(sinSecretos(mensaje), MAX_MENSAJE);
    if (!m) return null;
    const d = recortar(sinSecretos(donde), MAX_DONDE);
    const clave = `${origen}\u0000${d}\u0000${m}`;
    const id = idDe(clave);
    const ahora = new Date().toISOString();
    cargar();
    let e = entradas.find(x => x.id === id);
    if (e) {
      e.veces = (e.veces || 1) + 1;
      e.ultima = ahora;
      if (detalle) e.detalle = recortar(sinSecretos(detalle), MAX_DETALLE);
    } else {
      e = {
        id,
        fecha: ahora,
        origen,
        donde: d,
        mensaje: m,
        ...(mensajeEn ? { mensaje_en: recortar(sinSecretos(mensajeEn), MAX_MENSAJE) } : {}),
        detalle: recortar(sinSecretos(detalle), MAX_DETALLE),
        veces: 1,
        ultima: ahora,
      };
      entradas.push(e);
    }
    ajustarTopes();
    programarEscritura();
    return e;
  } catch {
    return null;
  }
}

function programarEscritura() {
  if (reloj) return;
  reloj = setTimeout(() => {
    reloj = null;
    escribir();
  }, config.errores.escrituraMs);
  reloj.unref?.();
}

/** Escribe ya (temporal + rename). Nunca lanza; con el disco lleno no lo intenta. */
function escribir() {
  if (!entradas) return false;
  if (Date.now() < sinDiscoHasta) return false;
  try {
    if (require('./disco').critico()) return false;
  } catch {
    // sin medida del disco: se intenta igual
  }
  try {
    const texto = entradas.map(e => JSON.stringify(e)).join('\n');
    escribirTextoSync(ruta(), texto ? `${texto}\n` : '');
    return true;
  } catch (error) {
    // Con el disco lleno no se insiste en cada error: un minuto de descanso.
    if (error?.code === 'ENOSPC') sinDiscoHasta = Date.now() + 60 * 1000;
    return false;
  }
}

/** Un trabajo de fondo que falla (búsqueda, programada, copia diaria…). Nunca lanza. */
function anotarTrabajo(donde, mensaje, error) {
  return anotar({
    origen: 'trabajo',
    donde,
    mensaje,
    detalle: String(error?.stack || error?.message || error || ''),
  });
}

/** Los errores, del más reciente al más viejo. `desde`: solo los que pasaron desde esa fecha. */
function listar({ desde = null, limite = 100 } = {}) {
  cargar();
  const tope = Math.max(1, Math.min(Number.parseInt(limite, 10) || 100, MAX_ENTRADAS));
  const fecha = desde ? Date.parse(desde) : Number.NaN;
  const lista = entradas
    .filter(e => !Number.isFinite(fecha) || Date.parse(e.ultima) >= fecha)
    .sort((a, b) => String(b.ultima).localeCompare(String(a.ultima)));
  return { errores: lista.slice(0, tope).map(e => ({ ...e })), total: lista.length };
}

/** Borra la lista (y el fichero). */
function borrar() {
  cargar();
  const n = entradas.length;
  entradas = [];
  clearTimeout(reloj);
  reloj = null;
  escribir();
  return { borrados: n };
}

/** Al apagar: lo pendiente, al disco. */
function vaciar() {
  if (!reloj) return;
  clearTimeout(reloj);
  reloj = null;
  escribir();
}

/** Para las pruebas (otra carpeta de datos). */
function _reiniciar() {
  clearTimeout(reloj);
  reloj = null;
  entradas = null;
  sinDiscoHasta = 0;
}

/**
 * La ruta de una petición sin lo que cambia de una vez a otra (ids, números, lo buscado): así el
 * mismo fallo en `/api/buscar/trabajos/3f2a…` y `/…/9c1b…` es UNA entrada, y no se guarda qué se
 * buscó. Usa la ruta declarada en Express si la hay.
 */
function rutaDe(req) {
  const declarada = req?.route?.path ? `${req.baseUrl || ''}${req.route.path}` : '';
  const base = declarada || String(req?.path || req?.originalUrl || '').split('?')[0];
  const limpia = base
    .split('/')
    .map(t => (/^[0-9a-f-]{8,}$/i.test(t) || /^\d+$/.test(t) || t.length > 40 ? ':id' : t))
    .join('/');
  return `${req?.method || 'GET'} ${limpia}`.slice(0, MAX_DONDE);
}

module.exports = {
  anotar,
  anotarTrabajo,
  listar,
  borrar,
  vaciar,
  escribir,
  rutaDe,
  sinSecretos,
  sinConsulta,
  MAX_ENTRADAS,
  MAX_BYTES,
  _reiniciar,
};
