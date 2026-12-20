'use strict';

const { normalizar } = require('./filtros');
const { calidadDe } = require('./recoger');

/**
 * Nota de un resultado con lo que da `gustos.paraOrdenar()`. Espejo de `puntuar` en
 * public/js/buscarModelo.js (el front se sirve sin empaquetar); tests/orden-mejores.test.js pasa la
 * misma batería por los dos.
 */
function dominioDe(enlace) {
  try {
    return new URL(enlace).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}

const plano = s =>
  normalizar(s)
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

function puntuar(r, orden) {
  const dominio = dominioDe(r.sourceUrl || r.url);
  const texto = ` ${plano(r.title)} `;
  const sitio = orden.sitios?.[dominio];
  let nota = !Number.isFinite(r.relevancia) || r.relevancia >= 80 ? 10 : r.relevancia / 10;
  nota += 4 * (sitio ? sitio.exito : 0.75);
  let mejor = 0;
  let peor = 0;
  for (const g of orden.gustos || []) {
    if (!g.nombres.some(n => texto.includes(` ${n} `))) continue;
    mejor = Math.max(mejor, g.puntos);
    peor = Math.min(peor, g.puntos);
  }
  nota += 2 * (mejor + peor);
  let quitada = 0;
  for (const p of new Set(texto.trim().split(' '))) {
    if (Object.hasOwn(orden.palabras || {}, p)) quitada = Math.min(quitada, orden.palabras[p]);
  }
  return nota + 2 * quitada + (orden.quitados?.[dominio] || 0);
}

/** Lo mismo más la calidad que dice el título: para elegir sola qué se baja. */
const puntuarConCalidad = (r, orden) => puntuar(r, orden) + 0.5 * calidadDe(r);

module.exports = { puntuar, puntuarConCalidad, dominioDe };
