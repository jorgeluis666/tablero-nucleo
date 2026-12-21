// La lógica de modulos/utm sin DOM. Son las pruebas de Tierra Films (scripts/utm-builder.test.cjs, v1.43):
// el núcleo tiene que armar exactamente los mismos enlaces que el original. Al final, las del registro
// cuando un tablero todavía tiene su propia vista.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const context = { window: {}, URL, document: undefined };
vm.runInNewContext(fs.readFileSync(new URL('../modulos/utm/utm.js', import.meta.url), 'utf8'), context);
const { construirUrl, limpiar, bloquesDe } = context.window.LRUtm;
const base = { source: 'google', medium: 'cpc', campana: 'marca_verano_2026' };

test('el texto se normaliza: un utm_ con tildes o espacios cuenta aparte del mismo sin ellos', () => {
  assert.equal(limpiar('Verano 2026'), 'verano_2026');
  assert.equal(limpiar('Diseño & Gráfica'), 'diseno_grafica');
  assert.equal(limpiar('  __hola  mundo__  '), 'hola_mundo');
  assert.equal(limpiar(''), '');
  // El guion se elimina, no se convierte en «_», igual que en el UTM Builder de LR Suite.
  assert.equal(limpiar('verano-2026'), 'verano2026');
});

test('la dirección lleva las cinco etiquetas', () => {
  const url = new URL(construirUrl('https://ejemplo.pe/contacto', { ...base, term: 'video_corporativo', content: 'anuncio_a' }));
  assert.equal(url.searchParams.get('utm_source'), 'google');
  assert.equal(url.searchParams.get('utm_medium'), 'cpc');
  assert.equal(url.searchParams.get('utm_campaign'), 'marca_verano_2026');
  assert.equal(url.searchParams.get('utm_term'), 'video_corporativo');
  assert.equal(url.searchParams.get('utm_content'), 'anuncio_a');
});

test('sin campaña o sin destino válido no hay enlace', () => {
  assert.equal(construirUrl('https://ejemplo.pe', { ...base, campana: '' }), '');
  assert.equal(construirUrl('', base), '');
  assert.equal(construirUrl('no es una dirección', base), '');
  assert.ok(construirUrl('ejemplo.pe/contacto', base).startsWith('https://ejemplo.pe/contacto?'));
});

test('el ancla se respeta', () => {
  const url = new URL(construirUrl('https://ejemplo.pe/servicios#cotizar', { ...base, term: 'drone' }));
  assert.equal(url.hash, '#cotizar');
  assert.equal(url.searchParams.get('utm_term'), 'drone');
});

test('los utm_ que la dirección ya traía se reemplazan, y lo demás se conserva', () => {
  const url = new URL(construirUrl('https://ejemplo.pe/?utm_source=viejo&utm_term=viejo&ref=boletin', base));
  assert.equal(JSON.stringify(url.searchParams.getAll('utm_source')), '["google"]');
  assert.equal(url.searchParams.get('utm_term'), null);
  assert.equal(url.searchParams.get('ref'), 'boletin');
});

test('source y medium se escriben a mano: «Paid Social» y «paid_social» son el mismo', () => {
  const url = new URL(construirUrl('https://ejemplo.pe', { source: ' Meta ', medium: 'Paid Social', campana: 'x_y' }));
  assert.equal(url.searchParams.get('utm_source'), 'meta');
  assert.equal(url.searchParams.get('utm_medium'), 'paid_social');
});

test('term y content son opcionales', () => {
  const url = new URL(construirUrl('https://ejemplo.pe', base));
  assert.equal(url.searchParams.has('utm_term'), false);
  assert.equal(url.searchParams.has('utm_content'), false);
});

test('ValueTrack: las llaves llegan literales, que es lo que Google sustituye', () => {
  const url = construirUrl('https://ejemplo.pe/contacto', { ...base, term: '{keyword}', content: '{creative}' });
  assert.ok(url.includes('utm_term={keyword}'), url);
  assert.ok(url.includes('utm_content={creative}'), url);
  assert.equal(url.includes('%7B'), false);
});

test('el marcador no destapa llaves de la ruta ni del ancla, que son del cliente', () => {
  const url = construirUrl('https://ejemplo.pe/a%7Bb%7D/contacto#cot%7Bizar', { ...base, term: '{keyword}' });
  assert.ok(url.includes('/a%7Bb%7D/contacto'), url);
  assert.ok(url.endsWith('#cot%7Bizar'), url);
  assert.equal(construirUrl('https://ejemplo.pe/a%7Bb%7D', base).includes('%7B'), true);
});

test('escribir «{keyword}» a mano en el conjunto no lo convierte en marcador', () => {
  assert.equal(limpiar('{keyword}'), 'keyword');
});

test('plataformas: la marca elige qué bloques ve; sin elegir, o con nombres que no existen, todos', () => {
  const ids = b => b.map(x => x.id).join(',');
  assert.equal(ids(bloquesDe(undefined)), 'meta,google,tiktok');
  assert.equal(ids(bloquesDe(['Google', 'meta'])), 'meta,google');
  assert.equal(ids(bloquesDe(['linkedin'])), 'meta,google,tiktok');
});

// ── Registro: un tablero que todavía tiene su propia vista manda sobre la del núcleo ──
function registro(elementos) {
  const doc = { readyState: 'loading', addEventListener() {}, getElementById: id => elementos[id] || null };
  const ctx = { document: doc, console: { info() {}, warn() {}, error() {} } };
  ctx.window = ctx;
  vm.runInNewContext(fs.readFileSync(new URL('../lib/lr-modulos.js', import.meta.url), 'utf8'), ctx);
  const R = ctx.LRModulos;
  let inits = 0;
  R.registrar({ id: 'utm', titulo: 'Enlaces UTM', html: () => '', init: () => { inits++; } });
  return { R, inits: () => inits };
}

test('registro: si la marca tiene su propia #view-utm, el núcleo no la pisa ni llama a su init', () => {
  const { R, inits } = registro({ 'view-utm': { hasAttribute: () => false } });
  assert.equal(R.metas()['view-utm'], undefined);
  R.abrir('view-utm');
  assert.equal(inits(), 0);
});

test('registro: con la vista montada por el núcleo, la usa', () => {
  const { R, inits } = registro({ 'view-utm': { hasAttribute: a => a === 'data-nucleo' } });
  assert.equal(R.metas()['view-utm'].title, 'Enlaces UTM');
  R.abrir('view-utm');
  assert.equal(inits(), 1);
});
