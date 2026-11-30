'use strict';

// Punto de entrada de clipscout para los recorridos y `e2e/instancia`: el mismo server.js, pero
// el proceso se llama «node …/e2e/servidor-e2e.js». En el servidor hay una limpieza periódica que
// mata todo proceso «node server.js» (y el Chromium de Playwright): con este nombre no lo toca.
require('../server.js');
