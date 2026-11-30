// Arnés común de los recorridos: datos temporales, servidores falsos, la instancia de clipscout,
// Chromium (iPhone 13 o escritorio), la auditoría de pantalla y la limpieza (también si falla o
// se agota el tiempo). Cada recorrido es un fichero que llama a `recorrido(nombre, fn, opciones)`.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { crearAuditor } from './auditoria.mjs';
import { cerrar, crearClipkeeper, crearJd, crearSitio, escuchar, perfilSitio } from './falsos.mjs';
import { RAIZ, api, arrancarInstancia, crearCuenta, esperar, pararProceso } from './instancia.mjs';

export { esperar };

const { chromium, devices } = await import(process.env.PLAYWRIGHT || 'playwright');

export const IPHONE = devices['iPhone 13'];
export const ESCRITORIO = { viewport: { width: 1366, height: 800 }, deviceScaleFactor: 1 };

/** Carpeta de capturas: E2E_SALIDA o e2e/salida/ultimo (fuera de git). */
function carpetaSalida(nombre) {
  const base = process.env.E2E_SALIDA || path.join(RAIZ, 'e2e', 'salida', 'ultimo');
  const dir = path.join(base, nombre);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/**
 * @param {string} nombre
 * @param {(c: object) => Promise<void>} fn  el recorrido; recibe el contexto (ver abajo)
 * @param {object} o
 * @param {'api'|'ninguna'} o.cuenta   'api': cuenta creada por API y la sesión abierta en el
 *                                     navegador; 'ninguna': instalación nueva (el asistente).
 * @param {boolean} o.preparar          sitios, JDownloader y clipkeeper ya dados de alta por API
 * @param {number} o.topeMs             se para solo a los N ms (menos de 4 min: el cron de las 5)
 * @param {object} o.entorno            variables extra de la instancia
 * @param {Array} o.excepciones         excepciones de la auditoría para todo el recorrido
 */
export async function recorrido(nombre, fn, o = {}) {
  const {
    cuenta = 'api',
    preparar = true,
    topeMs = Number(process.env.E2E_TOPE_MS) || 200000,
    entorno = {},
    excepciones = [],
    maxNodos = 3000,
  } = o;
  const t0 = Date.now();
  const registro = (...a) => console.log(`[${nombre}]`, ...a);
  const datos = fs.mkdtempSync(
    path.join(process.env.E2E_TMP || os.tmpdir(), `clipscout-e2e-${nombre}-`)
  );
  const salida = carpetaSalida(nombre);
  const servidores = [];
  let instancia = null;
  let navegador = null;
  let limpiado = false;

  async function limpiar() {
    if (limpiado) return;
    limpiado = true;
    if (navegador) await Promise.race([navegador.close().catch(() => {}), esperar(5000)]);
    if (instancia) await pararProceso(instancia.proceso);
    for (const s of servidores) cerrar(s);
    fs.rmSync(datos, { recursive: true, force: true });
  }
  const salir = async (codigo, motivo) => {
    if (motivo) console.error(`[${nombre}] ${motivo}`);
    await limpiar();
    process.exit(codigo);
  };
  const tope = setTimeout(
    () => salir(2, `tiempo agotado (${Math.round(topeMs / 1000)} s)`),
    topeMs
  );
  for (const s of ['SIGTERM', 'SIGINT']) process.once(s, () => salir(143, `recibido ${s}`));

  let codigo = 1;
  let auditores = [];
  try {
    // Lo de fuera: tres sitios (tres «dominios»: 127.0.0.1/2/3), JDownloader y clipkeeper.
    const sitios = [];
    // `o.sitios`: otros sitios (mismas opciones que crearSitio) para un recorrido concreto.
    for (const [i, op] of (
      o.sitios || [
        { letra: 'A', porPagina: 24, paginas: 2, albumes: true },
        { letra: 'B', porPagina: 12, paginas: 2 },
        { letra: 'C', porPagina: 10, paginas: 1 },
      ]
    ).entries()) {
      const s = crearSitio(op);
      servidores.push(s.srv);
      sitios.push({ ...s, letra: op.letra, url: await escuchar(s.srv, `127.0.0.${i + 1}`) });
    }
    const jd = crearJd(o.jd);
    servidores.push(jd.srv);
    jd.url = await escuchar(jd.srv);
    const ck = crearClipkeeper();
    servidores.push(ck.srv);
    ck.url = await escuchar(ck.srv);

    instancia = await arrancarInstancia({
      datos,
      extra: { JD_VIGILAR_CADA_MS: '1500', JD_DESAPARECIDO_TERMINADO_MS: '5000', ...entorno },
    });
    registro(`clipscout PID ${instancia.pid} en ${instancia.url}; datos en ${datos}`);
    const url = instancia.url;

    let credenciales = null;
    if (cuenta === 'api') {
      credenciales = await crearCuenta(url);
      if (preparar) {
        await api(url, credenciales.clave_api, '/api/profiles', {
          metodo: 'PUT',
          cuerpo: {
            profiles: sitios.map(s =>
              perfilSitio(`Sitio ${s.letra}`, s.url, { albumes: s.letra === 'A' })
            ),
          },
        });
        await api(url, credenciales.clave_api, '/api/ajustes/jdownloader', {
          metodo: 'PUT',
          cuerpo: { url: jd.url, autostart: true, biblioteca: 3 },
        });
        await api(url, credenciales.clave_api, '/api/ajustes/conexiones', {
          metodo: 'POST',
          cuerpo: { app: 'clipkeeper', url: ck.url, api_key: ck.estado.admin },
        });
      }
    }

    navegador = await chromium.launch();

    /**
     * Un contexto de navegador (iPhone 13 por defecto) con su página, su auditor y, si hay
     * cuenta, la sesión abierta y el aviso legal y la guía ya vistos (eso lo recorre 01-acceso).
     */
    async function abrir({
      escritorio = false,
      sesion = cuenta === 'api',
      avisoVisto = true,
      excepciones: ex = [],
    } = {}) {
      const contexto = await navegador.newContext({
        ...(escritorio ? ESCRITORIO : IPHONE),
        locale: 'es-ES',
        timezoneId: 'Europe/Madrid',
      });
      if (avisoVisto) {
        const fecha = new Date().toISOString();
        await contexto.addCookies(
          ['cs-aviso-uso', 'cg-guia-clipscout'].map(n => ({
            name: n,
            value: n === 'cs-aviso-uso' ? fecha : '1',
            url,
          }))
        );
      }
      if (sesion) {
        const r = await contexto.request.post(`${url}/api/auth/login`, {
          headers: { 'X-Clipgeist': '1' },
          data: { usuario: credenciales.usuario, contrasena: credenciales.contrasena },
        });
        if (!r.ok()) throw new Error(`login por API: ${r.status()}`);
      }
      const pagina = await contexto.newPage();
      pagina.setDefaultTimeout(20000);
      const auditor = crearAuditor({
        pagina,
        base: url,
        salida,
        excepciones: [...excepciones, ...ex],
        maxNodos,
        registro,
      });
      auditores.push(auditor);
      return { contexto, pagina, auditar: auditor.auditar };
    }

    await fn({
      url,
      datos,
      salida,
      credenciales,
      sitios,
      jd,
      ck,
      instancia,
      abrir,
      registro,
      paso: texto => registro(`▸ ${texto} (${((Date.now() - t0) / 1000).toFixed(1)} s)`),
      api: (ruta, op) => api(url, credenciales.clave_api, ruta, op),
      esperarA: async (cond, { ms = 20000, cada = 250, que = 'la condición' } = {}) => {
        const hasta = Date.now() + ms;
        for (;;) {
          const v = await cond();
          if (v) return v;
          if (Date.now() > hasta) throw new Error(`no se cumplió ${que} en ${ms / 1000} s`);
          await esperar(cada);
        }
      },
    });

    const problemas = auditores.flatMap(a => a.cerrar());
    if (problemas.length) {
      console.error(`[${nombre}] FALLA: la auditoría encontró ${problemas.length} problema(s):`);
      for (const p of problemas) console.error(`   ${p.pantalla} [${p.regla}] ${p.detalle}`);
    } else {
      codigo = 0;
      registro(`OK en ${((Date.now() - t0) / 1000).toFixed(1)} s; capturas en ${salida}`);
    }
  } catch (error) {
    console.error(`[${nombre}] FALLA: ${error.stack || error.message}`);
    if (navegador) {
      const abiertas = navegador.contexts().flatMap(c => c.pages());
      for (const [i, p] of abiertas.entries()) {
        await p.screenshot({ path: path.join(salida, `FALLO-${i}.png`) }).catch(() => {});
      }
    }
    const problemas = auditores.flatMap(a => a.cerrar());
    for (const p of problemas)
      console.error(`   (auditoría) ${p.pantalla} [${p.regla}] ${p.detalle}`);
    if (instancia) console.error(instancia.salida().split('\n').slice(-25).join('\n'));
  } finally {
    clearTimeout(tope);
    await limpiar();
  }
  process.exit(codigo);
}
