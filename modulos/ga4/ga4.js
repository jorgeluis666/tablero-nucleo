/**
 * ga4.js — módulo GA4 del núcleo: el tráfico del sitio, y cruzado con Google Ads y el CRM cuando el
 * tablero de la marca los tiene.
 *
 * Nació en el tablero de Tierra Films (v1.43) y vive aquí para que cualquier tablero lo tenga sin
 * copiarlo. Dos modos, según lo que la marca declare en js/nucleo-fuentes.js:
 *
 *   Cruce   hay fuente «adsMeses» con meses que GA4 también tiene. Clics → sesiones → eventos clave →
 *           leads reales → ventas, por campaña. Es el módulo de Tierra Films tal cual.
 *   Tráfico sin Google Ads en el tablero. Sesiones, permanencia, eventos clave, canales, páginas de
 *           destino y campañas de todas las fuentes. Sirve a cualquier marca con solo conectar GA4.
 *
 * Fuentes que lee (todas opcionales; ver README del núcleo):
 *   adsMeses()             [{ key: 'AAAA-MM', campaigns: [{ name, label, cost, impressions, clicks, conversions }] }]
 *   adsPalabras(mes)       [{ keyword, clicks, cost }] del informe de palabras clave de ese mes
 *   crmFilas()             [{ mes, campana, leads, calificados, ventas, monto }] (lo que el cliente completa en Leads)
 *   crmCargar()            promesa: pide al tablero que lea su CRM antes del cruce
 *   crmResumen()           { connected, fetched_at, months: { 'AAAA-MM': { 'Google Ads': { leads, won_net, cohort, keywords } } } }
 *   crmNombre()            cómo se llama el CRM de la marca en pantalla
 *   eventoDatos            nombre del evento de window que avisa que llegaron (o cambiaron) los datos de Ads
 *
 * Datos de GA4: window.LR_DATOS.ga4, que pone el build desde data/ga4.local.json (modulos/ga4/sync.mjs).
 * La lógica (cruzaMes, fusiona, trafico…) no toca el DOM: la prueban tests/ga4.test.mjs.
 */
(function () {
  'use strict';

  const ID = 'ga4';
  const LOCAL_FILE = 'data/ga4.local.json';
  const MONTH_NAMES = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];
  const YEAR_SCOPE = 'year';
  const MIN_SESSIONS_TO_JUDGE = 30;

  const R = () => window.LRModulos;
  const moneda = () => (R() ? R().moneda() : 'S/.');
  const marca = () => (R() ? R().marca() : '');

  const isNum = v => v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v));
  const div = (a, b) => (isNum(a) && isNum(b) && Number(b) > 0 ? Number(a) / Number(b) : null);
  const escapeHtml = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const normalize = t => String(t ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const fmtCount = v => (isNum(v) ? Number(v).toLocaleString('es-PE', { maximumFractionDigits: 0 }) : '—');
  const fmtDecimal = v => (isNum(v) ? Number(v).toLocaleString('es-PE', { maximumFractionDigits: 1 }) : '—');
  const fmtMoney = v => (isNum(v) ? `${moneda()} ${Number(v).toLocaleString('es-PE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : '—');
  const fmtPct = (v, d = 1) => (isNum(v) ? `${(Number(v) * 100).toLocaleString('es-PE', { minimumFractionDigits: d, maximumFractionDigits: d })}%` : '—');
  const fmtDur = s => (!isNum(s) ? '—' : s >= 60 ? `${Math.floor(s / 60)} min ${String(Math.round(s % 60)).padStart(2, '0')} s` : `${Math.round(s)} s`);
  const monthLabel = id => (/^\d{4}-\d{2}$/.test(id) ? `${MONTH_NAMES[Number(id.slice(5, 7)) - 1]} ${id.slice(0, 4)}` : id);

  // ── Lógica del cruce (sin DOM) ──

  const isPaid = row => normalize(row.source) === 'google' && normalize(row.medium) === 'cpc';
  const SUMS = ['sessions', 'engaged', 'engSec', 'users', 'keyEvents'];

  function nameMatches(a, b) {
    const x = normalize(a).replace(/^lr /, '');
    const y = normalize(b).replace(/^lr /, '');
    if (!x || !y) return false;
    return x === y || x.includes(y) || y.includes(x);
  }

  const sumRows = rows => SUMS.reduce((acc, k) => { acc[k] = rows.reduce((s, r) => s + (Number(r[k]) || 0), 0); return acc; }, {});

  const CRM_KEYS = ['leads', 'calificados', 'ventas', 'monto', 'responses', 'briefs', 'quotes'];
  const emptyCrm = () => CRM_KEYS.reduce((a, k) => { a[k] = null; return a; }, {});

  /** Una entrada del resumen del CRM (mes y origen «Google Ads») con los nombres que usa el cruce. */
  function crmResumen(entry) {
    const c = entry.cohort || {};
    return {
      leads: c.leads ?? entry.leads ?? null, calificados: null, ventas: c.won ?? null, monto: entry.won_net ?? null,
      responses: c.responses ?? null, briefs: c.briefs ?? null, quotes: c.quotes ?? null,
    };
  }

  /**
   * Un mes: cada campaña de Google Ads con su tráfico de GA4 y lo que el CRM registró.
   * ads: [{name,label,cost,impressions,clicks,conversions}] · ga: mes de GA4 · crm: filas {mes,campana,leads,...}
   */
  function cruzaMes(monthId, ads, ga, crm, resumen) {
    const paid = (ga && ga.campaigns ? ga.campaigns : []).filter(isPaid);
    const used = new Set();
    const single = ads.length === 1;
    const rows = ads.map(campaign => {
      const mine = paid.filter((row, i) => {
        if (used.has(i)) return false;
        const hit = single || nameMatches(row.adsCampaign, campaign.name) || nameMatches(row.utmCampaign, campaign.name);
        if (hit) used.add(i);
        return hit;
      });
      const result = (crm || []).find(r => String(r.mes) === monthId && normalize(r.campana) === normalize(campaign.name)) || {};
      // El resumen del CRM no trae la campaña: solo con una campaña en el mes sus cifras son de ella.
      const fromResumen = resumen && single ? crmResumen(resumen) : null;
      return {
        key: normalize(campaign.name), name: campaign.name, label: campaign.label || campaign.name,
        inferred: single && mine.length > 0,
        ads: { cost: Number(campaign.cost) || 0, impressions: Number(campaign.impressions) || 0, clicks: Number(campaign.clicks) || 0, conversions: Number(campaign.conversions) || 0 },
        ga: mine.length ? sumRows(mine) : null,
        crm: fromResumen || { leads: result.leads ?? null, calificados: result.calificados ?? null, ventas: result.ventas ?? null, monto: result.monto ?? null, responses: null, briefs: null, quotes: null },
      };
    });
    const loose = paid.filter((_, i) => !used.has(i));
    return { month: monthId, rows, loose: loose.length ? sumRows(loose) : null, crmTotal: resumen && !single ? crmResumen(resumen) : null };
  }

  /** Suma varios meses (o uno) por campaña. */
  function fusiona(months) {
    const by = new Map();
    let loose = null;
    let crmTotal = null;
    months.forEach(m => {
      if (m.crmTotal) { crmTotal = crmTotal || {}; CRM_KEYS.forEach(k => { if (isNum(m.crmTotal[k])) crmTotal[k] = (crmTotal[k] || 0) + Number(m.crmTotal[k]); }); }
      if (m.loose) loose = loose ? SUMS.reduce((a, k) => { a[k] = (a[k] || 0) + m.loose[k]; return a; }, {}) : { ...m.loose };
      m.rows.forEach(r => {
        if (!by.has(r.key)) by.set(r.key, { key: r.key, name: r.name, label: r.label, inferred: false, ads: { cost: 0, impressions: 0, clicks: 0, conversions: 0 }, ga: null, crm: emptyCrm() });
        const t = by.get(r.key);
        t.inferred = t.inferred || r.inferred;
        Object.keys(t.ads).forEach(k => { t.ads[k] += r.ads[k]; });
        if (r.ga) { t.ga = t.ga || SUMS.reduce((a, k) => { a[k] = 0; return a; }, {}); SUMS.forEach(k => { t.ga[k] += r.ga[k]; }); }
        Object.keys(t.crm).forEach(k => { if (isNum(r.crm[k])) t.crm[k] = (t.crm[k] || 0) + Number(r.crm[k]); });
      });
    });
    return { rows: [...by.values()].map(derive), loose, crmTotal };
  }

  function derive(r) {
    const g = r.ga;
    const d = {
      ctr: div(r.ads.clicks, r.ads.impressions),
      cpc: div(r.ads.cost, r.ads.clicks),
      // De cada 100 clics de Google, cuántos aparecen como sesión en GA4. Por debajo de ~60 % algo se cae.
      reach: g ? div(g.sessions, r.ads.clicks) : null,
      avgTime: g ? div(g.engSec, g.sessions) : null,
      engRate: g ? div(g.engaged, g.sessions) : null,
      keyRate: g ? div(g.keyEvents, g.sessions) : null,
      costPerKey: g ? div(r.ads.cost, g.keyEvents) : null,
      cplReal: div(r.ads.cost, r.crm.leads),
      costPerSale: div(r.ads.cost, r.crm.ventas),
      leadsPerKey: g ? div(r.crm.leads, g.keyEvents) : null,
      // Con el resumen del CRM «califica» es llegar a cotización; con la hoja de Leads, lo que el cliente marcó.
      qualified: div(r.crm.quotes ?? r.crm.calificados, r.crm.leads),
      adsVsGa: g && r.ads.conversions ? div(g.keyEvents, r.ads.conversions) : null,
    };
    return Object.assign({}, r, { d });
  }

  /** Frases accionables a partir del cruce. Solo habla cuando hay base para juzgar. */
  function lectura(rows, loose) {
    const out = [];
    rows.forEach(r => {
      const g = r.ga;
      const name = r.label;
      if (!g) {
        if (r.ads.clicks >= MIN_SESSIONS_TO_JUDGE) out.push({ tone: 'err', html: `<b>${escapeHtml(name)}</b>: ${fmtCount(r.ads.clicks)} clics en Google Ads y ni una sesión en GA4. El etiquetado (sufijo de URL, GTM) no está llegando para esta campaña.` });
        return;
      }
      if (g.sessions >= MIN_SESSIONS_TO_JUDGE && r.d.reach !== null && r.d.reach < 0.6) {
        out.push({ tone: 'warn', html: `<b>${escapeHtml(name)}</b>: solo ${fmtPct(r.d.reach, 0)} de los clics aparecen como sesión en GA4 (${fmtCount(g.sessions)} de ${fmtCount(r.ads.clicks)}). Lo normal es 70–95 %. Revisar velocidad de la página, el banner de cookies y que el sufijo de URL no se pierda.` });
      }
      if (r.d.adsVsGa !== null && g.sessions >= MIN_SESSIONS_TO_JUDGE && (r.d.adsVsGa < 0.6 || r.d.adsVsGa > 1.6)) {
        out.push({ tone: 'warn', html: `<b>${escapeHtml(name)}</b>: Google Ads cuenta ${fmtDecimal(r.ads.conversions)} conversiones y GA4 ${fmtCount(g.keyEvents)} eventos clave. Las dos medidas no se parecen: confirmar que son los mismos eventos.` });
      }
      if (isNum(r.d.leadsPerKey) && g.keyEvents >= 10 && r.d.leadsPerKey < 0.5) {
        out.push({ tone: 'warn', html: `<b>${escapeHtml(name)}</b>: GA4 cuenta ${fmtCount(g.keyEvents)} eventos clave y el CRM solo ${fmtCount(r.crm.leads)} leads reales (${fmtPct(r.d.leadsPerKey, 0)}). Muchos «contactos» no llegan a ser leads: mirar qué evento se está contando como clave (clics a WhatsApp, por ejemplo).` });
      }
      if (isNum(r.d.qualified) && r.crm.leads >= 5 && r.d.qualified < 0.3) {
        out.push({ tone: 'info', html: `<b>${escapeHtml(name)}</b>: solo ${fmtPct(r.d.qualified, 0)} de los leads reales ${isNum(r.crm.quotes) ? 'llega a cotización' : 'califica'}. El tráfico llega, pero no es el cliente buscado: revisar palabras clave y negativas.` });
      }
      if (g.sessions >= MIN_SESSIONS_TO_JUDGE && g.keyEvents === 0) {
        out.push({ tone: 'err', html: `<b>${escapeHtml(name)}</b>: ${fmtCount(g.sessions)} sesiones y ningún evento clave. Si el sitio sí recibe contactos, el evento no está marcado como clave en GA4.` });
      }
    });
    if (loose && loose.sessions >= MIN_SESSIONS_TO_JUDGE) {
      out.push({ tone: 'info', html: `<b>${fmtCount(loose.sessions)} sesiones de google / cpc no se pudieron emparejar con una campaña</b> (el <code>utm_campaign</code> trae el ID, no el nombre, y hay más de una campaña ese mes). Se muestran aparte, sin repartirlas.` });
    }
    if (!out.length) out.push({ tone: 'ok', html: 'El cruce no muestra caídas ni descuadres en este periodo.' });
    return out;
  }

  // ── Modo Tráfico (sin Google Ads en el tablero) ──

  /** Suma filas de varios meses por una clave. */
  function agrupa(months, campo, clave) {
    const map = new Map();
    months.forEach(m => (m && m[campo] || []).forEach(r => {
      const k = clave(r);
      if (!k) return;
      if (!map.has(k)) map.set(k, Object.assign({ key: k }, sumRows([])));
      SUMS.forEach(s => { map.get(k)[s] += Number(r[s]) || 0; });
    }));
    return [...map.values()].sort((a, b) => b.sessions - a.sessions);
  }

  /** El periodo entero: totales del sitio (por canal), su parte de pago y las tablas. */
  function trafico(months) {
    const canales = agrupa(months, 'channels', r => r.channel).filter(c => c.sessions > 0);
    const total = sumRows(canales);
    const pago = sumRows(months.flatMap(m => (m && m.campaigns || []).filter(isPaid)));
    const campanas = agrupa(months, 'campaigns', r => {
      const nombre = r.adsCampaign || r.utmCampaign;
      return nombre ? `${r.source || '(directo)'} / ${r.medium || '(ninguno)'} · ${nombre}` : null;
    });
    const paginas = agrupa(months, months.some(m => m && m.landingAll) ? 'landingAll' : 'landing', r => r.page);
    const evMap = new Map();
    months.forEach(m => (m && (m.eventsAll || m.events) || []).forEach(e => evMap.set(e.name, (evMap.get(e.name) || 0) + (Number(e.count) || 0))));
    const eventos = [...evMap.entries()].sort((a, b) => b[1] - a[1]);
    return {
      total, pago, canales, campanas, paginas, eventos,
      d: {
        avgTime: div(total.engSec, total.sessions),
        engRate: div(total.engaged, total.sessions),
        keyRate: div(total.keyEvents, total.sessions),
        paidShare: div(pago.sessions, total.sessions),
      },
    };
  }

  function lecturaTrafico(t) {
    const out = [];
    if (t.total.sessions >= MIN_SESSIONS_TO_JUDGE && t.total.keyEvents === 0) {
      out.push({ tone: 'err', html: `<b>${fmtCount(t.total.sessions)} sesiones y ningún evento clave.</b> Si el sitio recibe contactos o ventas, el evento no está marcado como clave en GA4 (Administrar → Eventos clave).` });
    }
    if (t.total.sessions >= MIN_SESSIONS_TO_JUDGE && isNum(t.d.engRate) && t.d.engRate < 0.4) {
      out.push({ tone: 'warn', html: `Solo <b>${fmtPct(t.d.engRate, 0)}</b> de las sesiones tiene interacción (más de 10 s, dos páginas o un evento clave). Revisar velocidad de carga y lo primero que ve quien llega.` });
    }
    const top = t.canales[0];
    if (top && t.total.sessions >= MIN_SESSIONS_TO_JUDGE && div(top.sessions, t.total.sessions) > 0.7) {
      out.push({ tone: 'info', html: `<b>${escapeHtml(top.key)}</b> trae ${fmtPct(div(top.sessions, t.total.sessions), 0)} de las sesiones: el sitio depende de un solo canal.` });
    }
    const mejor = t.canales.filter(c => c.sessions >= MIN_SESSIONS_TO_JUDGE).sort((a, b) => (div(b.keyEvents, b.sessions) || 0) - (div(a.keyEvents, a.sessions) || 0))[0];
    if (mejor && mejor.keyEvents > 0 && t.canales.length > 1) {
      out.push({ tone: 'ok', html: `El canal que mejor convierte es <b>${escapeHtml(mejor.key)}</b>: ${fmtPct(div(mejor.keyEvents, mejor.sessions), 1)} de sus sesiones termina en un evento clave.` });
    }
    if (!out.length) out.push({ tone: 'ok', html: 'Sin señales de alerta en este periodo.' });
    return out;
  }

  const api = { cruzaMes, fusiona, derive, lectura, trafico, lecturaTrafico, nameMatches, normalize };
  window.LRGa4 = api;

  // En pruebas (vm) no hay DOM ni registro: el módulo termina aquí.
  if (typeof document === 'undefined' || !window.LRModulos) return;

  // ── Datos ──

  const state = { data: null, scope: null, ready: false, chart: null, mode: null };
  let request = null;

  function loadData() {
    if (!request) {
      const incrustado = R().datos(ID);
      request = incrustado !== undefined
        ? Promise.resolve(incrustado)
        : fetch(LOCAL_FILE, { cache: 'no-store' }).then(r => (r.ok ? r.json() : null)).catch(() => null);
    }
    return request;
  }

  const adsMonths = () => { const v = R().fuente('adsMeses'); return Array.isArray(v) ? v : []; };
  const resumenData = () => R().fuente('crmResumen') || null;
  const resumenMonth = id => {
    const n = resumenData();
    return n && n.connected !== false && n.months && n.months[id] ? (n.months[id]['Google Ads'] || null) : null;
  };
  const resumenKeywords = ids => {
    const out = new Map();
    ids.forEach(id => { const e = resumenMonth(id); if (e && e.keywords) Object.entries(e.keywords).forEach(([k, v]) => { if (!/ \(CRM\)$/.test(k) && k !== 'Sin término') out.set(normalize(k), (out.get(normalize(k)) || 0) + Number(v)); }); });
    return out;
  };
  const crmRows = () => { const v = R().fuente('crmFilas'); return Array.isArray(v) ? v : []; };
  const gaMonth = id => (state.data && state.data.months || []).find(m => m.id === id) || null;

  const gaMonthIds = () => (state.data && state.data.months || [])
    .filter(m => (m.channels || []).some(c => c.sessions > 0) || (m.campaigns || []).length).map(m => m.id);

  function crossMonths() {
    const ids = new Set((state.data && state.data.months || []).filter(m => m.campaigns.length).map(m => m.id));
    return adsMonths().map(m => m.key).filter(k => ids.has(k));
  }

  const availableMonths = () => (state.mode === 'cruce' ? crossMonths() : gaMonthIds());

  function scopeMonths() {
    const all = availableMonths();
    return state.scope === YEAR_SCOPE ? all : all.filter(id => id === state.scope);
  }

  function crossFor(ids) {
    const crm = crmRows();
    const months = ids.map(id => {
      const ads = (adsMonths().find(m => m.key === id) || { campaigns: [] }).campaigns;
      return cruzaMes(id, ads, gaMonth(id), crm, resumenMonth(id));
    });
    return fusiona(months);
  }

  function totals(rows, crmTotal) {
    const t = { ads: { cost: 0, impressions: 0, clicks: 0, conversions: 0 }, ga: sumRows([]), crm: emptyCrm(), hasGa: false };
    rows.forEach(r => {
      Object.keys(t.ads).forEach(k => { t.ads[k] += r.ads[k]; });
      if (r.ga) { t.hasGa = true; SUMS.forEach(k => { t.ga[k] += r.ga[k]; }); }
      Object.keys(t.crm).forEach(k => { if (isNum(r.crm[k])) t.crm[k] = (t.crm[k] || 0) + Number(r.crm[k]); });
    });
    if (crmTotal) Object.keys(t.crm).forEach(k => { if (isNum(crmTotal[k])) t.crm[k] = (t.crm[k] || 0) + Number(crmTotal[k]); });
    t.ga = t.hasGa ? t.ga : null;
    return derive(t);
  }

  // ── Vista ──

  const $ = id => document.getElementById(id);
  const set = (id, html) => { const el = $(id); if (el) el.innerHTML = html; };
  const panel = (titulo, sub, cuerpo, extra = '') => `<div class="panel ${extra}"><div class="panel-head"><div>
      <div class="panel-title">${titulo}</div><div class="panel-sub">${sub}</div></div></div>${cuerpo}</div>`;
  const tabla = (cabeza, id, extra = '') => `<div class="table-scroll"><table class="data-table ${extra}"><thead>${cabeza}</thead><tbody id="${id}"></tbody></table></div>`;

  function html() {
    const cruce = `<div id="ga4-cruce" hidden>
        <div class="lrn-grid">
          ${panel('Del clic a la venta', 'Cada paso con su porcentaje sobre el anterior', '<div id="ga4-funnel"></div>')}
          ${panel('Lectura', 'Lo que el cruce señala', '<div id="ga4-lectura"></div>')}
        </div>
        ${panel('Campañas: Google Ads, GA4 y CRM', 'Azul: lo que mide GA4 · celeste: el CRM. «Llegan a GA4» = sesiones ÷ clics.', tabla(
          '<tr class="crm-group-row"><th colspan="5">Google Ads</th><th class="ga4-ga-head" colspan="6">GA4</th><th class="ga4-crm-head" colspan="4">CRM</th></tr>'
          + '<tr><th>Campaña</th><th class="num">Inversión</th><th class="num">Clics</th><th class="num">CTR</th><th class="num">Conv.</th><th class="num">Sesiones</th><th class="num">Llegan a GA4</th><th class="num">Permanencia</th><th class="num">Eventos clave</th><th class="num">Tasa</th><th class="num">Costo c/u</th><th class="num">Leads reales</th><th class="num">Calificados / cotizados</th><th class="num">Ventas</th><th class="num">CPL real</th></tr>',
          'ga4-campaigns-body', 'ga4-table'), 'lrn-mt')}
        <div class="lrn-grid">
          ${panel('Palabras clave', 'El <code>utm_term</code> ({keyword}) de GA4 frente al informe de palabras clave del mes', tabla(
            '<tr><th>Palabra</th><th class="num">Sesiones</th><th class="num">Permanencia</th><th class="num">Ev. clave</th><th class="num">Tasa</th><th class="num">Leads CRM</th><th class="num">Clics Ads</th><th class="num">Costo</th><th class="num">Costo/ev.</th></tr>',
            'ga4-terms-body'))}
          ${panel('Páginas de destino', 'A dónde llegan los clics pagados y qué hacen ahí', tabla(
            '<tr><th>Página</th><th class="num">Sesiones</th><th class="num">Permanencia</th><th class="num">Interacción</th><th class="num">Ev. clave</th><th class="num">Tasa</th></tr>',
            'ga4-landing-body'))}
        </div>
      </div>`;
    const traf = `<div id="ga4-trafico" hidden>
        <div class="lrn-grid">
          ${panel('Canales', 'De dónde llega la gente y cuánto convierte cada canal', tabla(
            '<tr><th>Canal</th><th class="num">Sesiones</th><th class="num">%</th><th class="num">Permanencia</th><th class="num">Interacción</th><th class="num">Ev. clave</th><th class="num">Tasa</th></tr>',
            'ga4-channels-body'))}
          ${panel('Lectura', 'Lo que dicen los números', '<div id="ga4-lectura-t"></div>')}
        </div>
        <div class="lrn-grid">
          ${panel('Páginas de destino', 'Dónde empiezan las sesiones, todas las fuentes', tabla(
            '<tr><th>Página</th><th class="num">Sesiones</th><th class="num">Permanencia</th><th class="num">Interacción</th><th class="num">Ev. clave</th><th class="num">Tasa</th></tr>',
            'ga4-landing-t-body'))}
          ${panel('Campañas', 'Fuente / medio · campaña (UTM o Google Ads)', tabla(
            '<tr><th>Campaña</th><th class="num">Sesiones</th><th class="num">Permanencia</th><th class="num">Ev. clave</th><th class="num">Tasa</th></tr>',
            'ga4-campaigns-t-body'))}
        </div>
      </div>`;
    return `
      <h1 class="section-title">GA4 · Google Analytics</h1>
      <p class="section-desc" id="ga4-desc">Qué pasa con la gente que llega al sitio: de dónde viene, cuánto se queda y cuántos dejan un contacto o compran.</p>
      <div class="lrn-aviso" id="ga4-empty" role="status" hidden></div>
      <div id="ga4-content" hidden>
        <div class="lrn-filtros" id="ga4-filters"></div>
        <div class="kpi-strip lrn-kpis" id="ga4-kpis" aria-label="Resumen de GA4"></div>
        ${panel('Por mes', '<span id="ga4-chart-sub"></span>', '<div class="chart-wrap" style="height:260px"><canvas id="chart-ga4-months" role="img" aria-label="GA4 por mes"></canvas></div>', 'lrn-mt')}
        ${cruce}
        ${traf}
        ${panel('Eventos clave', '<span id="ga4-events-sub"></span>', '<div id="ga4-events" class="ga4-events"></div>', 'lrn-mt')}
      </div>`;
  }

  function kpi(label, value, sub) {
    return `<div class="kpi-pill"><span>${escapeHtml(label)}</span><strong>${value}</strong><small>${sub || ''}</small></div>`;
  }

  function renderKpisCruce(t) {
    const g = t.ga;
    set('ga4-kpis', [
      kpi('Sesiones GA4 (google / cpc)', fmtCount(g && g.sessions), `${fmtPct(t.d.reach, 0)} de los clics de Google Ads`),
      kpi('Clics en Google Ads', fmtCount(t.ads.clicks), `CTR ${fmtPct(t.d.ctr, 2)} · CPC ${fmtMoney(t.d.cpc)}`),
      kpi('Permanencia por sesión', fmtDur(t.d.avgTime), `${fmtPct(t.d.engRate, 0)} de las sesiones con interacción`),
      kpi('Eventos clave GA4', fmtCount(g && g.keyEvents), `${fmtPct(t.d.keyRate, 1)} de las sesiones · ${fmtMoney(t.d.costPerKey)} c/u`),
      kpi('Conversiones Google Ads', fmtDecimal(t.ads.conversions), t.d.adsVsGa === null ? '' : `GA4 cuenta ${fmtPct(t.d.adsVsGa, 0)} de esa cifra`),
      kpi('Leads reales (CRM)', fmtCount(t.crm.leads), `${fmtPct(t.d.leadsPerKey, 0)} de los eventos clave de GA4`),
      kpi('Costo por lead real', fmtMoney(t.d.cplReal), `${fmtPct(t.d.qualified, 0)} ${isNum(t.crm.quotes) ? 'llega a cotización' : 'califica'}`),
      kpi('Ventas (CRM)', fmtCount(t.crm.ventas), `${fmtMoney(t.d.costPerSale)} por venta · ${fmtMoney(t.crm.monto)} vendido`),
    ].join(''));
  }

  function renderKpisTrafico(t) {
    const top = t.canales[0];
    set('ga4-kpis', [
      kpi('Sesiones', fmtCount(t.total.sessions), `${fmtCount(t.total.engaged)} con interacción`),
      kpi('Interacción', fmtPct(t.d.engRate, 0), 'sesiones de más de 10 s, 2 páginas o un evento clave'),
      kpi('Permanencia por sesión', fmtDur(t.d.avgTime), 'tiempo con la página en primer plano'),
      kpi('Eventos clave', fmtCount(t.total.keyEvents), `${fmtPct(t.d.keyRate, 1)} de las sesiones`),
      kpi('Google Ads (google / cpc)', fmtCount(t.pago.sessions), `${fmtPct(t.d.paidShare, 0)} de las sesiones`),
      kpi('Canal principal', escapeHtml(top ? top.key : '—'), top ? `${fmtPct(div(top.sessions, t.total.sessions), 0)} de las sesiones` : ''),
      kpi('Eventos clave de pago', fmtCount(t.pago.keyEvents), `${fmtPct(div(t.pago.keyEvents, t.pago.sessions), 1)} de sus sesiones`),
      kpi('Páginas de destino', fmtCount(t.paginas.length), 'con al menos una sesión'),
    ].join(''));
  }

  function renderFunnel(t) {
    const g = t.ga || {};
    // Con el resumen del CRM el embudo tiene cuatro pasos más (cohorte del mes); con la hoja de Leads, tres.
    const resumen = isNum(t.crm.responses) || isNum(t.crm.quotes);
    const steps = [
      ['Clics en Google Ads', t.ads.clicks],
      ['Sesiones en GA4', g.sessions],
      ['Sesiones con interacción', g.engaged],
      ['Eventos clave GA4', g.keyEvents],
      ['Leads reales (CRM)', t.crm.leads],
    ].concat(resumen ? [
      ['Respondidos', t.crm.responses], ['Brief logrado', t.crm.briefs], ['Cotizados', t.crm.quotes], ['Ganados', t.crm.ventas],
    ] : [
      ['Calificados', t.crm.calificados], ['Ventas', t.crm.ventas],
    ]);
    const max = Math.max(...steps.map(s => Number(s[1]) || 0), 1);
    let prev = null;
    set('ga4-funnel', steps.map(([label, value]) => {
      const step = isNum(value) && isNum(prev) && prev > 0 ? fmtPct(Number(value) / prev, 0) : '';
      const w = isNum(value) ? Math.max(1.5, (Number(value) / max) * 100) : 0;
      if (isNum(value)) prev = Number(value);
      return `<div class="ga4-step"><div class="ga4-step-lbl">${escapeHtml(label)}</div>
        <div class="ga4-step-bar"><i style="width:${w}%"></i></div>
        <div class="ga4-step-val">${isNum(value) ? fmtCount(value) : '<span class="no-data">sin dato</span>'}</div>
        <div class="ga4-step-rate">${step ? `${step} del paso anterior` : ''}</div></div>`;
    }).join(''));
  }

  const notas = list => list.map(m => `<div class="ga4-note ${m.tone}">${m.html}</div>`).join('');

  function renderCampaigns(rows, loose, crmTotal) {
    const body = rows.map(r => {
      const g = r.ga;
      const reach = r.d.reach;
      const tone = reach === null ? '' : reach < 0.6 ? ' ga4-bad' : reach < 0.7 ? ' ga4-mid' : ' ga4-ok';
      return `<tr>
        <td class="campaign-name"><span>${escapeHtml(r.label)}</span>${r.inferred ? '<small>Tráfico de pago asignado: es la única campaña del mes</small>' : ''}</td>
        <td class="num">${fmtMoney(r.ads.cost)}</td><td class="num">${fmtCount(r.ads.clicks)}</td><td class="num">${fmtPct(r.d.ctr, 2)}</td><td class="num">${fmtDecimal(r.ads.conversions)}</td>
        <td class="num ga4-ga">${g ? fmtCount(g.sessions) : '<span class="no-data">—</span>'}</td>
        <td class="num ga4-ga${tone}">${fmtPct(reach, 0)}</td>
        <td class="num ga4-ga">${fmtDur(r.d.avgTime)}</td>
        <td class="num ga4-ga">${fmtCount(g && g.keyEvents)}</td>
        <td class="num ga4-ga">${fmtPct(r.d.keyRate, 1)}</td>
        <td class="num ga4-ga">${fmtMoney(r.d.costPerKey)}</td>
        <td class="num ga4-crm">${fmtCount(r.crm.leads)}</td><td class="num ga4-crm">${fmtCount(r.crm.quotes ?? r.crm.calificados)}</td><td class="num ga4-crm">${fmtCount(r.crm.ventas)}</td>
        <td class="num ga4-crm">${fmtMoney(r.d.cplReal)}</td>
      </tr>`;
    }).join('');
    const dash = n => '<td class="num">—</td>'.repeat(n);
    const sin = loose ? `<tr class="lrn-muted"><td class="campaign-name"><span>Sin cruzar</span><small>google / cpc sin campaña emparejable</small></td>${dash(4)}
        <td class="num ga4-ga">${fmtCount(loose.sessions)}</td><td class="num ga4-ga">—</td><td class="num ga4-ga">${fmtDur(div(loose.engSec, loose.sessions))}</td>
        <td class="num ga4-ga">${fmtCount(loose.keyEvents)}</td><td class="num ga4-ga">${fmtPct(div(loose.keyEvents, loose.sessions), 1)}</td><td class="num ga4-ga">—</td>${dash(4)}</tr>` : '';
    // El CRM no trae la campaña: con varias en el mes va en una fila de total.
    const totalCrm = crmTotal ? `<tr class="lrn-muted"><td class="campaign-name"><span>Total Google Ads (CRM)</span><small>El CRM aún no trae la campaña</small></td>${dash(10)}
        <td class="num ga4-crm">${fmtCount(crmTotal.leads)}</td><td class="num ga4-crm">${fmtCount(crmTotal.quotes)}</td><td class="num ga4-crm">${fmtCount(crmTotal.ventas)}</td><td class="num ga4-crm">—</td></tr>` : '';
    set('ga4-campaigns-body', body + sin + totalCrm || '<tr><td class="table-empty" colspan="15">Sin campañas en el periodo.</td></tr>');
  }

  // Palabras clave: el utm_term de GA4 ({keyword}) frente al informe de palabras clave de Google Ads.
  function renderTerms(ids) {
    const map = new Map();
    ids.forEach(id => (gaMonth(id) && gaMonth(id).terms || []).forEach(t => {
      const key = normalize(t.term);
      if (!key) return;
      if (!map.has(key)) map.set(key, { term: t.term, sessions: 0, engaged: 0, engSec: 0, users: 0, keyEvents: 0 });
      SUMS.forEach(k => { map.get(key)[k] += t[k]; });
    }));
    const adsKw = new Map();
    if (ids.length === 1) {
      const filas = R().fuente('adsPalabras', ids[0]);
      (Array.isArray(filas) ? filas : []).forEach(r => adsKw.set(normalize(r.keyword), r));
    }
    const crmKw = resumenKeywords(ids);
    const rows = [...map.values()].map(r => {
      const ad = adsKw.get(normalize(r.term)) || null;
      return Object.assign(r, {
        avgTime: div(r.engSec, r.sessions), keyRate: div(r.keyEvents, r.sessions),
        clicks: ad && isNum(ad.clicks) ? Number(ad.clicks) : null, cost: ad && isNum(ad.cost) ? Number(ad.cost) : null,
        crmLeads: resumenData() ? (crmKw.get(normalize(r.term)) || 0) : null,
      });
    }).sort((a, b) => b.sessions - a.sessions).slice(0, 25);
    set('ga4-terms-body', rows.map(r => `<tr>
      <td class="campaign-name"><span>${escapeHtml(r.term)}</span></td>
      <td class="num">${fmtCount(r.sessions)}</td><td class="num">${fmtDur(r.avgTime)}</td><td class="num">${fmtCount(r.keyEvents)}</td><td class="num">${fmtPct(r.keyRate, 1)}</td>
      <td class="num">${fmtCount(r.crmLeads)}</td><td class="num">${fmtCount(r.clicks)}</td><td class="num">${fmtMoney(r.cost)}</td><td class="num">${fmtMoney(div(r.cost, r.keyEvents))}</td></tr>`).join('')
      || '<tr><td class="table-empty" colspan="9">GA4 no trae palabras clave (<code>utm_term</code>) en este periodo. El sufijo de URL de la cuenta debe llevar <code>utm_term={keyword}</code>.</td></tr>');
  }

  const filaPagina = r => `<tr>
      <td class="campaign-name"><span>${escapeHtml(r.key || r.page)}</span></td>
      <td class="num">${fmtCount(r.sessions)}</td><td class="num">${fmtDur(div(r.engSec, r.sessions))}</td><td class="num">${fmtPct(div(r.engaged, r.sessions), 0)}</td>
      <td class="num">${fmtCount(r.keyEvents)}</td><td class="num">${fmtPct(div(r.keyEvents, r.sessions), 1)}</td></tr>`;

  function renderLanding(ids) {
    const rows = agrupa(ids.map(gaMonth), 'landing', r => r.page).slice(0, 15);
    set('ga4-landing-body', rows.map(filaPagina).join('') || '<tr><td class="table-empty" colspan="6">Sin páginas de destino en este periodo.</td></tr>');
  }

  function renderEvents(lista, sub) {
    const total = lista.reduce((s, r) => s + r[1], 0);
    set('ga4-events-sub', sub);
    set('ga4-events', lista.length ? lista.map(([name, count]) => `<div class="ga4-ev"><code>${escapeHtml(name)}</code><b>${fmtCount(count)}</b><small>${fmtPct(div(count, total), 0)}</small></div>`).join('')
      : '<p class="panel-note">GA4 no registró eventos clave en el periodo. Se marcan en GA4: Administrar → Eventos clave.</p>');
  }

  function renderTrafico(t) {
    set('ga4-channels-body', t.canales.map(c => `<tr><td class="campaign-name"><span>${escapeHtml(c.key)}</span></td>
      <td class="num">${fmtCount(c.sessions)}</td><td class="num">${fmtPct(div(c.sessions, t.total.sessions), 0)}</td><td class="num">${fmtDur(div(c.engSec, c.sessions))}</td>
      <td class="num">${fmtPct(div(c.engaged, c.sessions), 0)}</td><td class="num">${fmtCount(c.keyEvents)}</td><td class="num">${fmtPct(div(c.keyEvents, c.sessions), 1)}</td></tr>`).join('')
      || '<tr><td class="table-empty" colspan="7">Sin sesiones en el periodo.</td></tr>');
    set('ga4-lectura-t', notas(lecturaTrafico(t)));
    set('ga4-landing-t-body', t.paginas.slice(0, 15).map(filaPagina).join('') || '<tr><td class="table-empty" colspan="6">Sin páginas de destino en este periodo.</td></tr>');
    set('ga4-campaigns-t-body', t.campanas.slice(0, 15).map(c => `<tr><td class="campaign-name"><span>${escapeHtml(c.key)}</span></td>
      <td class="num">${fmtCount(c.sessions)}</td><td class="num">${fmtDur(div(c.engSec, c.sessions))}</td><td class="num">${fmtCount(c.keyEvents)}</td><td class="num">${fmtPct(div(c.keyEvents, c.sessions), 1)}</td></tr>`).join('')
      || '<tr><td class="table-empty" colspan="5">Ninguna sesión llegó con campaña (UTM o Google Ads) en este periodo.</td></tr>');
  }

  function renderChart() {
    const canvas = $('chart-ga4-months');
    if (!canvas || !window.Chart) return;
    const ids = availableMonths();
    const labels = ids.map(id => monthLabel(id).replace(/ \d{4}$/, ''));
    let datasets;
    if (state.mode === 'cruce') {
      const rows = ids.map(id => { const c = crossFor([id]); return totals(c.rows, c.crmTotal); });
      set('ga4-chart-sub', 'Barras: clics de Google Ads y sesiones de GA4 · líneas (eje derecho): eventos clave y leads reales');
      datasets = [
        { label: 'Clics Google Ads', data: rows.map(r => r.ads.clicks), backgroundColor: '#bfdbfe', borderRadius: 4 },
        { label: 'Sesiones GA4', data: rows.map(r => (r.ga ? r.ga.sessions : 0)), backgroundColor: '#2563eb', borderRadius: 4 },
        { type: 'line', label: 'Eventos clave GA4', data: rows.map(r => (r.ga ? r.ga.keyEvents : 0)), borderColor: '#0f9f6e', backgroundColor: '#0f9f6e', borderWidth: 2, tension: .3, yAxisID: 'y1' },
        { type: 'line', label: 'Leads reales (CRM)', data: rows.map(r => r.crm.leads), borderColor: '#d97706', backgroundColor: '#d97706', borderWidth: 2, tension: .3, yAxisID: 'y1', spanGaps: false },
      ];
    } else {
      const rows = ids.map(id => trafico([gaMonth(id)]));
      set('ga4-chart-sub', 'Barras: sesiones (de pago en azul oscuro) · línea (eje derecho): eventos clave');
      datasets = [
        { label: 'Sesiones de pago (google / cpc)', data: rows.map(r => r.pago.sessions), backgroundColor: '#2563eb', borderRadius: 4, stack: 's' },
        { label: 'Otras sesiones', data: rows.map(r => Math.max(0, r.total.sessions - r.pago.sessions)), backgroundColor: '#bfdbfe', borderRadius: 4, stack: 's' },
        { type: 'line', label: 'Eventos clave', data: rows.map(r => r.total.keyEvents), borderColor: '#0f9f6e', backgroundColor: '#0f9f6e', borderWidth: 2, tension: .3, yAxisID: 'y1' },
      ];
    }
    if (state.chart) state.chart.destroy();
    state.chart = new window.Chart(canvas, {
      type: 'bar',
      data: { labels, datasets },
      options: {
        responsive: true, maintainAspectRatio: false,
        plugins: { legend: { position: 'bottom', labels: { boxWidth: 10, font: { size: 11 } } }, datalabels: { display: false } },
        scales: {
          x: { stacked: state.mode !== 'cruce', grid: { display: false }, ticks: { font: { size: 11 } } },
          y: { stacked: state.mode !== 'cruce', beginAtZero: true, grid: { color: '#eef2f7' }, ticks: { font: { size: 11 } } },
          y1: { beginAtZero: true, position: 'right', grid: { display: false }, ticks: { font: { size: 11 }, precision: 0 } },
        },
      },
    });
  }

  function renderFilters() {
    const months = availableMonths();
    const opts = months.map(id => `<option value="${id}"${id === state.scope ? ' selected' : ''}>${escapeHtml(monthLabel(id))}</option>`).join('')
      + `<option value="${YEAR_SCOPE}"${state.scope === YEAR_SCOPE ? ' selected' : ''}>Todo ${escapeHtml(String(state.data.year || ''))}</option>`;
    const ga = `<div class="lrn-filtro"><span>GA4</span><p>Leído el ${escapeHtml(String(state.data.generated || '').slice(0, 10))}</p><small>Propiedad ${escapeHtml(String(state.data.property || ''))}${state.mode === 'cruce' ? ' · solo google / cpc en el cruce' : ' · todo el tráfico del sitio'}</small></div>`;
    let crm = '';
    if (state.mode === 'cruce') {
      const nx = resumenData();
      const nombre = R().fuente('crmNombre') || (marca() ? `CRM de ${marca()}` : 'CRM');
      const conectado = nx && nx.connected !== false;
      const titulo = conectado ? nombre : R().tieneFuente('crmFilas') ? 'Lo que completa el cliente en Leads' : 'Sin CRM';
      const sub = conectado ? `Origen Google Ads · leído el ${escapeHtml(String(nx.fetched_at || '').slice(0, 10))} · se renueva al publicar` : 'El resumen del CRM no está conectado';
      crm = `<div class="lrn-filtro"><span>CRM</span><p>${escapeHtml(titulo)}</p><small>${sub}</small></div>`;
    }
    set('ga4-filters', `<label class="lrn-filtro" for="ga4-filter-month"><span>Periodo</span><select id="ga4-filter-month">${opts}</select><small>${state.mode === 'cruce' ? 'Mes de Google Ads, GA4 y CRM' : 'Mes de GA4'}</small></label>${ga}${crm}`);
  }

  function empty(htmlText) {
    $('ga4-content').hidden = true;
    const el = $('ga4-empty');
    el.hidden = false;
    el.innerHTML = htmlText;
  }

  function render() {
    if (!state.data || !(state.data.months || []).length) {
      return empty('<strong>GA4 todavía no está conectado a este tablero.</strong> Para conectarlo: da a la cuenta de servicio el rol «Lector» en la propiedad de GA4, crea en el repositorio los secrets <code>GA4_PROPERTY_ID</code> (el id numérico, no el G-XXXX) y <code>GA4_CREDENTIALS</code> (el JSON de la cuenta de servicio) y vuelve a publicar el tablero. Pasos completos en el README del núcleo, sección GA4.');
    }
    state.mode = crossMonths().length ? 'cruce' : 'trafico';
    const months = availableMonths();
    if (!months.length) return empty('<strong>GA4 está conectado, pero no trae sesiones todavía.</strong> Revisa que la propiedad sea la del sitio de la marca.');
    $('ga4-empty').hidden = true;
    $('ga4-content').hidden = false;
    $('ga4-cruce').hidden = state.mode !== 'cruce';
    $('ga4-trafico').hidden = state.mode === 'cruce';
    set('ga4-desc', state.mode === 'cruce'
      ? 'Qué pasa con cada clic después de pagarlo: cuántos llegan al sitio (GA4), cuánto se quedan, cuántos dejan un contacto, y cuántos de esos contactos son leads reales, califican y compran según el CRM. Se cruza por campaña, palabra clave y página de destino gracias a los UTM del sufijo de URL.'
      : 'Qué pasa con la gente que llega al sitio: de dónde viene, cuánto se queda y cuántos dejan un contacto o compran.');
    if (!state.scope || (state.scope !== YEAR_SCOPE && !months.includes(state.scope))) state.scope = months[months.length - 1];

    const ids = scopeMonths();
    renderFilters();
    if (state.mode === 'cruce') {
      const cross = crossFor(ids);
      const t = totals(cross.rows, cross.crmTotal);
      renderKpisCruce(t);
      renderFunnel(t);
      set('ga4-lectura', notas(lectura(cross.rows, cross.loose)));
      renderCampaigns(cross.rows, cross.loose, cross.crmTotal);
      renderTerms(ids);
      renderLanding(ids);
      const ev = new Map();
      ids.forEach(id => (gaMonth(id) && gaMonth(id).events || []).forEach(e => ev.set(e.name, (ev.get(e.name) || 0) + e.count)));
      renderEvents([...ev.entries()].sort((a, b) => b[1] - a[1]), 'Los de google / cpc: qué se está contando como conversión en GA4');
    } else {
      const t = trafico(ids.map(gaMonth));
      renderKpisTrafico(t);
      renderTrafico(t);
      renderEvents(t.eventos, 'Todas las fuentes: qué se está contando como conversión en GA4');
    }
    renderChart();
    const status = $('status-view');
    if (status && $('view-ga4').classList.contains('visible')) {
      status.textContent = `${state.mode === 'cruce' ? 'GA4 × Google Ads × CRM' : 'GA4 · tráfico del sitio'} · ${state.scope === YEAR_SCOPE ? `Todo ${state.data.year}` : monthLabel(state.scope)}`;
    }
  }

  async function init() {
    if (!state.ready) {
      state.ready = true;
      // Los datos de Google Ads de la marca llegan (o cambian) después de abrir la vista.
      const evento = R().fuente('eventoDatos');
      if (evento) window.addEventListener(evento, refrescar);
      $('view-ga4').addEventListener('change', e => {
        if (e.target.id === 'ga4-filter-month') { state.scope = e.target.value; render(); }
      });
      state.data = await loadData();
      // El CRM de la marca se lee al abrir su vista; aquí se pide la misma lectura para tener sus filas.
      try { await R().fuente('crmCargar'); } catch (e) { /* sin CRM el cruce sigue */ }
    }
    render();
  }

  function refrescar() { if (state.ready && state.data) render(); }
  window.addEventListener('lr:datos-listos', refrescar);

  R().registrar({
    id: ID,
    titulo: 'GA4',
    descripcion: R().config(ID).descripcion || 'Tráfico del sitio',
    icono: '<svg viewBox="0 0 24 24"><line x1="6" y1="20" x2="6" y2="11"/><line x1="12" y1="20" x2="12" y2="4"/><line x1="18" y1="20" x2="18" y2="14"/></svg>',
    meta: { status: 'GA4 · Google Analytics', source: 'Fuente: Google Analytics 4 (Data API)', footer: 'Se lee al publicar el tablero; no se guarda en el repositorio' },
    html,
    init,
  });
})();
