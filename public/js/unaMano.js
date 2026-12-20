/**
 * Piezas puras de la interfaz «cómoda con una mano» (fase 3). Sin DOM, para probarlas en Node
 * (tests/fase3-interfaz.test.js).
 */

/** Ajustes en 5 secciones (Diagnóstico desde 2.36); las direcciones viejas (#/ajustes/sitios…) siguen llevando a su sitio. */
/** Mismos grupos, nombres y orden en las cuatro apps de Clipgeist (clipgeist-suite/contrato/AJUSTES.md). */
export const SECCIONES_AJUSTES = [
  'busqueda',
  'descargas',
  'conexiones',
  'seguridad',
  'general',
  'apariencia',
  'servicios',
  'copia',
  'diagnostico',
  'acerca',
];
export const GRUPO_AJUSTES = {
  busqueda: 'propio',
  descargas: 'propio',
  conexiones: 'clipgeist',
  seguridad: 'cuenta',
  general: 'sistema',
  apariencia: 'sistema',
  servicios: 'sistema',
  copia: 'sistema',
  diagnostico: 'sistema',
  acerca: 'sistema',
};
// Direcciones de antes (2.36 y anteriores) → la sección de ahora.
const SECCION_VIEJA = {
  ...Object.fromEntries(SECCIONES_AJUSTES.map(s => [s, s])),
  sitios: 'busqueda',
  jdownloader: 'descargas',
  clipgeist: 'conexiones',
  sistema: 'general',
  errores: 'diagnostico',
};

/** La sección de Ajustes que corresponde a lo pedido en la dirección ('' = ninguna: el índice). */
export function seccionAjustes(pedida) {
  return SECCION_VIEJA[String(pedida || '').toLowerCase()] || '';
}

/** Actividad: tres pestañas. Lo viejo de Ajustes (paquetes, programadas) también lleva aquí. */
export const PESTANAS_ACTIVIDAD = ['busquedas', 'descargas', 'programadas', 'avisos'];
export function pestanaActividad(pedida) {
  return PESTANAS_ACTIVIDAD.includes(pedida) ? pedida : PESTANAS_ACTIVIDAD[0];
}

const LOCALES = /^(localhost|127(?:\.\d{1,3}){3}|0\.0\.0\.0|\[?::1\]?|host\.docker\.internal)$/i;

/**
 * Dirección de otra app de Clipgeist tal como hay que abrirla DESDE ESTE NAVEGADOR. Las conexiones
 * se guardan como las ve el servidor («http://localhost:8096», o el nombre del contenedor), y
 * desde el móvil eso apunta al propio teléfono. Si la guardada es local o un nombre sin dominio,
 * se cambia por la máquina desde la que se está viendo clipscout (mismo protocolo y puerto).
 */
export function urlDeApp(guardada, hostActual, { cifrada = false } = {}) {
  let url;
  try {
    url = new URL(guardada);
  } catch {
    return guardada;
  }
  const host = url.hostname;
  const actual = String(hostActual || '');
  // `cifrada`: esta página va por https en su puerto de siempre (un proxy delante de las cuatro), así
  // que las otras están en el mismo nombre y también cifradas.
  if (cifrada && actual && url.protocol === 'http:' && (host === actual || /^[\d.]+$/.test(host))) {
    url.hostname = actual;
    url.protocol = 'https:';
    return url.href;
  }
  if (!actual || LOCALES.test(actual)) return url.href;
  const sinDominio = !host.includes('.') && !host.includes(':') && !host.startsWith('[');
  if (!LOCALES.test(host) && !sinDominio) return url.href;
  url.hostname = actual;
  return url.href;
}

/**
 * «Descargar todo»: lo que se ve, una vez cada ficha, SIN lo que ya tienes en la biblioteca ni lo
 * que ya mandaste (CS-41, CS-N7), aunque se estén mostrando.
 */
export function paraDescargarTodo(lista, { tengo = new Map(), enviados = new Map() } = {}) {
  const fuera = enlace => tengo.has(enlace) || enviados.has(enlace);
  const r = [];
  const vistos = new Set();
  for (const item of lista) {
    const enlace = item.sourceUrl || item.url;
    if (!enlace || vistos.has(enlace) || fuera(enlace)) continue;
    vistos.add(enlace);
    r.push(enlace);
  }
  return r;
}

/** Fecha corta para «Enviado el 12 nov.» en el idioma de la interfaz. */
export function fechaCorta(ms, idioma = 'es') {
  try {
    return new Date(ms).toLocaleDateString(idioma, { day: 'numeric', month: 'short' });
  } catch {
    return '';
  }
}

/**
 * SU-UX-021: fecha y hora para listas, en el idioma de la interfaz y sin segundos: «hace 5 min»,
 * «hace 2 h» si es de las últimas 24 h; si no, «23/11, 22:26» (con año solo si no es el actual).
 */
export function fechaHora(valor, idioma = 'es') {
  const d = new Date(valor);
  if (Number.isNaN(d.getTime())) return '';
  const seg = (Date.now() - d.getTime()) / 1000;
  try {
    if (seg >= 0 && seg < 86400) {
      const rtf = new Intl.RelativeTimeFormat(idioma, { numeric: 'auto', style: 'short' });
      if (seg < 60) return rtf.format(0, 'second');
      if (seg < 3600) return rtf.format(-Math.round(seg / 60), 'minute');
      return rtf.format(-Math.round(seg / 3600), 'hour');
    }
    const mismoAno = d.getFullYear() === new Date().getFullYear();
    return d.toLocaleString(idioma, {
      day: '2-digit',
      month: '2-digit',
      ...(mismoAno ? {} : { year: '2-digit' }),
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return d.toLocaleString();
  }
}

/**
 * S10 / G3: agrupa los elementos SEGUIDOS con la misma clave (p. ej. 16 paquetes con el mismo
 * nombre, uno por vídeo, o 20 avisos de «paquete terminado» seguidos). Una clave nula no agrupa.
 * Conserva el orden. Pura.
 */
export function agruparSeguidos(lista, clave) {
  const grupos = [];
  for (const x of lista || []) {
    const k = clave(x);
    const ultimo = grupos[grupos.length - 1];
    if (ultimo && k !== null && k !== undefined && ultimo.clave === k) ultimo.items.push(x);
    else grupos.push({ clave: k, items: [x] });
  }
  return grupos;
}

/**
 * S2: qué cuenta enseñar de un paquete enviado a JDownloader, sin «0 de 0». Devuelve la clave de
 * i18n, si es plural (`tp`) y sus parámetros. Pura.
 *   · con enlaces en JDownloader: «3 de 4 terminados»
 *   · ya fuera de JDownloader (lo quitó al terminar): «4 enlaces» con las últimas cifras vistas
 *   · incompleto: cuántas fichas no llegaron
 *   · sin cifras (filas antiguas): cuántas fichas se mandaron
 */
export function cuentaPaquete(p) {
  const c = p?.contadores || null;
  const fichas = Number(p?.fichas) || 0;
  if (p?.estado === 'incompleto' && p.faltan > 0) {
    return { clave: 'aj.paq.cuenta.faltan', plural: false, params: { n: p.faltan, total: fichas } };
  }
  if (c && c.total > 0 && !c.desaparecido) {
    return {
      clave: 'aj.paq.cuenta',
      plural: false,
      params: { hechos: c.terminados || 0, total: c.total },
    };
  }
  if (c && c.desaparecido && (c.vistos || c.total) > 0) {
    return { clave: 'aj.paq.cuenta.fuera', plural: true, n: c.vistos || c.total, params: {} };
  }
  if (fichas > 0) return { clave: 'aj.paq.cuenta.fichas', plural: true, n: fichas, params: {} };
  return null;
}

/**
 * S4: qué decir en «Recoger» de lo que ya está en clipkeeper, sin contradecir a la lista (que
 * decía «47 ya los tienes» mientras Recoger decía «No tienes nada de…»: clipkeeper no tenía a esa
 * persona como ficha, pero sí vídeos con su nombre). Devuelve { clave, params }. Pura.
 */
export function textoTengoRecoger(p, enLista = 0) {
  const ck = p?.clipkeeper || {};
  const nombre = p?.nombre || '';
  const persona = (ck.personas || [])[0];
  const tengo = (p?.descartes?.tengo || 0) + (p?.descartes?.papelera || 0);
  if (!ck.conectado) return { clave: 'recoger.sinClipkeeper', params: {} };
  if (persona) {
    return { clave: 'recoger.tienes', params: { n: persona.videos, nombre: persona.nombre } };
  }
  if (!ck.disponible) return { clave: 'recoger.clipkeeperAntiguo', params: {} };
  if (ck.total > 0) return { clave: 'recoger.tienesConNombre', params: { n: ck.total, nombre } };
  if (tengo > 0) return { clave: 'recoger.tienesAlgunos', params: { n: tengo } };
  // La lista ya marcó algunos como «ya lo tienes» (por título): no se dice «nada».
  if (enLista > 0) return { clave: 'recoger.tienesSinFicha', params: { n: enLista, nombre } };
  return { clave: 'recoger.tienesNada', params: { nombre } };
}
