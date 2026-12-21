// build/incrustar.cjs y scripts/adoptar.mjs sobre una marca de mentira.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const incrustar = require('../build/incrustar.cjs');
const ADOPTAR = fileURLToPath(new URL('../scripts/adoptar.mjs', import.meta.url));

const HTML = '<!DOCTYPE html><html><head><title>x</title></head><body><nav><button class="s-item" data-view-target="view-obj"></button></nav>'
  + '<section class="view" id="view-obj"></section><script src="js/objectives.js?v=1"></script><script src="js/navigation.js?v=1"></script></body></html>';

function marca(archivos) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'marca-'));
  for (const [rel, txt] of Object.entries(archivos)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), txt);
  }
  return dir;
}
const callado = { log: () => {} };

test('incrustar: datos y registro en <head>, módulos antes de la navegación, sin <script src> nuevos', () => {
  const dir = marca({
    'tablero.config.json': JSON.stringify({ marca: 'Marca </script>', moneda: 'US$' }),
    'data/ga4.local.json': JSON.stringify({ months: [{ id: '2026-10' }], nota: '</script><b>' }),
    'js/nucleo-fuentes.js': "LRModulos.declarar('crmNombre', 'CRM X');",
  });
  const out = incrustar(HTML, dir, callado);
  const head = out.slice(0, out.indexOf('</head>'));
  assert.match(head, /window\.LR_BOARD = \{"marca":"Marca \\u003c\/script>","moneda":"US\$"/);
  assert.match(head, /window\.LR_DATOS = \{"ga4":\{"months"/);
  assert.match(head, /window\.LRModulos = api/);
  assert.match(head, /#view-ga4/);                                   // el CSS del módulo
  const iGa4 = out.indexOf("const ID = 'ga4'");
  const iFuentes = out.indexOf("LRModulos.declarar('crmNombre'");
  const iNav = out.indexOf('<script src="js/navigation.js');
  assert.ok(iGa4 > out.indexOf('</head>') && iGa4 < iNav, 'GA4 va antes de navigation.js');
  assert.ok(iFuentes > iGa4 && iFuentes < iNav, 'las fuentes de la marca van después del módulo y antes de la navegación');
  assert.equal((out.match(/<script src=/g) || []).length, 2, 'solo quedan los dos <script src> de la marca, que incrusta su build');
  assert.equal((out.match(/<\/script><b>/g) || []).length, 0, 'un </script> en los datos no cierra la etiqueta');
});

test('incrustar: sin datos, GA4 recibe null (y muestra cómo conectarlo); apagado, no entra', () => {
  const sin = incrustar(HTML, marca({}), callado);
  assert.match(sin, /window\.LR_DATOS = \{"ga4":null\}/);
  const apagado = incrustar(HTML, marca({ 'tablero.config.json': JSON.stringify({ modulos: { ga4: { activo: false } } }) }), callado);
  assert.doesNotMatch(apagado, /const ID = 'ga4'/);
  assert.match(apagado, /window\.LRModulos = api/);                  // el registro va siempre
});

const NAV = `(function () {
  const VIEW_META = {
    'view-obj': { title: 'Objetivos' },
  };

  function showView(viewId) {
    const meta = VIEW_META[viewId] || VIEW_META['view-obj'];
    saveView(viewId);

    if (viewId === 'view-obj') {}
  }
})();
`;
const BUILD = `const fs = require('fs');\nconst path = require('path');\nconst ROOT = path.join(__dirname, '..');\nfunction main() {\n  let html = readFile('index.html');\n  return html;\n}\n`;
const WF = `name: Publicar\non:\n  push:\n    branches: [main]\n  workflow_dispatch:\n\njobs:\n  build:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@v4\n\n      - name: Build\n        env:\n          X: y\n        run: |\n          node scripts/build.js\n`;

test('adoptar: deja la marca conectada y repetirlo no cambia nada', () => {
  const dir = marca({ 'js/navigation.js': NAV, 'scripts/build.js': BUILD, '.github/workflows/deploy-pages.yml': WF, '.gitignore': 'node_modules/\n' });
  const run = () => execFileSync(process.execPath, [ADOPTAR, dir, '--marca', 'Prueba'], { encoding: 'utf8' });
  run();
  const nav = fs.readFileSync(path.join(dir, 'js/navigation.js'), 'utf8');
  assert.match(nav, /  \};\n  \/\/ Vistas de los módulos[^\n]*\n  Object\.assign\(VIEW_META, window\.LRModulos\?\.metas\(\) \|\| \{\}\);\n/);
  assert.match(nav, /    saveView\(viewId\);\n    window\.LRModulos\?\.abrir\(viewId\);\n/);
  const build = fs.readFileSync(path.join(dir, 'scripts/build.js'), 'utf8');
  assert.match(build, /let html = readFile\('index\.html'\);\n\n  \/\/ Núcleo compartido/);
  const wf = fs.readFileSync(path.join(dir, '.github/workflows/deploy-pages.yml'), 'utf8');
  assert.ok(wf.indexOf('repository: jorgeluis666/tablero-nucleo') < wf.indexOf('- name: Build'), 'el núcleo se descarga antes del build');
  assert.match(wf, /      - name: Datos del núcleo \(GA4\)\n        env:\n          GA4_PROPERTY_ID: \$\{\{ secrets\.GA4_PROPERTY_ID \}\}/);
  assert.match(wf, /  workflow_dispatch:\n[^\n]*\n  schedule:\n    - cron: '20 12 \* \* \*'/);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'tablero.config.json'), 'utf8')).marca, 'Prueba');
  assert.match(fs.readFileSync(path.join(dir, '.gitignore'), 'utf8'), /^nucleo\/$/m);

  const antes = ['js/navigation.js', 'scripts/build.js', '.github/workflows/deploy-pages.yml', '.gitignore', 'tablero.config.json'].map(f => fs.readFileSync(path.join(dir, f), 'utf8'));
  const salida = run();
  const despues = ['js/navigation.js', 'scripts/build.js', '.github/workflows/deploy-pages.yml', '.gitignore', 'tablero.config.json'].map(f => fs.readFileSync(path.join(dir, f), 'utf8'));
  assert.deepEqual(despues, antes);
  assert.doesNotMatch(salida, /hecho:/);
});

test('adoptar: conserva los CRLF de la copia de trabajo', () => {
  const dir = marca({ 'js/navigation.js': NAV.replace(/\n/g, '\r\n'), 'scripts/build.js': BUILD.replace(/\n/g, '\r\n'), '.github/workflows/deploy-pages.yml': WF.replace(/\n/g, '\r\n') });
  execFileSync(process.execPath, [ADOPTAR, dir, '--marca', 'Prueba'], { encoding: 'utf8' });
  for (const f of ['js/navigation.js', 'scripts/build.js', '.github/workflows/deploy-pages.yml']) {
    const t = fs.readFileSync(path.join(dir, f), 'utf8');
    assert.equal((t.match(/(?<!\r)\n/g) || []).length, 0, `${f} quedó con saltos mezclados`);
  }
});
