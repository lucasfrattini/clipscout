# Recorridos de punta a punta de clipscout

Chromium de verdad recorriendo clipscout como lo haría una persona en el teléfono (iPhone 13,
390×664) y en escritorio (1366×800), con una instancia propia levantada desde este código y todo lo
de fuera simulado en `127.0.0.x`. Nada sale a internet.

```bash
e2e/correr            # todos (≈ 1,5 min); 0 solo si pasan todos
e2e/correr 02 04      # solo los que empiezan por esos prefijos
npm run e2e           # lo mismo que e2e/correr
```

Capturas de cada pantalla y registros: `e2e/salida/ultimo/<recorrido>/` (fuera de git).

## Qué cubre

| Fichero                               | Flujo                                                                                                                                                                                                                                                                                                             |
| ------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `recorridos/01-acceso.mjs`            | Instalación nueva: asistente por la interfaz (contraseña corta, JDownloader, sitios, apps, móvil), aviso legal (título a la vista), guía, «Más» → Salir, contraseña mala, buena; escritorio.                                                                                                                      |
| `recorridos/02-buscar.mjs`            | Buscar en tres sitios: pestañas por sitio y sus cifras, tandas («Ver más»), filtros, «Recoger», «Descargar los que llevan el nombre» a JDownloader, Actividad → Descargas hasta «28 de 28 terminados», escaneo en clipkeeper, Avisos; escritorio.                                                                 |
| `recorridos/03-programadas-fotos.mjs` | Fotos: sin persona no manda nada; con persona, un paquete por álbum y lo esperado en clipkeeper. Programadas: crear, «Buscar ahora», pausar, reanudar, quitar; seguir a una persona de clipkeeper y dejar de seguir; escritorio.                                                                                  |
| `recorridos/04-ajustes-explorar.mjs`  | Ajustes (índice y secciones), apagar un sitio y que deje de buscarse, Diagnóstico, Explorar un listado, Analizar el enlace de una ficha, página 404; escritorio.                                                                                                                                                  |
| `recorridos/05-servicios-errores.mjs` | Ajustes → Diagnóstico: servicios con su estado (abrir no llama a nada), JDownloader se cae → «Probar» con qué se pierde y cómo arreglarlo, banda en Buscar, aviso en Actividad → Descargas, Errores recientes (servicio y pantalla, «Ver detalle», «Copiar», «Borrar»), Sistema corto en el teléfono; escritorio. |
| `recorridos/06-persona-rescate.mjs`   | Buscar una persona donde la mayoría lleva el nombre: el botón principal deja fuera a los demás y «Descargar todo» confirma; lo que JDownloader no sabe abrir no se rescata si su «vídeo» es una página (paquete «incompleto», sin ventanas de más); escritorio.                                                   |
| `../tests/e2e/humo.mjs`               | La prueba de humo de siempre (alta automática de un sitio, selección, «Recoger», compartir, «Parar», medidas de una mano).                                                                                                                                                                                        |

`tests/e2e/desplazamiento.mjs` necesita WebKit (no arranca en el servidor): va aparte, con
`npm run e2e:webkit`.

## Auditoría de pantalla

`lib/auditoria.mjs` se pasa en CADA pantalla visitada y el recorrido falla si hay: errores de
consola o de la página, respuestas 5xx de la app, desborde horizontal, botones o enlaces con el
texto cortado, controles sin nombre accesible, hojas o menús que se salen de la pantalla o con un
botón tapado por otra cosa, textos técnicos crudos («undefined», «NaN», «Cannot read», trazas,
claves i18n, «{variable}») o más de 3000 nodos. Las excepciones se dan una a una
(`{ regla, patron, motivo }`), nunca apagando una regla.

## Piezas

- `servidor-e2e.js`: el punto de entrada de las pruebas (el mismo `server.js` con otro nombre: un
  cron del servidor mata los procesos «node server.js» y el Chromium de Playwright cada 5 min).
- `lib/instancia.mjs`: arrancar y parar clipscout con sus datos en una carpeta; cuenta por API.
- `lib/falsos.mjs`: tres sitios (Sitio A/B/C en 127.0.0.1/2/3, A con álbumes; opciones
  `mayoriaConNombre` y `videoEsPagina`), un JDownloader con su capturador y su lista de descargas que
  terminan de verdad (opciones `noSabe`, `quitarTerminados` y `estado.mudo` para «cerrado»), y un clipkeeper con el protocolo
  crew (personas «Ana Pérez» y «Berta Gómez»).
- `lib/recorrido.mjs`: el arnés (datos temporales que se borran siempre, tope de 200 s por fichero,
  limpieza por PID, captura del fallo).
- `correr`: los corre uno a uno (< 4 min cada uno) y repite UNA vez el que muera desde fuera.
- `tras-desplegar`: la comprobación en solo lectura de la instancia de verdad (la usa
  `desplegar.sh`).
- Playwright: el de `node_modules` si está; si no, se instala solo en `e2e/.pw` (fuera de git).
  `PLAYWRIGHT=/ruta/index.mjs` manda.

## `e2e/instancia`: clipscout para el recorrido entre apps

```bash
e2e/instancia --puerto 31001 --datos /tmp/cs-entre-apps
# → {"url":"http://127.0.0.1:31001","clave_api":"…","pid":12345,"datos":"/tmp/cs-entre-apps",
#    "usuario":"ana","contrasena":"una-clave-larga-1"}
e2e/instancia --parar 12345
```

Levanta clipscout desde este código (proceso `node …/e2e/servidor-e2e.js`, separado: sigue vivo al
salir el comando, con su registro en `<datos>/servidor.log`), con la cuenta hecha. Si la carpeta ya
tenía cuenta, la reutiliza y da su clave. Con el puerto ocupado, falla en vez de dar por buena otra
instancia. `--parar` solo para un PID que sea una instancia de este código.

Opciones: `--usuario`, `--contrasena`, y `--entorno CLAVE=VALOR` (repetible) para el entorno de
clipscout. De fábrica no sale nada fuera: sin SearXNG, sin proxy, sin comprobar versiones en
clipgeist.com y sin detectar otras apps (`CLIPGEIST_DETECTAR=no`).

### Conectarla con otra app de Clipgeist (protocolo crew, docs/CREW.md)

Dos maneras:

1. **Como lo haría una persona**: con la clave de administración de la otra app,
   `POST <url>/api/ajustes/conexiones` con `{"app":"clipkeeper","url":"http://127.0.0.1:31000","api_key":"<clave de admin de clipkeeper>"}`
   y la cabecera `X-Api-Key: <clave_api de clipscout>`. clipscout prueba `/api/crew/v1/status`, se
   da de alta en la otra (`POST /api/crew/v1/conexiones`, recíproca) y cambia la clave pegada por
   la de conexión que le devuelve.
2. **Instalación conjunta**: la misma clave en todas y las URLs de las otras en el entorno; se
   conectan solas al arrancar (y reintentan unos minutos):

   ```bash
   e2e/instancia --puerto 31001 --datos /tmp/cs \
     --entorno CLIPGEIST_CLAVE=una-clave-comun-larga \
     --entorno CLIPGEIST_CLIPKEEPER_URL=http://127.0.0.1:31000 \
     --entorno CLIPGEIST_CLONBUSTER_URL=http://127.0.0.1:31002 \
     --entorno CLIPGEIST_CLIPSCOUT_URL=http://127.0.0.1:31001
   ```

Para que clipscout mande descargas hace falta un JDownloader (`PUT /api/ajustes/jdownloader`
`{"url": "...", "autostart": true, "biblioteca": <id en clipkeeper>}`); el falso de
`lib/falsos.mjs` (`crearJd`) sirve. Los sitios se dan de alta con `PUT /api/profiles` (ver
`perfilSitio` en `lib/falsos.mjs`).

Variables que lee clipscout y fija `e2e/instancia`: `PORT`, `HOST=127.0.0.1`, `DATA_DIR`,
`CREW_PATH`, `PROFILES_PATH`, `BROWSER_ENABLED=false`, `SECURITY_BLOCK_PRIVATE_ADDRESSES=false`
(los falsos viven en 127.0.0.x), `CLIPGEIST_DETECTAR=no`, `CLIPGEIST_VERSIONES_URL` (a un puerto
cerrado), `SEARXNG_URL=`, `OUTBOUND_PROXY=`, esperas a 0 y límites de peticiones altos.
