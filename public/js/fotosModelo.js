/**
 * Lógica pura de la hoja «Fotos» (sin DOM), para poder probarla en Node.
 */

/**
 * A quién se manda el álbum. Con la lista de clipkeeper, solo la persona ELEGIDA en el selector:
 * el valor vacío («Elige a quién») no es nadie. Antes `Number('')` daba 0 y el botón ofrecía
 * mandarlo a la primera de la lista sin que nadie la eligiera (S1 del recorrido).
 *
 * @param {object} c
 * @param {boolean} c.conectado       clipkeeper contestó con su lista
 * @param {object[]} c.personas       la lista de clipkeeper
 * @param {string} c.valorSelect      el valor del selector ('' = sin elegir; si no, el índice)
 * @param {string} c.textoLibre       lo escrito a mano cuando no hay lista
 * @returns {{nombre: string, carpeta?: string, carpeta_fotos?: string, biblioteca_id?: number}|null}
 */
export function personaDe({ conectado, personas, valorSelect, textoLibre }) {
  if (!conectado || !personas?.length) {
    const nombre = String(textoLibre || '').trim();
    return nombre ? { nombre } : null;
  }
  const valor = String(valorSelect ?? '');
  if (!/^\d+$/.test(valor)) return null;
  const p = personas[Number(valor)];
  if (!p?.nombre) return null;
  return {
    nombre: p.nombre,
    carpeta: p.carpeta || `People/${p.nombre}`,
    carpeta_fotos: p.carpeta_fotos,
    biblioteca_id: p.biblioteca_id,
  };
}
