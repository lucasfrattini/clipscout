'use strict';

const crew = require('./crew');
const { palabras } = require('../lib/filtros');

/**
 * «Palabras siempre bloqueadas» (Ajustes → Filtros). Vacío por defecto.
 *
 * Se aplican en TRES sitios, y por eso viven aquí y no en la vista: Buscar (cada resultado llega
 * marcado y la pantalla lo oculta con contador, nunca en silencio), las búsquedas programadas (no
 * se mandan) y cualquier envío a JDownloader (se quitan del envío y se dice cuántos).
 *
 * Se guardan en data/crew.json (`filtros`) y se tienen en memoria: Buscar las consulta en cada
 * tanda de resultados y leer el fichero cada vez sería gastar disco por nada.
 */

let texto = '';
let lista = [];
// Lo que no merece la pena mandar a JDownloader (avances de tiendas, trozos de 30 s): se quita del
// envío y se dice cuántos. `minSegundos` 0 = sin mínimo.
let minSegundos = 90;
let sinAvances = true;
const AVANCE = /(clips_previews|[/_-]prev(iew)?[_./-]|\btrailers?\b|\bteasers?\b|\bpreview\b)/i;

function aplicar(valor) {
  texto = String(valor || '')
    .slice(0, 4000)
    .trim();
  lista = palabras(texto);
}

/** Al arrancar: lo guardado pasa a memoria. */
async function cargar() {
  const d = await crew.datos();
  aplicar(d.filtros?.bloqueadas || '');
  minSegundos = Number.isFinite(d.filtros?.minSegundos) ? d.filtros.minSegundos : 90;
  sinAvances = d.filtros?.sinAvances !== false;
}

function leer() {
  return { bloqueadas: texto, lista: [...lista], minSegundos, sinAvances };
}

/** ¿Hay que dejarlo fuera del envío? 'corto' | 'avance' | null. La duración desconocida no cuenta. */
function descarte({ url = '', title = '', duracion = null } = {}) {
  if (sinAvances && AVANCE.test(`${url} ${title}`)) return 'avance';
  const d = Number(duracion);
  if (
    minSegundos > 0 &&
    duracion !== null &&
    duracion !== undefined &&
    Number.isFinite(d) &&
    d > 0 &&
    d < minSegundos
  ) {
    return 'corto';
  }
  return null;
}

/** Las palabras ya normalizadas, listas para `bloqueadaPor`. */
function bloqueadas() {
  return lista;
}

async function guardar({ bloqueadas: nuevo, minSegundos: min, sinAvances: avances } = {}) {
  if (nuevo !== undefined) aplicar(nuevo);
  if (min !== undefined) minSegundos = Math.max(0, Math.min(3600, Math.round(Number(min) || 0)));
  if (avances !== undefined) sinAvances = Boolean(avances);
  await crew.cambiar(d => {
    d.filtros = { ...(d.filtros || {}), bloqueadas: texto, minSegundos, sinAvances };
  });
  return leer();
}

module.exports = { cargar, leer, guardar, bloqueadas, aplicar, descarte };
