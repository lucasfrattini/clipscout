'use strict';

const config = require('../config');
const logger = require('../lib/logger');
const { AppError } = require('../lib/errors');
const errores = require('../lib/errores');

/** 404 para rutas de API no reconocidas. */
function notFoundHandler(req, res, next) {
  if (req.path.startsWith('/api/')) {
    return next(new AppError(`Ruta no encontrada: ${req.path}`, 404, 'NOT_FOUND'));
  }
  return next();
}

/**
 * Manejador de errores unificado. Formato (SU-10): `{codigo, detail, params}` más los campos de
 * antes (`error`, `code`), que `formatoErrores` completa. Lo no previsto (una excepción que no es
 * AppError, o un AppError 500) sale como `error_interno` con un identificador corto que también
 * queda en el registro: con él se encuentra la traza sin enseñarla al cliente.
 */
// eslint-disable-next-line no-unused-vars -- Express identifica el handler por aridad
function errorHandler(error, req, res, next) {
  const isAppError = error instanceof AppError;
  // express.json() marca así un cuerpo ilegible o demasiado grande.
  const deExpress = !isAppError && Number(error?.status) >= 400 && Number(error?.status) < 500;
  const statusCode = isAppError ? error.statusCode : deExpress ? Number(error.status) : 500;

  if (!res.headersSent && errores.esDiscoLleno(error)) {
    logger.warn(`${req.method} ${req.path} → 507: disco lleno (${error.message})`);
    errores.guardar(req, 'El disco de datos está lleno.', String(error?.message || ''));
    return errores.respuestaDiscoLleno(res);
  }

  if (res.headersSent) {
    if (statusCode >= 500) {
      logger.error(`${req.method} ${req.path} → ${statusCode}`, error);
      errores.guardar(req, 'La respuesta se cortó por un error.', String(error?.stack || error));
    }
    return res.end();
  }

  if (statusCode === 500 || (!isAppError && !deExpress)) {
    const id = errores.nuevoId();
    errores.apuntar('error_interno', id);
    logger.error(`[${id}] ${req.method} ${req.path} → 500`, error);
    errores.guardar(
      req,
      errores.MENSAJE_INTERNO,
      `ref. ${id}\n${String(error?.stack || error?.message || error)}`
    );
    const body = {
      codigo: 'error_interno',
      detail: `Error interno (ref. ${id}).`,
      params: { id },
      code: 'INTERNAL_ERROR',
    };
    // La traza solo se expone fuera de producción
    if (config.env !== 'production') body.stack = error?.stack;
    return res.status(500).json(body);
  }

  // S14: un AppError es un fallo previsto (el sitio no da la miniatura, el gestor no responde):
  // una línea sin traza. Las miniaturas que un sitio no da son tantas y tan normales que van a
  // nivel debug (antes, 106 trazas enteras en el registro).
  const linea = `${req.method} ${req.path} → ${statusCode}: ${error.message}`;
  // Paso 4: los 5xx previstos (el gestor no responde, el navegador no arranca) también se guardan.
  // Una miniatura que el sitio de fuera ya no da (o no es imagen) no es un fallo de esta app: no
  // cuenta como error guardado (contaría contra «7 días sin errores» por algo que no se arregla aquí).
  const deFuera =
    isAppError && (error.code === 'THUMBNAIL_UNAVAILABLE' || error.code === 'NOT_AN_IMAGE');
  if (statusCode > 500 && !deFuera) {
    errores.guardar(req, error.message, `${statusCode} ${error.code || ''}`);
  }
  if (deFuera) logger.debug(linea);
  else if (statusCode > 500 && !isAppError) logger.error(linea, error);
  else logger.warn(linea);

  const body = isAppError
    ? error.toJSON()
    : { error: 'Petición no válida.', code: error.type === 'entity.too.large' ? 'TOO_LARGE' : '' };
  if (!body.code) delete body.code;
  if (isAppError && error.codigo) body.codigo = error.codigo;
  if (isAppError && error.params) body.params = error.params;
  // CS-18: `detail` = `error`, así quien leyera uno u otro sigue funcionando.
  body.detail = body.error;
  return res.status(statusCode).json(body);
}

module.exports = { errorHandler, notFoundHandler };
