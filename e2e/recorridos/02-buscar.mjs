// Recorrido 2 · buscar y descargar, en el teléfono:
//   buscar «Ana Pérez» en tres sitios simulados → resultados, pestañas por sitio, tandas («Ver
//   más»), filtros → «Recoger» (la propuesta) → «Descargar los que llevan el nombre» a un
//   JDownloader simulado → Actividad → Descargas con las cifras correctas hasta «terminado» →
//   el aviso de terminado → clipkeeper (simulado) recibe lo esperado y el escaneo de la carpeta.
import { esperar, recorrido } from '../lib/recorrido.mjs';

await recorrido('02-buscar', async ({ url, jd, ck, abrir, paso, registro, esperarA }) => {
  const { pagina, auditar } = await abrir();

  paso('buscar «Ana Pérez» en los tres sitios');
  await pagina.goto(`${url}/#/buscar`);
  await pagina.locator('.buscar__entrada').fill('Ana Pérez');
  await pagina.locator('.buscar__entrada').press('Enter');
  await pagina.locator('.buscar__tarjeta').first().waitFor({ timeout: 30000 });
  await pagina.waitForFunction(() => document.querySelector('.buscar__parar')?.hidden, null, {
    timeout: 60000,
  });
  await pagina.evaluate(() => window.scrollTo(0, 0));
  await auditar('buscar-resultados');

  paso('pestañas por sitio: Todos (82) y cada sitio con su cifra');
  const marcas = async () =>
    (
      await pagina
        .locator('.buscar__marcas-sitios button, .buscar__fila-marcas button')
        .allInnerTexts()
    ).map(x => x.replace(/\s+/g, ' ').trim());
  registro('pestañas:', JSON.stringify(await marcas()));
  const esperadas = [/Todos.*82/, /Sitio A.*48/, /Sitio B.*24/, /Sitio C.*10/];
  const textos = await marcas();
  for (const e of esperadas) {
    if (!textos.some(x => e.test(x)))
      throw new Error(`falta la pestaña ${e}: ${textos.join(' | ')}`);
  }
  await pagina.locator('.buscar__fila-marcas button', { hasText: 'Sitio B' }).click();
  await esperarA(async () => (await pagina.locator('.buscar__tarjeta').count()) === 24, {
    que: 'ver solo los 24 del sitio B',
  });
  await auditar('buscar-pestana-sitio-b');
  await pagina.locator('.buscar__fila-marcas button', { hasText: 'Todos' }).click();

  paso('tandas: 60 pintados y «Ver más» con el resto');
  await esperarA(async () => (await pagina.locator('.buscar__tarjeta').count()) === 60, {
    que: 'la primera tanda de 60',
  });
  const verMas = pagina.locator('.buscar__mas-resultados button');
  if (!/22/.test(await verMas.textContent()))
    throw new Error(`«Ver más»: ${await verMas.textContent()}`);
  await verMas.scrollIntoViewIfNeeded();
  await auditar('buscar-ver-mas');
  if ((await pagina.locator('.buscar__tarjeta').count()) < 82) await verMas.click();
  await esperarA(async () => (await pagina.locator('.buscar__tarjeta').count()) === 82, {
    que: 'los 82 tras «Ver más»',
  });
  await pagina.evaluate(() => window.scrollTo(0, 0));

  paso('filtros: «que contenga playa» deja 28; se quita con su marca');
  await pagina.locator('.buscar__boton-filtros').click();
  const hojaFiltros = pagina.locator('cg-hoja.buscar__hoja-filtros[abierta]');
  await hojaFiltros.waitFor();
  await auditar('buscar-filtros');
  await hojaFiltros.locator('.buscar__filtro').first().fill('playa');
  await pagina.keyboard.press('Escape');
  await hojaFiltros.waitFor({ state: 'detached' }).catch(() => {});
  await esperarA(async () => (await pagina.locator('.buscar__tarjeta').count()) === 28, {
    que: 'los 28 con «playa»',
  });
  await auditar('buscar-filtrado');
  await pagina.locator('.buscar__marcas .buscar__marca').first().click();
  await esperarA(async () => (await pagina.locator('.buscar__tarjeta').count()) >= 60, {
    que: 'quitar el filtro',
  });

  paso('«Recoger»: propuesta a la vista');
  await pagina.locator('.buscar__recoger').click();
  const recoger = pagina.locator('cg-hoja.recoger[abierta]');
  await recoger.waitFor();
  await recoger.locator('.recoger__mandar').waitFor();
  await esperar(500);
  await auditar('recoger');
  await pagina.keyboard.press('Escape');
  await esperar(400);

  paso('«Descargar los que llevan el nombre»');
  const boton = pagina.locator('.buscar__descargar-todo');
  const textoBoton = (await boton.textContent()).trim();
  registro('botón principal:', textoBoton);
  if (!/nombre/i.test(textoBoton) || !/28/.test(textoBoton)) {
    throw new Error(
      `S3: el botón principal no ofrece solo los que llevan el nombre: «${textoBoton}»`
    );
  }
  await boton.click();
  await pagina.getByText(/28 enviado/).waitFor();
  // Lo enviado sale de la lista con SU cifra (antes decía 44: contaba también lo repetido).
  await pagina.locator('.buscar__contador', { hasText: '28 ya enviados' }).waitFor();
  await auditar('descargar-enviado');
  const enviados = jd.estado.anadidos.flatMap(c => String(c.links).split(/\s+/).filter(Boolean));
  if (new Set(enviados).size !== 28)
    throw new Error(`JDownloader recibió ${new Set(enviados).size} (28)`);
  const carpetas = [...new Set(jd.estado.anadidos.map(c => c.destinationFolder))];
  registro('JDownloader: 28 enlaces en', carpetas.join(', '));
  if (carpetas.length !== 1 || !/Personas\/Ana Pérez$/.test(carpetas[0])) {
    throw new Error(`carpeta de destino: ${carpetas.join(', ')}`);
  }

  paso('Actividad → Descargas: de «en cola» a «terminado», con las cifras');
  await pagina.locator('cg-barra-inferior a[href="#/actividad"]').click();
  await pagina.locator('cg-chips.actividad__pestanas button[value="descargas"]').click();
  const fila = pagina.locator('.cs-fila', { hasText: 'Ana Pérez' }).first();
  await fila.waitFor();
  registro('fila al principio:', (await fila.innerText()).replace(/\s+/g, ' '));
  await auditar('actividad-descargas-en-curso');
  await esperarA(async () => /\bterminado ·/.test(await fila.innerText()), {
    ms: 45000,
    que: 'el paquete «terminado» en Actividad',
  });
  const final = (await fila.innerText()).replace(/\s+/g, ' ');
  registro('fila al final:', final);
  if (!/28 de 28 terminados/.test(final))
    throw new Error(`cifras del paquete terminado: «${final}»`);
  if (/0 de 0/.test(final)) throw new Error(`S2: «0 de 0» en un paquete terminado: «${final}»`);
  await auditar('actividad-descargas-terminado');
  await fila.locator('button[aria-label]').last().click();
  await pagina.locator('cg-hoja[abierta]').waitFor();
  await auditar('actividad-descargas-menu');
  await pagina.keyboard.press('Escape');

  paso('clipkeeper (simulado): lo esperado y el escaneo de la carpeta');
  await esperarA(() => ck.estado.escaneos.length > 0, {
    ms: 20000,
    que: 'el escaneo en clipkeeper',
  });
  registro('escaneo pedido:', JSON.stringify(ck.estado.escaneos[0]));
  if (ck.estado.escaneos[0].biblioteca_id !== 3) throw new Error('escaneo de otra biblioteca');

  paso('Avisos: «terminado» con su nombre');
  await pagina.locator('cg-chips.actividad__pestanas button[value="avisos"]').click();
  await pagina
    .locator('.cs-fila', { hasText: /terminad/i })
    .first()
    .waitFor();
  await auditar('actividad-avisos');

  paso('escritorio: Buscar con la misma búsqueda y Actividad');
  const esc = await abrir({ escritorio: true });
  await esc.pagina.goto(`${url}/#/buscar`);
  await esc.pagina.locator('.buscar__tarjeta').first().waitFor({ timeout: 30000 });
  await esc.auditar('escritorio-buscar');
  await esc.pagina.goto(`${url}/#/actividad/descargas`);
  await esc.pagina.locator('.cs-fila', { hasText: 'Ana Pérez' }).first().waitFor();
  await esc.auditar('escritorio-actividad');
});
