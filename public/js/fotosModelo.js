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

const plano = s =>
  String(s || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

/**
 * ¿El álbum lleva el nombre completo de la persona (o uno de sus alias)? Todas las palabras en su
 * título o en su dirección, o el nombre escrito junto («anaperez»): el mismo criterio que Recoger.
 * Lo que no lo lleva no se elige solo (30/11: un álbum titulado solo con parte del nombre puede ser
 * suyo o de otra persona; eso lo decide quien mira). Pura.
 */
export function albumLlevaNombre(album, nombres) {
  let ruta = '';
  try {
    ruta = decodeURIComponent(new URL(album?.url || '').pathname);
  } catch {
    ruta = '';
  }
  const texto = ` ${plano(`${album?.titulo || ''} ${ruta}`)} `;
  const junto = texto.replace(/ /g, '');
  return (nombres || []).some(n => {
    const partes = plano(n).split(' ').filter(Boolean);
    if (!partes.length) return false;
    if (partes.every(p => texto.includes(` ${p} `))) return true;
    return partes.length >= 2 && junto.includes(partes.join(''));
  });
}
