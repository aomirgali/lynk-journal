/*
 * Настройка колонок таблиц: ширина (перетаскиванием края заголовка) и порядок (кнопки ◀ ▶ в панели).
 * Настройки хранятся в этом браузере (localStorage), в облако не уходят.
 *
 * Использование: после каждой отрисовки таблицы вызвать Cols.apply(table).
 * Колонки идентифицируются исходным индексом (порядок, в котором их отрисовал код).
 */
(function (root) {
  'use strict';

  const KEY = 'lynk-cols-v2';   // v2: сброшен старый сохранённый порядок колонок
  const MIN_W = 40;
  let onChange = () => {};

  function readAll() {
    try { return JSON.parse(localStorage.getItem(KEY) || '{}'); } catch (e) { return {}; }
  }
  function prefsFor(id) { return readAll()[id] || {}; }
  function savePrefs(id, p) {
    const all = readAll();
    all[id] = p;
    localStorage.setItem(KEY, JSON.stringify(all));
  }

  /** Порядок колонок: массив исходных индексов в нужной последовательности. */
  function orderFor(id, n) {
    const p = prefsFor(id);
    if (Array.isArray(p.order) && p.order.length === n && p.order.every((i) => Number.isInteger(i) && i >= 0 && i < n)
      && new Set(p.order).size === n) return p.order;
    return Array.from({ length: n }, (_, i) => i);
  }

  /** Применяет порядок и ширину к таблице, которую только что отрисовали (DOM в исходном порядке). */
  function apply(table) {
    if (!table || !table.rows.length) return;
    const id = table.id;
    const head = table.rows[0];
    const n = head.cells.length;
    const order = orderFor(id, n);
    const widths = prefsFor(id).widths || {};

    // Подписи колонок для карточек на телефоне (data-label берётся из заголовка)
    const labels = Array.from(head.cells).map((th) => th.textContent.replace(/\s+/g, ' ').trim());
    for (const row of table.rows) {
      const cells = Array.from(row.cells);
      if (cells.length !== n) continue;
      row.replaceChildren(...order.map((i) => cells[i]));
      Array.from(row.cells).forEach((c, pos) => { c.dataset.label = labels[pos] || ''; });
    }
    // Исходный индекс запоминаем в заголовке, чтобы ширины и порядок оставались привязаны к колонке.
    Array.from(head.cells).forEach((th, pos) => {
      th.dataset.orig = String(order[pos]);
      th.classList.add('colh');
      if (!th.querySelector('.rz')) {
        const h = document.createElement('span');
        h.className = 'rz';
        h.title = 'Потяните, чтобы изменить ширину';
        th.appendChild(h);
        h.addEventListener('pointerdown', (e) => startResize(e, table, th));
      }
    });
    Array.from(head.cells).forEach((th, pos) => {
      const w = widths[th.dataset.orig];
      for (const row of table.rows) {
        const c = row.cells[pos];
        if (!c || row.cells.length !== n) continue;
        if (w) { c.style.width = w + 'px'; c.style.minWidth = w + 'px'; c.style.maxWidth = w + 'px'; }
        else { c.style.width = ''; c.style.minWidth = ''; c.style.maxWidth = ''; }
      }
    });
  }

  function startResize(e, table, th) {
    e.preventDefault();
    e.stopPropagation();
    const startX = e.clientX;
    const startW = th.getBoundingClientRect().width;
    const orig = th.dataset.orig;
    const pos = Array.from(table.rows[0].cells).indexOf(th);
    const handle = e.currentTarget;
    handle.setPointerCapture(e.pointerId);
    const move = (ev) => {
      const w = Math.max(MIN_W, Math.round(startW + ev.clientX - startX));
      for (const row of table.rows) {
        const c = row.cells[pos];
        if (c && row.cells.length === table.rows[0].cells.length) {
          c.style.width = w + 'px'; c.style.minWidth = w + 'px'; c.style.maxWidth = w + 'px';
        }
      }
      th.dataset.liveW = String(w);
    };
    const up = () => {
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', up);
      handle.removeEventListener('pointercancel', up);
      const w = th.dataset.liveW ? Number(th.dataset.liveW) : null;
      delete th.dataset.liveW;
      if (w) {
        const p = prefsFor(table.id);
        p.widths = { ...(p.widths || {}), [orig]: w };
        savePrefs(table.id, p);
      }
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', up);
    handle.addEventListener('pointercancel', up);
  }

  /** Панель колонок: список с кнопками ▲ ▼ и сброс. Открывается кнопкой «Колонки» над таблицей. */
  function mount(bar) {
    const id = bar.dataset.cols;
    bar.innerHTML = '<button type="button" class="btn ghost small colsBtn">Колонки</button><div class="colsPanel hidden"></div>';
    const btn = bar.querySelector('.colsBtn');
    const panel = bar.querySelector('.colsPanel');
    btn.addEventListener('click', () => {
      panel.classList.toggle('hidden');
      if (!panel.classList.contains('hidden')) fill(id, panel);
    });
  }

  function fill(id, panel) {
    const table = document.getElementById(id);
    if (!table || !table.rows.length) { panel.innerHTML = ''; return; }
    const heads = Array.from(table.rows[0].cells);
    const order = heads.map((th) => Number(th.dataset.orig));
    const labelOf = (orig) => {
      const th = heads.find((h) => Number(h.dataset.orig) === orig);
      return th ? th.textContent.replace(/\s+/g, ' ').trim() || 'Колонка ' + (orig + 1) : '';
    };
    const hiddenNow = (orig) => {
      const th = heads.find((h) => Number(h.dataset.orig) === orig);
      return th ? getComputedStyle(th).display === 'none' : false;
    };
    panel.innerHTML = '<div class="colsList">' + order.map((orig, pos) => {
      const label = labelOf(orig);
      if (!label) return '';
      return `<div class="colRow${hiddenNow(orig) ? ' off' : ''}">
        <span class="colName">${label}</span>
        <button type="button" class="btn ghost small" data-mv="${id}|${pos}|-1" ${pos === 0 ? 'disabled' : ''}>▲</button>
        <button type="button" class="btn ghost small" data-mv="${id}|${pos}|1" ${pos === order.length - 1 ? 'disabled' : ''}>▼</button>
      </div>`;
    }).join('') + '</div>' +
    `<div class="toolbar" style="margin:8px 0 0"><button type="button" class="btn ghost small" data-colreset="${id}">Сбросить вид колонок</button>
     <span class="hint">Ширину меняйте, потянув край заголовка.</span></div>`;
  }

  function move(id, pos, dir) {
    const table = document.getElementById(id);
    if (!table) return;
    const n = table.rows[0].cells.length;
    const order = orderFor(id, n).slice();
    const to = pos + dir;
    if (to < 0 || to >= n) return;
    [order[pos], order[to]] = [order[to], order[pos]];
    const p = prefsFor(id);
    p.order = order;
    savePrefs(id, p);
    onChange();
  }

  function reset(id) {
    const all = readAll();
    delete all[id];
    localStorage.setItem(KEY, JSON.stringify(all));
    onChange();
  }

  document.addEventListener('click', (e) => {
    const mv = e.target.closest('[data-mv]');
    if (mv) {
      const [id, pos, dir] = mv.dataset.mv.split('|');
      move(id, Number(pos), Number(dir));
      return;
    }
    const rs = e.target.closest('[data-colreset]');
    if (rs) reset(rs.dataset.colreset);
  });

  function init(changeCb) {
    onChange = changeCb || onChange;
    document.querySelectorAll('[data-cols]').forEach(mount);
  }

  /** После перерисовки обновляет открытые панели. */
  function refresh() {
    document.querySelectorAll('[data-cols]').forEach((bar) => {
      const panel = bar.querySelector('.colsPanel');
      if (panel && !panel.classList.contains('hidden')) fill(bar.dataset.cols, panel);
    });
  }

  root.Cols = { init, apply, refresh };
})(window);
