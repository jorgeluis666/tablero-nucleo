// La lógica de modulos/ga4 sin DOM. Las cinco primeras y las del CRM son las de Tierra Films
// (scripts/ga4.test.cjs, v1.43): el núcleo tiene que cruzar exactamente igual que el original.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { clean, monthId, porMes, armaMeses } from '../modulos/ga4/sync.mjs';

const context = { window: {}, document: undefined };
vm.runInNewContext(fs.readFileSync(new URL('../modulos/ga4/ga4.js', import.meta.url), 'utf8'), context);
const G = context.window.LRGa4;

const paid = (o) => Object.assign({ source: 'google', medium: 'cpc', utmCampaign: '', adsCampaign: '', sessions: 0, engaged: 0, engSec: 0, users: 0, keyEvents: 0 }, o);

test('una sola campaña en el mes: todo el tráfico de pago es suyo', () => {
  const ga = { campaigns: [paid({ utmCampaign: '12345', sessions: 100, keyEvents: 8, engSec: 6000 }), { ...paid({ sessions: 50 }), source: 'facebook', medium: 'paid_social' }] };
  const m = G.cruzaMes('2026-09', [{ name: 'MARCA SEARCH', cost: 500, clicks: 130, impressions: 2000, conversions: 9 }], ga, []);
  assert.equal(m.rows[0].ga.sessions, 100);
  assert.equal(m.rows[0].inferred, true);
  assert.equal(m.loose, null);
});

test('varias campañas: se empareja por nombre y lo demás queda sin cruzar', () => {
  const ga = { campaigns: [
    paid({ adsCampaign: 'Marca Search', sessions: 80, keyEvents: 6 }),
    paid({ utmCampaign: 'lr_spots_tv', sessions: 20 }),
    paid({ utmCampaign: '99999', sessions: 40 }),
  ] };
  const ads = [{ name: 'MARCA SEARCH', cost: 300, clicks: 100 }, { name: 'SPOTS TV', cost: 100, clicks: 30 }];
  const m = G.cruzaMes('2026-09', ads, ga, []);
  assert.equal(m.rows[0].ga.sessions, 80);
  assert.equal(m.rows[1].ga.sessions, 20);
  assert.equal(m.rows[0].inferred, false);
  assert.equal(m.loose.sessions, 40);
});

test('el CRM se une por mes y campaña, y salen los costos reales', () => {
  const ga = { campaigns: [paid({ adsCampaign: 'MARCA SEARCH', sessions: 90, keyEvents: 10 })] };
  const crm = [{ mes: '2026-09', campana: 'Marca Search', leads: 5, calificados: 2, ventas: 1, monto: 4000 }, { mes: '2026-08', campana: 'MARCA SEARCH', leads: 99 }];
  const { rows } = G.fusiona([G.cruzaMes('2026-09', [{ name: 'MARCA SEARCH', cost: 500, clicks: 100, impressions: 1000, conversions: 10 }], ga, crm)]);
  assert.equal(rows[0].crm.leads, 5);
  assert.equal(rows[0].d.cplReal, 100);
  assert.equal(rows[0].d.costPerSale, 500);
  assert.equal(rows[0].d.reach, 0.9);
  assert.equal(rows[0].d.leadsPerKey, 0.5);
});

test('fusionar meses suma y recalcula los cocientes', () => {
  const mk = (id, sessions, clicks) => G.cruzaMes(id, [{ name: 'A', cost: 100, clicks, impressions: 1000, conversions: 1 }], { campaigns: [paid({ sessions, keyEvents: 1, engSec: sessions * 10 })] }, []);
  const { rows } = G.fusiona([mk('2026-08', 50, 100), mk('2026-09', 30, 100)]);
  assert.equal(rows[0].ga.sessions, 80);
  assert.equal(rows[0].ads.clicks, 200);
  assert.equal(rows[0].d.reach, 0.4);
  assert.equal(rows[0].d.avgTime, 10);
});

test('la lectura avisa cuando los clics no llegan a GA4 y calla con pocos datos', () => {
  const bajo = G.fusiona([G.cruzaMes('2026-09', [{ name: 'A', cost: 100, clicks: 200 }], { campaigns: [paid({ sessions: 60, keyEvents: 3 })] }, [])]);
  assert.match(G.lectura(bajo.rows, null)[0].html, /30%|30 %/);
  const poco = G.fusiona([G.cruzaMes('2026-09', [{ name: 'A', cost: 10, clicks: 5 }], { campaigns: [paid({ sessions: 2 })] }, [])]);
  assert.equal(G.lectura(poco.rows, null)[0].tone, 'ok');
  const sinGa = G.fusiona([G.cruzaMes('2026-09', [{ name: 'A', cost: 100, clicks: 80 }], { campaigns: [] }, [])]);
  assert.equal(G.lectura(sinGa.rows, null)[0].tone, 'err');
});

const entry = (o) => Object.assign({ leads: 9, won_net: 5000, cohort: { leads: 8, responses: 6, briefs: 4, quotes: 3, won: 1, lost: 1 }, keywords: { 'marca search lima': 5, 'spot (CRM)': 2 } }, o);

test('CRM con una sola campaña: la cohorte del mes es de esa campaña', () => {
  const m = G.cruzaMes('2026-09', [{ name: 'A', cost: 800, clicks: 100 }], { campaigns: [paid({ sessions: 80, keyEvents: 8 })] }, [], entry());
  const { rows, crmTotal } = G.fusiona([m]);
  assert.equal(rows[0].crm.leads, 8);
  assert.equal(rows[0].crm.quotes, 3);
  assert.equal(rows[0].crm.ventas, 1);
  assert.equal(rows[0].crm.monto, 5000);
  assert.equal(rows[0].d.cplReal, 100);
  assert.equal(rows[0].d.qualified, 3 / 8);
  assert.equal(crmTotal, null);
});

test('CRM con varias campañas: no se reparte, queda en un total', () => {
  const ads = [{ name: 'A', cost: 500, clicks: 100 }, { name: 'B', cost: 300, clicks: 60 }];
  const m = G.cruzaMes('2026-09', ads, { campaigns: [paid({ adsCampaign: 'A', sessions: 70 }), paid({ adsCampaign: 'B', sessions: 40 })] }, [], entry());
  const { rows, crmTotal } = G.fusiona([m]);
  assert.equal(rows[0].crm.leads, null);
  assert.equal(rows[1].crm.leads, null);
  assert.equal(crmTotal.leads, 8);
  assert.equal(crmTotal.ventas, 1);
});

test('el resumen del CRM tiene prioridad sobre la hoja de Leads, y sin el resumen manda la hoja', () => {
  const ga = { campaigns: [paid({ sessions: 50 })] };
  const sheet = [{ mes: '2026-09', campana: 'A', leads: 4, calificados: 2, ventas: 1, monto: 100 }];
  const sinResumen = G.fusiona([G.cruzaMes('2026-09', [{ name: 'A', cost: 100, clicks: 60 }], ga, sheet, null)]).rows[0];
  assert.equal(sinResumen.crm.leads, 4);
  assert.equal(sinResumen.crm.quotes, null);
  const conResumen = G.fusiona([G.cruzaMes('2026-09', [{ name: 'A', cost: 100, clicks: 60 }], ga, sheet, entry())]).rows[0];
  assert.equal(conResumen.crm.leads, 8);
});

// ── Modo Tráfico: lo que ve una marca sin Google Ads en el tablero ──

const canal = (channel, sessions, keyEvents = 0, engaged = 0) => ({ channel, sessions, keyEvents, engaged, engSec: sessions * 30, users: sessions });

test('tráfico: los totales salen de los canales y la parte de pago de google / cpc', () => {
  const mes = {
    channels: [canal('Paid Search', 60, 6, 40), canal('Organic Search', 40, 2, 30)],
    campaigns: [paid({ adsCampaign: 'A', sessions: 60, keyEvents: 6 }), { ...paid({ utmCampaign: 'verano', sessions: 10 }), source: 'facebook', medium: 'paid_social' }],
    landingAll: [{ page: '/', sessions: 70, engaged: 50, engSec: 2000, users: 70, keyEvents: 5 }],
    eventsAll: [{ name: 'generate_lead', count: 8 }],
  };
  const t = G.trafico([mes]);
  assert.equal(t.total.sessions, 100);
  assert.equal(t.total.keyEvents, 8);
  assert.equal(t.pago.sessions, 60);
  assert.equal(t.d.paidShare, 0.6);
  assert.equal(t.d.engRate, 0.7);
  assert.equal(t.canales[0].key, 'Paid Search');
  // Los arrays vienen de otro contexto (vm): se comparan como JSON.
  assert.equal(JSON.stringify(t.campanas.map(c => c.key)), JSON.stringify(['google / cpc · A', 'facebook / paid_social · verano']));
  assert.equal(t.paginas[0].key, '/');
  assert.equal(JSON.stringify(t.eventos), JSON.stringify([['generate_lead', 8]]));
});

test('tráfico: suma meses y, sin landingAll, usa las páginas de pago', () => {
  const m1 = { channels: [canal('Direct', 10)], landing: [{ page: '/a', sessions: 4, engaged: 0, engSec: 0, users: 4, keyEvents: 0 }] };
  const m2 = { channels: [canal('Direct', 15)], landing: [{ page: '/a', sessions: 6, engaged: 0, engSec: 0, users: 6, keyEvents: 0 }] };
  const t = G.trafico([m1, m2]);
  assert.equal(t.total.sessions, 25);
  assert.equal(t.paginas[0].sessions, 10);
});

test('tráfico: la lectura señala la falta de eventos clave y la dependencia de un canal', () => {
  const t = G.trafico([{ channels: [canal('Direct', 90), canal('Referral', 10)] }]);
  const tonos = G.lecturaTrafico(t).map(n => n.tone);
  assert.ok(tonos.includes('err'));   // 100 sesiones y ningún evento clave
  assert.ok(tonos.includes('info'));  // Direct trae el 90 %
  const sano = G.trafico([{ channels: [canal('Direct', 50, 5, 40), canal('Organic Search', 50, 3, 40)] }]);
  assert.equal(G.lecturaTrafico(sano).every(n => n.tone !== 'err'), true);
});

// ── sync.mjs ──

test('sync: agrupa por mes, ordena y limpia (not set)', () => {
  assert.equal(clean('(not set)'), '');
  assert.equal(monthId('202609'), '2026-09');
  const rows = [
    { dimensionValues: [{ value: '202609' }, { value: 'a' }], metricValues: [{ value: '5' }] },
    { dimensionValues: [{ value: '202609' }, { value: 'b' }], metricValues: [{ value: '9' }] },
  ];
  const m = porMes(rows, ([x], [s]) => ({ x, sessions: s }));
  assert.deepEqual(m.get('2026-09').map(r => r.x), ['b', 'a']);
});

test('sync: cada mes trae todos los campos aunque una consulta no tenga filas', () => {
  const meses = armaMeses({ channels: new Map([['2026-10', [{ channel: 'Direct', sessions: 3 }]]]) });
  assert.equal(meses.length, 1);
  for (const c of ['campaigns', 'terms', 'landing', 'landingAll', 'events', 'eventsAll', 'channels']) assert.ok(Array.isArray(meses[0][c]), c);
});
