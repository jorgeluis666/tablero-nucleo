/**
 * incrustar.cjs — mete el núcleo en el index.html de una marca durante su build.
 *
 * Lo llama scripts/build.js de cada tablero (una línea que pone scripts/adoptar.mjs):
 *
 *   html = require('<raíz>/nucleo/build/incrustar.cjs')(html, ROOT);
 *
 * y hace, en este orden:
 *   1. En <head>: window.LR_BOARD (de tablero.config.json), window.LR_DATOS (los *.local.json que dejó
 *      scripts/datos.mjs) y lib/lr-modulos.js, para que todo lo que venga después pueda registrarse.
 *   2. En <head>: el CSS de cada módulo activo.
 *   3. Justo antes de <script src="js/navigation.js">: el JS de cada módulo activo y, si existe,
 *      js/nucleo-fuentes.js de la marca. Antes de la navegación, porque esta lee al arrancar las vistas
 *      que el registro le suma (LRModulos.metas()).
 *
 * Todo va en línea, sin <script src>: el build de las marcas cifra un solo HTML y rechaza cualquier
 * archivo local que no esté incrustado. Por la misma razón los datos de GA4 nunca tocan el repositorio,
 * que es público: viajan aquí, dentro del HTML cifrado.
 *
 * Un módulo está activo si tablero.config.json lo dice (modulos.<id>.activo) o, si no dice nada, si su
 * modulo.json trae "porDefecto": true. Así un módulo nuevo del núcleo llega a todos los tableros sin
 * tocar ninguno; una marca que no lo quiera lo apaga con "activo": false.
 */
'use strict';

const fs = require('fs');
const path = require('path');

const NUCLEO = path.join(__dirname, '..');
const enLinea = s => String(s).replace(/<\/script/gi, '<\\/script').replace(/<!--/g, '<\\!--');
const json = v => JSON.stringify(v).replace(/</g, '\\u003c');

function leerJson(ruta, porOmision) {
  if (!fs.existsSync(ruta)) return porOmision;
  return JSON.parse(fs.readFileSync(ruta, 'utf8'));
}

function modulos(config) {
  const dir = path.join(NUCLEO, 'modulos');
  return fs.readdirSync(dir)
    .filter(d => fs.existsSync(path.join(dir, d, 'modulo.json')))
    .map(d => Object.assign({ dir: path.join(dir, d) }, leerJson(path.join(dir, d, 'modulo.json'))))
    .filter(m => {
      const c = (config.modulos || {})[m.id];
      return c && c.activo !== undefined ? c.activo !== false : m.porDefecto === true;
    })
    .sort((a, b) => a.id.localeCompare(b.id));
}

function incrustar(html, root, opciones = {}) {
  const log = opciones.log || console.log;
  const config = leerJson(path.join(root, 'tablero.config.json'), {});
  const activos = modulos(config);

  const datos = {};
  for (const m of activos) {
    if (!m.datos || !m.datos.archivo) continue;
    const ruta = path.join(root, m.datos.archivo);
    datos[m.id] = fs.existsSync(ruta) ? JSON.parse(fs.readFileSync(ruta, 'utf8')) : null;
    log(`[núcleo] ${m.id}: ${datos[m.id] ? 'con datos' : 'sin datos (el módulo muestra cómo conectarlo)'}`);
  }

  const board = { marca: config.marca || '', moneda: config.moneda || 'S/.', modulos: config.modulos || {} };
  const registro = fs.readFileSync(path.join(NUCLEO, 'lib', 'lr-modulos.js'), 'utf8');
  const css = activos.filter(m => m.css).map(m => fs.readFileSync(path.join(m.dir, m.css), 'utf8')).join('\n');
  const cabeza = `<script>window.LR_BOARD = ${json(board)};window.LR_DATOS = ${json(datos)};</script>`
    + `<script>${enLinea(registro)}</script>`
    + (css ? `<style>${css}</style>` : '');

  const fuentes = path.join(root, 'js', 'nucleo-fuentes.js');
  const scripts = activos.filter(m => m.js).map(m => `<script>${enLinea(fs.readFileSync(path.join(m.dir, m.js), 'utf8'))}</script>`)
    .concat(fs.existsSync(fuentes) ? [`<script>${enLinea(fs.readFileSync(fuentes, 'utf8'))}</script>`] : [])
    .join('\n');

  if (!html.includes('</head>')) throw new Error('[núcleo] index.html no tiene </head>');
  html = html.replace('</head>', () => `${cabeza}</head>`);

  const nav = /<script src="js\/navigation\.js(?:\?[^"]*)?"><\/script>/.exec(html);
  if (nav) html = html.slice(0, nav.index) + scripts + '\n' + html.slice(nav.index);
  else if (html.includes('</body>')) {
    log('[núcleo] aviso: no encontré js/navigation.js; los módulos van al final y la navegación de la marca no los verá');
    html = html.replace('</body>', () => `${scripts}</body>`);
  } else throw new Error('[núcleo] index.html no tiene </body>');

  log(`[núcleo] módulos: ${activos.map(m => m.id).join(', ') || 'ninguno'}${fs.existsSync(fuentes) ? ' · con js/nucleo-fuentes.js' : ''}`);
  return html;
}

module.exports = incrustar;
module.exports.modulos = modulos;
