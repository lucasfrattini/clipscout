'use strict';

/**
 * Estabilización 3 (contratos comunes de Clipgeist, docs/CREW.md):
 *
 * - Paso 3: `GET /api/servicios` dice el estado de cada servicio de fuera SIN llamar a nada (sale
 *   de lo que pasó al usarlos y sobrevive al reinicio); `POST /api/servicios/{id}/probar` prueba
 *   con tope de tiempo. Sin configurar, se dice qué se pierde y cómo activarlo.
 * - Paso 4: errores guardados en <datos>/errores.jsonl, agrupados, con topes, sin secretos; los de
 *   la interfaz con límite; `GET|DELETE /api/errores` y `GET /api/crew/v1/errores` (protocolo).
 *
 * Todo contra servidores falsos en 127.0.0.1: nada sale de este equipo.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clipscout-estab3-'));
process.env.DATA_DIR = dir;
process.env.CREW_PATH = path.join(dir, 'crew.json');
process.env.PROFILES_PATH = path.join(dir, 'profiles.json');
process.env.BROWSER_ENABLED = 'false';
process.env.SERVICIOS_GUARDAR_MS = '10';
process.env.ERRORES_ESCRITURA_MS = '10';
process.env.ERRORES_INTERFAZ_POR_MINUTO = '5';
process.env.SERVICIOS_PROBAR_MS = '1500';

const ADMIN = '0123456789abcdef0123456789abcdef';
const ENTRADA = 'cgc_entrada-de-clipkeeper-para-llamarnos';
const sha = t => crypto.createHash('sha256').update(t).digest('hex');

// JDownloader falso que se puede «apagar» (no contesta: tiempo agotado).
let jdMudo = false;
const jd = http.createServer((req, res) => {
  if (jdMudo) return; // sin respuesta: la petición se queda colgada
  const ruta = req.url.split('?')[0];
  res.end(JSON.stringify({ data: ruta === '/config/get' ? '/descargas' : 1 }));
});

fs.writeFileSync(
  process.env.CREW_PATH,
  JSON.stringify({
    api_key: ADMIN,
    instancia: 'clipscout',
    conexiones: [
      {
        id: 1,
        app: 'clipkeeper',
        nombre: 'clipkeeper',
        url: 'http://127.0.0.1:9',
        api_key: 'cgc_la-que-usamos',
        activa: true,
        entradas: [{ h: sha(ENTRADA), creada: '2026-11-10T09:00:00.000Z' }],
      },
    ],
  })
);
fs.writeFileSync(process.env.PROFILES_PATH, JSON.stringify({ profiles: [] }));

const config = require('../src/config');
const { createApp } = require('../src/app');
const servicios = require('../src/services/servicios');
const guardados = require('../src/services/erroresGuardados');

let srv;
let base;
const pedir = (ruta, opciones = {}) =>
  fetch(`${base}${ruta}`, {
    ...opciones,
    headers: { 'X-Api-Key': ADMIN, 'Content-Type': 'application/json', ...opciones.headers },
  });

test.before(async () => {
  config.crew.timeoutMs = 800;
  await new Promise(r => jd.listen(0, '127.0.0.1', r));
  srv = createApp().listen(0, '127.0.0.1');
  await new Promise(r => srv.once('listening', r));
  base = `http://127.0.0.1:${srv.address().port}`;
});

test.after(() => {
  servicios.parar();
  srv.closeAllConnections?.();
  srv.close();
  jd.closeAllConnections?.();
  jd.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const servicio = async (id, idioma = 'es') => {
  const r = await pedir('/api/servicios', { headers: { 'Accept-Language': idioma } });
  assert.equal(r.status, 200);
  const { servicios: lista } = await r.json();
  return lista.find(s => s.id === id);
};

test('servicios: la lista y el contrato; sin configurar dice qué se pierde y cómo activarlo', async () => {
  const r = await pedir('/api/servicios');
  const { servicios: lista } = await r.json();
  const ids = lista.map(s => s.id);
  for (const id of [
    'jdownloader',
    'searxng',
    'proxy',
    'clipkeeper',
    'navegador',
    'sitios',
    'actualizaciones',
    'disco',
  ]) {
    assert.ok(ids.includes(id), `falta ${id}`);
  }
  for (const s of lista) {
    for (const campo of [
      'id',
      'nombre',
      'estado',
      'para_que',
      'detalle',
      'que_se_pierde',
      'como_arreglarlo',
      'ultimo_ok',
      'ultimo_error',
      'accion',
    ]) {
      assert.ok(campo in s, `${s.id} sin ${campo}`);
    }
    assert.ok(
      ['ok', 'falla', 'sin_configurar', 'desactivado', 'comprobando'].includes(s.estado),
      `${s.id}: ${s.estado}`
    );
  }
  const jdS = lista.find(s => s.id === 'jdownloader');
  assert.equal(jdS.estado, 'sin_configurar');
  assert.match(jdS.como_arreglarlo, /Ajustes → Descargas/);
  assert.deepEqual(jdS.accion, {
    texto: 'Abrir ajustes de descargas',
    ruta: '#/ajustes/descargas',
  });
  const sx = lista.find(s => s.id === 'searxng');
  assert.equal(sx.estado, 'sin_configurar');
  assert.ok(sx.que_se_pierde, 'dice qué se pierde');
  assert.equal(lista.find(s => s.id === 'navegador').estado, 'desactivado');
  assert.equal(lista.find(s => s.id === 'proxy').estado, 'desactivado');
  assert.equal(lista.find(s => s.id === 'sitios').estado, 'sin_configurar');
  // En inglés, los textos en inglés.
  const en = await servicio('jdownloader', 'en');
  assert.match(en.como_arreglarlo, /Settings → Downloads/);
});

test('servicios: abrir la pantalla no llama a nada; el estado sale del uso y del «Probar»', async () => {
  const jdUrl = `http://127.0.0.1:${jd.address().port}`;
  await pedir('/api/ajustes/jdownloader', {
    method: 'PUT',
    body: JSON.stringify({ url: jdUrl, autostart: false }),
  });
  // Guardar una dirección nueva prueba en segundo plano: se espera a que acabe.
  for (let i = 0; i < 50 && (await servicio('jdownloader')).estado !== 'ok'; i++) {
    await new Promise(r => setTimeout(r, 20));
  }
  const ok = await servicio('jdownloader');
  assert.equal(ok.estado, 'ok');
  assert.ok(ok.ultimo_ok);
  assert.equal(ok.que_se_pierde, null, 'si funciona, nada de «qué se pierde»');

  // JDownloader deja de contestar: abrir la pantalla NO lo nota (no llama)…
  jdMudo = true;
  let llamadas = 0;
  jd.on('request', () => (llamadas += 1));
  assert.equal((await servicio('jdownloader')).estado, 'ok');
  assert.equal(llamadas, 0, 'GET /api/servicios no llama al gestor');
  // …«Probar» sí, con tope de tiempo, y queda en «falla» con el porqué.
  const t0 = Date.now();
  const r = await pedir('/api/servicios/jdownloader/probar', { method: 'POST', body: '{}' });
  assert.equal(r.status, 200);
  const mal = await r.json();
  assert.ok(Date.now() - t0 < 4000, 'no cuelga');
  assert.equal(mal.estado, 'falla');
  assert.match(mal.detalle, /No responde|tarda demasiado/);
  assert.match(mal.detalle, /127\.0\.0\.1:\d+/, 'dice dónde');
  assert.match(mal.detalle, /desde hace/);
  assert.ok(mal.que_se_pierde && mal.como_arreglarlo);
  assert.ok(mal.ultimo_error);
  jdMudo = false;
});

test('servicios: lo apuntado sobrevive al reinicio (servicios.json)', async () => {
  servicios.anotarFallo('searxng', new Error('connect ECONNREFUSED 127.0.0.1:8888'));
  await new Promise(r => setTimeout(r, 50));
  await servicios.guardar();
  const fichero = JSON.parse(fs.readFileSync(path.join(dir, 'servicios.json'), 'utf8'));
  assert.ok(fichero.servicios.searxng.ultimo_error);
  servicios._reiniciar();
  config.busqueda.searxngUrl = 'http://127.0.0.1:9';
  try {
    const s = await servicio('searxng');
    assert.equal(s.estado, 'falla');
    assert.match(s.detalle, /No acepta la conexión/);
    assert.match(s.detalle_tecnico, /ECONNREFUSED/, 'lo técnico, aparte');
  } finally {
    config.busqueda.searxngUrl = '';
  }
});

test('servicios: probar uno que no existe → 404; con clave de conexión → 403', async () => {
  const r = await pedir('/api/servicios/no-existe/probar', { method: 'POST', body: '{}' });
  assert.equal(r.status, 404);
  const c = await fetch(`${base}/api/servicios`, { headers: { 'X-Api-Key': ENTRADA } });
  assert.equal(c.status, 403);
});

test('motivoDe: del error técnico a un motivo claro', () => {
  assert.equal(
    servicios.motivoDe(Object.assign(new Error('x'), { name: 'TimeoutError' })),
    'tiempo'
  );
  assert.equal(servicios.motivoDe(new Error('connect ECONNREFUSED 1.2.3.4:80')), 'rechaza');
  assert.equal(servicios.motivoDe(new Error('getaddrinfo ENOTFOUND x.lan')), 'nombre');
  assert.equal(servicios.motivoDe('HTTP 502'), 'error_http');
  assert.equal(servicios.motivoDe('HTTP 401'), 'clave');
  assert.equal(servicios.motivoDe(new TypeError('fetch failed')), 'red');
});

test('errores: un fallo de un servicio queda guardado y agrupado (veces)', async () => {
  guardados.borrar();
  servicios.anotarFallo('jdownloader', new Error('connect ECONNREFUSED 127.0.0.1:3128'));
  servicios.anotarFallo('jdownloader', new Error('connect ECONNREFUSED 127.0.0.1:3128'));
  const { errores } = await (await pedir('/api/errores')).json();
  const e = errores.find(x => x.origen === 'servicio' && x.donde === 'jdownloader');
  assert.ok(e, JSON.stringify(errores));
  assert.equal(e.veces, 2);
  assert.equal(e.mensaje, 'JDownloader: no acepta la conexión');
  assert.equal(e.mensaje_en, 'JDownloader: refuses the connection');
  for (const campo of ['fecha', 'origen', 'donde', 'mensaje', 'detalle', 'veces', 'ultima']) {
    assert.ok(campo in e, campo);
  }
});

test('errores: un 500 de una ruta se guarda (sin traza para el cliente) y agrupado por ruta', async t => {
  guardados.borrar();
  const diagnostico = require('../src/services/diagnostico');
  t.mock.method(diagnostico, 'diagnostico', async () => {
    throw new Error('Cannot read properties of undefined (reading "x")');
  });
  for (let i = 0; i < 2; i++) {
    const r = await pedir('/api/diagnostico');
    assert.equal(r.status, 500);
  }
  const { errores } = await (await pedir('/api/errores')).json();
  const e = errores.find(x => x.origen === 'servidor');
  assert.ok(e, JSON.stringify(errores));
  assert.equal(e.donde, 'GET /api/diagnostico');
  assert.equal(e.mensaje, 'Fallo inesperado del servidor.');
  assert.equal(e.veces, 2);
  assert.match(e.detalle, /Cannot read properties/, 'lo técnico va al detalle');
});

test('errores: una miniatura que el sitio de fuera no da no cuenta como error guardado', () => {
  guardados.borrar();
  const { errorHandler } = require('../src/middleware/errorHandler');
  const { AppError } = require('../src/lib/errors');
  const respuesta = () => {
    const res = { headersSent: false, statusCode: 0, cuerpo: null, locals: {} };
    res.status = c => ((res.statusCode = c), res);
    res.json = b => ((res.cuerpo = b), res);
    res.set = () => res;
    return res;
  };
  const req = { method: 'GET', path: '/thumbnail', originalUrl: '/api/thumbnail', headers: {} };
  const res = respuesta();
  errorHandler(
    new AppError('No se pudo traer la miniatura (HTTP 410)', 502, 'THUMBNAIL_UNAVAILABLE'),
    req,
    res,
    () => {}
  );
  assert.equal(res.statusCode, 502, 'la respuesta sigue diciendo que falló');
  // Otro 502 previsto (la otra app no responde) sí se guarda.
  errorHandler(
    new AppError('JDownloader no responde', 502, 'JD_CAIDO'),
    req,
    respuesta(),
    () => {}
  );
  const servidor = guardados.listar().errores.filter(e => e.origen === 'servidor');
  assert.equal(servidor.length, 1, JSON.stringify(servidor));
  assert.match(servidor[0].mensaje, /JDownloader/);
});

test('errores: los de la interfaz, sin consultas ni claves, con tope por minuto', async () => {
  guardados.borrar();
  const r = await pedir('/api/errores/interfaz', {
    method: 'POST',
    body: JSON.stringify({
      tipo: 'error',
      donde: '#/buscar?q=algo privado',
      mensaje: 'TypeError: x is undefined en https://ejemplo.test/v/1?token=abc',
      detalle: `at f (app.js:1) cgc_${'a'.repeat(30)} ${'b'.repeat(40)}`,
    }),
  });
  assert.equal(r.status, 202);
  const { errores } = await (await pedir('/api/errores')).json();
  const e = errores[0];
  assert.equal(e.origen, 'interfaz');
  assert.equal(e.donde, '#/buscar', 'sin lo buscado');
  assert.equal(e.mensaje, 'La pantalla tuvo un fallo inesperado.', 'claro, sin jerga');
  assert.match(e.detalle, /TypeError: x is undefined/, 'lo técnico, en el detalle');
  assert.doesNotMatch(e.detalle, /token=abc/);
  assert.doesNotMatch(e.detalle, /cgc_a|bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb/);
  // Tope: 5 por minuto (ERRORES_INTERFAZ_POR_MINUTO); el resto se acepta y se tira.
  for (let i = 0; i < 10; i++) {
    await pedir('/api/errores/interfaz', {
      method: 'POST',
      body: JSON.stringify({ mensaje: `fallo ${i}` }),
    });
  }
  const despues = (await (await pedir('/api/errores')).json()).errores;
  assert.ok(despues.length <= 5, `entraron ${despues.length}`);
});

test('errores: topes de 500 entradas y 2 MB; las más viejas salen', () => {
  guardados.borrar();
  for (let i = 0; i < 520; i++) {
    guardados.anotar({ origen: 'trabajo', donde: 'prueba', mensaje: `fallo ${i}` });
  }
  const { errores, total } = guardados.listar({ limite: 1000 });
  assert.equal(total, 500);
  assert.ok(!errores.some(e => e.mensaje === 'fallo 0'), 'el más viejo salió');
  guardados.borrar();
  const grande = 'x'.repeat(1999);
  for (let i = 0; i < 500; i++) {
    guardados.anotar({ origen: 'trabajo', donde: 'p', mensaje: `m ${i}`, detalle: grande });
  }
  guardados.escribir();
  const bytes = fs.statSync(path.join(dir, 'errores.jsonl')).size;
  assert.ok(bytes <= guardados.MAX_BYTES, `${bytes} bytes`);
});

test('errores: apuntar nunca lanza, tampoco con el disco lleno (no escribe)', t => {
  guardados.borrar();
  const disco = require('../src/services/disco');
  t.mock.method(disco, 'critico', () => true);
  fs.writeFileSync(path.join(dir, 'errores.jsonl'), '');
  assert.doesNotThrow(() =>
    guardados.anotar({ origen: 'trabajo', donde: 'x', mensaje: 'con el disco lleno' })
  );
  assert.equal(guardados.escribir(), false);
  assert.equal(fs.readFileSync(path.join(dir, 'errores.jsonl'), 'utf8'), '', 'no escribió');
  assert.ok(guardados.listar().errores.length === 1, 'queda en memoria');
});

test('errores: se leen tras reiniciar; una línea cortada no se lleva las demás', () => {
  guardados.borrar();
  guardados.anotar({ origen: 'trabajo', donde: 'copia diaria', mensaje: 'No se pudo copiar.' });
  guardados.escribir();
  fs.appendFileSync(path.join(dir, 'errores.jsonl'), '{"origen":"trab');
  guardados._reiniciar();
  const { errores } = guardados.listar();
  assert.equal(errores.length, 1);
  assert.equal(errores[0].mensaje, 'No se pudo copiar.');
});

test('errores: DELETE borra; ?desde filtra; el protocolo con clave de conexión', async () => {
  guardados.borrar();
  guardados.anotar({ origen: 'trabajo', donde: 'x', mensaje: 'uno' });
  const futuro = new Date(Date.now() + 60000).toISOString();
  const vacio = await (await pedir(`/api/errores?desde=${encodeURIComponent(futuro)}`)).json();
  assert.equal(vacio.errores.length, 0);
  const crew = await fetch(`${base}/api/crew/v1/errores`, { headers: { 'X-Api-Key': ENTRADA } });
  assert.equal(crew.status, 200);
  assert.equal((await crew.json()).errores.length, 1);
  const sinClave = await fetch(`${base}/api/crew/v1/errores`);
  assert.equal(sinClave.status, 401);
  const r = await pedir('/api/errores', { method: 'DELETE' });
  assert.equal((await r.json()).borrados, 1);
  assert.equal((await (await pedir('/api/errores')).json()).errores.length, 0);
});
