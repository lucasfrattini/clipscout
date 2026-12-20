/**
 * Mantener el dedo en la miniatura de un resultado pasa fotogramas del vídeo (2.43), como en
 * clipkeeper. El servidor los saca del fichero sin descargarlo y tarda unos segundos: no hace falta
 * esperar con el dedo puesto, siguen pasando solos un rato. Con el dedo puesto, moverlo a los lados
 * elige el fotograma.
 */

const ESPERA = 350; // ms con el dedo quieto
const PASO = 650; // ms por fotograma
const DURA = 12000; // ms que siguen pasando al soltar
const SEPARACION = 4; // px entre fotogramas en la tira (services/vistaPrevia.js)
const MAX_GUARDADAS = 20;

const tiras = new Map(); // ficha → Promise<{ img, n, columnas }>

function tiraDe(ficha) {
  if (tiras.has(ficha)) return tiras.get(ficha);
  const p = (async () => {
    const r = await fetch(`/api/vista-previa?url=${encodeURIComponent(ficha)}`, {
      credentials: 'same-origin',
    });
    if (!r.ok) {
      const d = await r.json().catch(() => ({}));
      throw new Error(d.error?.message || d.detail || d.error || r.statusText);
    }
    return {
      // No una imagen «blob:»: la política de contenido solo deja las de este servidor.
      img: await createImageBitmap(await r.blob()),
      n: Number(r.headers.get('X-Fotogramas')) || 1,
      columnas: Number(r.headers.get('X-Columnas')) || 1,
    };
  })();
  tiras.set(ficha, p);
  p.catch(() => tiras.delete(ficha));
  while (tiras.size > MAX_GUARDADAS) tiras.delete(tiras.keys().next().value);
  return p;
}

/** Dónde está el fotograma `i` dentro de la tira. Pura. */
export function recorte({ ancho, alto, n, columnas }, i) {
  const filas = Math.ceil(n / columnas);
  const w = (ancho - SEPARACION * (columnas - 1)) / columnas;
  const h = (alto - SEPARACION * (filas - 1)) / filas;
  return {
    x: (i % columnas) * (w + SEPARACION),
    y: Math.floor(i / columnas) * (h + SEPARACION),
    w,
    h,
  };
}

export function pasarFotogramas(rejilla, { activo, alEmpezar, alSoltar, alFallar }) {
  let dedo = null; // { id, x, y, caja, reloj, puesto }
  let pase = null; // { capa, reloj, fin, ir }

  const quitarPase = () => {
    if (!pase) return;
    clearInterval(pase.reloj);
    clearTimeout(pase.fin);
    pase.capa.remove();
    pase = null;
  };

  async function pasar(caja, ficha) {
    quitarPase();
    const capa = document.createElement('div');
    capa.className = 'buscar__pase buscar__pase--cargando';
    caja.append(capa);
    const este = (pase = { capa, reloj: 0, fin: 0, ir: () => {} });
    let tira;
    try {
      tira = await tiraDe(ficha);
    } catch (error) {
      if (pase === este) {
        quitarPase();
        alFallar(error.message);
      }
      return;
    }
    if (pase !== este) return;
    const { img, n, columnas } = tira;
    const lienzo = document.createElement('canvas');
    const medida = { ancho: img.width, alto: img.height, n, columnas };
    const r0 = recorte(medida, 0);
    lienzo.width = Math.round(r0.w);
    lienzo.height = Math.round(r0.h);
    const dibujo = lienzo.getContext('2d');
    let actual = 0;
    este.ir = i => {
      actual = Math.max(0, Math.min(n - 1, i));
      const r = recorte(medida, actual);
      dibujo.drawImage(img, r.x, r.y, r.w, r.h, 0, 0, lienzo.width, lienzo.height);
    };
    este.n = n;
    capa.classList.remove('buscar__pase--cargando');
    capa.append(lienzo);
    este.ir(0);
    este.reloj = setInterval(() => {
      if (!dedo?.moviendo) este.ir((actual + 1) % n);
    }, PASO);
    if (!dedo) este.fin = setTimeout(quitarPase, DURA);
  }

  const noDesplazar = e => {
    if (e.cancelable) e.preventDefault();
  };
  const soltar = e => {
    if (!dedo || e.pointerId !== dedo.id) return;
    clearTimeout(dedo.reloj);
    rejilla.removeEventListener('touchmove', noDesplazar);
    const puesto = dedo.puesto;
    dedo = null;
    if (!puesto) return;
    if (pase) pase.fin = setTimeout(quitarPase, DURA);
    alSoltar();
  };

  // En captura y sin dejarlo seguir: en la miniatura no empieza la selección múltiple.
  rejilla.addEventListener(
    'pointerdown',
    e => {
      const caja = e.target.closest?.('.buscar__imagen');
      if (!caja || e.pointerType === 'mouse' || !activo()) return;
      const ficha = caja.closest('.buscar__tarjeta')?.dataset.id;
      if (!ficha) return;
      e.stopPropagation();
      const d = (dedo = { id: e.pointerId, x: e.clientX, y: e.clientY, caja });
      d.reloj = setTimeout(() => {
        d.puesto = true;
        // Solo ahora: un `touchmove` no pasivo siempre puesto frena el desplazamiento en iPhone.
        rejilla.addEventListener('touchmove', noDesplazar, { passive: false });
        navigator.vibrate?.(12);
        alEmpezar();
        pasar(caja, ficha);
      }, ESPERA);
    },
    true
  );
  window.addEventListener(
    'pointermove',
    e => {
      if (!dedo || e.pointerId !== dedo.id) return;
      if (!dedo.puesto) {
        if (Math.hypot(e.clientX - dedo.x, e.clientY - dedo.y) > 10) {
          clearTimeout(dedo.reloj);
          dedo = null;
        }
        return;
      }
      if (Math.abs(e.clientX - dedo.x) > 12) dedo.moviendo = true;
      if (!dedo.moviendo || !pase?.n) return;
      const r = dedo.caja.getBoundingClientRect();
      pase.ir(Math.floor(((e.clientX - r.left) / r.width) * pase.n));
    },
    { passive: true }
  );
  window.addEventListener('pointerup', soltar);
  window.addEventListener('pointercancel', soltar);
  // El menú del enlace del navegador saldría justo al mantener.
  rejilla.addEventListener('contextmenu', e => {
    if (dedo) e.preventDefault();
  });
  // Un desplazamiento antes de tiempo era un desplazamiento.
  window.addEventListener(
    'scroll',
    () => {
      if (!dedo || dedo.puesto) return;
      clearTimeout(dedo.reloj);
      dedo = null;
    },
    { passive: true, capture: true }
  );
}
