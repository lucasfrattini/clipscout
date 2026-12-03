// Recorrido 4 · Ajustes, Explorar y Analizar enlace, en el teléfono y en escritorio:
//   Ajustes (índice y sus secciones) → Búsqueda → Sitios: apagar el sitio C → buscar: el C ya no
//   sale → Diagnóstico → Explorar un listado del sitio A → Analizar el enlace de una
//   ficha → página que no existe → escritorio: las mismas pantallas.
import { esperar, recorrido } from '../lib/recorrido.mjs';

await recorrido(
  '04-ajustes-explorar',
  async ({ url, sitios, abrir, paso, registro, esperarA, api }) => {
    const { pagina, auditar } = await abrir();
    const [A, , C] = sitios;

    paso('Ajustes: índice y cada sección');
    await pagina.goto(`${url}/#/ajustes`);
    await pagina.locator('.cg-ajustes-indice a').first().waitFor();
    await auditar('ajustes');
    const secciones = await pagina
      .locator('.cg-ajustes-indice a')
      .evaluateAll(as => as.map(a => a.getAttribute('href')));
    registro('secciones:', secciones.join(' '));
    for (const href of secciones) {
      await pagina.goto(`${url}/${href}`);
      await pagina.locator('.cc-ajustes-panel, .cs-sitio, .card').first().waitFor();
      await esperar(600);
      await auditar(`ajustes-${href.split('/').pop()}`);
    }

    paso('Sitios: apagar el sitio C');
    await pagina.goto(`${url}/#/ajustes/busqueda`);
    const filaC = pagina.locator('.cs-sitio', { hasText: '127.0.0.3' }).first();
    await filaC.waitFor();
    // Se toca el interruptor como una persona: su etiqueta (el <input> va tapado por el dibujo).
    await filaC.locator('label.cs-interruptor').click();
    await pagina
      .getByText(/ya no se busca por defecto/)
      .first()
      .waitFor();
    await auditar('ajustes-sitio-apagado');
    const { sitios: lista } = await api('/api/ajustes/sitios');
    const c = lista.find(s => s.dominio.includes('127.0.0.3'));
    if (!c?.fueraPorDefecto) throw new Error(`el sitio C no quedó apagado: ${JSON.stringify(c)}`);

    paso('buscar: el sitio C ya no sale');
    await pagina.goto(`${url}/#/buscar`);
    await pagina.locator('.buscar__entrada').fill('Ana Pérez');
    await pagina.locator('.buscar__entrada').press('Enter');
    await pagina.locator('.buscar__tarjeta').first().waitFor({ timeout: 30000 });
    await pagina.waitForFunction(() => document.querySelector('.buscar__parar')?.hidden, null, {
      timeout: 60000,
    });
    const pestanas = (await pagina.locator('.buscar__fila-marcas button').allInnerTexts()).map(x =>
      x.replace(/\s+/g, ' ').trim()
    );
    registro('pestañas:', pestanas.join(' | '));
    if (pestanas.some(x => /Sitio C/.test(x)))
      throw new Error('el sitio apagado sigue saliendo en la búsqueda');
    if (!pestanas.some(x => /Todos 72/.test(x)))
      throw new Error(`sin el C deberían ser 72: ${pestanas.join(' | ')}`);
    if (C.estado.peticiones > 0)
      throw new Error(`se le pidió al sitio apagado (${C.estado.peticiones} veces)`);
    await auditar('buscar-sin-c');

    paso('Diagnóstico (sección propia desde 2.36): «Comprobar ahora»');
    await pagina.goto(`${url}/#/ajustes/diagnostico`);
    // Abrir no comprueba nada (estabilización 3): se pulsa.
    await pagina
      .locator('#ajustes-diagnostico')
      .getByRole('button', { name: 'Comprobar ahora' })
      .click();
    await pagina.locator('#ajustes-diagnostico .cs-diagnostico li').first().waitFor();
    await pagina.locator('#ajustes-diagnostico').evaluate(e => e.scrollIntoView());
    await auditar('diagnostico');

    paso('Explorar un listado del sitio A');
    await pagina.locator('cg-barra-inferior a[href="#/explorer"]').click();
    await pagina.locator('#explorer-searchUrl').waitFor();
    await auditar('explorar');
    await pagina.locator('#explorer-searchUrl').fill(`${A.url}/resultados?q=playa`);
    await pagina
      .locator('#explorer-endPage')
      .fill('2')
      .catch(() => {});
    await pagina.getByRole('button', { name: 'Explorar ahora' }).click();
    await esperarA(async () => /\.mp4/.test(await pagina.locator('#view-explorer').innerText()), {
      ms: 60000,
      que: 'ficheros de vídeo en Explorar',
    });
    await esperar(1500);
    await auditar('explorar-resultados');

    paso('Analizar el enlace de una ficha');
    await pagina.goto(`${url}/#/video`);
    await pagina.locator('#video-url').waitFor();
    await auditar('analizar');
    await pagina.locator('#video-url').fill(`${A.url}/v/3/clip-A-3`);
    await pagina
      .getByRole('button', { name: /^Analizar/ })
      .first()
      .click();
    await esperarA(
      async () => /clip-A-3\.mp4/.test(await pagina.locator('#view-video').innerText()),
      {
        ms: 30000,
        que: 'el fichero de la ficha en Analizar',
      }
    );
    await esperar(800);
    await auditar('analizar-resultado', { paginaCompleta: true });

    paso('página que no existe');
    await pagina.goto(`${url}/no-existe`);
    await esperar(500);
    await auditar('404', {
      excepciones: [{ regla: 'consola', patron: '404', motivo: 'la propia página 404' }],
    });

    paso('escritorio: Ajustes, Explorar y Analizar');
    const esc = await abrir({ escritorio: true });
    for (const ruta of ['#/ajustes/busqueda', '#/ajustes/general', '#/explorer', '#/video']) {
      await esc.pagina.goto(`${url}/${ruta}`);
      await esc.pagina
        .locator(
          '#view-' +
            (ruta.includes('explorer')
              ? 'explorer'
              : ruta.includes('video')
                ? 'video'
                : 'ajustes') +
            ' :is(input, .cs-sitio, .card)'
        )
        .first()
        .waitFor();
      await esperar(600);
      await esc.auditar(`escritorio-${ruta.replace(/[#/]+/g, '-').replace(/^-/, '')}`);
    }
  }
);
