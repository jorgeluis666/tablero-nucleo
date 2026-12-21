#!/usr/bin/env node
/**
 * adoptar.mjs — conecta un tablero de marca al núcleo. Se hace UNA vez por marca; después, todo lo
 * que entre al núcleo le llega solo.
 *
 *   node scripts/adoptar.mjs <carpeta del repo de la marca> --marca "Tierra Films" [--moneda "S/."]
 *   node scripts/adoptar.mjs <carpeta> --check [--ref origin/main]     # solo dice qué haría
 *
 * Qué toca (y nada más), sin repetir lo que ya esté:
 *   js/navigation.js         dos líneas: suma las vistas del núcleo a VIEW_META y abre el módulo al mostrarlo
 *   scripts/build.js         una línea: build/incrustar.cjs mete el núcleo en el HTML antes de cifrarlo
 *   .github/workflows/*.yml  en cada workflow que corre scripts/build.js: descarga el núcleo, lee los datos
 *                            de sus módulos (GA4…) y, si no se publicaba a diario, lo hace a las 07:20 de Lima
 *   tablero.config.json      marca, moneda y módulos (se crea si no existe)
 *   .gitignore               nucleo/ y *.local.json: el núcleo se descarga y los datos del cliente no se suben
 *
 * Lo propio de cada marca (de dónde sale su gasto de Google Ads, su CRM) no lo adivina: va en
 * js/nucleo-fuentes.js, que se escribe a mano si la marca quiere el modo Cruce de GA4.
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const argv = process.argv.slice(2);
const arg = (n, d) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : d; };
const dir = path.resolve(argv.find(a => !a.startsWith('--') && argv[argv.indexOf(a) - 1]?.startsWith('--') !== true) || '.');
const CHECK = argv.includes('--check');
const REF = arg('--ref');
const REPO_NUCLEO = arg('--nucleo', 'jorgeluis666/tablero-nucleo');

const leer = rel => {
  if (REF) {
    try { return execFileSync('git', ['-C', dir, 'show', `${REF}:${rel}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); } catch { return null; }
  }
  const p = path.join(dir, rel);
  return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : null;
};
const listarWorkflows = () => {
  if (REF) {
    try { return execFileSync('git', ['-C', dir, 'ls-tree', '--name-only', `${REF}`, '.github/workflows/'], { encoding: 'utf8' }).split('\n').filter(f => f.endsWith('.yml')); } catch { return []; }
  }
  const d = path.join(dir, '.github', 'workflows');
  return fs.existsSync(d) ? fs.readdirSync(d).filter(f => f.endsWith('.yml')).map(f => `.github/workflows/${f}`) : [];
};

const cambios = [];
const problemas = [];
// Todo o nada: los cambios se escriben al final y solo si no hubo ningún problema, para no dejar un
// tablero a medio adoptar (o archivos sueltos en una carpeta que no es un tablero).
function escribir(rel, antes, despues, que) {
  if (antes === despues) return;
  cambios.push({ rel, despues, que });
}

// Respeta los saltos de línea del archivo (varios repos tienen CRLF en la copia de trabajo).
const eol = t => (t.includes('\r\n') ? '\r\n' : '\n');
const conEol = (t, s) => s.replace(/\n/g, eol(t));

// ── js/navigation.js ──
{
  const rel = 'js/navigation.js';
  let t = leer(rel);
  if (t == null) problemas.push(`${rel}: no existe`);
  else {
    const antes = t;
    if (!t.includes('LRModulos?.metas()')) {
      const m = /const VIEW_META = \{[\s\S]*?\r?\n  \};\r?\n/.exec(t);
      if (!m) problemas.push(`${rel}: no encontré «const VIEW_META = {…};»`);
      else {
        const linea = conEol(t, '  // Vistas de los módulos del núcleo compartido (tablero-nucleo), como GA4.\n  Object.assign(VIEW_META, window.LRModulos?.metas() || {});\n');
        t = t.slice(0, m.index + m[0].length) + linea + t.slice(m.index + m[0].length);
      }
    }
    if (!t.includes('LRModulos?.abrir(viewId)')) {
      // Sin \r en la coincidencia: la línea nueva va entre «;» y el salto original, con el mismo salto.
      const re = /^([ \t]*)saveView\(viewId\);(?=\r?$)/m;
      const m = re.exec(t);
      if (!m) problemas.push(`${rel}: no encontré «saveView(viewId);» dentro de showView`);
      else {
        const fin = m.index + m[0].length;
        t = t.slice(0, fin) + eol(t) + `${m[1]}window.LRModulos?.abrir(viewId);` + t.slice(fin);
      }
    }
    escribir(rel, antes, t, 'vistas y apertura de los módulos del núcleo');
  }
}

// ── scripts/build.js ──
{
  const rel = 'scripts/build.js';
  const t = leer(rel);
  if (t == null) problemas.push(`${rel}: no existe`);
  else if (!t.includes('nucleo/build/incrustar.cjs') && !t.includes("'nucleo', 'build', 'incrustar.cjs'")) {
    const m = /^([ \t]*)let html = readFile\(['"]index\.html['"]\);(?=\r?$)/m.exec(t);
    if (!m) problemas.push(`${rel}: no encontré «let html = readFile('index.html');»`);
    else if (!/\bROOT\b/.test(t) || !/require\(['"]fs['"]\)/.test(t) || !/require\(['"]path['"]\)/.test(t)) problemas.push(`${rel}: no usa ROOT, fs y path como el de Tierra Films`);
    else {
      const i = m[1];
      const bloque = conEol(t, `\n\n${i}// Núcleo compartido (tablero-nucleo): módulos como GA4, iguales en todos los tableros. El workflow lo\n`
        + `${i}// descarga en nucleo/; sin él (un build local) el tablero sale sin esos módulos.\n`
        + `${i}const nucleo = path.join(ROOT, 'nucleo', 'build', 'incrustar.cjs');\n`
        + `${i}if (fs.existsSync(nucleo)) html = require(nucleo)(html, ROOT);\n`
        + `${i}else console.warn('[build] sin nucleo/: el tablero sale sin los módulos del núcleo');`);
      const fin = m.index + m[0].length;
      escribir(rel, t, t.slice(0, fin) + bloque + t.slice(fin), 'incrusta el núcleo antes de cifrar');
    }
  }
}

// ── workflows que publican ──
{
  const publicadores = listarWorkflows().filter(rel => /node scripts\/build\.js/.test(leer(rel) || ''));
  if (!publicadores.length) problemas.push('.github/workflows: ningún workflow corre scripts/build.js');
  for (const rel of publicadores) {
    let t = leer(rel);
    const antes = t;
    const e = eol(t);
    if (!t.includes(REPO_NUCLEO)) {
      const lineas = t.split(/\r?\n/);
      const iBuild = lineas.findIndex(l => /node scripts\/build\.js/.test(l));
      let iPaso = iBuild;
      while (iPaso > 0 && !/^\s*- (name|run|uses):/.test(lineas[iPaso])) iPaso--;
      const sangria = /^(\s*)-/.exec(lineas[iPaso])[1];
      const p = s => `${sangria}${s}`;
      const pasos = [
        p('# Núcleo compartido (tablero-nucleo): los módulos comunes a todos los tableros, como GA4.'),
        p('# NUCLEO_REF (variable del repo) fija una versión; sin ella, la última de main.'),
        p('- name: Núcleo compartido'),
        p('  uses: actions/checkout@11bd71901bbe5b1630ceea73d27597364c9af683 # v4.2.2'),
        p('  with:'),
        p(`    repository: ${REPO_NUCLEO}`),
        p("    ref: ${{ vars.NUCLEO_REF || 'main' }}"),
        p('    path: nucleo'),
        '',
        p('# Datos de los módulos del núcleo. Quedan en *.local.json (ignorados) y viajan solo dentro del HTML'),
        p('# cifrado. Sin sus secrets el módulo muestra cómo conectarlo; nunca para la publicación.'),
        p('- name: Datos del núcleo (GA4)'),
        p('  env:'),
        p('    GA4_PROPERTY_ID: ${{ secrets.GA4_PROPERTY_ID }}'),
        p('    GA4_CREDENTIALS: ${{ secrets.GA4_CREDENTIALS }}'),
        p('  run: node nucleo/scripts/datos.mjs'),
        '',
      ];
      lineas.splice(iPaso, 0, ...pasos);
      t = lineas.join(e);
    }
    // GA4 cambia cada día: un tablero que solo se publica con un push lo enseñaría viejo.
    if (!/^\s+schedule:/m.test(t) && /^on:/m.test(t)) {
      const m = /^([ \t]+)workflow_dispatch:[^\r\n]*/m.exec(t);
      if (m) {
        const fin = m.index + m[0].length;
        t = t.slice(0, fin) + e + `${m[1]}# Publicación diaria (07:20 de Lima) para que los módulos del núcleo, como GA4, estén al día.` + e + `${m[1]}schedule:` + e + `${m[1]}  - cron: '20 12 * * *'` + t.slice(fin);
      } else problemas.push(`${rel}: no encontré workflow_dispatch para añadir la publicación diaria`);
    }
    escribir(rel, antes, t, 'descarga el núcleo y lee sus datos antes del build');
  }
}

// ── tablero.config.json ──
{
  const rel = 'tablero.config.json';
  if (leer(rel) == null) {
    const marca = arg('--marca', '');
    if (!marca) problemas.push(`${rel}: no existe; pasa --marca "Nombre" para crearlo`);
    const cfg = { marca, moneda: arg('--moneda', 'S/.'), modulos: { ga4: { activo: true } } };
    escribir(rel, null, JSON.stringify(cfg, null, 2) + '\n', `marca «${marca}», módulos del núcleo`);
  }
}

// ── .gitignore ──
{
  const rel = '.gitignore';
  const t = leer(rel) || '';
  const faltan = ['nucleo/', '*.local.json'].filter(l => !t.split(/\r?\n/).includes(l));
  if (faltan.length) {
    const e = t ? eol(t) : '\n';
    const add = `${t && !t.endsWith('\n') ? e : ''}${e}# Núcleo compartido: se descarga al publicar, y los datos de sus módulos no se suben (repo público)${e}${faltan.join(e)}${e}`;
    escribir(rel, t, t + add, faltan.join(', '));
  }
}

const nombre = path.basename(dir);
const escribe = !CHECK && !problemas.length;
if (escribe) cambios.forEach(c => fs.writeFileSync(path.join(dir, c.rel), c.despues));
if (problemas.length) {
  console.log(`✗ ${nombre}${CHECK ? '' : ' (no se escribió nada)'}`);
  problemas.forEach(p => console.log(`    ${p}`));
  process.exitCode = 1;
} else console.log(`✓ ${nombre}${CHECK ? ' (sin escribir)' : ''}`);
cambios.forEach(c => console.log(`    ${escribe ? 'hecho' : 'haría'}: ${c.rel}: ${c.que}`));
