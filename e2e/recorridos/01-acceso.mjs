// Recorrido 1 · primer arranque e inicio de sesión, como la primera vez en el teléfono:
//   asistente (cuenta → JDownloader → sitios (se salta) → apps → móvil) → aviso legal (con su
//   título a la vista, S15) → guía → «Más» → Salir → contraseña mala (mensaje claro) → buena →
//   dentro. Y en escritorio: la pantalla de acceso y la de Buscar.
import { recorrido } from '../lib/recorrido.mjs';

await recorrido(
  '01-acceso',
  async ({ url, jd, abrir, paso, registro }) => {
    const { pagina, auditar } = await abrir({ sesion: false, avisoVisto: false });

    paso('instalación nueva: la raíz lleva al asistente');
    await pagina.goto(`${url}/`);
    await pagina.waitForURL(/\/bienvenida/);
    await pagina.locator('#asis-usuario').waitFor();
    await auditar('asistente-1-cuenta');
    // Contraseña demasiado corta: se dice por qué, y no avanza.
    await pagina.locator('#asis-usuario').fill('ana');
    await pagina.locator('#asis-clave').fill('corta');
    await pagina.locator('#asis-siguiente').click();
    await pagina.locator('#asis-error:not(:empty)').waitFor();
    registro('contraseña corta:', (await pagina.locator('#asis-error').textContent()).trim());
    await auditar('asistente-1-clave-corta');
    await pagina.locator('#asis-clave').fill('una-clave-larga-1');
    await pagina.locator('#asis-siguiente').click();

    paso('JDownloader (falso): probar y seguir');
    await pagina.locator('#asis-jd').fill(jd.url);
    await pagina.getByRole('button', { name: 'Probar' }).click();
    await pagina.getByText('Responde').waitFor();
    await auditar('asistente-2-descargas');
    await pagina.locator('#asis-siguiente').click();

    paso('sitios: se deja para luego');
    await pagina.locator('#asis-anadir-sitios').waitFor();
    await auditar('asistente-3-sitios');
    await pagina.locator('#asis-siguiente').click();

    await pagina.getByRole('heading', { name: /otras apps/ }).waitFor();
    await auditar('asistente-4-apps');
    await pagina.locator('#asis-siguiente').click();
    await pagina.getByRole('heading', { name: /móvil/ }).waitFor();
    await auditar('asistente-5-movil');
    await pagina.locator('#asis-siguiente').click();
    await pagina.waitForURL(/#\/buscar/);

    paso('aviso legal: el título se ve sin desplazar (S15) y el botón espera a la casilla');
    const aviso = pagina.locator('.cc-aviso');
    await aviso.waitFor();
    const titulo = aviso.locator('h2');
    const caja = await titulo.boundingBox();
    if (!caja || caja.y < 0 || caja.y + caja.height > pagina.viewportSize().height) {
      throw new Error(`el título del aviso legal no se ve: ${JSON.stringify(caja)}`);
    }
    if (!(await aviso.locator('.cc-guia-btn.prim').isDisabled())) {
      throw new Error('«Aceptar» del aviso legal activo sin marcar la casilla');
    }
    await auditar('aviso-legal');
    await pagina.locator('#aviso-acepto').check();
    await aviso.locator('.cc-guia-btn.prim').click();

    paso('guía de bienvenida');
    const guia = pagina.locator('.cc-guia-fondo');
    await guia.waitFor();
    await auditar('guia');
    await pagina.keyboard.press('Escape');
    if (await guia.isVisible().catch(() => false)) await guia.getByRole('button').last().click();
    await guia.waitFor({ state: 'detached' });
    await pagina.locator('.buscar__entrada').waitFor();
    await auditar('buscar-sin-sitios');

    paso('«Más» → Salir');
    await pagina.locator('cg-barra-inferior .cg-barra-mas').click();
    const hoja = pagina.locator('cg-hoja.cg-barra-hoja[abierta]');
    await hoja.locator('.cg-apps .cg-app').nth(3).waitFor();
    await auditar('mas');
    await hoja.locator('[data-accion="salir"]').click();
    await pagina.waitForURL(/\/login/);
    await pagina.locator('#usuario').waitFor();
    await auditar('login');

    paso('contraseña mala: mensaje claro y sigue fuera');
    await pagina.locator('#usuario').fill('ana');
    await pagina.locator('#clave').fill('no-es-esta');
    await pagina.locator('#entrar').click();
    await pagina.locator('#error:not(:empty)').waitFor();
    const error = (await pagina.locator('#error').textContent()).trim();
    registro('contraseña mala:', error);
    if (!/contraseña|usuario/i.test(error))
      throw new Error(`mensaje de contraseña mala raro: «${error}»`);
    if (!/\/login/.test(pagina.url())) throw new Error('con la contraseña mala ha entrado');
    await auditar('login-mala', {
      // El 401 del login malo es la respuesta esperada; el navegador lo anota en la consola.
      excepciones: [{ regla: 'consola', patron: '401', motivo: 'login con contraseña mala' }],
    });

    paso('contraseña buena: dentro, sin volver a ver el aviso ni la guía');
    await pagina.locator('#clave').fill('una-clave-larga-1');
    await pagina.locator('#entrar').click();
    await pagina.waitForURL(/#\/buscar/);
    await pagina.locator('.buscar__entrada').waitFor();
    await pagina.waitForTimeout(500);
    if (await pagina.locator('.cc-aviso, .cc-guia-fondo').count()) {
      throw new Error('tras entrar de nuevo vuelve a salir el aviso legal o la guía');
    }
    await auditar('dentro');

    paso('escritorio: acceso y Buscar');
    const esc = await abrir({ escritorio: true, sesion: false, avisoVisto: true });
    await esc.pagina.goto(`${url}/`);
    await esc.pagina.waitForURL(/\/login/);
    await esc.pagina.locator('#usuario').waitFor();
    await esc.auditar('escritorio-login');
    await esc.pagina.locator('#usuario').fill('ana');
    await esc.pagina.locator('#clave').fill('una-clave-larga-1');
    await esc.pagina.locator('#clave').press('Enter');
    await esc.pagina.waitForURL(/#\/buscar/);
    await esc.pagina.locator('.buscar__entrada').waitFor();
    await esc.auditar('escritorio-buscar');
  },
  { cuenta: 'ninguna' }
);
