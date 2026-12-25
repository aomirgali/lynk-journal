(function () {
  'use strict';

  const KEY = 'lynk-journal-v1';
  const C = window.FuelCalc;
  const S = window.JournalSync;
  const $ = (id) => document.getElementById(id);

  let state = load();
  let syncTimer = null;

  // ---------- Хранение ----------
  function emptyState() {
    // Пустой журнал имеет самую раннюю дату: облачная версия всегда важнее пустой локальной,
    // иначе пустой журнал перезаписал бы данные в OneDrive.
    return { version: 1, updatedAt: '1970-01-01T00:00:00.000Z', settings: { fuelPrice: 315, elecPrice: 69 }, events: [], repairs: [] };
  }
  function load() {
    try {
      const raw = localStorage.getItem(KEY);
      return raw ? JSON.parse(raw) : emptyState();
    } catch (e) {
      return emptyState();
    }
  }
  function save(message) {
    state.updatedAt = new Date().toISOString();
    localStorage.setItem(KEY, JSON.stringify(state));
    render();
    scheduleCloudSave();
    if (message) setStatus(message);
  }
  function setStatus(text) { $('status').textContent = text || ''; }

  function scheduleCloudSave() {
    if (!S.connected) return;
    clearTimeout(syncTimer);
    syncTimer = setTimeout(syncNow, 1200);
  }

  async function syncNow() {
    if (!S.connected) { setStatus('OneDrive не подключён'); return; }
    try {
      setStatus('Синхронизация…');
      const remote = await S.download();
      if (remote && remote.updatedAt && remote.updatedAt > state.updatedAt) {
        state = remote;
        localStorage.setItem(KEY, JSON.stringify(state));
        render();
      }
      await S.upload(state);
      setStatus('OneDrive: сохранено ' + new Date().toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' }));
    } catch (e) {
      setStatus('Ошибка OneDrive: ' + e.message);
    }
  }

  // ---------- Формат ----------
  const fmt = (n, d = 0) => (n === null || n === undefined || !Number.isFinite(n))
    ? '—' : n.toLocaleString('ru-RU', { minimumFractionDigits: d, maximumFractionDigits: d });
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmtDate = (iso) => iso ? iso.split('-').reverse().join('.') : '—';
  const uid = (p) => p + '-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

  // ---------- Журнал ----------
  function renderEvents() {
    const list = C.sortEvents(state.events).slice().reverse();
    const head = `<tr>
      <th class="l">Дата</th><th>Пробег, км</th><th class="l">Место</th>
      <th>Топливо, тг</th><th>Цена, тг/л</th><th>Ост. топл., л до</th>
      <th>Электро, тг</th><th>Цена, тг/кВт·ч</th><th>Заряд, кВт·ч до</th><th></th></tr>`;
    const rows = list.map((e) => `<tr>
      <td class="l">${fmtDate(e.date)}</td>
      <td>${fmt(+e.odometer)}</td>
      <td class="l">${esc(e.station)}</td>
      <td>${e.fuelSum ? fmt(+e.fuelSum) : '—'}</td>
      <td>${e.fuelPrice ? fmt(+e.fuelPrice, 2) : '—'}</td>
      <td>${fmt(+e.fuelLeftBefore, 2)}</td>
      <td>${e.elecSum ? fmt(+e.elecSum) : '—'}</td>
      <td>${e.elecPrice ? fmt(+e.elecPrice, 2) : '—'}</td>
      <td>${fmt(+e.elecLeftBefore, 2)}</td>
      <td><button class="btn small ghost" data-edit="${e.id}">Изм.</button>
          <button class="btn small danger" data-del="${e.id}">×</button></td>
    </tr>`).join('');
    $('eventsTable').innerHTML = head + rows;
    const stations = [...new Set(state.events.map((e) => e.station).filter(Boolean))];
    $('stations').innerHTML = stations.map((s) => `<option value="${esc(s)}">`).join('');
  }

  function renderSegments() {
    const segs = C.computeSegments(state.events).slice().reverse();
    const head = `<tr>
      <th class="l">Период</th><th class="l">Место</th><th>Пробег, км</th>
      <th>Топливо, л</th><th>Заряд, кВт·ч</th>
      <th>Заряд в л (эквив.)</th><th>л/100 км с электро</th><th>л/100 км топливо</th>
      <th>кВт·ч/100 км</th><th>Расход, тг/км</th><th class="l">Статус</th></tr>`;
    const rows = segs.map((s) => {
      const cls = s.valid ? '' : 'bad';
      const status = s.valid
        ? '<span class="pill">учтён</span>'
        : `<span class="pill bad">${esc(s.problems.join(', '))}</span>`;
      return `<tr class="${cls}">
        <td class="l">${fmtDate(s.fromDate)} → ${fmtDate(s.toDate)}</td>
        <td class="l">${esc(s.station)}</td>
        <td>${fmt(s.km)}</td>
        <td>${fmt(s.fuelL, 2)}</td>
        <td>${fmt(s.elecKwh, 2)}</td>
        <td>${fmt(s.elecLiters, 2)}</td>
        <td>${fmt(s.litersPer100, 2)}</td>
        <td>${fmt(s.fuelPer100, 2)}</td>
        <td>${fmt(s.kwhPer100, 2)}</td>
        <td>${fmt(s.tengePerKm, 2)}</td>
        <td class="l">${status}</td></tr>`;
    }).join('');
    $('segmentsTable').innerHTML = head + rows;
  }

  // ---------- Ремонты ----------
  function renderRepairs() {
    const list = state.repairs.slice().sort((a, b) => String(b.date).localeCompare(String(a.date)));
    const total = list.reduce((s, r) => s + (+r.cost || 0), 0);
    $('repairsTable').innerHTML = `<tr>
      <th class="l">Дата</th><th class="l">Работа / запчасть</th><th>Стоимость, тг</th>
      <th>Пробег, км</th><th class="l">Примечание</th><th></th></tr>` +
      list.map((r) => `<tr>
        <td class="l">${fmtDate(r.date)}</td>
        <td class="l">${esc(r.item)}</td>
        <td>${fmt(+r.cost)}</td>
        <td>${r.odometer ? fmt(+r.odometer) : '—'}</td>
        <td class="l">${esc(r.note)}</td>
        <td><button class="btn small ghost" data-redit="${r.id}">Изм.</button>
            <button class="btn small danger" data-rdel="${r.id}">×</button></td></tr>`).join('') +
      `<tr><th class="l">Итого</th><th></th><th>${fmt(total)}</th><th></th><th></th><th></th></tr>`;
  }

  // ---------- Итоги ----------
  function renderTotals() {
    const segs = C.computeSegments(state.events);
    const t = C.totals(state.events, state.repairs, segs);
    const card = (label, value, unit, hero) => `<div class="card ${hero ? 'hero' : ''}">
      <div class="label">${label}</div><div class="value">${value}</div><div class="unit">${unit}</div></div>`;
    $('cards').innerHTML = [
      card('Фактические затраты на км', fmt(t.costPerKm, 2), 'тг/км: топливо + электро + ремонты', true),
      card('Расход с учётом электро', fmt(t.litersPer100, 2), 'л/100 км (заряд переведён в литры по цене)', true),
      card('Расход только топливо', fmt(t.fuelPer100, 2), 'л/100 км'),
      card('Расход электро', fmt(t.kwhPer100, 2), 'кВт·ч/100 км'),
      card('Пробег', fmt(t.odoSpan), 'км по одометру'),
      card('Топливо оплачено', fmt(t.paidFuel), 'тг'),
      card('Электро оплачено', fmt(t.paidElec), 'тг'),
      card('Ремонты и запчасти', fmt(t.paidRepairs), 'тг'),
      card('Топливо / электро / ремонт на км', fmt(t.fuelPaidPerKm, 2) + ' / ' + fmt(t.repairsPerKm, 2), 'тг/км (топливо+электро / ремонты)'),
    ].join('');
    $('totalsNote').innerHTML = t.invalidSegments
      ? `Учтено отрезков: ${segs.length - t.invalidSegments} из ${segs.length}. ${t.invalidSegments} отрезок(ов) с ошибкой ввода (отрицательный расход) исключены из расхода. Проверьте остатки в журнале.`
      : `Все отрезки (${segs.length}) учтены в расходе. Фактические затраты делятся на весь пробег по одометру.`;
    $('totalsTable').innerHTML = `<tr><th class="l">Показатель</th><th class="l">Как считается</th><th>Значение</th></tr>` + [
      ['Расход, л/100 км с электро', 'литры топлива + заряд (кВт·ч × цена кВт·ч / цена топлива), на пробег отрезков', fmt(t.litersPer100, 2)],
      ['Фактические затраты, тг/км', '(оплачено топливо + электро + ремонты) / пробег по одометру', fmt(t.costPerKm, 2)],
      ['Расчётные затраты по расходу, тг/км', 'израсходованные литры × цена + кВт·ч × цена (без ремонтов)', fmt(t.consumedPerKm, 2)],
      ['Израсходовано топлива, л', 'сумма отрезков без ошибок', fmt(t.fuelL, 2)],
      ['Израсходовано заряда, кВт·ч', 'сумма отрезков без ошибок', fmt(t.elecKwh, 2)],
    ].map((r) => `<tr><td class="l">${r[0]}</td><td class="l">${r[1]}</td><td>${r[2]}</td></tr>`).join('');
  }

  function render() {
    renderEvents();
    renderSegments();
    renderRepairs();
    renderTotals();
    renderStorage();
  }

  function renderStorage() {
    const cfgOk = S.isConfigured();
    $('storageInfo').textContent = S.connected
      ? `Подключено к OneDrive: ${S.account}. Данные сохраняются в файл ${window.APP_CONFIG.fileName} в папке приложения.`
      : cfgOk
        ? 'OneDrive не подключён. Данные пока хранятся только в этом браузере.'
        : 'OneDrive ещё не настроен (нет clientId в js/config.js). Данные хранятся в этом браузере; используйте «Скачать копию».';
    $('btnConnect').classList.toggle('hidden', !cfgOk || S.connected);
    $('btnSyncNow').classList.toggle('hidden', !S.connected);
    $('btnDisconnect').classList.toggle('hidden', !S.connected);
  }

  // ---------- Формы ----------
  function openEventForm(ev) {
    const f = $('eventForm');
    f.reset();
    f.classList.remove('hidden');
    const last = C.sortEvents(state.events).slice(-1)[0];
    const d = ev || {};
    f.id.value = d.id || '';
    f.date.value = d.date || new Date().toISOString().slice(0, 10);
    f.odometer.value = d.odometer ?? (last ? last.odometer : '');
    f.station.value = d.station || '';
    f.fuelSum.value = d.fuelSum ?? 0;
    f.fuelPrice.value = d.fuelPrice ?? state.settings.fuelPrice;
    f.fuelLeftBefore.value = d.fuelLeftBefore ?? '';
    f.elecSum.value = d.elecSum ?? 0;
    f.elecPrice.value = d.elecPrice ?? state.settings.elecPrice;
    f.elecLeftBefore.value = d.elecLeftBefore ?? '';
    f.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function openRepairForm(r) {
    const f = $('repairForm');
    f.reset();
    f.classList.remove('hidden');
    const d = r || {};
    f.id.value = d.id || '';
    f.date.value = d.date || new Date().toISOString().slice(0, 10);
    f.item.value = d.item || '';
    f.cost.value = d.cost ?? '';
    f.odometer.value = d.odometer ?? '';
    f.note.value = d.note || '';
  }

  $('eventForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const f = e.target;
    const rec = {
      id: f.id.value || uid('ev'),
      date: f.date.value,
      odometer: Number(f.odometer.value),
      station: f.station.value.trim(),
      fuelSum: Number(f.fuelSum.value) || 0,
      fuelPrice: Number(f.fuelPrice.value) || 0,
      fuelLeftBefore: Number(f.fuelLeftBefore.value) || 0,
      elecSum: Number(f.elecSum.value) || 0,
      elecPrice: Number(f.elecPrice.value) || 0,
      elecLeftBefore: Number(f.elecLeftBefore.value) || 0,
    };
    const i = state.events.findIndex((x) => x.id === rec.id);
    if (i >= 0) state.events[i] = rec; else state.events.push(rec);
    f.classList.add('hidden');
    save('Запись сохранена');
  });
  $('btnCancelEvent').addEventListener('click', () => $('eventForm').classList.add('hidden'));
  $('btnNewEvent').addEventListener('click', () => openEventForm(null));

  $('repairForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const f = e.target;
    const rec = {
      id: f.id.value || uid('rp'),
      date: f.date.value,
      item: f.item.value.trim(),
      cost: Number(f.cost.value) || 0,
      odometer: f.odometer.value ? Number(f.odometer.value) : null,
      note: f.note.value.trim(),
    };
    const i = state.repairs.findIndex((x) => x.id === rec.id);
    if (i >= 0) state.repairs[i] = rec; else state.repairs.push(rec);
    f.classList.add('hidden');
    save('Ремонт сохранён');
  });
  $('btnCancelRepair').addEventListener('click', () => $('repairForm').classList.add('hidden'));
  $('btnNewRepair').addEventListener('click', () => openRepairForm(null));

  $('settingsForm').addEventListener('submit', (e) => {
    e.preventDefault();
    state.settings.fuelPrice = Number(e.target.fuelPrice.value) || 0;
    state.settings.elecPrice = Number(e.target.elecPrice.value) || 0;
    save('Настройки сохранены');
  });

  // Клики по таблицам (редактирование и удаление)
  document.addEventListener('click', (e) => {
    const t = e.target.closest('button');
    if (!t) return;
    if (t.dataset.edit) openEventForm(state.events.find((x) => x.id === t.dataset.edit));
    else if (t.dataset.del) {
      if (confirm('Удалить запись?')) { state.events = state.events.filter((x) => x.id !== t.dataset.del); save('Запись удалена'); }
    } else if (t.dataset.redit) openRepairForm(state.repairs.find((x) => x.id === t.dataset.redit));
    else if (t.dataset.rdel) {
      if (confirm('Удалить ремонт?')) { state.repairs = state.repairs.filter((x) => x.id !== t.dataset.rdel); save('Ремонт удалён'); }
    }
  });

  // Вкладки
  document.querySelectorAll('nav button').forEach((b) => b.addEventListener('click', () => {
    document.querySelectorAll('nav button').forEach((x) => x.classList.toggle('active', x === b));
    document.querySelectorAll('main > section').forEach((s) => s.classList.toggle('hidden', s.id !== 'tab-' + b.dataset.tab));
  }));

  // ---------- Настройки / файлы ----------
  $('settingsForm').fuelPrice.value = state.settings.fuelPrice;
  $('settingsForm').elecPrice.value = state.settings.elecPrice;

  $('btnExport').addEventListener('click', () => {
    const blob = new Blob([JSON.stringify(state, null, 1)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'lynk-journal-' + new Date().toISOString().slice(0, 10) + '.json';
    a.click();
  });

  $('fileImport').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    try {
      const data = JSON.parse(await file.text());
      if (!Array.isArray(data.events)) throw new Error('нет списка events');
      if (!confirm('Заменить текущие данные на содержимое файла?')) return;
      state = data;
      state.repairs = state.repairs || [];
      save('Файл загружен');
    } catch (err) {
      alert('Не удалось прочитать файл: ' + err.message);
    }
    e.target.value = '';
  });

  $('btnLoadSeed').addEventListener('click', async () => {
    if (!confirm('Заменить текущие данные записями из таблицы Excel (95 заправок/зарядок, 7 ремонтов)?')) return;
    try {
      const res = await fetch('lynk-journal-import.json');
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const data = await res.json();
      state = { ...emptyState(), ...data, updatedAt: new Date().toISOString() };
      save('Данные из Excel загружены');
    } catch (err) {
      alert('Не удалось загрузить файл с данными (' + err.message + '). Загрузите свой JSON-файл кнопкой «Загрузить JSON» или подключите OneDrive.');
    }
  });

  $('btnConnect').addEventListener('click', () => S.connect().catch((e) => alert(e.message)));
  $('btnSyncNow').addEventListener('click', syncNow);
  $('btnDisconnect').addEventListener('click', () => { S.disconnect(); renderStorage(); setStatus('OneDrive отключён'); });

  // ---------- Старт ----------
  async function start() {
    render();
    try {
      const info = await S.init();
      renderStorage();
      if (info.connected) await syncNow();
    } catch (e) {
      setStatus('OneDrive недоступен: ' + e.message);
    }
  }
  start();
})();
