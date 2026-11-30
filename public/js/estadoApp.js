/**
 * Estabilización 3, lo que la interfaz hace sola en segundo plano:
 *
 * - Paso 4: los fallos de la interfaz (window.onerror, promesas sin manejar y los avisos de error
 *   que ve la persona) se mandan a `POST /api/errores/interfaz`, para que queden en Ajustes →
 *   Diagnóstico → Errores recientes. Solo el mensaje, la pantalla (#/buscar) y la traza: nunca lo
 *   escrito en un formulario. Con tope (10 por minuto y sin repetir el mismo en un minuto).
 * - Paso 3: si un servicio que se usa a diario (JDownloader, clipkeeper, el proxy, el navegador,
 *   el disco) está en «falla», una banda discreta arriba con «Ver servicios». Pregunta al servidor
 *   lo que ya sabe (no prueba nada) al arrancar y cada 5 minutos.
 */
import { t } from './i18n/index.js';

const CABECERAS = { 'Content-Type': 'application/json', 'X-Clipgeist': '1' };

/* ── Paso 4: errores de la interfaz ──────────────────────────────────── */

let enviados = [];
const recientes = new Map(); // mensaje → cuándo se mandó
let mandando = false;

/** Manda un fallo de la interfaz (sin esperar; nunca lanza ni genera otro fallo). */
export function reportarError(tipo, mensaje, detalle = '') {
  try {
    const texto = String(mensaje || '').slice(0, 300);
    if (!texto || mandando) return;
    const ahora = Date.now();
    enviados = enviados.filter(x => ahora - x < 60000);
    if (enviados.length >= 10) return;
    if (ahora - (recientes.get(texto) || 0) < 60000) return;
    recientes.set(texto, ahora);
    enviados.push(ahora);
    mandando = true;
    fetch('/api/errores/interfaz', {
      method: 'POST',
      headers: CABECERAS,
      body: JSON.stringify({
        tipo,
        mensaje: texto,
        // Solo la pantalla: la dirección entera puede llevar lo buscado.
        donde: String(location.hash || '#/')
          .split('?')[0]
          .slice(0, 60),
        detalle: String(detalle || '').slice(0, 2000),
      }),
      keepalive: true,
    })
      .catch(() => {})
      .finally(() => {
        mandando = false;
      });
  } catch {
    mandando = false;
  }
}

export function iniciarReporteErrores() {
  window.addEventListener('error', e => {
    // Un recurso que no carga (una miniatura) también dispara «error», sin `message`: no cuenta.
    if (!e.message) return;
    reportarError('error', e.message, e.error?.stack || `${e.filename || ''}:${e.lineno || ''}`);
  });
  window.addEventListener('unhandledrejection', e => {
    const r = e.reason;
    // Parar algo a mano (AbortError) no es un fallo.
    if (r?.name === 'AbortError') return;
    reportarError('promesa', r?.message || String(r), r?.stack || '');
  });
}

/* ── Paso 3: aviso de servicios en «falla» ───────────────────────────── */

const CLAVE_VISTO = 'cs-servicios-visto';
let banda = null;

function pintarBanda(caidos) {
  const firma = caidos
    .map(s => s.id)
    .sort()
    .join(',');
  let visto = '';
  try {
    visto = sessionStorage.getItem(CLAVE_VISTO) || '';
  } catch {
    visto = '';
  }
  if (!caidos.length || visto === firma) {
    banda?.remove();
    banda = null;
    return;
  }
  if (!banda) {
    banda = document.createElement('div');
    banda.className = 'aviso-cifrado aviso-servicios';
    banda.setAttribute('role', 'status');
    document.getElementById('main')?.prepend(banda);
  }
  const texto = document.createElement('span');
  texto.textContent =
    caidos.length === 1
      ? t('servicios.banda.uno', { nombre: caidos[0].nombre })
      : t('servicios.banda.varios', { lista: caidos.map(s => s.nombre).join(', ') });
  const ver = document.createElement('a');
  ver.className = 'cg-boton';
  ver.href = '#/ajustes/diagnostico';
  ver.textContent = t('servicios.ver');
  const cerrar = document.createElement('button');
  cerrar.type = 'button';
  cerrar.className = 'cg-boton cg-boton--fantasma';
  cerrar.textContent = t('aviso.cerrar');
  cerrar.addEventListener('click', () => {
    try {
      sessionStorage.setItem(CLAVE_VISTO, firma);
    } catch {
      /* solo esta vez */
    }
    banda?.remove();
    banda = null;
  });
  banda.replaceChildren(texto, ver, cerrar);
}

/** Lo que ya sabe el servidor (sin pruebas): los servicios diarios en «falla». */
export async function revisarServicios() {
  try {
    const r = await fetch('/api/servicios', { headers: CABECERAS });
    if (!r.ok) return [];
    const { servicios = [] } = await r.json();
    const caidos = servicios.filter(s => s.diario && s.estado === 'falla');
    pintarBanda(caidos);
    return servicios;
  } catch {
    return [];
  }
}

export function iniciarAvisoServicios() {
  revisarServicios();
  setInterval(revisarServicios, 5 * 60 * 1000);
  // Tras «Probar» en Ajustes la banda se pone al día sin esperar.
  window.addEventListener('clipscout:servicios', () => revisarServicios());
}

/**
 * Paso 3, «dilo ahí mismo»: si el servicio `id` está en «falla» según lo que ya sabe el servidor,
 * pone en `nodo` la frase `texto` y «Ver servicios»; si no, lo vacía. Nunca lanza.
 */
export async function notaServicio(nodo, id, texto) {
  try {
    const r = await fetch('/api/servicios', { headers: CABECERAS });
    const { servicios = [] } = r.ok ? await r.json() : {};
    const s = servicios.find(x => x.id === id);
    if (!s || s.estado !== 'falla') {
      nodo.replaceChildren();
      nodo.hidden = true;
      return false;
    }
    const frase = document.createElement('span');
    frase.textContent = texto;
    const ver = document.createElement('a');
    ver.href = '#/ajustes/diagnostico';
    ver.textContent = t('servicios.ver');
    nodo.replaceChildren(frase, ver);
    nodo.classList.add('cs-aviso-servicio');
    nodo.hidden = false;
    return true;
  } catch {
    return false;
  }
}
