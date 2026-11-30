// Recorrido 6 · el nombre de la persona manda, y el rescate no molesta a JDownloader (2.36.0):
//   buscar «Ana Pérez» donde la MAYORÍA lo lleva y el resto es «Luis Pérez» → el botón principal
//   ofrece solo los que llevan el nombre → «⋯» → «Descargar todo» pide confirmación diciendo
//   cuántos no lo llevan → «Descargar 10 con el nombre»: las 2 del sitio B (cuyo «vídeo» es una
//   página) JDownloader no sabe abrirlas; el rescate comprueba el fichero y NO se lo manda → en
//   Actividad sale «incompleto» → escritorio.
import { esperar, recorrido } from '../lib/recorrido.mjs';

await recorrido(
  '06-persona-rescate',
  async ({ url, jd, abrir, paso, registro, esperarA, api }) => {
    const { pagina, auditar } = await abrir();
    const boton = pagina.locator('.buscar__descargar-todo');

    paso('buscar «Ana Pérez»: la mayoría lo lleva');
    await pagina.goto(`${url}/#/buscar`);
    await pagina.locator('.buscar__entrada').fill('Ana Pérez');
    await pagina.locator('.buscar__entrada').press('Enter');
    await pagina.locator('.buscar__tarjeta').first().waitFor({ timeout: 30000 });
    await pagina.waitForFunction(() => document.querySelector('.buscar__parar')?.hidden, null, {
      timeout: 60000,
    });
    // 12 + 3 resultados: 10 llevan «Ana Pérez» y 5 son de «Luis Pérez».
    await esperarA(async () => /10 con el nombre/.test(await boton.textContent()), {
      que: 'el botón principal con solo los 10 que llevan el nombre',
    });
    registro('botón principal:', (await boton.textContent()).trim());
    await pagina.evaluate(() => window.scrollTo(0, 0));
    await auditar('buscar-mayoria-con-nombre');

    paso('«⋯» → «Descargar todo» confirma cuántos no lo llevan');
    await pagina.locator('.buscar__descargar-mas').click();
    await pagina.getByRole('button', { name: /Descargar todo \(15\)/ }).click();
    await pagina.getByText(/5 resultados que no llevan «Ana Pérez»/).waitFor();
    await auditar('descargar-todo-confirmar');
    await pagina.keyboard.press('Escape');
    await esperar(400);
    if (jd.estado.anadidos.length) throw new Error('se mandó algo sin confirmar');

    paso('«Descargar 10 con el nombre»: JDownloader no sabe abrir las 2 del sitio B');
    await boton.click();
    await pagina.getByText(/10 enviado/).waitFor();
    const mandados = jd.estado.anadidos.flatMap(c => String(c.links).split(/\s+/));
    registro('mandados:', mandados.length, '· ventanas en JDownloader:', jd.estado.ventanas.length);
    if (mandados.length !== 10) throw new Error(`se mandaron ${mandados.length} (10)`);
    if (mandados.some(u => /clip-[AB]-(3|6|9|12)$/.test(u)))
      throw new Error('se mandó algo de «Luis Pérez» (sin el nombre)');
    await auditar('buscar-mandados-con-nombre');

    paso('el rescate lee las fichas del B, su «vídeo» es una página y NO se lo manda');
    // JDownloader baja las 8 del A y las quita de su lista; las 2 del B nunca las enseñó: toca
    // el rescate. Antes mandaba su «vídeo» (una página) y abría 2 ventanas más en JDownloader.
    let paquete;
    await esperarA(
      async () => {
        const { paquetes = [] } = await api('/api/ajustes/jdownloader/paquetes');
        paquete = paquetes.find(p => p.estado === 'incompleto');
        return paquete;
      },
      { ms: 60000, que: 'el paquete «incompleto»' }
    );
    registro('paquete:', paquete.estado, JSON.stringify(paquete.contadores));
    registro('ventanas «No se ha encontrado nada»:', jd.estado.ventanas.length);
    if (jd.estado.ventanas.length !== 2)
      throw new Error(`el rescate mandó lo que JDownloader no abre: ${jd.estado.ventanas}`);
    if (jd.estado.anadidos.some(c => /\/media\//.test(c.links)))
      throw new Error('el rescate mandó un «vídeo» que es una página');

    paso('Actividad → Descargas: «incompleto», no «terminado»');
    await pagina.goto(`${url}/#/actividad/descargas`);
    await pagina
      .locator('.cs-fila', { hasText: /incompleto/ })
      .first()
      .waitFor();
    await auditar('actividad-incompleto');

    paso('escritorio: Buscar');
    const esc = await abrir({ escritorio: true });
    await esc.pagina.goto(`${url}/#/buscar`);
    await esc.pagina.locator('.buscar__tarjeta').first().waitFor({ timeout: 30000 });
    await esc.auditar('escritorio-buscar');
  },
  {
    sitios: [
      { letra: 'A', porPagina: 12, paginas: 1, mayoriaConNombre: true },
      { letra: 'B', porPagina: 3, paginas: 1, mayoriaConNombre: true, videoEsPagina: true },
    ],
    jd: { noSabe: /^http:\/\/127\.0\.0\.2:/, quitarTerminados: true },
  }
);
