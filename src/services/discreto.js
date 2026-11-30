'use strict';

/**
 * Modo discreto: lo decide clipkeeper (sus personas ocultas). clipscout solo tapa, en lo que lista
 * (historial de búsquedas, seguidas y búsquedas programadas), lo que nombra a esas personas o sus
 * alias. Con la cortina abierta (cabecera `X-Ver-Todo: 1`, tres toques en la cabecera) se ve todo.
 * Sin clipkeeper, o si no responde, no se tapa nada: clipscout no sabe de privacidad por su cuenta.
 */

const crew = require('./crew');

const VIDA_MS = 60 * 1000;
let cache = { hasta: 0, nombres: [] };

const norm = s =>
  String(s || '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '');

/** Nombres ocultos (normalizados, sin espacios), guardados un minuto. */
async function nombresOcultos() {
  if (Date.now() < cache.hasta) return cache.nombres;
  let nombres = [];
  try {
    const { conexiones = [] } = await crew.leer();
    const destino = conexiones.find(c => c.app === 'clipkeeper' && c.activa);
    if (destino) {
      const r = await crew.llamar(`${destino.url}/api/crew/v1/discreto`, {
        headers: { 'X-Api-Key': destino.api_key },
      });
      if (r.status === 200) {
        const d = await r.json();
        if (d.activo) nombres = (d.personas || []).map(norm).filter(n => n.length >= 3);
      }
    }
  } catch {
    nombres = [];
  }
  cache = { hasta: Date.now() + VIDA_MS, nombres };
  return nombres;
}

function verTodo(req) {
  return req?.get?.('X-Ver-Todo') === '1';
}

/** Filtro para una petición: `(texto…) => true` si lo nombrado es de una persona oculta. */
async function tapador(req) {
  if (verTodo(req)) return () => false;
  const nombres = await nombresOcultos();
  if (!nombres.length) return () => false;
  return (...textos) => {
    const t = textos.flat().map(norm).join('|');
    return nombres.some(n => t.includes(n));
  };
}

function olvidar() {
  cache = { hasta: 0, nombres: [] };
}

module.exports = { tapador, nombresOcultos, olvidar, norm };
