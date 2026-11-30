// Levantar y parar una instancia de clipscout desde el código del repositorio (no Docker), con sus
// datos en una carpeta dada. Lo usan los recorridos y el ayudante `e2e/instancia`.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const ENTRADA = path.join(RAIZ, 'e2e', 'servidor-e2e.js');
export const esperar = ms => new Promise(r => setTimeout(r, ms));

/** Un puerto alto al azar (21000–40999); el arranque comprueba que responda el nuestro. */
export const puertoAlAzar = () => 21000 + Math.floor(Math.random() * 20000);

/**
 * Entorno de una instancia de prueba: todo a la carpeta de datos, nada hacia fuera (ni
 * clipgeist.com, ni SearXNG, ni proxy, ni detección de otras apps), sin esperas artificiales.
 * `extra` manda sobre lo demás.
 */
export function entornoInstancia({ puerto, datos, host = '127.0.0.1', extra = {} }) {
  const env = { ...process.env };
  for (const k of ['NODE_TEST_CONTEXT', 'ADMIN_PASSWORD', 'CLIPGEIST_CLAVE', 'NODE_OPTIONS']) {
    delete env[k];
  }
  for (const k of Object.keys(env))
    if (k.startsWith('CLIPGEIST_') && k.endsWith('_URL')) delete env[k];
  return Object.assign(env, {
    // Como en producción: los errores sin traza (es lo que ve quien la usa).
    NODE_ENV: 'production',
    // Sin el .env real del repo: una instancia de prueba no hereda JDownloader, claves ni rutas.
    CLIPSCOUT_ENV: '/dev/null',
    PORT: String(puerto),
    HOST: host,
    DATA_DIR: datos,
    CREW_PATH: path.join(datos, 'crew.json'),
    PROFILES_PATH: path.join(datos, 'profiles.json'),
    BROWSER_ENABLED: 'false',
    SECURITY_BLOCK_PRIVATE_ADDRESSES: 'false',
    CLIPGEIST_DETECTAR: 'no',
    CLIPGEIST_VERSIONES_URL: 'http://127.0.0.1:9/versiones.json',
    SEARXNG_URL: '',
    OUTBOUND_PROXY: '',
    CRAWL_PAGE_DELAY_MS: '0',
    THROTTLE_MIN_INTERVAL_MS: '0',
    HTTP_RETRY_BASE_DELAY_MS: '0',
    HTTP_RETRIES: '1',
    RATE_LIMIT_MAX_REQUESTS: '5000',
    RATE_LIMIT_MAX_HEAVY: '500',
    ...extra,
  });
}

/** Espera a que /api/health conteste en `url` (hasta `ms`). */
export async function esperarSalud(url, ms = 15000, proceso = null) {
  const hasta = Date.now() + ms;
  while (Date.now() < hasta) {
    if (proceso && proceso.exitCode !== null) return false;
    try {
      const r = await fetch(`${url}/api/health`, { signal: AbortSignal.timeout(1000) });
      if (r.ok && (await r.json()).name === 'clipscout') return true;
    } catch {
      /* aún no */
    }
    await esperar(100);
  }
  return false;
}

/** ¿Se puede escuchar en 127.0.0.1:`puerto`? */
export const puertoLibre = puerto =>
  new Promise(resolver => {
    const srv = net.createServer();
    srv.once('error', () => resolver(false));
    srv.listen(puerto, '127.0.0.1', () => srv.close(() => resolver(true)));
  });

/**
 * Arranca clipscout. `separado`: proceso independiente que sobrevive a quien lo lanza (para
 * `e2e/instancia`), con la salida a <datos>/servidor.log. Si no, hijo con la salida en memoria.
 */
export async function arrancarInstancia({
  puerto = puertoAlAzar(),
  datos,
  extra = {},
  separado = false,
} = {}) {
  // Con el puerto ocupado, /api/health contestaría OTRA instancia y se daría por buena.
  if (!(await puertoLibre(puerto))) throw new Error(`el puerto ${puerto} ya está ocupado`);
  fs.mkdirSync(datos, { recursive: true });
  const env = entornoInstancia({ puerto, datos, extra });
  let salida = '';
  let proceso;
  if (separado) {
    const log = fs.openSync(path.join(datos, 'servidor.log'), 'a');
    proceso = spawn(process.execPath, [ENTRADA], {
      cwd: RAIZ,
      env,
      detached: true,
      stdio: ['ignore', log, log],
    });
    fs.closeSync(log);
    proceso.unref();
  } else {
    proceso = spawn(process.execPath, [ENTRADA], {
      cwd: RAIZ,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    proceso.stdout.on('data', d => (salida += d));
    proceso.stderr.on('data', d => (salida += d));
  }
  const url = `http://127.0.0.1:${puerto}`;
  if (!(await esperarSalud(url, 20000, proceso))) {
    await pararProceso(proceso);
    throw new Error(`clipscout no arrancó en ${url}:\n${salida.split('\n').slice(-20).join('\n')}`);
  }
  return { proceso, pid: proceso.pid, url, datos, salida: () => salida };
}

/** Para un hijo por su PID: SIGTERM y, si a los 8 s sigue, SIGKILL. */
export async function pararProceso(proceso) {
  if (!proceso || proceso.exitCode !== null || proceso.signalCode) return;
  const fin = new Promise(r => proceso.once('exit', r));
  proceso.kill('SIGTERM');
  await Promise.race([fin, esperar(8000)]);
  if (proceso.exitCode === null && !proceso.signalCode) proceso.kill('SIGKILL');
}

/** ¿Este PID es una instancia nuestra? (por su orden de arranque, nunca por nombre suelto). */
export function esInstancia(pid) {
  try {
    const orden = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').join(' ');
    return orden.includes(ENTRADA);
  } catch {
    return false;
  }
}

/** Para una instancia separada por PID (comprueba antes que sea nuestra). */
export async function pararPid(pid) {
  if (!esInstancia(pid)) return false;
  process.kill(pid, 'SIGTERM');
  for (let i = 0; i < 80 && esInstancia(pid); i += 1) await esperar(100);
  if (esInstancia(pid)) process.kill(pid, 'SIGKILL');
  return true;
}

/** Cookies de una respuesta como cabecera «Cookie». */
const cookiesDe = r => (r.headers.getSetCookie?.() || []).map(c => c.split(';')[0]).join('; ');

/**
 * Cuenta por API (rápido; el asistente por la interfaz lo recorre `01-acceso`). Desde el propio
 * equipo no hace falta el código de primer arranque. Devuelve { cookie, clave_api }.
 */
export async function crearCuenta(url, { usuario = 'ana', contrasena = 'una-clave-larga-1' } = {}) {
  const r = await fetch(`${url}/api/auth/primer-usuario`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Clipgeist': '1' },
    body: JSON.stringify({ usuario, contrasena }),
  });
  if (!r.ok) throw new Error(`no se pudo crear la cuenta: ${r.status} ${await r.text()}`);
  const cookie = cookiesDe(r);
  const g = await fetch(`${url}/api/ajustes/general`, { headers: { Cookie: cookie } });
  if (!g.ok) throw new Error(`no se pudo leer la clave de API: ${g.status}`);
  const { api_key: clave } = await g.json();
  return { cookie, clave_api: clave, usuario, contrasena };
}

/** Llamada a la API con la clave de administración. */
export async function api(url, clave, ruta, { metodo = 'GET', cuerpo } = {}) {
  const r = await fetch(`${url}${ruta}`, {
    method: metodo,
    headers: { 'X-Api-Key': clave, ...(cuerpo ? { 'Content-Type': 'application/json' } : {}) },
    body: cuerpo ? JSON.stringify(cuerpo) : undefined,
  });
  const texto = await r.text();
  let json = null;
  try {
    json = JSON.parse(texto);
  } catch {
    json = texto;
  }
  if (!r.ok) throw new Error(`${metodo} ${ruta} → ${r.status}: ${texto.slice(0, 200)}`);
  return json;
}
