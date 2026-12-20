/**
 * Modelo de la pantalla Buscar (CS-22): lo que decide QUÉ se ve de lo encontrado, sin DOM ni
 * estado propio. Vivía como funciones sueltas dentro de `createBuscarView` (una función de más de
 * 2.000 líneas) y no se podía probar; ahora la vista le pasa su estado y pinta lo que sale.
 * Pruebas en `tests/fase4-buscar-modelo.test.js`.
 */

import { contieneAlguna, normalizar, textoDe } from './filtros.js';
import { plegarAlbumes } from './albumes.js';

/**
 * Qué escribió la persona en la caja única: un enlace (se sacan sus vídeos), un dominio suelto
 * («ejemplo.com»: se ofrece agregarlo como sitio) o un nombre / una palabra (se busca en todos).
 */
const ES_ENLACE = /^(?:https?:\/\/\S+|(?:www\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}\/\S+)$/i;
const ES_DOMINIO = /^(?:www\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}\/?$/i;

export function tipoDeEntrada(texto) {
  const partes = texto.trim().split(/\s+/).filter(Boolean);
  if (partes.length === 0) return 'palabra';
  // Uno o varios enlaces (como en la antigua pestaña Vídeos): se sacan sus vídeos.
  if (partes.every(p => ES_ENLACE.test(p))) return 'enlace';
  if (partes.length === 1 && ES_DOMINIO.test(partes[0])) return 'dominio';
  return 'palabra';
}

/** Un nombre legible a partir de la dirección (para lo que llega sin título). */
export function nombreDeUrl(url) {
  try {
    const ultimo = decodeURIComponent(new URL(url).pathname.split('/').filter(Boolean).pop() || '');
    return ultimo
      .replace(/\.[a-z0-9]{2,4}$/i, '')
      .replace(/[-_.]+/g, ' ')
      .trim();
  } catch {
    return '';
  }
}

/** La ficha de un resultado (lo que se descarga y se compara con la biblioteca). */
export const enlaceDe = r => r.sourceUrl || r.url;

/** Texto normalizado de cada resultado, calculado una sola vez. */
export function crearTextoNormal() {
  const textos = new WeakMap();
  return r => {
    if (!textos.has(r)) textos.set(r, textoDe(r));
    return textos.get(r);
  };
}

/* ── «Mejores primero» (2.43) ─────────────────────────────────────────── */

export function dominioDeUrl(enlace) {
  try {
    return new URL(enlace).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}

/**
 * Nota de un resultado con lo que da `GET /api/buscar/orden`. Espejo de `src/lib/puntuar.js`
 * (tests/orden-mejores.test.js pasa la misma batería por los dos).
 */
export function puntuar(r, orden) {
  const dominio = dominioDeUrl(enlaceDe(r));
  const texto = ` ${normalizar(r.title)
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()} `;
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

/**
 * Lo ya pintado se queda donde está y lo que llega va detrás: mientras se recorre la lista, una
 * tanda nueva no mueve lo que está debajo del dedo. `lugares`: r.url → posición. Pura.
 */
export function respetarLugares(lista, lugares) {
  if (!lugares?.size) return lista;
  const viejos = lista.filter(r => lugares.has(r.url));
  viejos.sort((a, b) => lugares.get(a.url) - lugares.get(b.url));
  return [...viejos, ...lista.filter(r => !lugares.has(r.url))];
}

/**
 * Filtros de la lista: deciden qué se MUESTRA, nunca qué se busca.
 * @typedef {object} Filtros
 * @property {boolean} ocultarTengo      lo que ya está en la biblioteca (CS-41)
 * @property {boolean} ocultarEnviados   lo ya mandado a JDownloader (CS-N7)
 * @property {Map|Set} enBiblioteca      fichas que ya están en clipkeeper
 * @property {Map|Set} enviados          fichas ya enviadas
 * @property {Set<string>} [sitiosFallan] dominios cuyas descargas fallan más de la mitad
 * @property {string[]} contener         alguna de estas frases (normalizadas)
 * @property {string[]} excluir          ninguna de estas
 * @property {boolean} soloFrase         la frase exacta, seguida
 * @property {string} idioma             '' = cualquiera
 * @property {number} minDuracion        minutos; 0 = cualquiera
 * @property {(r: object) => string} textoNormal
 */

/** Por qué un resultado no se muestra (o null). El orden es el de las explicaciones. */
export function motivoOculto(r, f) {
  if (r.bloqueada) return 'bloqueada';
  if (f.ocultarTengo && f.enBiblioteca.has(enlaceDe(r))) return 'tengo';
  if (f.ocultarEnviados && f.enviados.has(enlaceDe(r))) return 'enviado';
  if (f.sitiosFallan?.has(dominioDeUrl(enlaceDe(r)))) return 'falla';
  if (f.excluir.length && contieneAlguna(f.textoNormal(r), f.excluir)) return 'excluir';
  if (f.contener.length && !contieneAlguna(f.textoNormal(r), f.contener)) return 'contener';
  // Sin dato (un enlace pegado no tiene término) no se oculta: no se sabe.
  if (f.soloFrase && r.frase === false) return 'frase';
  if (f.idioma && r.idioma && r.idioma !== 'dudoso' && r.idioma !== f.idioma) return 'idioma';
  if (
    f.minDuracion &&
    !(Number.isFinite(r.durationSeconds) && r.durationSeconds >= f.minDuracion * 60)
  ) {
    return 'duracion';
  }
  return null;
}

/**
 * Orden elegido ('mejores' | 'llegada' | 'relevancia' | 'duracion'). Los que no tienen el dato van siempre al
 * final (la misma regla que la lista del Explorador); el orden de llegada desempata, así la lista
 * no baila con cada tanda.
 */
export function ordenar(lista, orden, nota = null) {
  if (orden === 'llegada') return lista;
  if (orden === 'mejores' && !nota) return lista; // aún sin datos con qué puntuar
  const valor = r =>
    orden === 'mejores'
      ? nota(r)
      : orden === 'relevancia'
        ? r.relevancia
        : Number.isFinite(r.durationSeconds)
          ? r.durationSeconds
          : null;
  return lista
    .map((r, i) => ({ r, i, v: valor(r) }))
    .sort((a, b) => {
      const sa = Number.isFinite(a.v);
      const sb = Number.isFinite(b.v);
      if (sa !== sb) return sa ? -1 : 1;
      return (sa && b.v - a.v) || a.i - b.i;
    })
    .map(x => x.r);
}

/**
 * Repetido = el MISMO vídeo (mismo fichero, p. ej. hallado por la búsqueda propia y por la web) o
 * una copia que detecta el servidor (`copias`: url → { representante }). Se queda el primero; los
 * vídeos distintos de un mismo álbum NO lo son. Nunca se borra nada: es una vista.
 */
export function esCopia(r, copias) {
  const c = copias.get(r.url);
  return Boolean(c && c.representante !== r.url);
}
export function plegarRepetidos(lista, copias) {
  const vistas = new Set();
  return lista.filter(r => {
    if (esCopia(r, copias) || vistas.has(r.url)) return false;
    vistas.add(r.url);
    return true;
  });
}

/**
 * Una sola pasada por pintado (CS-14): ordenar, quedarse con la pestaña, filtrar, plegar repetidos
 * y álbumes. Devuelve la lista de lo visible (`lista`), lo que se pinta (`pintar`: con «Ver
 * ocultos», también lo oculto), el motivo de cada uno, los ocultos por motivo y cuántos se
 * plegaron.
 *
 * @param {object[]} resultados todo lo encontrado, en orden de llegada
 * @param {object} e  { orden, nota(r), lugares, enPestana(r), filtros: Filtros, ocultarRepetidos, copias,
 *                      albumesAbiertos, verOcultos }
 */
export function calcularLista(resultados, e) {
  const base = respetarLugares(ordenar(resultados, e.orden, e.nota), e.lugares).filter(e.enPestana);
  const motivos = new Map(base.map(r => [r, motivoOculto(r, e.filtros)]));
  const sinOcultos = base.filter(r => !motivos.get(r));
  const plegar = lista => (e.ocultarRepetidos ? plegarRepetidos(lista, e.copias) : lista);
  const plegada = plegar(sinOcultos);
  const conAlbumes = plegarAlbumes(plegada, e.albumesAbiertos);
  let pintar = conAlbumes.lista;
  let albumes = conAlbumes.albumes;
  if (e.verOcultos) {
    const todos = plegarAlbumes(plegar(base), e.albumesAbiertos);
    pintar = todos.lista;
    albumes = todos.albumes;
  }
  const ocultos = new Map();
  for (const m of motivos.values()) if (m) ocultos.set(m, (ocultos.get(m) || 0) + 1);
  return {
    lista: conAlbumes.lista,
    pintar,
    albumes,
    motivos,
    ocultos,
    repetidos: sinOcultos.length - plegada.length,
    enAlbumes: plegada.length - conAlbumes.lista.length,
  };
}

/** «Los N primeros» de la selección: los tamaños que tiene sentido ofrecer para `total`. */
export const tamanosPrimeros = total => [5, 10, 20, 50].filter(n => n < total);

/**
 * ¿Lleva lo buscado? La misma regla que «Recoger» en el servidor (lib/recoger.js `llevaNombre`):
 * sin relevancia (un enlace pegado) se da por bueno; si no, todas las palabras (80 o más).
 */
export const llevaElNombre = r => !Number.isFinite(r?.relevancia) || r.relevancia >= 80;

/**
 * ¿Lo buscado tiene forma de nombre de persona? (dos a cinco palabras de letras). La misma regla
 * que `pareceNombre` de lib/recoger.js en el servidor, para cuando aún no ha contestado. Pura.
 */
export function pareceNombre(termino) {
  const t = String(termino || '').trim();
  if (!t || /^https?:\/\//i.test(t)) return false;
  const partes = t.split(/\s+/);
  return (
    partes.length >= 2 && partes.length <= 5 && partes.every(p => /^[\p{L}][\p{L}'’.-]*$/u.test(p))
  );
}

/**
 * S3: reparte lo de «Descargar todo» (`enlaces`, ya sin lo que tengo ni lo enviado) entre lo que
 * lleva el nombre y lo que no. `dividir` es true cuando el botón grande solo debe ofrecer lo que
 * lo lleva (lo demás va aparte, en «⋯», y se confirma):
 * - si lo buscado es una persona (`persona`: de clipkeeper o con forma de nombre), en cuanto UNO
 *   no lo lleva. El 30/11, «Sky Bri» con la mayoría bien mandó 152 fichas, muchas de otras
 *   personas que solo compartían «Sky»;
 * - si no, cuando la MAYORÍA no lo lleva (2.34.0).
 * Pura.
 */
export function repartirPorNombre(lista, enlaces, conNombre = null, { persona = false } = {}) {
  // 2.34.1: con `conNombre` (los enlaces que el servidor da por buenos con el criterio exacto de
  // Recoger: nombre y alias, sobre la búsqueda entera) manda eso; sin él (búsqueda aún en marcha),
  // la relevancia de cada resultado.
  const lleva = new Map();
  for (const r of lista) {
    const k = enlaceDe(r);
    const si = conNombre ? conNombre.has(k) || conNombre.has(r.url) : llevaElNombre(r);
    lleva.set(k, Boolean(lleva.get(k)) || si);
  }
  const con = [];
  const sin = [];
  for (const e of enlaces) (lleva.get(e) === false ? sin : con).push(e);
  // Si ninguno lo lleva no se divide: el botón grande sigue siendo «Descargar todo (N)», con aviso.
  const ninguno = con.length === 0 && sin.length > 0;
  const dividir = !ninguno && (persona ? sin.length > 0 : sin.length > con.length);
  return { con, sin, dividir, ninguno };
}
