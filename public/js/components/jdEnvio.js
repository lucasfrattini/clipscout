import { ajustes, fase7, textoError } from '../api.js';
import { el, toast } from '../dom.js';
import { t, texto, atributo } from '../i18n/index.js';
import { carpetaDialog } from './dialog.js';

/**
 * «Enviar a JDownloader», compartido por el Explorador y la vista Vídeos.
 *
 * Al pulsarlo se elige la carpeta de destino: las subcarpetas de la biblioteca de clipkeeper donde
 * descarga JDownloader (con las personas y etiquetas que heredará lo que llegue), o una nueva. Todo
 * lo enviado de una vez va en UN paquete de JDownloader, a esa carpeta.
 *
 * `visibles()` devuelve las URLs que se ven; `origen()` la página analizada si es una sola.
 */
export function createJdEnvio({ visibles, origen = () => '' }) {
  let configurado = false;
  let destinos = null; // null = sin biblioteca de clipkeeper: se escribe la subcarpeta a mano
  let catalogo = {}; // personas y etiquetas de clipkeeper, aunque no tengan carpeta propia
  let ultima = null; // la última carpeta elegida en esta lista (se propone la primera)
  let personas = []; // personas de clipkeeper con alias y su carpeta (C1, fase 7)

  /** Carpeta en dos pasos (qué es → nombre); ver carpetaDialog. */
  function elegirCarpeta(sugerido = '') {
    return carpetaDialog({
      existentes: (destinos || []).map(d => d.carpeta),
      catalogo,
      ultima,
      sugerido,
    });
  }

  /** Para fijar la carpeta de toda una lista («Descargar en»): lo mismo, más «Preguntar cada vez». */
  function nuevaCarpeta(sugerido = '') {
    return carpetaDialog({
      existentes: (destinos || []).map(d => d.carpeta),
      catalogo,
      ultima,
      conPreguntar: true,
      sugerido,
    });
  }

  /** `carpeta` fijada de antemano (p. ej. «Descargar en» del buscador): no se pregunta. */
  async function enviar(
    links,
    { carpeta, regla = null, titulos = [], duraciones = [], termino = '' } = {}
  ) {
    if (links.length === 0) return null;
    const elegido = carpeta !== undefined ? { carpeta, regla } : await elegirCarpeta(termino);
    if (elegido === null) return null;
    ultima = elegido.carpeta.replace(/^\/+|\/+$/g, '');
    try {
      const r = await ajustes.enviarJd({
        links,
        // Los títulos viajan para que las palabras bloqueadas (Ajustes) se apliquen también a
        // ellos en el servidor, no solo a la dirección.
        titulos,
        // NU-1: con la duración y lo buscado, clipkeeper recibe la ficha completa (C2).
        duraciones,
        termino,
        carpeta: ultima,
        origen: origen(),
        regla: elegido.regla,
        // Película: clipkeeper la pasa a su biblioteca de Películas al llegar. También vale la
        // carpeta Movies/… elegida antes («la última», «Descargar en»), que no trae la marca.
        pelicula: Boolean(elegido.pelicula) || /^Movies\//i.test(ultima),
      });
      toast(
        r.carpeta
          ? t('video.jd.enviadosA', { n: r.enviados, carpeta: r.carpeta })
          : t('video.jd.enviados', { n: r.enviados }),
        'success',
        5000
      );
      if (r.directos) toast(t('jd.directos', { n: r.directos }), 'success', 6000);
      if (r.bloqueados) toast(t('jd.bloqueados', { n: r.bloqueados }), 'error', 6000);
      const fuera = (r.descartados?.cortos || 0) + (r.descartados?.avances || 0);
      if (fuera) toast(t('jd.descartados', { n: fuera }), 'info', 6000);
      if (r.regla && !r.regla.ok) {
        toast(t('jd.reglaError', { error: r.regla.error }), 'error', 6000);
      }
      // La carpeta nueva ya existe para la próxima vez
      if (elegido.regla) cargar();
      // Quien llama sabe así que salió (Buscar lo apunta como «ya enviado»).
      return r;
    } catch (error) {
      toast(textoError(error), 'error', 6000);
      return null;
    }
  }

  const boton = el('button', {
    className: 'cg-boton',
    attrs: { type: 'button', hidden: '' },
    on: { click: () => enviar(visibles()) },
  });
  texto(boton, 'video.jd.todos');
  atributo(boton, 'title', 'video.jd.todos.titulo');

  const alCargar = new Set();
  async function cargar() {
    let jd = {};
    try {
      jd = await ajustes.jdownloader();
      configurado = Boolean(jd.url);
    } catch {
      configurado = false;
    }
    destinos = null;
    if (configurado && jd.biblioteca !== null && jd.biblioteca !== undefined) {
      try {
        const d = await ajustes.destinos();
        const b = (d.bibliotecas || []).find(x => x.id === jd.biblioteca);
        destinos = b ? b.carpetas : null;
        catalogo = d.catalogo || {};
      } catch {
        destinos = null;
      }
    }
    personas = [];
    if (configurado) {
      try {
        personas = (await fase7.personas()).personas || [];
      } catch {
        personas = [];
      }
    }
    boton.hidden = !configurado;
    alCargar.forEach(fn => fn());
  }
  cargar();
  window.addEventListener('clipscout:jdownloader', cargar);

  return {
    boton,
    enviar,
    configurado: () => configurado,
    /** Carpetas de clipkeeper (o null) y la última usada, para un «Descargar en» fijo. */
    destinos: () => destinos,
    /** Personas y etiquetas de clipkeeper (para proponer la carpeta sola al buscar). */
    catalogo: () => catalogo,
    /** Personas de clipkeeper (C1): nombre, alias y la carpeta donde están sus vídeos. */
    personas: () => personas,
    nuevaCarpeta,
    /** La ventana de carpeta, sin «Preguntar cada vez» (Recoger). */
    elegirCarpeta,
    ultima: () => ultima,
    /** Avisa cuando se sabe si hay JDownloader (para repintar botones por fila). */
    alCargar: fn => alCargar.add(fn),
  };
}
