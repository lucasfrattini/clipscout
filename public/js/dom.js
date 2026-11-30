import { t, atributo } from './i18n/index.js';

/**
 * Helpers de DOM.
 *
 * REGLA DEL MÓDULO: nada de innerHTML con datos que vengan del servidor o de
 * páginas scrapeadas. La versión anterior hacía
 *   linksContainer.innerHTML = links.map(l => `<a href="${l}">${l}</a>`)
 * con URLs sacadas de sitios de terceros, así que un href malicioso ejecutaba
 * JavaScript en el navegador del usuario. Todo el texto entra por textContent
 * y todos los atributos por setAttribute.
 */

/** Crea un elemento. `text` siempre se asigna con textContent. */
export function el(tag, { className, text, attrs, children, on } = {}) {
  const node = document.createElement(tag);

  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);

  if (attrs) {
    for (const [key, value] of Object.entries(attrs)) {
      if (value === false || value === null || value === undefined) continue;
      node.setAttribute(key, value === true ? '' : String(value));
    }
  }

  if (on) {
    for (const [event, handler] of Object.entries(on)) {
      node.addEventListener(event, handler);
    }
  }

  if (children) {
    for (const child of [].concat(children)) {
      if (child === null || child === undefined || child === false) continue;
      node.append(child instanceof Node ? child : document.createTextNode(String(child)));
    }
  }

  return node;
}

/**
 * Enlace externo seguro.
 *
 * Además de escapar el texto, filtra el esquema: un href "javascript:..."
 * scrapeado de una página hostil se renderiza como texto plano, no como
 * enlace navegable.
 */
export function safeLink(url, { className, text } = {}) {
  const label = text ?? url;
  const isNavigable = /^https?:\/\//i.test(url);

  if (!isNavigable) {
    return el('span', { className, text: label, attrs: { title: url } });
  }

  return el('a', {
    className,
    text: label,
    attrs: {
      href: url,
      target: '_blank',
      rel: 'noopener noreferrer nofollow',
      title: url,
    },
  });
}

export function clear(node) {
  node.replaceChildren();
}

export function setChildren(node, children) {
  node.replaceChildren(...[].concat(children).filter(Boolean));
}

export function show(node, visible = true) {
  node.hidden = !visible;
}

/** Estado vacío reutilizable. */
/**
 * Estado vacío (SU-UX-018): icono de cg-ui (nombre: «buscar», «reels», «lista»…), título y una frase.
 * Un nombre que cg-ui no conoce se pinta como texto (compatibilidad).
 */
export function emptyState({ icon = 'lista', title, text }) {
  const caja = el('div', { className: 'empty__icon', attrs: { 'aria-hidden': 'true' } });
  if (window.cgIcono) caja.append(window.cgIcono(icon));
  else caja.textContent = '';
  return el('div', {
    className: 'empty',
    children: [
      caja,
      el('p', { className: 'empty__title', text: title }),
      text ? el('p', { className: 'empty__text', text }) : null,
    ],
  });
}

/** Alerta de error o aviso. */
export function alertBox({ variant = 'error', title, body }) {
  return el('div', {
    className: `alert alert--${variant}`,
    attrs: { role: variant === 'error' ? 'alert' : 'status' },
    children: [
      el('div', {
        children: [
          el('div', { className: 'alert__title', text: title }),
          body ? el('div', { className: 'alert__body', text: body }) : null,
        ],
      }),
    ],
  });
}

/** Tarjeta de estadística. */
export function stat(value, label) {
  return el('div', {
    className: 'stat',
    children: [
      el('div', { className: 'stat__value', text: value }),
      el('div', { className: 'stat__label', text: label }),
    ],
  });
}

export function badge(text, variant) {
  return el('span', {
    className: variant ? `badge badge--${variant}` : 'badge',
    text,
  });
}

/** Notificación efímera. */
export function toast(message, variant = 'success', duration = 2600) {
  // Paso 4: los avisos de error que ve la persona quedan también en Errores recientes.
  if (variant === 'error' && typeof window !== 'undefined') {
    import('./estadoApp.js').then(m => m.reportarError('aviso', message)).catch(() => {});
  }
  // Con el paquete común cargado, el aviso es el de las tres apps (abajo, encima de la barra; los
  // errores no se cierran solos). Las páginas sin él (login, bienvenida) siguen con el propio.
  if (typeof window !== 'undefined' && typeof window.cgAviso === 'function') {
    const tipo = variant === 'error' ? 'error' : variant === 'success' ? 'ok' : 'info';
    window.cgAviso(String(message), { tipo, duracion: duration });
    return;
  }
  const container = document.getElementById('toasts');
  if (!container) return;

  const node = el('div', { className: `toast toast--${variant}`, text: message });
  container.append(node);

  setTimeout(() => {
    node.style.opacity = '0';
    node.style.transition = 'opacity 180ms';
    setTimeout(() => node.remove(), 200);
  }, duration);
}

/** Copia texto al portapapeles con fallback para contextos no seguros. */
export async function copyToClipboard(text) {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // se intenta el fallback
  }

  const textarea = el('textarea', { attrs: { readonly: true } });
  textarea.value = text;
  textarea.style.position = 'fixed';
  textarea.style.left = '-9999px';
  document.body.append(textarea);
  textarea.select();

  try {
    const ok = document.execCommand('copy');
    return ok;
  } catch {
    return false;
  } finally {
    textarea.remove();
  }
}

/**
 * Botón de copiar de una sola línea, sin texto.
 *
 * Va solo con icono porque se repite en cada fila: con etiqueta robaría el
 * ancho del enlace, que es lo que el usuario está leyendo. Por eso lleva
 * `aria-label` y `title`: un botón sin texto accesible no lo anuncia ningún
 * lector de pantalla.
 */
export function copyIconButton(value, { labelKey = 'copiar.estaUrl' } = {}) {
  const boton = el('button', {
    className: 'cg-boton cg-boton--icono',
    text: '⧉',
    attrs: { type: 'button' },
    on: {
      click: async clickEvent => {
        // La fila entera puede ser clicable en el futuro; copiar no navega.
        clickEvent.preventDefault();
        clickEvent.stopPropagation();
        const ok = await copyToClipboard(value);
        toast(t(ok ? 'copiar.urlCopiada' : 'copiar.fallo'), ok ? 'success' : 'error');
      },
    },
  });

  atributo(boton, 'aria-label', labelKey);
  atributo(boton, 'title', labelKey);
  return boton;
}

/**
 * Descarga un texto como fichero, sin pasar por el servidor.
 *
 * `tipo` importa para que el sistema operativo y la hoja de cálculo abran el
 * fichero con el programa correcto: un CSV servido como text/plain se abre
 * en un editor de texto.
 */
export function downloadText(filename, text, tipo = 'text/plain') {
  const blob = new Blob([text], { type: `${tipo};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const anchor = el('a', { attrs: { href: url, download: filename } });
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

/**
 * ¿Se puede poner el cursor en un campo al abrir una vista? Solo con ratón: en el móvil, enfocar
 * un campo saca el teclado y el navegador desplaza la página hasta él, así que al entrar la
 * cabecera «se iba sola» hacia arriba.
 */
export function enfocarAlAbrir(campo) {
  if (window.matchMedia?.('(pointer: fine)').matches) campo?.focus();
}
