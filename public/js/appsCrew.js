/**
 * La hoja «Apps» (el último botón de la barra): las tres apps de Clipgeist y «Salir». Vivía dentro
 * de la vista Ajustes, así que para pintar esta hoja al arrancar había que cargar Ajustes entera
 * (CS-15/CS-22); ahora es un módulo pequeño y Ajustes se carga al abrirla.
 */

import { ajustes, estadoAcceso } from './api.js';
import { el } from './dom.js';
import { t } from './i18n/index.js';
import { urlDeApp } from './unaMano.js';

/** Avisa a la hoja de que cambiaron las conexiones (para repintar sus iconos). */
const EVENTO = 'clipscout:conexiones';
export const avisarCambio = () => window.dispatchEvent(new Event(EVENTO));

/**
 * Las tres apps de Clipgeist, en el menú del logo (hoja #hoja-apps): la actual marcada y las que no
 * están conectadas, apagadas. La dirección de cada una es la guardada, pero vista DESDE ESTE
 * NAVEGADOR: si es «localhost» o el nombre del contenedor, se usa la máquina desde la que se mira
 * clipscout (antes, desde el móvil apuntaban al propio teléfono y no abrían nada).
 */
export function initCrewCabecera(contenedor) {
  const pintar = async () => {
    let conexiones = [];
    try {
      conexiones = await ajustes.conexiones();
    } catch {
      conexiones = [];
    }
    // cg-ui 1.7.0: la misma lista en las cuatro apps (icono, nombre y para qué sirve).
    const fila = app => {
      const contenido = detalle => [
        el('img', {
          attrs: { src: `/img/crew/${app}.png`, alt: '', width: 40, height: 40, loading: 'lazy' },
        }),
        el('span', { children: [el('b', { text: app }), el('small', { text: detalle })] }),
      ];
      if (app === 'clipscout') {
        return el('span', {
          className: 'cg-app',
          attrs: { 'aria-current': 'page' },
          children: contenido(t('crew.estasAqui')),
        });
      }
      const c = conexiones.find(x => x.app === app);
      return c
        ? el('a', {
            className: 'cg-app',
            attrs: {
              href: urlDeApp(c.url, window.location.hostname, {
                cifrada: window.location.protocol === 'https:' && Boolean(window.location.port),
              }),
              title: t('crew.ir', { nombre: c.nombre }),
            },
            children: contenido(t(`rol.${app}`)),
          })
        : el('span', {
            className: 'cg-app cg-app--apagada',
            children: contenido(t('crew.sinConectar')),
          });
    };
    const apps = ['clipscout', 'clonbuster', 'clipkeeper', 'clipcut'];
    contenedor.replaceChildren(...apps.map(fila));
    document.getElementById('crew-mas')?.replaceChildren(...apps.map(fila));
  };
  window.addEventListener(EVENTO, pintar);
  botonSalir(contenedor.parentElement.querySelector('.cs-apps-acciones'));
  return pintar();
}

/**
 * «Salir», en el menú del logo (en el mismo sitio en las tres apps). Solo si hay contraseña: sin
 * ella no hay sesión que cerrar.
 */
async function botonSalir(destino) {
  const estado = await estadoAcceso();
  // El «Salir» de la hoja «Más» (teléfono) sale solo si hay sesión que cerrar.
  if (estado.protegido) document.getElementById('mas-salir')?.removeAttribute('hidden');
  if (!destino || !estado.protegido || destino.querySelector('.cs-salir')) return;
  destino.append(
    el('button', {
      className: 'cg-boton cs-salir',
      attrs: {
        type: 'button',
        title: estado.usuario ? t('cab.cerrarSesion', { usuario: estado.usuario }) : '',
      },
      text: t('cab.salir'),
      on: {
        click: async () => {
          await fetch('/api/auth/logout', { method: 'POST' });
          location.replace('/login');
        },
      },
    })
  );
}

/**
 * Versión nueva (SU-13): un punto en el botón «Apps» y, dentro de la hoja, un enlace a Ajustes →
 * Sistema → Acerca de con las novedades. `estado` es lo de /api/actualizaciones.
 */
export function marcarVersionNueva(estado) {
  const boton = document.getElementById('boton-apps');
  const hay = Boolean(estado?.hay_nueva);
  boton?.classList.toggle('cs-con-aviso', hay);
  if (boton) {
    if (hay) boton.setAttribute('title', t('apps.versionNueva', { version: estado.ultima }));
    else boton.removeAttribute('title');
  }
  const enMas = document.getElementById('mas-version-nueva');
  if (enMas) {
    enMas.toggleAttribute('hidden', !hay);
    enMas.textContent = hay ? t('apps.versionNueva', { version: estado.ultima }) : '';
  }
  const acciones = document.querySelector('#hoja-apps .cs-apps-acciones');
  let enlace = document.getElementById('apps-version-nueva');
  if (!hay) {
    enlace?.remove();
    return;
  }
  if (!acciones) return;
  if (!enlace) {
    enlace = document.createElement('a');
    enlace.id = 'apps-version-nueva';
    enlace.className = 'cg-boton cs-version-nueva';
    enlace.href = '#/ajustes/acerca';
    enlace.addEventListener('click', () => document.getElementById('hoja-apps')?.cerrar?.());
    acciones.prepend(enlace);
  }
  enlace.textContent = t('apps.versionNueva', { version: estado.ultima });
}
