#!/usr/bin/env node
/**
 * publicar.mjs — vuelve a publicar los tableros adoptados para que tomen el núcleo nuevo.
 *
 * Lanza (workflow_dispatch) el workflow de publicación de cada tablero de tableros.json con "adoptado": true.
 * Cada tablero descarga el núcleo al publicar, así que basta con publicarlo de nuevo.
 *
 *   TABLEROS_TOKEN=… node scripts/publicar.mjs            lanza todos
 *   node scripts/publicar.mjs --dry                        solo muestra qué lanzaría
 *   node scripts/publicar.mjs --marca "Tierra Films"       solo esa marca
 *
 * TABLEROS_TOKEN: token fine-grained con «Actions: read and write» sobre los repos de los tableros.
 * Sin token no falla: avisa, y los tableros toman el cambio en su publicación diaria programada.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const DRY = args.includes('--dry');
const i = args.indexOf('--marca');
const SOLO = i >= 0 ? args[i + 1] : null;
const TOKEN = (process.env.TABLEROS_TOKEN || '').trim();

const { tableros } = JSON.parse(fs.readFileSync(path.join(ROOT, 'tableros.json'), 'utf8'));
const destino = tableros.filter(t => t.adoptado && t.workflows.length && (!SOLO || t.marca === SOLO));

if (!destino.length) {
  console.log('Ningún tablero adoptado que publicar (tableros.json).');
  process.exit(0);
}
if (!TOKEN && !DRY) {
  console.log('::warning::Sin TABLEROS_TOKEN: los tableros tomarán el cambio en su publicación diaria programada.');
  process.exit(0);
}

let fallos = 0;
for (const t of destino) {
  for (const wf of t.workflows) {
    const url = `https://api.github.com/repos/${t.repo}/actions/workflows/${wf}/dispatches`;
    if (DRY) { console.log(`lanzaría ${t.marca}: ${t.repo} · ${wf}`); continue; }
    const res = await fetch(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${TOKEN}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'tablero-nucleo' },
      body: JSON.stringify({ ref: t.rama || 'main' }),
    });
    if (res.status === 204) console.log(`✓ ${t.marca}: ${wf}`);
    else {
      fallos++;
      console.log(`::error::${t.marca} (${t.repo} · ${wf}): HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
    }
  }
}
process.exitCode = fallos ? 1 : 0;
