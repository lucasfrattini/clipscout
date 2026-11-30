// Recorrido 5 · Servicios y errores (estabilización 3), en el teléfono y en escritorio:
//   Ajustes → Diagnóstico: los servicios con su estado (abrir no llama a nada) → JDownloader se
//   cae → «Probar»: «Falla», qué se pierde y cómo arreglarlo → banda en Buscar con «Ver servicios»
//   → Actividad → Descargas lo dice ahí mismo → Errores recientes: el del servicio y uno de la
//   pantalla, «Ver detalle», «Copiar», «Borrar» → «Sin errores» → Sistema ya no es kilométrico →
//   escritorio.
import { esperar, recorrido } from '../lib/recorrido.mjs';

const FALLO_PANTALLA = 'Fallo de prueba e2e en la pantalla';

await recorrido(
  '05-servicios-errores',
  async ({ url, jd, abrir, paso, registro, esperarA, api }) => {
    const { pagina, auditar } = await abrir({
      excepciones: [
        { regla: 'excepcion', patron: FALLO_PANTALLA, motivo: 'el fallo provocado a propósito' },
      ],
    });

    paso('Diagnóstico: servicios con su estado, sin probar nada al abrir');
    // La dirección de JDownloader se guardó al preparar: se probó una vez en segundo plano.
    await esperarA(
      async () =>
        (await api('/api/servicios')).servicios.find(s => s.id === 'jdownloader').estado === 'ok',
      { que: 'JDownloader «ok» tras guardarlo' }
    );
    const llamadasAntes = jd.estado.llamadas.length;
    await pagina.goto(`${url}/#/ajustes/diagnostico`);
    const filaJd = pagina.locator('[data-servicio="jdownloader"]');
    await filaJd.waitFor();
    await pagina.getByText('Funciona').first().waitFor();
    for (const id of ['searxng', 'proxy', 'clipkeeper', 'navegador', 'sitios', 'disco']) {
      await pagina.locator(`[data-servicio="${id}"]`).waitFor();
    }
    if (!/Sin configurar/.test(await pagina.locator('[data-servicio="searxng"]').innerText()))
      throw new Error('SearXNG debería salir «Sin configurar»');
    await esperar(800);
    if (jd.estado.llamadas.length !== llamadasAntes)
      throw new Error('abrir Diagnóstico llamó a JDownloader');
    await auditar('diagnostico-servicios');

    paso('JDownloader se cae: «Probar» lo dice con el porqué');
    jd.estado.mudo = true;
    await filaJd.getByRole('button', { name: 'Probar' }).click();
    await esperarA(async () => /Falla/.test(await filaJd.innerText()), {
      que: 'JDownloader en «Falla»',
    });
    const texto = await filaJd.innerText();
    registro('fila JD:', texto.replace(/\s+/g, ' ').slice(0, 300));
    for (const debe of [/No se puede conectar|No responde/, /Qué se pierde/, /Cómo arreglarlo/])
      if (!debe.test(texto)) throw new Error(`a la fila de JDownloader le falta ${debe}`);
    await filaJd.getByText('Ver detalle').click();
    await auditar('diagnostico-jd-falla');

    paso('Buscar: banda discreta con «Ver servicios»');
    await pagina.goto(`${url}/#/buscar`);
    const banda = pagina.locator('.aviso-servicios');
    await banda.waitFor();
    if (!/JDownloader/.test(await banda.innerText())) throw new Error('la banda no nombra a JD');
    await auditar('buscar-banda');

    paso('Actividad → Descargas: lo dice ahí mismo');
    await pagina.goto(`${url}/#/actividad/descargas`);
    await pagina.locator('.cs-aviso-servicio', { hasText: 'JDownloader no responde' }).waitFor();
    await auditar('actividad-jd-falla');

    paso('Ver servicios desde la banda; «Cerrar» la quita');
    await pagina.goto(`${url}/#/buscar`);
    await banda.getByRole('link', { name: 'Ver servicios' }).click();
    await pagina.locator('#ajustes-servicios').waitFor();
    await pagina.goto(`${url}/#/buscar`);
    await banda.getByRole('button', { name: /Entendido|Cerrar/ }).click();
    await esperar(300);
    if (await banda.count()) throw new Error('la banda no se fue');

    paso('Errores recientes: el del servicio y uno de la pantalla');
    await pagina.evaluate(
      m =>
        setTimeout(() => {
          throw new Error(m);
        }),
      FALLO_PANTALLA
    );
    await esperarA(
      async () => (await api('/api/errores')).errores.some(e => e.origen === 'interfaz'),
      { que: 'el fallo de la pantalla guardado' }
    );
    await pagina.goto(`${url}/#/ajustes/diagnostico`);
    const errores = pagina.locator('#ajustes-errores');
    await errores.locator('.cs-error').first().waitFor();
    const lista = await errores.innerText();
    registro('errores:', lista.replace(/\s+/g, ' ').slice(0, 300));
    if (!/JDownloader/.test(lista)) throw new Error('falta el error de JDownloader');
    if (!/La pantalla tuvo un fallo inesperado/.test(lista))
      throw new Error('falta el error de la pantalla');
    if (lista.includes(FALLO_PANTALLA)) throw new Error('lo técnico se ve sin «Ver detalle»');
    await errores
      .locator('#ajustes-errores')
      .evaluate(e => e?.scrollIntoView())
      .catch(() => {});
    await errores.locator('.cs-error', { hasText: 'La pantalla' }).locator('summary').click();
    await auditar('diagnostico-errores', {
      excepciones: [
        {
          regla: 'textosCrudos',
          patron: /^at |Fallo de prueba e2e/,
          motivo: 'la traza va dentro de «Ver detalle», plegado y abierto a propósito',
        },
      ],
    });
    await errores.getByRole('button', { name: 'Copiar' }).click();
    await esperar(300);
    await errores.getByRole('button', { name: 'Borrar' }).click();
    await pagina.getByRole('alertdialog').getByRole('button').last().click();
    await errores.getByText('Sin errores.').waitFor();
    if ((await api('/api/errores')).errores.length !== 0) throw new Error('no se borraron');
    await auditar('diagnostico-sin-errores');
    jd.estado.mudo = false;

    paso('Sistema en el teléfono: más corto que antes (~4.400 px)');
    await pagina.goto(`${url}/#/ajustes/sistema`);
    await pagina.locator('.cc-ajustes-panel .card').first().waitFor();
    await esperar(800);
    const alto = await pagina.evaluate(() => document.documentElement.scrollHeight);
    registro(`Ajustes → Sistema mide ${alto} px en el iPhone 13`);
    if (alto > 2800) throw new Error(`Ajustes → Sistema sigue muy largo: ${alto} px`);
    await auditar('sistema-corto', { paginaCompleta: true });

    paso('escritorio: Diagnóstico');
    const esc = await abrir({ escritorio: true });
    await esc.pagina.goto(`${url}/#/ajustes/diagnostico`);
    await esc.pagina.locator('[data-servicio="jdownloader"]').waitFor();
    await esperar(800);
    await esc.pagina.locator('[data-servicio="disco"]').waitFor();
    await esc.auditar('escritorio-diagnostico', { paginaCompleta: true });
  },
  { entorno: { SERVICIOS_ARRANQUE_MS: '1000' } }
);
