#!/usr/bin/env node
/**
 * sync.mjs — lee Google Analytics 4 de una propiedad y escribe el JSON que usa modulos/ga4/ga4.js.
 * Nació como scripts/sync-ga4.js de Tierra Films; aquí no sabe de ninguna marca.
 *
 * Sin dependencias: firma el JWT de la cuenta de servicio con `crypto` y llama a la Data API con `fetch`.
 *
 * Qué lee, por mes del año en curso (hasta ayer):
 *   campaigns   sesiones, interacción, tiempo, usuarios y eventos clave por fuente / medio / campaña
 *               (utm_campaign y el nombre de Google Ads del etiquetado automático; se guardan los dos).
 *   terms       lo mismo por utm_term ({keyword}), solo google / cpc.
 *   landing     lo mismo por página de destino, solo google / cpc.        (modo Cruce)
 *   landingAll  lo mismo por página de destino, todas las fuentes.         (modo Tráfico)
 *   events      eventos clave de google / cpc, uno por uno.               (modo Cruce)
 *   eventsAll   eventos clave de todas las fuentes.                       (modo Tráfico)
 *   channels    todo el sitio por canal: son los totales del sitio.
 *
 * Variables de entorno (secrets del repositorio de la marca):
 *   GA4_PROPERTY_ID   id NUMÉRICO de la propiedad (Administrar → Detalles de la propiedad), no el G-XXXX
 *   GA4_CREDENTIALS   JSON de la cuenta de servicio, con rol «Lector» en la propiedad
 *
 * Uso:
 *   node sync.mjs --salida data/ga4.local.json   # escribe
 *   node sync.mjs --check                        # informa sin escribir
 *
 * Sale con 0 sin escribir si faltan los secrets (la marca aún no conectó GA4) y con 1 si GA4 falla.
 * El JSON es del cliente: va a un *.local.json que el repo ignora y solo viaja dentro del HTML cifrado.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const MAX_ROWS_PER_MONTH = 400;
const PAID = { source: 'google', medium: 'cpc' };

// ── Utilidades puras (las prueba tests/ga4.test.mjs) ──
const num = v => Number(v?.value ?? v ?? 0) || 0;
export const clean = s => {
  const v = String(s ?? '').trim();
  return !v || v === '(not set)' || v === '(none)' ? '' : v;
};

export function monthId(yyyymm) { return `${yyyymm.slice(0, 4)}-${yyyymm.slice(4, 6)}`; }

/** Agrupa las filas de la API por mes. `shape` convierte cada fila (dimensiones y métricas) en un objeto. */
export function porMes(rows, shape) {
  const out = new Map();
  for (const r of rows) {
    const dims = r.dimensionValues.map(d => d.value);
    const mets = r.metricValues.map(m => num(m));
    const id = monthId(dims[0]);
    if (!out.has(id)) out.set(id, []);
    out.get(id).push(shape(dims.slice(1), mets));
  }
  for (const list of out.values()) list.sort((a, b) => (b.sessions ?? b.count ?? 0) - (a.sessions ?? a.count ?? 0) || (b.keyEvents || 0) - (a.keyEvents || 0));
  return out;
}

const CAMPOS = ['campaigns', 'terms', 'landing', 'landingAll', 'events', 'eventsAll', 'channels'];
const SIN_TOPE = new Set(['events', 'eventsAll', 'channels']);

export function armaMeses(partes) {
  const ids = new Set(CAMPOS.flatMap(c => [...(partes[c] || new Map()).keys()]));
  return [...ids].sort().map(id => {
    const mes = { id };
    for (const c of CAMPOS) {
      const lista = (partes[c] && partes[c].get(id)) || [];
      mes[c] = SIN_TOPE.has(c) ? lista : lista.slice(0, MAX_ROWS_PER_MONTH);
    }
    return mes;
  });
}

// ── Autenticación: cuenta de servicio → token (sin bibliotecas) ──
const b64 = o => Buffer.from(typeof o === 'string' ? o : JSON.stringify(o)).toString('base64url');

async function token(creds) {
  const now = Math.floor(Date.now() / 1000);
  const head = b64({ alg: 'RS256', typ: 'JWT' });
  const body = b64({
    iss: creds.client_email,
    scope: 'https://www.googleapis.com/auth/analytics.readonly',
    aud: creds.token_uri || 'https://oauth2.googleapis.com/token',
    iat: now, exp: now + 3600,
  });
  const sig = crypto.sign('RSA-SHA256', Buffer.from(`${head}.${body}`), creds.private_key).toString('base64url');
  const res = await fetch(creds.token_uri || 'https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${head}.${body}.${sig}` }),
    signal: AbortSignal.timeout(30000),
  });
  const json = await res.json();
  if (!res.ok || !json.access_token) throw new Error(`no se pudo autenticar la cuenta de servicio: ${json.error_description || json.error || res.status}`);
  return json.access_token;
}

function cliente(property, accessToken) {
  return async function report(body) {
    const rows = [];
    for (let offset = 0; ; offset += 100000) {
      const res = await fetch(`https://analyticsdata.googleapis.com/v1beta/properties/${property}:runReport`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...body, limit: 100000, offset }),
        signal: AbortSignal.timeout(60000),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(`GA4 ${res.status}: ${json.error?.message || 'error'}`);
      rows.push(...(json.rows || []));
      if (rows.length >= (json.rowCount || 0)) break;
    }
    return rows;
  };
}

const metricas = names => names.map(name => ({ name }));
const paidFilter = {
  andGroup: {
    expressions: [
      { filter: { fieldName: 'sessionSource', stringFilter: { matchType: 'EXACT', value: PAID.source, caseSensitive: false } } },
      { filter: { fieldName: 'sessionMedium', stringFilter: { matchType: 'EXACT', value: PAID.medium, caseSensitive: false } } },
    ],
  },
};
const M = ['sessions', 'engagedSessions', 'userEngagementDuration', 'activeUsers', 'keyEvents'];
const trafico = m => ({ sessions: m[0], engaged: m[1], engSec: Math.round(m[2]), users: m[3], keyEvents: m[4] });

async function lee(report) {
  const year = new Date(Date.now() - 5 * 3600000).getUTCFullYear();
  const dateRanges = [{ startDate: `${year}-01-01`, endDate: 'yesterday' }];
  const ym = { name: 'yearMonth' };
  const porPagina = filtro => report({ dateRanges, dimensions: [ym, { name: 'landingPage' }], metrics: metricas(M), ...(filtro ? { dimensionFilter: filtro } : {}) });
  const porEvento = filtro => report({ dateRanges, dimensions: [ym, { name: 'eventName' }], metrics: metricas(['keyEvents']), ...(filtro ? { dimensionFilter: filtro } : {}) });
  const pagina = ([page], m) => ({ page: clean(page) || '(sin página)', ...trafico(m) });
  const evento = ([name], m) => ({ name, count: m[0] });
  const soloClave = mapa => { for (const l of mapa.values()) l.splice(0, l.length, ...l.filter(e => e.count > 0)); return mapa; };

  const campaigns = porMes(await report({
    dateRanges, dimensions: [ym, { name: 'sessionSource' }, { name: 'sessionMedium' }, { name: 'sessionCampaignName' }, { name: 'sessionGoogleAdsCampaignName' }],
    metrics: metricas(M),
  }), ([source, medium, utm, ads], m) => ({ source, medium, utmCampaign: clean(utm), adsCampaign: clean(ads), ...trafico(m) }));

  const terms = porMes(await report({
    dateRanges, dimensions: [ym, { name: 'sessionManualTerm' }], metrics: metricas(M), dimensionFilter: paidFilter,
  }), ([term], m) => ({ term: clean(term), ...trafico(m) }));

  const landing = porMes(await porPagina(paidFilter), pagina);
  const landingAll = porMes(await porPagina(null), pagina);
  const events = soloClave(porMes(await porEvento(paidFilter), evento));
  const eventsAll = soloClave(porMes(await porEvento(null), evento));

  const channels = porMes(await report({
    dateRanges, dimensions: [ym, { name: 'sessionDefaultChannelGroup' }], metrics: metricas(M),
  }), ([channel], m) => ({ channel: clean(channel) || '(sin canal)', ...trafico(m) }));

  return { year, meses: armaMeses({ campaigns, terms, landing, landingAll, events, eventsAll, channels }) };
}

async function main() {
  const argv = process.argv.slice(2);
  const CHECK = argv.includes('--check');
  const i = argv.indexOf('--salida');
  const salida = path.resolve(i >= 0 ? argv[i + 1] : 'data/ga4.local.json');
  const property = (process.env.GA4_PROPERTY_ID || '').trim();
  const raw = (process.env.GA4_CREDENTIALS || '').trim();
  if (!property || !raw) {
    console.log('GA4 sin conectar: faltan los secrets GA4_PROPERTY_ID y/o GA4_CREDENTIALS. El tablero muestra cómo conectarlo.');
    return;
  }
  if (!/^\d+$/.test(property)) throw new Error('GA4_PROPERTY_ID debe ser el id numérico de la propiedad, no el G-XXXX');

  const report = cliente(property, await token(JSON.parse(raw)));
  const { year, meses } = await lee(report);
  const out = { generated: new Date().toISOString().slice(0, 19), property, year, paid: PAID, months: meses };
  const total = meses.reduce((s, m) => s + m.channels.reduce((a, c) => a + c.sessions, 0), 0);
  console.log(`GA4: ${meses.length} meses · ${total} sesiones · ${meses.reduce((s, m) => s + m.landingAll.length, 0)} páginas de destino`);
  if (CHECK) return;
  fs.mkdirSync(path.dirname(salida), { recursive: true });
  fs.writeFileSync(salida, JSON.stringify(out) + '\n');
  console.log(`  → ${path.relative(process.cwd(), salida)}`);
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  main().catch(err => {
    console.error(`✗ No se pudo leer GA4: ${err.message}`);
    process.exit(1);
  });
}
