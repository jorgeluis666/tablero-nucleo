#!/usr/bin/env node
/**
 * datos.mjs — lee los datos de cada módulo activo del núcleo antes del build de una marca.
 * Corre desde la raíz del repo de la marca, con el núcleo en ./nucleo:
 *
 *   node nucleo/scripts/datos.mjs
 *
 * Cada módulo con "datos" en su modulo.json tiene su script (GA4: modulos/ga4/sync.mjs) y escribe su
 * *.local.json, que el repo ignora y build/incrustar.cjs mete en el HTML cifrado.
 *
 * Nunca hace fallar la publicación: si un módulo no tiene sus secrets, o su fuente no responde, lo avisa
 * (::warning:: en GitHub Actions) y el tablero se publica igual, con ese módulo mostrando cómo conectarlo.
 */
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';

const require = createRequire(import.meta.url);
const { modulos } = require('../build/incrustar.cjs');

const root = process.cwd();
const configPath = path.join(root, 'tablero.config.json');
const config = fs.existsSync(configPath) ? JSON.parse(fs.readFileSync(configPath, 'utf8')) : {};

for (const m of modulos(config)) {
  if (!m.datos || !m.datos.script) continue;
  const r = spawnSync(process.execPath, [path.join(m.dir, m.datos.script), '--salida', path.join(root, m.datos.archivo)], { stdio: 'inherit', env: process.env });
  if (r.status !== 0) console.log(`::warning::El módulo ${m.id} no pudo leer sus datos; el tablero se publica sin ellos.`);
}
