/**
 * lr-modulos.js — registro de los módulos del núcleo en un tablero de marca.
 *
 * Un módulo del núcleo no se escribe en el index.html de cada marca: se registra aquí y el registro
 * le pone su botón en la barra lateral y su <section class="view"> en el contenido. La navegación de
 * la marca (js/navigation.js) lo trata como una vista más gracias a dos líneas que pone
 * scripts/adoptar.mjs una sola vez:
 *
 *   Object.assign(VIEW_META, window.LRModulos?.metas() || {});   // título, ancla #, vista recordada
 *   window.LRModulos?.abrir(viewId);                               // al mostrar la vista, init()
 *
 * Por eso este archivo y los módulos van ANTES de js/navigation.js (build/incrustar.cjs los pone ahí).
 *
 * Fuentes: lo que un módulo necesita del tablero de la marca (gasto de Google Ads, filas del CRM…) no
 * lo busca por nombre de marca. Cada tablero lo declara una vez con LRModulos.declarar('nombre', fn) en
 * su js/nucleo-fuentes.js, y el módulo lo pide con LRModulos.fuente('nombre', ...args). Una fuente que
 * no existe devuelve undefined y el módulo se las arregla sin ella.
 *
 * window.LR_BOARD lo pone el build desde tablero.config.json: { marca, moneda, modulos: { id: {...} } }.
 */
(function () {
  'use strict';
  if (window.LRModulos) return;

  const defs = new Map();
  const fuentes = new Map();
  const abiertos = new Set();
  const board = () => window.LR_BOARD || {};
  const cfgDe = id => (board().modulos || {})[id] || {};
  const activo = id => cfgDe(id).activo !== false;
  // Si la marca ya tiene su propia vista con ese id (un módulo que todavía no migró al núcleo), manda la
  // de la marca: el núcleo no monta la suya, no pisa su título en VIEW_META ni llama a su init(). Así
  // se puede publicar un módulo nuevo en el núcleo antes de quitar la copia de cada tablero.
  const avisados = new Set();
  function cedido(def) {
    const el = document.getElementById(def.vista);
    const propia = !!el && !el.hasAttribute('data-nucleo');
    if (propia && !avisados.has(def.id)) {
      avisados.add(def.id);
      console.info(`[núcleo] ${def.id}: el tablero tiene su propia #${def.vista}; se usa la suya`);
    }
    return propia;
  }
  const usa = def => activo(def.id) && !cedido(def);

  function boton(def) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 's-item';
    b.title = def.titulo;
    b.dataset.viewTarget = def.vista;
    b.dataset.nucleo = def.id;
    b.innerHTML = `<div class="s-icon">${def.icono || ''}</div>`
      + '<div class="s-text"><div class="s-title-nav"></div><div class="s-desc-nav"></div></div>';
    b.querySelector('.s-title-nav').textContent = def.titulo;
    b.querySelector('.s-desc-nav').textContent = def.descripcion || '';
    return b;
  }

  function montar(def) {
    if (document.getElementById(def.vista)) { cedido(def); return; } // ya montado, o la vista es de la marca
    const items = [...document.querySelectorAll('.s-item[data-view-target]')];
    if (!items.length) { console.warn(`[núcleo] ${def.id}: el tablero no tiene barra lateral .s-item`); return; }
    const despues = cfgDe(def.id).despuesDe;
    const ancla = (despues && items.find(i => i.dataset.viewTarget === despues)) || items[items.length - 1];
    ancla.after(boton(def));

    const vistas = document.querySelectorAll('section.view');
    const sec = document.createElement('section');
    sec.className = 'view';
    sec.id = def.vista;
    sec.dataset.nucleo = def.id;
    sec.innerHTML = def.html();
    const ultima = vistas[vistas.length - 1];
    if (ultima) ultima.after(sec);
    else (document.querySelector('main') || document.body).append(sec);
  }

  const api = {
    /** def: { id, titulo, descripcion, icono (svg), meta: {status, source, footer}, html(): string, init(): void } */
    registrar(def) {
      def.vista = def.vista || `view-${def.id}`;
      defs.set(def.id, def);
      if (!activo(def.id)) return;
      if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => montar(def));
      else montar(def);
    },
    /** Lo que js/navigation.js suma a su VIEW_META. */
    metas() {
      const out = {};
      defs.forEach(def => {
        if (!usa(def)) return;
        out[def.vista] = Object.assign({ title: def.titulo, caption: def.descripcion || '', status: '', source: '', footer: '' }, def.meta || {});
      });
      return out;
    },
    abrir(viewId) {
      defs.forEach(def => {
        if (def.vista !== viewId || !usa(def)) return;
        abiertos.add(def.id);
        try { def.init && def.init(); } catch (e) { console.error(`[núcleo] ${def.id}:`, e); }
      });
    },
    /** La marca declara una fuente: un valor o una función (que se llama al leerla, con sus argumentos). */
    declarar(nombre, valor) { fuentes.set(nombre, valor); return api; },
    /** El módulo la lee. Sin declarar, o si falla, devuelve undefined: el módulo sigue sin ella. */
    fuente(nombre, ...args) {
      const v = fuentes.get(nombre);
      try { return typeof v === 'function' ? v(...args) : v; } catch (e) { console.warn(`[núcleo] fuente ${nombre}:`, e); return undefined; }
    },
    tieneFuente: nombre => fuentes.has(nombre),
    config: cfgDe,
    marca: () => board().marca || '',
    moneda: () => board().moneda || 'S/.',
    datos: id => (window.LR_DATOS || {})[id],
    lista: () => [...defs.keys()],
  };
  window.LRModulos = api;
})();
