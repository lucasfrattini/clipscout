// Auditoría de pantalla (como la sonda del recorrido manual del paso 1): se pasa en CADA pantalla
// visitada y anota lo que un usuario vería mal. Falla si hay:
//   - errores de consola o excepciones de la página no esperados, respuestas 5xx de la app;
//   - desborde horizontal de la página;
//   - botones o enlaces con el texto cortado;
//   - controles sin nombre accesible;
//   - menús u hojas abiertas que se salen de la pantalla, o con un botón tapado por otra cosa;
//   - textos técnicos crudos («Cannot read», «undefined», «NaN», «[object», trazas, claves i18n
//     sin traducir, «{variable}» sin rellenar);
//   - más de `maxNodos` nodos en la página.
// Las excepciones son explícitas: una lista de { regla, patron, motivo } por recorrido o por
// pantalla. Nada de silenciar una regla entera.

import fs from 'node:fs';

/** Las claves de verdad de los diccionarios, para reconocer una clave que se coló sin traducir. */
const CLAVES_I18N = [
  ...new Set(
    ['es', 'en'].flatMap(idioma =>
      [
        ...fs
          .readFileSync(new URL(`../../public/js/i18n/${idioma}.js`, import.meta.url), 'utf8')
          .matchAll(/^\s*'([a-zA-Z0-9_.]+)':/gm),
      ].map(m => m[1])
    )
  ),
];

/** Lo que se mira dentro de la página. Devuelve { regla: [detalles] }. */
function revisarEnPagina({ maxNodos, claves }) {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const visible = e => {
    const r = e.getBoundingClientRect();
    const s = getComputedStyle(e);
    // checkVisibility: también lo que está dentro de un <details> cerrado o con content-visibility.
    if (
      e.checkVisibility &&
      !e.checkVisibility({ visibilityProperty: true, opacityProperty: true })
    )
      return false;
    return (
      r.width > 0 &&
      r.height > 0 &&
      s.visibility !== 'hidden' &&
      s.display !== 'none' &&
      Number(s.opacity) > 0.05
    );
  };
  const nombreCorto = e => {
    const t = (e.getAttribute('aria-label') || e.innerText || e.getAttribute('title') || '')
      .trim()
      .replace(/\s+/g, ' ')
      .slice(0, 40);
    const c = (typeof e.className === 'string' ? e.className : '')
      .trim()
      .split(/\s+/)
      .slice(0, 2)
      .join('.');
    return `${e.tagName.toLowerCase()}${c ? '.' + c : ''}${t ? ` «${t}»` : ''}`;
  };
  // Dentro de un contenedor inerte u oculto a los lectores no cuenta (está detrás de una hoja).
  const tapado = e => Boolean(e.closest('[inert], [aria-hidden="true"]'));
  const r = {};

  // Desborde horizontal.
  const doc = document.documentElement;
  r.desborde =
    doc.scrollWidth > vw + 1 ? [`la página mide ${doc.scrollWidth} px de ancho en ${vw}`] : [];

  // Controles: sin nombre y con el texto cortado.
  const controles = [
    ...document.querySelectorAll(
      'button, a[href], [role=button], [role=tab], [role=menuitem], input:not([type=hidden]), select, textarea, summary'
    ),
  ].filter(e => visible(e) && !tapado(e) && !e.classList.contains('skip-link'));
  const nombreAccesible = e => {
    const directo =
      (e.getAttribute('aria-label') || '').trim() || (e.getAttribute('title') || '').trim();
    if (directo) return directo;
    const por = e.getAttribute('aria-labelledby');
    if (por) {
      const t = por
        .split(/\s+/)
        .map(id => document.getElementById(id)?.textContent || '')
        .join(' ')
        .trim();
      if (t) return t;
    }
    if (['INPUT', 'SELECT', 'TEXTAREA'].includes(e.tagName)) {
      if (e.labels && [...e.labels].some(l => l.textContent.trim())) return 'etiqueta';
      if ((e.getAttribute('placeholder') || '').trim()) return e.getAttribute('placeholder');
      if (['submit', 'button'].includes(e.type) && e.value) return e.value;
      return '';
    }
    if ((e.innerText || '').trim()) return e.innerText.trim();
    if (e.querySelector('img[alt]:not([alt=""]), svg title, svg[aria-label]')) return 'imagen';
    return '';
  };
  // Sin texto no hay por dónde reconocerlo: se da su HTML y la clase de su contenedor.
  const huella = e =>
    `${e.outerHTML.slice(0, 110)} en .${String(e.parentElement?.className || '').split(' ')[0]}`;
  r.sinNombre = [...new Set(controles.filter(e => !nombreAccesible(e)).map(huella))].slice(0, 10);
  const cortados = [];
  for (const e of controles) {
    if (
      !['BUTTON', 'A'].includes(e.tagName) &&
      e.getAttribute('role') !== 'button' &&
      e.getAttribute('role') !== 'tab'
    )
      continue;
    // El propio control o un texto suyo que recorta (overflow distinto de visible) y no cabe.
    const candidatos = [e, ...e.querySelectorAll('span, strong, small, b')];
    for (const c of candidatos) {
      const s = getComputedStyle(c);
      if (!(c.innerText || '').trim()) continue;
      // Texto solo para lectores de pantalla (1×1 px recortado): no se ve, no puede «cortarse».
      if (c.clientWidth <= 2 || c.clientHeight <= 2) continue;
      const recorta =
        s.overflow !== 'visible' || s.overflowX !== 'visible' || s.textOverflow === 'ellipsis';
      if (recorta && c.scrollWidth > c.clientWidth + 2 && c.clientWidth > 0) {
        cortados.push(`${nombreCorto(e)} (${c.clientWidth} < ${c.scrollWidth})`);
        break;
      }
    }
  }
  r.cortados = [...new Set(cortados)].slice(0, 10);

  // Menús, hojas y diálogos abiertos: enteros dentro de la pantalla (K1: menú 293 px por arriba).
  // Solo lo que flota encima (una lista de resultados con role=listbox no es un menú), y no lo que
  // se está cerrando (la animación de salida baja la hoja por debajo del borde a propósito).
  const flota = e =>
    e.matches('cg-hoja, cg-dialogo, dialog') ||
    ['fixed', 'absolute'].includes(getComputedStyle(e).position);
  const abiertos = [
    ...document.querySelectorAll(
      'cg-hoja[abierta], cg-dialogo, dialog[open], [role=menu], [role=dialog], [role=listbox]'
    ),
  ].filter(e => visible(e) && flota(e) && !e.closest('.cg-cerrando'));
  r.fueraDePantalla = abiertos
    .map(e => {
      const b = e.getBoundingClientRect();
      const fijo =
        ['fixed', 'sticky'].includes(getComputedStyle(e).position) ||
        e.closest('cg-hoja, cg-dialogo, dialog');
      const malo = b.left < -2 || b.right > vw + 2 || b.top < -2 || (fijo && b.bottom > vh + 2);
      return malo
        ? `${nombreCorto(e).slice(0, 60)} [${Math.round(b.left)},${Math.round(b.top)} → ${Math.round(b.right)},${Math.round(b.bottom)}] en ${vw}×${vh}`
        : null;
    })
    .filter(Boolean);

  // Botones de una hoja o un diálogo abiertos tapados por otra cosa (un aviso encima del botón de
  // confirmar: se toca el aviso y no pasa nada).
  r.tapados = [];
  for (const caja of abiertos) {
    for (const e of caja.querySelectorAll('button, a[href], input, select')) {
      if (!visible(e)) continue;
      const b = e.getBoundingClientRect();
      const cx = b.left + b.width / 2;
      const cy = b.top + b.height / 2;
      if (cx < 0 || cy < 0 || cx > vw || cy > vh) continue;
      const arriba = document.elementFromPoint(cx, cy);
      if (
        arriba &&
        !e.contains(arriba) &&
        !arriba.contains(e) &&
        !caja.contains(arriba) &&
        !(e.tagName === 'INPUT' && arriba.closest('label'))
      ) {
        r.tapados.push(`${nombreCorto(e)} ← ${nombreCorto(arriba)}`);
      }
    }
  }
  r.tapados = [...new Set(r.tapados)].slice(0, 8);

  // Textos técnicos crudos a la vista.
  const texto = document.body.innerText || '';
  const raros = new Set();
  for (const m of texto.matchAll(
    /\b(undefined|NaN|null|Invalid Date)\b|\[object [A-Za-z]+\]|Cannot read propert|is not a function|is not defined|Unexpected token|TypeError|ReferenceError|SyntaxError|ECONNREFUSED|ENOSPC|at [\w.$<>]+ \([^)]*:\d+:\d+\)/g
  )) {
    raros.add(m[0]);
  }
  for (const linea of texto.split('\n')) {
    const l = linea.trim();
    // Clave de traducción suelta: solo si el texto ES una clave real de los diccionarios. Adivinar
    // por la forma («a.b») marcaba los dominios de los sitios de verdad («algo.tv») en el primer
    // despliegue real de la 2.35.0.
    if (claves.includes(l)) raros.add(`clave i18n: ${l}`);
    if (/\{[a-zA-Z_]+\}/.test(l) && l.length < 160 && !/\{q\}/.test(l))
      raros.add(`sin rellenar: ${l.slice(0, 80)}`);
  }
  r.textosCrudos = [...raros].slice(0, 10);

  // Tamaño del DOM.
  const nodos = document.getElementsByTagName('*').length;
  r.nodos = nodos > maxNodos ? [`${nodos} nodos (máximo ${maxNodos})`] : [];
  r._nodos = nodos;
  r._controles = controles.length;
  return r;
}

const REGLAS = [
  'consola',
  'excepcion',
  'http5xx',
  'desborde',
  'cortados',
  'sinNombre',
  'fueraDePantalla',
  'tapados',
  'textosCrudos',
  'nodos',
];

/**
 * Engancha a una página los oyentes de consola, excepciones y respuestas, y da `auditar(nombre)`.
 * `base`: la URL de la app (los 5xx que cuentan son los suyos). `excepciones`: [{ regla, patron,
 * motivo }] válidas para todo el recorrido; cada auditoría puede añadir las suyas.
 */
export function crearAuditor({
  pagina,
  base,
  salida,
  excepciones = [],
  maxNodos = 3000,
  registro = console.log,
}) {
  let eventos = [];
  const problemas = [];
  pagina.on('console', m => {
    if (m.type() !== 'error') return;
    const t = m.text();
    // Los recursos que fallan ya se ven como respuesta (y un 401/404 esperado no es un error).
    if (/Failed to load resource/.test(t)) return;
    eventos.push({ regla: 'consola', detalle: t.slice(0, 300) });
  });
  pagina.on('pageerror', e =>
    eventos.push({ regla: 'excepcion', detalle: String(e?.message || e).slice(0, 300) })
  );
  pagina.on('response', r => {
    if (r.status() >= 500 && r.url().startsWith(base)) {
      eventos.push({
        regla: 'http5xx',
        detalle: `${r.status()} ${r.request().method()} ${r.url().slice(base.length, base.length + 120)}`,
      });
    }
  });

  const exento = (regla, detalle, extra) =>
    [...excepciones, ...extra].find(
      x =>
        x.regla === regla &&
        (x.patron instanceof RegExp ? x.patron.test(detalle) : detalle.includes(x.patron))
    );

  /**
   * Revisa la pantalla actual, guarda su captura y apunta los problemas (no lanza: se juntan y el
   * recorrido falla al final con la lista entera). Devuelve los problemas de esta pantalla.
   */
  async function auditar(
    nombre,
    { excepciones: extra = [], paginaCompleta = false, esperaMs = 250 } = {}
  ) {
    await pagina.waitForTimeout(esperaMs); // que acaben las transiciones (hojas, marcas)
    let r;
    try {
      r = await pagina.evaluate(revisarEnPagina, { maxNodos, claves: CLAVES_I18N });
    } catch (error) {
      r = { excepcion: [`no se pudo revisar: ${error.message}`] };
    }
    const deEsta = [];
    for (const ev of eventos) {
      if (!exento(ev.regla, ev.detalle, extra)) deEsta.push(ev);
    }
    eventos = [];
    for (const regla of REGLAS) {
      for (const detalle of r[regla] || []) {
        if (!exento(regla, detalle, extra)) deEsta.push({ regla, detalle });
      }
    }
    if (salida) {
      await pagina
        .screenshot({ path: `${salida}/${nombre}.png`, fullPage: paginaCompleta })
        .catch(() => {});
    }
    for (const p of deEsta) problemas.push({ pantalla: nombre, ...p });
    registro(
      `  · ${nombre}: ${r._nodos ?? '?'} nodos, ${r._controles ?? '?'} controles${deEsta.length ? ` — ${deEsta.length} PROBLEMA(S)` : ''}`
    );
    for (const p of deEsta) registro(`      ✗ [${p.regla}] ${p.detalle}`);
    return deEsta;
  }

  /** Lo pendiente (eventos llegados después de la última pantalla) y la lista de problemas. */
  function cerrar() {
    for (const ev of eventos)
      if (!exento(ev.regla, ev.detalle, [])) problemas.push({ pantalla: '(al final)', ...ev });
    eventos = [];
    return problemas;
  }

  return { auditar, cerrar, problemas };
}
