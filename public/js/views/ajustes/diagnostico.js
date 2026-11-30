/**
 * Ajustes → Diagnóstico (estabilización 3): los servicios de fuera (paso 3) y los errores
 * recientes (paso 4). Junto a ellas, en la misma sección, las tarjetas de siempre (comprobaciones,
 * registro e informe; espacio en disco), que siguen en sistema.js.
 *
 * Abrir esta pantalla NO prueba nada: enseña lo que el servidor ya sabe por el uso. «Probar» sí,
 * servicio a servicio. Todo con `el()` (sin innerHTML).
 */
import { sistema, textoError } from '../../api.js';
import { confirmDialog } from '../../components/dialog.js';
import { copyToClipboard, el, toast } from '../../dom.js';
import { idiomaActual, t, tp } from '../../i18n/index.js';
import { fechaHora } from '../../unaMano.js';

const tarjeta = ({ id, titulo, hint, cuerpo }) =>
  el('section', {
    className: 'card',
    attrs: id ? { id } : undefined,
    children: [
      el('div', {
        className: 'card__header',
        children: [
          el('h3', { className: 'card__title', text: titulo }),
          hint ? el('p', { className: 'card__hint', text: hint }) : null,
        ],
      }),
      el('div', { className: 'card__body', children: cuerpo }),
    ],
  });

const boton = (texto, onClick, clase = 'cg-boton') =>
  el('button', {
    className: clase,
    attrs: { type: 'button' },
    text: texto,
    on: { click: onClick },
  });

// Icono y texto (no solo color) por estado.
const MARCA = { ok: '✓', falla: '✕', sin_configurar: '–', desactivado: '○', comprobando: '…' };

/** Un «Ver detalle» plegado con lo técnico (para soporte), si lo hay. */
function plegado(texto) {
  if (!texto) return null;
  return el('details', {
    className: 'cs-plegado',
    children: [
      el('summary', { text: t('servicios.verDetalle') }),
      el('pre', { className: 'cs-plegado__pre', text: texto }),
    ],
  });
}

/* ── Paso 3: servicios ───────────────────────────────────────────────── */

export function tarjetaServicios() {
  const lista = el('ul', { className: 'cs-servicios', attrs: { 'aria-live': 'polite' } });
  const estado = el('p', {
    className: 'field__hint',
    attrs: { role: 'status' },
    text: t('servicios.cargando'),
  });

  function fila(s) {
    const mal = s.estado === 'falla';
    const probar = boton(t('servicios.probar'), async () => {
      probar.disabled = true;
      probar.textContent = t('servicios.probando');
      try {
        const nuevo = await sistema.probarServicio(s.id);
        if (nuevo) nodo.replaceWith(fila(nuevo));
        window.dispatchEvent(new CustomEvent('clipscout:servicios'));
      } catch (error) {
        toast(textoError(error), 'error', 6000);
        probar.disabled = false;
        probar.textContent = t('servicios.probar');
      }
    });
    const puedeProbar = !['sin_configurar', 'desactivado'].includes(s.estado) || s.id === 'disco';
    const cuando =
      mal && s.ultimo_ok
        ? t('servicios.ultimoOk', { cuando: fechaHora(s.ultimo_ok, idiomaActual()) })
        : '';
    const nodo = el('li', {
      className: `cs-servicio cs-servicio--${s.estado}`,
      attrs: { 'data-servicio': s.id },
      children: [
        el('span', {
          className: 'cs-servicio__marca',
          attrs: { 'aria-hidden': 'true' },
          text: MARCA[s.estado] || '·',
        }),
        el('div', {
          className: 'cs-servicio__texto',
          children: [
            el('div', {
              className: 'cs-servicio__cabeza',
              children: [
                el('strong', { text: s.nombre }),
                el('span', {
                  className: 'cs-servicio__estado',
                  text: s.estado_texto || t(`servicios.estado.${s.estado}`),
                }),
              ],
            }),
            el('span', { className: 'field__hint', text: s.para_que }),
            s.detalle ? el('span', { className: 'cs-servicio__detalle', text: s.detalle }) : null,
            s.que_se_pierde && s.estado !== 'ok'
              ? el('span', {
                  className: 'cs-servicio__pierde',
                  text: `${t('servicios.pierde')} ${s.que_se_pierde}`,
                })
              : null,
            s.como_arreglarlo && s.estado !== 'ok'
              ? el('span', {
                  className: 'cs-servicio__arreglo',
                  text: `${t('servicios.arreglo')} ${s.como_arreglarlo}`,
                })
              : null,
            cuando ? el('span', { className: 'field__hint', text: cuando }) : null,
            plegado(mal ? s.detalle_tecnico : ''),
            el('div', {
              className: 'cs-servicio__acciones',
              children: [
                puedeProbar ? probar : null,
                s.accion && s.estado !== 'ok'
                  ? el('a', {
                      className: 'cg-boton cg-boton--fantasma',
                      attrs: { href: s.accion.ruta },
                      text: s.accion.texto,
                    })
                  : null,
              ],
            }),
          ],
        }),
      ],
    });
    return nodo;
  }

  async function cargar() {
    try {
      const { servicios } = await sistema.servicios();
      lista.replaceChildren(...servicios.map(fila));
      const mal = servicios.filter(s => s.estado === 'falla').length;
      estado.textContent = mal ? tp('servicios.resumenMal', mal) : t('servicios.resumenBien');
    } catch (error) {
      estado.textContent = textoError(error);
    }
  }
  cargar();
  return tarjeta({
    id: 'ajustes-servicios',
    titulo: t('servicios.titulo'),
    hint: t('servicios.hint'),
    cuerpo: [estado, lista],
  });
}

/* ── Paso 4: errores recientes ───────────────────────────────────────── */

const ORIGEN = o => t(`errores.origen.${o}`);

/** El texto para soporte: una línea por error, con su detalle técnico. */
function textoParaCopiar(errores) {
  return errores
    .map(
      e =>
        `${e.ultima} · ${e.origen} · ${e.donde || '—'} · ${e.mensaje} · ×${e.veces}${
          e.detalle ? `\n  ${String(e.detalle).replace(/\n/g, '\n  ')}` : ''
        }`
    )
    .join('\n');
}

export function tarjetaErrores() {
  const lista = el('ul', { className: 'cs-errores' });
  const estado = el('p', {
    className: 'field__hint',
    attrs: { role: 'status' },
    text: t('servicios.cargando'),
  });
  let ultimos = [];
  const copiar = boton(t('errores.copiar'), async () => {
    const ok = await copyToClipboard(textoParaCopiar(ultimos));
    toast(ok ? t('errores.copiados') : t('errores.noCopiados'), ok ? 'success' : 'info');
  });
  const borrar = boton(t('errores.borrar'), async () => {
    const si = await confirmDialog({
      titleKey: 'errores.borrar.titulo',
      bodyKey: 'errores.borrar.texto',
      variant: 'danger',
    });
    if (!si) return;
    try {
      await sistema.borrarErrores();
      await cargar();
    } catch (error) {
      toast(textoError(error), 'error', 6000);
    }
  });

  copiar.hidden = true;
  borrar.hidden = true;

  function fila(e) {
    const mensaje = idiomaActual() === 'en' && e.mensaje_en ? e.mensaje_en : e.mensaje;
    return el('li', {
      className: 'cs-error',
      children: [
        el('div', {
          className: 'cs-error__cabeza',
          children: [
            el('strong', { text: mensaje }),
            e.veces > 1
              ? el('span', { className: 'cs-error__veces', text: tp('errores.veces', e.veces) })
              : null,
          ],
        }),
        el('span', {
          className: 'field__hint',
          text: [fechaHora(e.ultima, idiomaActual()), ORIGEN(e.origen), e.donde]
            .filter(Boolean)
            .join(' · '),
        }),
        plegado(e.detalle),
      ],
    });
  }

  async function cargar() {
    try {
      const { errores } = await sistema.errores(100);
      ultimos = errores;
      lista.replaceChildren(...errores.map(fila));
      estado.textContent = errores.length ? tp('errores.hay', errores.length) : t('errores.vacio');
      copiar.hidden = errores.length === 0;
      borrar.hidden = errores.length === 0;
    } catch (error) {
      estado.textContent = textoError(error);
    }
  }
  cargar();
  return tarjeta({
    id: 'ajustes-errores',
    titulo: t('errores.titulo'),
    hint: t('errores.hint'),
    cuerpo: [
      estado,
      lista,
      el('div', { className: 'ajustes-acciones', children: [copiar, borrar] }),
    ],
  });
}
