'use strict';

const express = require('express');

const errores = require('../lib/errores');
const logger = require('../lib/logger');
const { firmarDatos } = require('../lib/firmaProxy');
const { readProfiles, writeProfiles } = require('../services/profiles');
const fotos = require('../services/fotos');
const personas = require('../services/personas');
const seguir = require('../services/seguir');
const mejorar = require('../services/mejorar');
const mas = require('../services/mas');
const { reenviar } = require('../services/reenviar');
const { recuento } = require('../services/recuento');

/**
 * Fase 7: fotos por persona y completar por persona.
 *
 * - Protocolo (`/api/crew/v1/…`, con la clave de clipscout; clipkeeper con su clave de conexión):
 *   seguir (C4), mejorar calidad (C5), volver a descargar (C6) y recuento (C7). Ver docs/CREW.md.
 * - Interfaz (sesión): personas de clipkeeper, la pestaña Fotos de Buscar y la pantalla «Seguidas».
 */

const router = express.Router();

/** Un manejador async: lo que lanza con `status` < 500 se responde con su frase (SU-10). */
const manejar =
  (fn, codigo = 200) =>
  async (req, res) => {
    try {
      const r = await fn(req, res);
      if (!res.headersSent) res.status(codigo).json(r);
    } catch (error) {
      errores.responder(req, res, error, logger);
    }
  };

function requiereClave(req, res, next) {
  if (!req.clave) {
    return res.status(401).json({
      codigo: 'clave_invalida',
      detail: 'Clave de API incorrecta o ausente (cabecera X-Api-Key).',
    });
  }
  return next();
}

/* ── Protocolo (C4–C7) ──────────────────────────────────────────────── */

const protocolo = express.Router();
protocolo.use(requiereClave);

// C4 · Seguir a una persona
protocolo.post(
  '/seguir',
  manejar(async req => ({ id: (await seguir.seguir(req.body || {})).id }), 201)
);
protocolo.get(
  '/seguir/sitios',
  manejar(() => seguir.sitios())
);
protocolo.get(
  '/seguir',
  manejar(async req => {
    const d = await seguir.listar();
    const tapa = await require('../services/discreto').tapador(req);
    return { ...d, seguidas: d.seguidas.filter(s => !tapa(s.persona, s.alias, s.carpeta)) };
  })
);
protocolo.delete(
  '/seguir/:id',
  manejar(req => seguir.quitar(req.params.id))
);

// C5 · Mejorar calidad
protocolo.post(
  '/mejorar',
  manejar(req => mejorar.iniciar(req.body || {}), 202)
);
protocolo.get(
  '/mejorar/:trabajo',
  manejar(req => mejorar.estado(req.params.trabajo))
);
protocolo.post(
  '/mejorar/:trabajo/enviar',
  manejar(req => mejorar.enviar(req.params.trabajo, req.body || {}))
);

// C6 · Volver a descargar
protocolo.post(
  '/reenviar',
  manejar(req => reenviar(req.body || {}))
);

// C9 · «Más como este» (2.43): buscar por la persona y las etiquetas de un vídeo.
protocolo.post(
  '/mas',
  manejar(req => mas.pedir(req.body || {}), 202)
);
protocolo.get(
  '/mas',
  manejar(() => mas.listar())
);
protocolo.get(
  '/mas/:id/:n.jpg',
  manejar(async (req, res) => {
    const { buffer, contentType } = await mas.miniatura(req.params.id, req.params.n);
    res.set('Content-Type', contentType);
    res.set('Cache-Control', 'private, max-age=86400');
    res.send(buffer);
  })
);
protocolo.post(
  '/mas/:id/enviar',
  manejar(req => mas.enviar(req.params.id, req.body || {}))
);
protocolo.post(
  '/mas/:id/quitar',
  manejar(req => mas.quitar(req.params.id))
);

// C10 · Lo que no llegó: la misma escena desde otro sitio.
protocolo.post(
  '/otro-sitio',
  manejar(req => mas.porOtroSitio(req.body || {}), 202)
);

// C7 · Recuento por término
protocolo.get(
  '/recuento',
  manejar(req => recuento(req.query.termino))
);

// C8 · Lo que está bajando (pantalla «En camino» de clipkeeper): los paquetes de los últimos 14 días
// con su estado, y reintentar lo caído de uno (fichero directo fresco, también por la VPN).
const paquetesJd = require('../services/paquetesJd');
const resumenPaquete = p => ({
  id: p.id,
  nombre: p.nombre,
  carpeta: p.carpeta,
  estado: p.estado,
  contadores: p.contadores || null,
  creado: p.creado,
  terminadoEn: p.terminadoEn || null,
  fichas: (p.fichas || []).length,
  faltan: (p.faltan || []).length,
  caidas: Object.keys(p.caidas || {}).length,
});
protocolo.get(
  '/descargas',
  manejar(async req => {
    if (req.query.revisar === '1') await paquetesJd.revisar().catch(() => {});
    const desde = Date.now() - 14 * 86400 * 1000;
    const lista = (await paquetesJd.listar()).filter(p => (p.creado || 0) >= desde && !p.quitado);
    return { paquetes: lista.map(resumenPaquete) };
  })
);
protocolo.post(
  '/descargas/:id/reintentar',
  manejar(async req => {
    const r = await paquetesJd.revisar({ soloId: req.params.id, forzar: true });
    if (r.revisados === 0) {
      const e = new Error('No existe ese paquete.');
      e.status = 404;
      throw e;
    }
    paquetesJd.arrancar();
    // Si JDownloader tiene la descarga parada (botón «Detener»), lo reintentado no bajaría nunca.
    await paquetesJd.arrancarDescargas().catch(() => {});
    return r;
  })
);
/** «Quitar de la lista» (de «En camino»): `{ids}`. Solo el registro: nada se borra del disco. */
protocolo.post(
  '/descargas/quitar',
  manejar(async req => ({ quitados: await paquetesJd.quitar((req.body || {}).ids) }))
);

/** Borrar de verdad (también lo que está bajando): sale de JDownloader y de la lista. `{ids}`. */
protocolo.post(
  '/descargas/borrar',
  manejar(async req => paquetesJd.borrar((req.body || {}).ids))
);
/** Vaciar JDownloader entero (descargas y capturador) y sacar de la lista lo que no terminó. */
protocolo.post(
  '/descargas/limpiar-jd',
  manejar(async () => paquetesJd.limpiarJd())
);

router.use('/crew/v1', protocolo);

/* ── Interfaz ───────────────────────────────────────────────────────── */

/** Personas de clipkeeper (C1) para «Mandar a una persona» y la carpeta propuesta. */
router.get(
  '/ajustes/personas',
  manejar(req => personas.listar({ q: req.query.q, fresca: req.query.fresca === '1' }))
);

/** FO-1/FO-4: ¿hay dónde buscar fotos? (sitios con plantilla de álbumes o búsqueda web). */
router.get(
  '/fotos/disponible',
  manejar(async () => ({
    sitios: (await fotos.sitiosConAlbumes()).map(s => ({ id: s.id, nombre: s.nombre })),
    web: require('../services/web').webActiva(),
  }))
);

/** FO-1: álbumes de lo buscado, con «¿ya lo tengo?» (FO-5). Portadas firmadas. */
router.get(
  '/fotos/buscar',
  manejar(async req => {
    const q = String(req.query.q || '').trim();
    const { alias } = await personas.aliasDe(q).catch(() => ({ alias: [] }));
    const r = await fotos.buscarAlbumes(q, { web: req.query.web !== '0', alias });
    const tengo = await fotos.yaLoTengo(r.albumes).catch(() => []);
    r.albumes = r.albumes.map((a, i) => ({ ...a, tengo: tengo[i] || null }));
    return firmarDatos(r);
  })
);

/** FO-5 a mano: `{albumes: [{url, n_fotos}]}` → estado de cada uno. */
router.post(
  '/fotos/tengo',
  manejar(async req => ({
    albumes: await fotos.yaLoTengo(
      Array.isArray(req.body?.albumes) ? req.body.albumes.slice(0, 200) : []
    ),
  }))
);

/** FO-2: las fotos de un álbum (para verlas antes de mandar). */
router.get(
  '/fotos/album',
  manejar(async req => {
    const url = String(req.query.url || '');
    if (!/^https?:\/\//i.test(url)) {
      const error = new Error('Falta la dirección del álbum.');
      error.status = 400;
      throw error;
    }
    const r = await fotos.extraerAlbum(url);
    return firmarDatos({ ...r, fotos: r.fotos.map(f => ({ thumbnail: f })) });
  })
);

/** FO-3: «Mandar a una persona» → `{trabajo}`; el progreso en GET …/:id. */
router.post(
  '/fotos/mandar',
  manejar(req => fotos.mandar(req.body || {}), 202)
);
router.get(
  '/fotos/mandar/:id',
  manejar(req => fotos.estado(req.params.id))
);

/** «Seguidas» (C4 desde la interfaz). */
router.get(
  '/seguidas',
  manejar(() => seguir.listar())
);
router.post(
  '/seguidas',
  manejar(req => seguir.seguir(req.body || {}), 201)
);
router.delete(
  '/seguidas/:id',
  manejar(req => seguir.quitar(req.params.id))
);

/**
 * FO-1: plantilla de álbumes de un sitio (Ajustes → Sitios → «⋯»). `id` es su posición (CS-07):
 * se comprueba que sigue siendo el mismo dominio antes de tocarlo.
 */
router.put(
  '/ajustes/sitios-albumes/:id',
  manejar(async req => {
    const id = Number(req.params.id);
    const { dominio = '', albumSearchUrl = '', albumLinkPattern = '' } = req.body || {};
    const perfiles = await readProfiles();
    const perfil = perfiles[id];
    if (!perfil || (dominio && !String(perfil.config.searchUrl || '').includes(dominio))) {
      const error = new Error('Ese sitio ya no existe o cambió: vuelve a abrir Ajustes.');
      error.status = 409;
      throw error;
    }
    const plantilla = String(albumSearchUrl).trim();
    if (
      plantilla &&
      !/^https?:\/\/.+\{(?:q|query|termino|término)(?::(?:slug|guion))?\}/i.test(plantilla)
    ) {
      const error = new Error('La plantilla de álbumes tiene que ser una dirección con {q}.');
      error.status = 400;
      throw error;
    }
    if (String(albumLinkPattern).trim()) {
      require('../lib/pattern').createLinkMatcher(String(albumLinkPattern)); // lanza si no vale
    }
    const config = { ...perfil.config };
    if (plantilla) config.albumSearchUrl = plantilla;
    else delete config.albumSearchUrl;
    if (String(albumLinkPattern).trim()) config.albumLinkPattern = String(albumLinkPattern).trim();
    else delete config.albumLinkPattern;
    perfiles[id] = { ...perfil, config };
    await writeProfiles(perfiles);
    return {
      ok: true,
      albumSearchUrl: config.albumSearchUrl || '',
      albumLinkPattern: config.albumLinkPattern || '',
    };
  })
);

module.exports = router;
