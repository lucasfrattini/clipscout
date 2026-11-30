// Recorrido 3 · Fotos y Programadas, en el teléfono:
//   Fotos de «Playa» (no es nadie): el botón no manda nada sin elegir persona (S1) → con «Ana
//   Pérez» manda cada álbum a su carpeta de fotos y lo esperado a clipkeeper (simulado).
//   Programadas: crear → «Buscar ahora» (y su resultado) → pausar → reanudar → quitar. Seguir a
//   una persona de clipkeeper → dejar de seguir.
import { esperar, recorrido } from '../lib/recorrido.mjs';

await recorrido(
  '03-programadas-fotos',
  async ({ url, jd, ck, abrir, paso, registro, esperarA, api }) => {
    const { pagina, auditar } = await abrir();

    paso('buscar «Playa» y abrir Fotos');
    await pagina.goto(`${url}/#/buscar`);
    await pagina.locator('.buscar__entrada').fill('Playa');
    await pagina.locator('.buscar__entrada').press('Enter');
    await pagina.locator('.buscar__tarjeta').first().waitFor({ timeout: 30000 });
    await pagina.waitForFunction(() => document.querySelector('.buscar__parar')?.hidden, null, {
      timeout: 60000,
    });
    await pagina.locator('.buscar__fotos').click();
    const hoja = pagina.locator('cg-hoja.fotos[abierta]');
    await hoja.waitFor();
    await hoja.locator('.fotos__album').first().waitFor();
    await esperar(400);
    const albumes = await hoja.locator('.fotos__album').count();
    if (albumes !== 2) throw new Error(`Fotos: ${albumes} álbumes (2)`);

    paso('sin persona: el botón no manda (S1)');
    const mandar = hoja.locator('.fotos__mandar');
    const texto = (await mandar.textContent()).trim();
    registro('botón sin persona:', texto);
    if (!(await mandar.isDisabled())) throw new Error(`S1: «${texto}» activo sin persona elegida`);
    if (/Ana|Berta/.test(texto)) throw new Error(`S1: el botón ya nombra a alguien: «${texto}»`);
    await auditar('fotos-sin-persona');
    await mandar.click({ force: true }).catch(() => {});
    await esperar(500);
    if (jd.estado.anadidos.some(c => /Fotos/.test(c.destinationFolder || ''))) {
      throw new Error('S1: se mandaron fotos sin persona');
    }

    paso('con «Ana Pérez»: un paquete por álbum en su carpeta de fotos');
    await hoja.locator('select').selectOption({ label: 'Ana Pérez' });
    await esperarA(
      async () => /Ana Pérez/.test(await mandar.textContent()) && !(await mandar.isDisabled()),
      {
        que: 'el botón con «Ana Pérez»',
      }
    );
    await auditar('fotos-con-persona');
    await mandar.click();
    await pagina
      .getByText(/Ana Pérez/)
      .filter({ hasText: /mandad|enviad/i })
      .first()
      .waitFor({ timeout: 30000 });
    const fotos = jd.estado.anadidos.filter(c => /Fotos/.test(c.destinationFolder || ''));
    registro(
      'paquetes de fotos:',
      fotos.map(c => `${c.destinationFolder} (${String(c.links).split(/\s+/).length})`).join(' | ')
    );
    // Un paquete por álbum, todos en <persona>/Fotos (sin subcarpeta por álbum: así lo pidió Lucas).
    if (
      fotos.length !== 2 ||
      !fotos.every(c => /Personas\/Ana Pérez\/Fotos$/.test(c.destinationFolder))
    ) {
      throw new Error('las fotos no fueron a Personas/Ana Pérez/Fotos');
    }
    if (new Set(fotos.map(c => c.packageName)).size !== 2)
      throw new Error('los dos álbumes en el mismo paquete');
    const esperadosFotos = ck.estado.esperados
      .flatMap(e => e.items || [])
      .filter(i => i.tipo === 'album');
    if (esperadosFotos.length !== 2)
      throw new Error(`clipkeeper recibió ${esperadosFotos.length} álbumes esperados (2)`);
    await auditar('fotos-mandadas');
    await pagina.keyboard.press('Escape');
    await esperar(400);

    paso('Programadas: crear «Viajes»');
    await pagina.goto(`${url}/#/actividad/programadas`);
    await pagina.getByRole('button', { name: 'Nueva programada' }).click();
    const form = pagina.locator('#form-programada');
    await form.waitFor();
    await esperar(400);
    await auditar('programada-nueva');
    await form.locator('input').first().fill('Viajes');
    await pagina.locator('button[form="form-programada"]').click();
    const fila = pagina.locator('.actividad__prog', { hasText: 'Viajes' });
    await fila.waitFor();
    await auditar('programadas');

    paso('«Buscar ahora» y su resultado');
    await fila.getByRole('button', { name: /ahora/i }).click();
    await esperarA(
      async () => {
        const { programadas } = await api('/api/ajustes/programadas');
        return programadas.find(p => p.termino === 'Viajes')?.ultimo;
      },
      { ms: 60000, que: 'la vuelta de «Viajes»' }
    );
    await esperarA(async () => /Última vez .*encontrados/.test(await fila.innerText()), {
      ms: 15000,
      que: 'la fila con su resultado',
    });
    registro('programada tras buscar:', (await fila.innerText()).replace(/\s+/g, ' '));
    await auditar('programada-buscada');

    paso('pausar y reanudar');
    const menu = async () => {
      await fila.locator('button[aria-haspopup], button[aria-label^="Más"]').last().click();
      await pagina.locator('cg-hoja[abierta] .cs-menu-lista').waitFor();
    };
    await menu();
    await auditar('programada-menu');
    await pagina.locator('cg-hoja[abierta] .cs-menu-accion', { hasText: 'Pausar' }).click();
    await esperarA(async () => /en pausa/.test(await fila.innerText()), {
      que: '«en pausa» en la fila',
    });
    const { programadas } = await api('/api/ajustes/programadas');
    if (programadas.find(p => p.termino === 'Viajes')?.activa !== false)
      throw new Error('pausar no guardó');
    await auditar('programada-pausada');
    await menu();
    await pagina.locator('cg-hoja[abierta] .cs-menu-accion', { hasText: 'Reanudar' }).click();
    await esperarA(async () => !/en pausa/.test(await fila.innerText()), { que: 'reanudada' });

    paso('seguir a «Berta Gómez» (de clipkeeper) y dejar de seguir');
    await pagina.getByRole('button', { name: 'Seguir a una persona' }).click();
    const hojaSeguir = pagina.locator('cg-hoja[abierta]', { hasText: 'Seguir a una persona' });
    await hojaSeguir.locator('select').waitFor();
    await hojaSeguir.locator('select').selectOption({ label: 'Berta Gómez' });
    await auditar('seguir');
    await hojaSeguir.getByRole('button', { name: 'Seguir a una persona' }).click();
    const seguida = pagina.locator('.actividad__seguida', { hasText: 'Berta Gómez' });
    await seguida.waitFor();
    await auditar('seguida');
    await seguida.locator('button[aria-label]').last().click();
    await pagina
      .locator('cg-hoja[abierta] .cs-menu-accion', { hasText: 'Dejar de seguir' })
      .click();
    const confirmar = pagina
      .locator('cg-dialogo, cg-hoja[abierta], [role=dialog]')
      .filter({ hasText: /Berta Gómez/ })
      .last();
    await confirmar.waitFor();
    await auditar('dejar-de-seguir');
    await confirmar.getByRole('button', { name: 'Dejar de seguir' }).click();
    await seguida.waitFor({ state: 'detached' });

    paso('quitar la programada');
    await menu();
    await pagina.locator('cg-hoja[abierta] .cs-menu-accion', { hasText: 'Quitar' }).click();
    const confirmarQuitar = pagina
      .locator('cg-dialogo, [role=dialog]')
      .filter({ hasText: /Viajes/ })
      .last();
    await confirmarQuitar.getByRole('button', { name: /Quitar/ }).click();
    await fila.waitFor({ state: 'detached' });
    await auditar('programadas-vacio');

    paso('escritorio: Actividad → Programadas');
    const esc = await abrir({ escritorio: true });
    await esc.pagina.goto(`${url}/#/actividad/programadas`);
    await esc.pagina.getByRole('button', { name: 'Nueva programada' }).waitFor();
    await esc.auditar('escritorio-programadas');
  }
);
