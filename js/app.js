(function () {
  'use strict';

  const KEY = 'lynk-journal-v2';
  const OLD_KEY = 'lynk-journal-v1';
  const EPOCH = '1970-01-01T00:00:00.000Z';
  const C = window.FuelCalc;
  const S = window.JournalSync;
  const ENGINES = C.ENGINES;
  const $ = (id) => document.getElementById(id);
  const $$ = (sel) => document.querySelectorAll(sel);

  let state = emptyState();
  let syncTimer = null;
  let passphrase = null;   // пароль шифрования: только в памяти вкладки, никуда не записывается
  let persistChain = Promise.resolve();
  let syncChain = Promise.resolve();
  let unlocking = null;

  // ---------- Модель и миграция ----------
  function emptyState() {
    // Пустое состояние имеет самую раннюю дату: облачная версия всегда важнее пустой локальной.
    return { version: 2, updatedAt: EPOCH, activeCarId: null, cars: [], stations: [], userName: '' };
  }

  /** Приводит данные к версии 2. Версия 1 — одна машина (LynkCo 08, гибрид). */
  /** Список мест заправки: из сохранённого списка и из уже введённых записей. */
  function collectStations(cars, saved) {
    const set = new Set((Array.isArray(saved) ? saved : []).map((x) => String(x).trim()).filter(Boolean));
    (cars || []).forEach((c) => (c.events || []).forEach((e) => { if (e.station) set.add(String(e.station).trim()); }));
    return [...set].sort((a, b) => a.localeCompare(b, 'ru'));
  }

  function migrate(data) {
    if (!data || typeof data !== 'object') return null;
    if (data.version === 2 && Array.isArray(data.cars)) {
      data.stations = collectStations(data.cars, data.stations);
      data.cars.forEach((c) => { c.generation = Brands.generationOf(c.make, c.model, c.year) || c.generation || ''; });
      return data;
    }
    if (Array.isArray(data.events)) {
      const odos = data.events.map((e) => Number(e.odometer)).filter((n) => n > 0);
      const car = {
        id: 'car-1', make: 'Lynk & Co', model: '08', year: null, engine: 'hybrid',
        startOdometer: odos.length ? Math.min(...odos) : 0,
        settings: data.settings || { fuelPrice: 315, elecPrice: 69 },
        events: data.events, repairs: data.repairs || [],
      };
      return { version: 2, updatedAt: data.updatedAt || EPOCH, activeCarId: car.id, cars: [car], stations: collectStations([car], []) };
    }
    return null;
  }

  function readLocalRaw() {
    try {
      const raw = localStorage.getItem(KEY) || localStorage.getItem(OLD_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch (e) { return null; }
  }

  function car() {
    return state.cars.find((c) => c.id === state.activeCarId) || state.cars[0] || null;
  }

  function save(message) {
    state.updatedAt = new Date().toISOString();
    persistLocal();
    render();
    scheduleCloudSave();
    if (message) setStatus(message);
  }

  // Запись в localStorage по очереди: при шифровании это асинхронно
  function persistLocal() {
    const snapshot = JSON.parse(JSON.stringify(state));
    persistChain = persistChain.then(async () => {
      const body = passphrase ? await Vault.encrypt(snapshot, passphrase) : snapshot;
      localStorage.setItem(KEY, JSON.stringify(body));
    }).catch((e) => setStatus('Ошибка сохранения: ' + e.message));
    return persistChain;
  }

  function setStatus(text) { $('status').textContent = text || ''; }

  // ---------- Облако ----------
  function scheduleCloudSave() {
    if (!S.connected) return;
    clearTimeout(syncTimer);
    syncTimer = setTimeout(syncNow, 1200);
  }

  // Синхронизации идут по очереди, чтобы не перемешать версии при шифровании
  function syncNow() {
    syncChain = syncChain.then(doSync, doSync);
    return syncChain;
  }

  // Последняя синхронизация: версия файла в OneDrive и время изменения журнала, которое в облаке
  const SYNC_META_KEY = 'lynk-journal-sync-meta';
  const CLOUD_BACKUP_KEY = 'lynk-journal-cloud-backup';
  const CONFLICT_TEXT = 'Конфликт: журнал менялся и на этом устройстве, и в OneDrive. Ничего не перезаписано. Облачная копия сохранена в браузере (резерв).';
  function readSyncMeta() { try { return JSON.parse(localStorage.getItem(SYNC_META_KEY)) || {}; } catch (e) { return {}; } }
  function writeSyncMeta(m) { localStorage.setItem(SYNC_META_KEY, JSON.stringify(m)); }

  async function doSync() {
    if (!S.connected) { setStatus('OneDrive не подключён'); return false; }
    try {
      setStatus('Синхронизация…');
      const meta = readSyncMeta();
      const got = await S.download();                  // { data, etag }
      const raw = got.data;
      // Облачный файл зашифрован: открываем паролем (если пароля ещё нет — спрашиваем)
      const remote = raw === null ? null : migrate(Vault.isEnvelope(raw)
        ? (passphrase ? await Vault.decrypt(raw, passphrase) : await unlock(raw))
        : raw);
      const remoteChanged = got.etag !== (meta.etag || null);
      let localChanged = state.updatedAt !== meta.updatedAt;

      if (remote && remoteChanged) {
        if (!meta.etag) {
          // Первая синхронизация на этом устройстве: берём облачную версию, если она новее
          if (remote.updatedAt > state.updatedAt) {
            state = remote; await persistLocal(); render(); localChanged = false;
          }
        } else if (localChanged) {
          // Менялись оба журнала: ничего не затираем, сохраняем облачную копию как резерв
          localStorage.setItem(CLOUD_BACKUP_KEY, JSON.stringify({ savedAt: new Date().toISOString(), data: raw }));
          setStatus(CONFLICT_TEXT);
          return false;
        } else {
          // На этом устройстве изменений не было: берём облачную версию целиком
          state = remote; await persistLocal(); render(); localChanged = false;
        }
      }

      if (localChanged || !remote) {
        // Снимок состояния: правки, сделанные во время шифрования, уйдут в следующую синхронизацию
        const snapshot = JSON.parse(JSON.stringify(state));
        const payload = passphrase ? await Vault.encrypt(snapshot, passphrase) : snapshot;
        // If-Match: запись пройдёт, только если файл в облаке не менялся с момента чтения
        const etag = await S.upload(payload, got.etag || undefined);
        writeSyncMeta({ etag, updatedAt: snapshot.updatedAt });
      } else {
        writeSyncMeta({ etag: got.etag, updatedAt: state.updatedAt });
      }
      setStatus('OneDrive: сохранено ' + new Date().toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' }));
      return true;
    } catch (e) {
      if (e.code === 'conflict') {
        setStatus('Файл в OneDrive изменён другим устройством во время синхронизации. Нажмите «Синхронизировать» ещё раз.');
      } else {
        setStatus('Ошибка OneDrive: ' + e.message);
      }
      return false;
    }
  }

  // ---------- Формат ----------
  const fmt = (n, d = 0) => (n === null || n === undefined || !Number.isFinite(n))
    ? '—' : n.toLocaleString('ru-RU', { minimumFractionDigits: d, maximumFractionDigits: d });
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmtDate = (iso) => iso ? iso.split('-').reverse().join('.') : '—';
  const fmtDateShort = (iso) => iso ? iso.split('-').reverse().map((x, i) => (i === 2 ? x.slice(2) : x)).join('.') : '—';
  const uid = (p) => p + '-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const ymd = (d) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  const carName = (c) => [c.make, c.model, c.year].filter(Boolean).join(' ');

  // ---------- Журнал ----------
  // Цвет марки топлива: фиксированный для АИ-92/95/98/100, для своих марок — по названию
  const GRADE_COLORS = { 'АИ-92': '#f59e0b', 'АИ-95': '#8b5cf6', 'АИ-98': '#ec4899', 'АИ-100': '#06b6d4' };
  const EXTRA_GRADE_COLORS = ['#f97316', '#84cc16', '#14b8a6', '#eab308', '#64748b', '#a855f7'];
  function gradeStyle(name) {
    let col = GRADE_COLORS[name];
    if (!col) {
      let h = 0;
      for (const ch of String(name)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
      col = EXTRA_GRADE_COLORS[h % EXTRA_GRADE_COLORS.length];
    }
    return `background:${col}40;`;
  }

  // Средний расход тг/км за календарный месяц, взвешенный по пробегу (месяц — по дате конца отрезка)
  function monthlyAvgTenge(segs) {
    const agg = {};
    segs.forEach((s) => {
      if (!s.valid || !(s.tengePerKm > 0) || !(s.km > 0)) return;
      const k = String(s.toDate || '').slice(0, 7);
      const a = agg[k] || (agg[k] = { cost: 0, km: 0 });
      a.cost += s.tengePerKm * s.km;
      a.km += s.km;
    });
    const out = {};
    Object.keys(agg).forEach((k) => { out[k] = agg[k].cost / agg[k].km; });
    return out;
  }
  // Выше среднего месяца больше чем на 5% — красный; ниже больше чем на 5% — синий; иначе — зелёный
  function tengeClass(s, avgByMonth) {
    if (!s.valid || !(s.tengePerKm > 0)) return '';
    const avg = avgByMonth[String(s.toDate || '').slice(0, 7)];
    if (!avg) return '';
    const r = s.tengePerKm / avg;
    if (r > 1.05) return 'kpk-hi';
    if (r < 0.95) return 'kpk-lo';
    return 'kpk-ok';
  }

  // Поиск в журнале: дата с–по, месяц, место, марка топлива
  function journalFilter() {
    return {
      from: $('fDateFrom').value,
      to: $('fDateTo').value,
      month: $('fMonth').value,
      station: $('fStation').value.trim().toLowerCase(),
      grade: $('fGrade').value
    };
  }
  function matchJournal(e, f) {
    const d = String(e.date || '').slice(0, 10);
    if (f.from && d < f.from) return false;
    if (f.to && d > f.to) return false;
    if (f.month && d.slice(0, 7) !== f.month) return false;
    if (f.station && !String(e.station || '').toLowerCase().includes(f.station)) return false;
    if (f.grade && e.fuelGrade !== f.grade) return false;
    return true;
  }
  ['fDateFrom', 'fDateTo', 'fMonth', 'fStation', 'fGrade'].forEach((id) => {
    $(id).addEventListener('input', () => render());
    $(id).addEventListener('change', () => render());
  });
  $('fReset').addEventListener('click', () => {
    ['fDateFrom', 'fDateTo', 'fMonth', 'fStation', 'fGrade'].forEach((id) => { $(id).value = ''; });
    render();
  });

  let lastPeriods = [];   // периоды последнего отрисованного журнала: для связанных строк
  function renderJournal() {
    const c = car();
    const empty = !c;
    $('noCar').classList.toggle('hidden', !empty);
    $('journalBody').classList.toggle('hidden', empty);
    if (empty) { $('eventsTable').innerHTML = ''; $('segmentsTable').innerHTML = ''; return; }
    const all = C.sortEvents(c.events).slice().reverse();
    // Марки в списке — те, что есть в записях этой машины
    const sel = $('fGrade');
    const gradesNow = [...new Set(all.map((e) => e.fuelGrade).filter(Boolean))].sort();
    if (sel && sel.dataset.list !== gradesNow.join('|')) {
      const cur = sel.value;
      sel.dataset.list = gradesNow.join('|');
      sel.innerHTML = '<option value="">Все марки</option>' + gradesNow.map((g) => `<option value="${esc(g)}">${esc(g)}</option>`).join('');
      sel.value = gradesNow.includes(cur) ? cur : '';
    }
    const f = journalFilter();
    const list = all.filter((e) => matchJournal(e, f));
    const active = Object.values(f).some(Boolean);
    $('fCount').textContent = active ? `Найдено: ${list.length} из ${all.length}` : '';
    $('eventsTable').innerHTML = `<tr>
      <th class="l">Дата</th><th>Пробег, км</th><th class="l">Место</th><th class="l grade">Марка бензина</th>
      <th class="fuel">Топливо, тг</th><th class="fuel">Цена, тг/л</th><th class="fuel">Остаток топлива до, л</th>
      <th class="elec">Заряд, тг</th><th class="elec">Цена, тг/кВт·ч</th><th class="elec">Остаток заряда до, кВт·ч</th><th></th></tr>` +
      list.map((e) => `<tr data-key="${esc(e.id)}">
        <td class="l">${fmtDate(e.date)}</td>
        <td>${fmt(+e.odometer)}</td>
        <td class="l">${esc(e.station)}${e.multiRefuel ? ' <span class="pill">несколько заправок</span>' : ''}</td>
        <td class="l grade">${e.fuelGrade ? `<span class="gtag" style="${gradeStyle(e.fuelGrade)}">${esc(e.fuelGrade)}</span>` : '—'}</td>
        <td class="fuel">${e.fuelSum ? fmt(+e.fuelSum, 2) : '—'}</td>
        <td class="fuel">${e.fuelPrice ? fmt(+e.fuelPrice, 2) : '—'}</td>
        <td class="fuel">${fmt(+e.fuelLeftBefore, 3)}</td>
        <td class="elec">${e.elecSum ? fmt(+e.elecSum, 2) : '—'}</td>
        <td class="elec">${e.elecPrice ? fmt(+e.elecPrice, 2) : '—'}</td>
        <td class="elec">${fmt(+e.elecLeftBefore, 3)}</td>
        <td class="act"><button class="btn small ghost" data-edit="${esc(e.id)}">Изм.</button>
            <button class="btn small danger" data-del="${esc(e.id)}">×</button></td></tr>`).join('');
    stationListFor('');

    const periods = C.computePeriods(c.events, c.engine, c.tankVolume, c.batteryKwh).slice().reverse();
    lastPeriods = periods;
    const avgByMonth = monthlyAvgTenge(periods);
    $('segmentsTable').innerHTML = `<tr>
      <th class="l per">Период (заправка/зарядка → следующая)</th><th class="l">Место</th><th class="odo">Пробег, км (от → до)</th>
      <th class="fuel">Топливо, л</th><th class="elec">Заряд, кВт·ч</th><th class="hyb">Заряд, л (эквив.)</th>
      <th class="fuel">Расход, л/100 км</th><th class="hyb">Топливо, л/100 км</th><th class="elec">Заряд, кВт·ч/100 км</th>
      <th>Расход, тг/км</th><th class="l">Статус</th><th></th></tr>` +
      periods.map((p) => {
        const status = !p.valid
          ? `<span class="pill bad">${esc(p.problems.join(', '))}</span>`
          : (p.closed ? '<span class="pill">учтён</span>' : '<span class="pill">в пути</span>');
        return `<tr data-key="${esc(p.from)}" class="${p.valid ? '' : 'bad'}">
        <td class="l per">${fmtDateShort(p.fromDate)} → ${p.closed ? fmtDateShort(p.toDate) : 'сейчас'}</td>
        <td class="l">${esc(p.station)}</td>
        <td class="odo">${fmt(p.fromOdo)} → ${fmt(p.toOdo)} <span class="muted">(${fmt(p.km)} км)</span></td>
        <td class="fuel">${fmt(p.fuelL, 2)}</td>
        <td class="elec">${fmt(p.elecKwh, 2)}</td>
        <td class="hyb">${fmt(p.elecLiters, 2)}</td>
        <td class="fuel">${fmt(p.litersPer100, 2)}</td>
        <td class="hyb">${fmt(p.fuelPer100, 2)}</td>
        <td class="elec">${fmt(p.kwhPer100, 2)}</td>
        <td class="${tengeClass(p, avgByMonth)}">${fmt(p.tengePerKm, 2)}</td>
        <td class="l">${status}</td><td class="act"><button class="btn small ghost" data-edit="${esc(p.from)}">Изменить</button></td></tr>`;
      }).join('');
  }

  // ---------- Ремонты ----------
  function renderRepairs() {
    const c = car();
    if (!c) { $('repairsTable').innerHTML = ''; return; }
    const list = c.repairs.slice().sort((a, b) => String(b.date).localeCompare(String(a.date)));
    const total = list.reduce((s, r) => s + (+r.cost || 0), 0);
    $('repairsTable').innerHTML = `<tr>
      <th class="l">Дата</th><th class="l">Работа / запчасть</th><th>Стоимость, тг</th>
      <th>Пробег, км</th><th class="l">Примечание</th><th></th></tr>` +
      list.map((r) => `<tr data-key="${esc(r.id)}">
        <td class="l">${fmtDate(r.date)}</td>
        <td class="l">${esc(r.item)}</td>
        <td>${fmt(+r.cost)}</td>
        <td>${r.odometer ? fmt(+r.odometer) : '—'}</td>
        <td class="l">${esc(r.note)}</td>
        <td class="act"><button class="btn small ghost" data-redit="${esc(r.id)}">Изм.</button>
            <button class="btn small danger" data-rdel="${esc(r.id)}">×</button></td></tr>`).join('') +
      `<tr><th class="l">Итого</th><th></th><th>${fmt(total)}</th><th></th><th></th><th></th></tr>`;
  }

  // ---------- Итоги (за всё время или за период) ----------
  function renderTotals() {
    const c = car();
    if (!c) { $('cards').innerHTML = ''; $('totalsNote').textContent = ''; $('totalsTable').innerHTML = ''; return; }
    const from = $('totFrom').value || null;
    const to = $('totTo').value || null;
    const events = C.inPeriod(c.events, from, to);
    const repairs = c.repairs.filter((r) => (!from || r.date >= from) && (!to || r.date <= to));
    const t = C.totals(events, repairs, c.engine, c.startOdometer, c.tankVolume, c.batteryKwh);
    const eng = c.engine;
    const card = (label, value, unit, hero) => `<div class="card ${hero ? 'hero' : ''}">
      <div class="label">${label}</div><div class="value">${value}</div><div class="unit">${unit}</div></div>`;

    let consumption;
    if (eng === 'electric') consumption = card('Расход электро', fmt(t.kwhPer100, 2), 'кВт·ч/100 км', true);
    else if (eng === 'hybrid') consumption = card('Расход с учётом электро', fmt(t.litersPer100, 2), 'л/100 км (заряд переведён в литры)', true);
    else consumption = card('Расход топлива', fmt(t.litersPer100, 2), 'л/100 км', true);

    const cards = [
      card('Фактические затраты на км', fmt(t.costPerKm, 2), 'тг/км: оплаты + ремонты', true),
      card('Фактический расход на км', fmt(t.consumedPerKm, 2), 'тг/км: израсходованные топливо + электро, без ремонтов', true),
      consumption,
      card('Пробег за период', fmt(t.odoSpan), 'км по одометру'),
    ];
    if (t.sinceStart !== null && !from && !to) cards.push(card('Пробег с начала учёта', fmt(t.sinceStart), 'км от стартового пробега ' + fmt(c.startOdometer)));
    if (eng !== 'electric') cards.push(card('Топливо оплачено', fmt(t.paidFuel), 'тг'));
    if (eng !== 'petrol' && eng !== 'diesel') cards.push(card('Электро оплачено', fmt(t.paidElec), 'тг'));
    cards.push(card('Ремонты и запчасти', fmt(t.paidRepairs), 'тг'));
    if (eng === 'hybrid') cards.push(card('Расход только топливо', fmt(t.fuelPer100, 2), 'л/100 км'));
    if (eng === 'hybrid') cards.push(card('Расход только электро', fmt(t.kwhPer100, 2), 'кВт·ч/100 км'));
    $('cards').innerHTML = cards.join('');

    const periodNote = from || to
      ? `Период: ${from ? fmtDate(from) : 'с начала'} — ${to ? fmtDate(to) : 'сегодня'}. Средний расход считается по отрезкам между записями внутри периода.`
      : 'Итоги за всё время. Задайте даты, чтобы посчитать средний расход за период.';
    const errNote = t.invalidSegments
      ? ` Учтено отрезков: ${t.segmentCount - t.invalidSegments} из ${t.segmentCount}; ${t.invalidSegments} с ошибкой ввода исключены.`
      : '';
    $('totalsNote').textContent = periodNote + errNote;

    const rows = [
      ['Фактические затраты, тг/км', '(оплаченные топливо + электро + ремонты) / пробег по одометру', fmt(t.costPerKm, 2)],
      ['Фактический расход на км, тг/км', 'израсходованные топливо и заряд × цены за отрезки (без ремонтов)', fmt(t.consumedPerKm, 2)],
    ];
    if (eng !== 'electric') rows.push(['Израсходовано топлива, л', 'сумма отрезков без ошибок', fmt(t.fuelL, 2)]);
    if (eng !== 'petrol' && eng !== 'diesel') rows.push(['Израсходовано заряда, кВт·ч', 'сумма отрезков без ошибок', fmt(t.elecKwh, 2)]);
    if (eng === 'hybrid') rows.unshift(['Расход, л/100 км с электро', 'литры + заряд (кВт·ч × цена кВт·ч / цена топлива), на пробег отрезков', fmt(t.litersPer100, 2)]);
    $('totalsTable').innerHTML = `<tr><th class="l">Показатель</th><th class="l">Как считается</th><th>Значение</th></tr>` +
      rows.map((r) => `<tr><td class="l">${r[0]}</td><td class="l">${r[1]}</td><td>${r[2]}</td></tr>`).join('');
  }

  // ---------- График ----------
  const METRICS = {
    litersPer100: { label: 'л/100 км', engines: ['petrol', 'diesel', 'hybrid'] },
    kwhPer100: { label: 'кВт·ч/100 км', engines: ['electric', 'hybrid'] },
    tengePerKm: { label: 'тг/км', engines: ['petrol', 'diesel', 'electric', 'hybrid'] },
  };

  function renderChartControls() {
    const c = car();
    const sel = $('chartMetric');
    const current = sel.value;
    const options = c ? Object.keys(METRICS).filter((k) => METRICS[k].engines.includes(c.engine)) : [];
    sel.innerHTML = options.map((k) => `<option value="${k}">${METRICS[k].label}</option>`).join('');
    if (options.includes(current)) sel.value = current;
  }

  function renderChart() {
    renderChartControls();
    const c = car();
    const svg = $('chartSvg');
    if (!c || !$('chartMetric').value) { svg.innerHTML = ''; $('chartInfo').textContent = 'Добавьте машину, чтобы видеть график.'; return; }
    const metric = $('chartMetric').value;
    const from = $('chartFrom').value || null;
    const to = $('chartTo').value || null;
    const events = C.inPeriod(c.events, from, to);
    const periods = C.computePeriods(events, c.engine, c.tankVolume, c.batteryKwh);
    const pts = C.series(periods, metric);
    const label = METRICS[metric].label;

    if (!pts.length) {
      svg.innerHTML = '';
      $('chartInfo').textContent = 'За выбранный период нет отрезков для графика: нужно минимум две записи.';
      return;
    }
    const avg = pts.reduce((s, p) => s + p.value, 0) / pts.length;
    const kmSum = pts.reduce((s, p) => s + p.km, 0);
    const best = Math.min(...pts.map((p) => p.value));
    const worst = Math.max(...pts.map((p) => p.value));
    $('chartInfo').textContent = `Отрезков: ${pts.length} (${fmt(kmSum)} км). Среднее: ${fmt(avg, 2)} ${label}. Лучший: ${fmt(best, 2)}, худший: ${fmt(worst, 2)}.`;

    // Столбцы: один столбец на отрезок, по порядку времени. Ось Y начинается с нуля.
    const W = 900, H = 360, PL = 56, PR = 20, PT = 20, PB = 48;
    const n = pts.length;
    const vMax = Math.max(...pts.map((p) => p.value)) * 1.1 || 1;
    const slot = (W - PL - PR) / n;
    const barW = Math.max(3, Math.min(48, slot * 0.7));
    const y = (v) => H - PB - (v / vMax) * (H - PT - PB);

    let g = '';
    for (let i = 0; i <= 4; i++) {
      const v = (vMax * i) / 4;
      g += `<line x1="${PL}" x2="${W - PR}" y1="${y(v)}" y2="${y(v)}" class="grid"/>`;
      g += `<text x="${PL - 8}" y="${y(v) + 4}" text-anchor="end" class="axis">${fmt(v, 1)}</text>`;
    }
    const labelEvery = Math.max(1, Math.ceil(n / 12));
    pts.forEach((p, i) => {
      const cx = PL + slot * i + slot / 2;
      const top = y(p.value);
      g += `<rect x="${cx - barW / 2}" y="${top}" width="${barW}" height="${H - PB - top}" class="bar"><title>${fmtDate(p.date)}: ${fmt(p.value, 2)} ${label} (${fmt(p.km)} км)</title></rect>`;
      if (i % labelEvery === 0) {
        g += `<text x="${cx}" y="${H - PB + 18}" text-anchor="middle" class="axis">${fmtDate(p.date).slice(0, 5)}</text>`;
      }
    });
    g += `<line x1="${PL}" x2="${W - PR}" y1="${y(avg)}" y2="${y(avg)}" class="avg"/>`;
    g += `<text x="${PL + 6}" y="${y(avg) - 6}" text-anchor="start" class="axis">среднее ${fmt(avg, 2)}</text>`;
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    svg.innerHTML = g;
  }

  // ---------- Машины ----------
  // Логотип: ссылка пользователя, либо из каталога по марке, либо буква марки
  function logoHtml(make, customUrl) {
    // Свой логотип принимаем только по https; иначе берём из каталога
    const custom = /^https:\/\//i.test(String(customUrl || '')) ? customUrl : '';
    const src = custom || (window.Brands && Brands.logoUrl(make));
    const letter = esc(String(make || '?').trim().charAt(0).toUpperCase());
    if (!src) return `<span class="logo nologo" data-l="${letter}"></span>`;
    return `<span class="logo" data-l="${letter}"><img src="${esc(src)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.parentNode.classList.add('nologo')"></span>`;
  }

  // Логотип активной машины в шапке (видно на всех вкладках)
  function renderHeaderLogo() {
    const old = $('headLogo');
    const c = state.cars.find((x) => x.id === state.activeCarId);
    if (!c) { old.classList.add('hidden'); return; }
    const holder = document.createElement('span');
    holder.innerHTML = logoHtml(c.make, c.logo);
    const el = holder.firstChild;
    el.id = 'headLogo';
    el.classList.add('head-logo');
    old.replaceWith(el);
  }

  // Логотипы для машин без ссылки: ищем в интернете (один раз на марку)
  const pendingLogo = new Set();
  function ensureCarLogos() {
    if (!window.Brands) return;
    state.cars.forEach((c) => {
      const make = (c.make || '').trim();
      if (!make || c.logo || Brands.logoUrl(make)) return;
      const key = make.toLowerCase();
      if (pendingLogo.has(key)) return;
      pendingLogo.add(key);
      Brands.lookupLogo(make).then((url) => {
        pendingLogo.delete(key);
        if (url) render();
      });
    });
  }

  // Поиск логотипа по введённой марке: сам подставляет ссылку, если поле пустое или подставлено прежде
  let logoTimer = null;
  function scheduleLogoLookup(immediate) {
    clearTimeout(logoTimer);
    logoTimer = setTimeout(async () => {
      const f = $('carForm');
      const make = f.make.value.trim();
      if (!make || !window.Brands) { updateBrandPreview(); return; }
      const url = await Brands.lookupLogo(make);
      if (make !== f.make.value.trim()) return;
      const current = f.logoUrl.value.trim();
      if (current === '' || current === f.dataset.autoLogo) {
        f.logoUrl.value = url || '';
        f.dataset.autoLogo = url || '';
      }
      updateBrandPreview();
    }, immediate ? 0 : 600);
  }

  function fillBrandList() {
    if (!window.Brands) return;
    $('brandList').innerHTML = Brands.list.map((n) => `<option value="${esc(n)}"></option>`).join('');
  }

  function fillModelList(make) {
    $('modelList').innerHTML = (window.Brands ? Brands.modelsOf(make) : []).map((n) => `<option value="${esc(n)}"></option>`).join('');
  }

  function updateCarGeneration() {
    const f = $('carForm');
    if (!f || !window.Brands) return;
    f.generation.value = Brands.generationOf(f.make.value, f.model.value, f.year.value) || '';
  }

  function updateBrandPreview() {
    const f = $('carForm');
    const holder = document.createElement('span');
    holder.innerHTML = logoHtml(f.make.value.trim() || '?', f.logoUrl.value.trim());
    const el = holder.firstChild;
    el.id = 'brandPreview';
    $('brandPreview').replaceWith(el);
  }

  function renderCars() {
    $('carsTable').innerHTML = `<tr><th class="l">Машина</th><th class="l">Двигатель</th><th>Год</th><th>Стартовый пробег, км</th><th>Записей</th><th></th></tr>` +
      state.cars.map((c) => `<tr>
        <td class="l"><span class="carCell">${logoHtml(c.make, c.logo)}<span>${esc(carName(c))}${c.generation ? ' · ' + esc(c.generation) : ''}${c.id === state.activeCarId ? ' <span class="pill">активна</span>' : ''}</span></span></td>
        <td class="l">${esc(ENGINES[c.engine] || c.engine)}</td>
        <td>${esc(c.year || '—')}</td>
        <td>${fmt(+c.startOdometer)}</td>
        <td>${c.events.length}</td>
        <td><button class="btn small ghost" data-cactive="${esc(c.id)}">Выбрать</button>
            <button class="btn small ghost" data-cedit="${esc(c.id)}">Изм.</button>
            <button class="btn small danger" data-cdel="${esc(c.id)}">×</button></td></tr>`).join('');
    const sel = $('carSelect');
    sel.innerHTML = state.cars.map((c) => `<option value="${c.id}">${esc(carName(c))}</option>`).join('');
    if (state.activeCarId) sel.value = state.activeCarId;
    sel.classList.toggle('hidden', !state.cars.length);
  }

  function engineFieldsVisibility(engine, form) {
    form.querySelectorAll('[data-engine-field]').forEach((el) => {
      const kinds = el.dataset.engineField.split(' ');
      const show = kinds.includes(engine === 'hybrid' ? 'hybrid' : engine === 'electric' ? 'electric' : 'fuel');
      el.classList.toggle('hidden', !show);
    });
  }

  function openCarForm(c) {
    const f = $('carForm');
    f.reset();
    f.classList.remove('hidden');
    const d = c || { engine: 'hybrid', settings: {} };
    f.id.value = c ? c.id : '';
    f.make.value = d.make || '';
    f.model.value = d.model || '';
    f.year.value = d.year || '';
    f.generation.value = Brands.generationOf(d.make, d.model, d.year) || d.generation || '';
    f.engine.value = d.engine || 'hybrid';
    f.logoUrl.value = (c && c.logo) || '';
    f.dataset.autoLogo = '';
    fillModelList(d.make || '');
    updateBrandPreview();
    f.startOdometer.value = c ? c.startOdometer : '';
    f.tankVolume.value = (c && c.tankVolume) || '';
    f.engineVolume.value = (c && c.engineVolume) || '';
    f.defaultFuelUnit.value = (c && c.defaultFuelUnit) || 'l';
    fillCarGradeSelect((c && c.defaultFuelGrade) || '');
    f.defaultElecUnit.value = (c && c.defaultElecUnit) || 'l';
    f.batteryKwh.value = (c && c.batteryKwh) || '';
    f.fuelPrice.value = (d.settings && d.settings.fuelPrice) || '';
    f.elecPrice.value = (d.settings && d.settings.elecPrice) || '';
    engineFieldsVisibility(f.engine.value, f);
    scrollToForm(f);
  }

  // ---------- Формы записей ----------
  function openEventForm(ev) {
    const c = car();
    if (!c) return;
    const f = $('eventForm');
    f.reset();
    f.classList.remove('hidden');
    engineFieldsVisibility(c.engine, f);
    const last = C.sortEvents(c.events).slice(-1)[0];
    const d = ev || {};
    f.id.value = d.id || '';
    f.date.value = d.date || ymd(new Date());
    f.odometer.value = d.odometer ?? (last ? last.odometer : '');
    f.station.value = d.station || '';
    f.multiRefuel.checked = !!d.multiRefuel;
    f.fuelSum.value = d.fuelSum ?? 0;
    f.fuelPrice.value = d.fuelPrice ?? c.settings.fuelPrice ?? '';
    $('gradeField').classList.toggle('hidden', !takesGrade(c.engine));
    fillGradeSelect(ev ? (d.fuelGrade || '') : (c.defaultFuelGrade || ''));
    // Редактирование: значения хранятся в литрах/кВт·ч. Новая запись: единица по умолчанию из машины.
    f.fuelAmtUnit.value = 'sum';
    f.elecAmtUnit.value = 'sum';
    f.fuelUnit.value = ev ? 'l' : (c.defaultFuelUnit || 'l');
    f.elecUnit.value = ev ? 'l' : (c.defaultElecUnit || 'l');
    f.fuelLeftBefore.value = d.fuelLeftBefore ?? '';
    if (d.fuelFull) { f.fuelUnit.value = 'pct'; f.fuelLeftBefore.value = 100; }
    f.elecSum.value = d.elecSum ?? 0;
    f.elecPrice.value = d.elecPrice ?? c.settings.elecPrice ?? '';
    f.elecLeftBefore.value = d.elecLeftBefore ?? '';
    if (d.elecFull) { f.elecUnit.value = 'pct'; f.elecLeftBefore.value = 100; }
    $('btnDeleteEvent').classList.toggle('hidden', !ev);
  }

  // Прокрутка к форме без «прыжка»: если форма уже видна — ничего не делаем,
  // иначе сдвигаем так, чтобы она была под закреплённой шапкой.
  function scrollToForm(el) {
    const header = document.querySelector('header');
    const top = header ? header.getBoundingClientRect().bottom : 0;
    const r = el.getBoundingClientRect();
    if (r.top >= top + 8 && r.bottom <= window.innerHeight) return;
    window.scrollTo({ top: window.scrollY + r.top - top - 12, behavior: 'smooth' });
  }

  function openRepairForm(r) {
    const f = $('repairForm');
    f.reset();
    f.classList.remove('hidden');
    const d = r || {};
    f.id.value = d.id || '';
    f.date.value = d.date || ymd(new Date());
    f.item.value = d.item || '';
    f.cost.value = d.cost ?? '';
    f.odometer.value = d.odometer ?? '';
    f.note.value = d.note || '';
  }

  // ---------- Обработчики форм ----------
  $('eventForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const c = car();
    if (!c) return;
    const f = e.target;
    const odo = Number(f.odometer.value);
    if (c.startOdometer && odo < Number(c.startOdometer)) {
      alert('Пробег не может быть меньше стартового (' + c.startOdometer + ' км).');
      return;
    }
    let fuelLeft, elecLeft, fuelSum, elecSum;
    try {
      fuelLeft = remainToStored(f.fuelLeftBefore.value, f.fuelUnit.value, c.tankVolume, 'бака');
      elecLeft = remainToStored(f.elecLeftBefore.value, f.elecUnit.value, c.batteryKwh, 'батареи');
      fuelSum = amountToSum(f.fuelSum.value, f.fuelAmtUnit.value, Number(f.fuelPrice.value), 'топлива');
      elecSum = amountToSum(f.elecSum.value, f.elecAmtUnit.value, Number(f.elecPrice.value), 'электричества');
    } catch (err) {
      alert(err.message);
      return;
    }
    // 100% по щитку = бак полный: точный остаток неизвестен, расчёт возьмёт его из предыдущей записи
    const pctFull = (unitField, input) => f[unitField].value === 'pct' && Number(String(input.value).replace(',', '.')) === 100;
    const rec = {
      id: f.id.value || uid('ev'),
      date: f.date.value,
      odometer: odo,
      station: f.station.value.trim(),
      fuelSum,
      fuelPrice: Number(f.fuelPrice.value) || 0,
      fuelLeftBefore: fuelLeft,
      elecSum,
      elecPrice: Number(f.elecPrice.value) || 0,
      elecLeftBefore: elecLeft,
      fuelFull: pctFull('fuelUnit', f.fuelLeftBefore),
      elecFull: pctFull('elecUnit', f.elecLeftBefore),
      fuelGrade: takesGrade(c.engine) && f.fuelGrade.value ? f.fuelGrade.value : null,
      multiRefuel: !!f.multiRefuel.checked,
    };
    const i = c.events.findIndex((x) => x.id === rec.id);
    if (i >= 0) c.events[i] = rec; else c.events.push(rec);
    if (rec.station && !state.stations.some((x) => x.toLowerCase() === rec.station.toLowerCase())) {
      state.stations = [...state.stations, rec.station].sort((a, b) => a.localeCompare(b, 'ru'));
    }
    f.classList.add('hidden');
    // Не прыгаем по странице: остаёмся на том же месте, где были
    const y = window.scrollY;
    save('Запись сохранена');
    requestAnimationFrame(() => window.scrollTo(0, y));
  });
  $('btnCancelEvent').addEventListener('click', () => $('eventForm').classList.add('hidden'));

  // Удаление открытой записи (кнопка видна только при редактировании существующей записи)
  $('btnDeleteEvent').addEventListener('click', () => {
    const c = car();
    const id = $('eventForm').id.value;
    if (!c || !id) return;
    if (!confirm('Удалить эту запись? Это нельзя отменить.')) return;
    c.events = c.events.filter((x) => x.id !== id);
    $('eventForm').classList.add('hidden');
    save('Запись удалена');
  });
  $('btnNewEvent').addEventListener('click', () => {
    openEventForm(null);
    // Прокручиваем к открывшейся форме, с учётом закреплённой шапки
    const f = $('eventForm');
    if (!f || f.classList.contains('hidden') || f.offsetParent === null) return;
    const hdr = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--hdr')) || 0;
    const top = f.getBoundingClientRect().top + window.scrollY - hdr - 8;
    window.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
  });

  // Закреплённая форма: высота шапки для отступа сверху; класс на body — чтобы таблица не пряталась под панелью
  function setHeaderVar() {
    const h = document.querySelector('header');
    // Боковое меню на компьютере — не «шапка»: закреплять под ней нечего
    if (h) document.documentElement.style.setProperty('--hdr', (getComputedStyle(h).position === 'fixed' ? 0 : h.offsetHeight) + 'px');
  }
  window.addEventListener('resize', setHeaderVar);
  setHeaderVar();
  // Панель может менять высоту (кнопки переносятся на вторую строку, меняется заголовок), поэтому следим за ней
  if (window.ResizeObserver && document.querySelector('header')) new ResizeObserver(setHeaderVar).observe(document.querySelector('header'));
  // Высота открытой формы на компьютере: шапка таблицы закрепляется под ней
  const evForm = $('eventForm');
  const setFormVar = () => {
    // Учитываем форму только если она реально видна (на другой вкладке её высота 0)
    const h = evForm ? evForm.offsetHeight : 0;
    const open = h > 0 && window.innerWidth > 640;
    document.documentElement.style.setProperty('--formH', open ? (h + 8) + 'px' : '0px');
  };
  if (evForm && window.ResizeObserver) new ResizeObserver(setFormVar).observe(evForm);
  window.addEventListener('resize', setFormVar);
  setFormVar();
  new MutationObserver(() => document.body.classList.toggle('evform-open', !$('eventForm').classList.contains('hidden')))
    .observe($('eventForm'), { attributes: true, attributeFilter: ['class'] });

  // Запоминаем положение прокрутки в этой вкладке: после обновления страницы возвращаемся туда же
  let scrollTimer = null;
  window.addEventListener('scroll', () => {
    clearTimeout(scrollTimer);
    scrollTimer = setTimeout(() => sessionStorage.setItem('lynk-scroll', String(window.scrollY)), 150);
  }, { passive: true });

  // ---------- Остатки: литры/кВт·ч или проценты ----------
  // Остаток всегда хранится в литрах или кВт·ч. Проценты переводятся по объёму бака или батареи.
  // Ошибка → исключение, сохранение останавливается.
  function remainToStored(text, unit, capacity, what) {
    const raw = String(text == null ? '' : text).trim().replace(',', '.');
    if (raw === '') return 0;
    const v = Number(raw);
    if (!Number.isFinite(v) || v < 0) throw new Error('Остаток должен быть неотрицательным числом');
    if (unit !== 'pct') return Math.round(v * 1000) / 1000;
    if (v > 100) throw new Error('Процент не может быть больше 100');
    if (!capacity) throw new Error('Укажите объём ' + what + ' в параметрах машины (вкладка «Машины» → «Изм.»)');
    return Math.round((v / 100) * capacity * 1000) / 1000;
  }

  // Подсказка «= X л» рядом с полем, когда выбраны проценты
  function updateUnitHints() {
    const f = $('eventForm');
    const c = car();
    [['fuelLeftBefore', 'fuelUnit', c && c.tankVolume, 'л'], ['elecLeftBefore', 'elecUnit', c && c.batteryKwh, 'кВт·ч']]
      .forEach(([field, unitField, cap, unitName]) => {
        const hint = document.querySelector(`[data-hint="${field}"]`);
        if (!hint) return;
        if (f[unitField].value !== 'pct' || !f[field].value) { hint.textContent = ''; return; }
        try {
          const val = remainToStored(f[field].value, 'pct', cap, field === 'fuelLeftBefore' ? 'бака' : 'батареи');
          hint.textContent = '= ' + fmt(val, 3) + ' ' + unitName;
        } catch (e) { hint.textContent = e.message; }
      });
  }
  ['fuelLeftBefore', 'elecLeftBefore', 'fuelUnit', 'elecUnit'].forEach((name) => {
    $('eventForm')[name].addEventListener('input', updateUnitHints);
    $('eventForm')[name].addEventListener('change', updateUnitHints);
  });

  // ---------- Заправка: тенге или литры/кВт·ч ----------
  // В тенге — как было. В литрах/кВт·ч — сумма = количество × цена из этой же записи.
  function amountToSum(text, unit, price, what) {
    const raw = String(text == null ? '' : text).trim().replace(',', '.');
    if (raw === '') return 0;
    const v = Number(raw);
    if (!Number.isFinite(v) || v < 0) throw new Error('Сумма или объём должны быть неотрицательными числами');
    if (unit !== 'l') return Math.round(v * 100) / 100;
    if (!(price > 0)) throw new Error('Укажите цену ' + what + ', чтобы пересчитать литры в сумму');
    return Math.round(v * price * 100) / 100;
  }

  function updateAmountHints() {
    const f = $('eventForm');
    [['fuelSum', 'fuelAmtUnit', 'fuelPrice', 'топлива', 'тг', 'л'], ['elecSum', 'elecAmtUnit', 'elecPrice', 'электричества', 'тг', 'кВт·ч']]
      .forEach(([field, unitField, priceField, what]) => {
        const hint = document.querySelector(`[data-hint="${field}"]`);
        if (!hint) return;
        if (f[unitField].value !== 'l' || !f[field].value) { hint.textContent = ''; return; }
        try {
          hint.textContent = '= ' + fmt(amountToSum(f[field].value, 'l', Number(f[priceField].value), what), 2) + ' тг';
        } catch (e) { hint.textContent = e.message; }
      });
  }
  ['fuelSum', 'elecSum', 'fuelAmtUnit', 'elecAmtUnit', 'fuelPrice', 'elecPrice'].forEach((name) => {
    $('eventForm')[name].addEventListener('input', updateAmountHints);
    $('eventForm')[name].addEventListener('change', updateAmountHints);
  });

  // ---------- Подвкладки журнала ----------
  $$('.subtabs [data-sub]').forEach((b) => b.addEventListener('click', () => {
    $$('.subtabs [data-sub]').forEach((x) => x.classList.toggle('active', x === b));
    $('subEvents').classList.toggle('hidden', b.dataset.sub !== 'subEvents');
    $('subSegments').classList.toggle('hidden', b.dataset.sub !== 'subSegments');
    if (b.dataset.sub === 'subSegments') window.dispatchEvent(new Event('resize'));
  }));

  $('repairForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const c = car();
    if (!c) return;
    const f = e.target;
    const rec = {
      id: f.id.value || uid('rp'),
      date: f.date.value,
      item: f.item.value.trim(),
      cost: Number(f.cost.value) || 0,
      odometer: f.odometer.value ? Number(f.odometer.value) : null,
      note: f.note.value.trim(),
    };
    const i = c.repairs.findIndex((x) => x.id === rec.id);
    if (i >= 0) c.repairs[i] = rec; else c.repairs.push(rec);
    f.classList.add('hidden');
    save('Ремонт сохранён');
  });
  $('btnCancelRepair').addEventListener('click', () => $('repairForm').classList.add('hidden'));
  $('btnNewRepair').addEventListener('click', () => openRepairForm(null));

  $('carForm').engine.addEventListener('change', (e) => engineFieldsVisibility(e.target.value, $('carForm')));
  // Автовыбор: марка из списка приводится к каталожному написанию, модель подставляет тип двигателя
  $('carForm').make.addEventListener('change', (e) => {
    const b = window.Brands && Brands.findBrand(e.target.value);
    if (b) e.target.value = b.name;
    fillModelList(e.target.value);
    updateCarGeneration();
    updateBrandPreview();
    scheduleLogoLookup(true);
  });
  $('carForm').make.addEventListener('input', () => {
    fillModelList($('carForm').make.value);
    updateCarGeneration();
    updateBrandPreview();
    scheduleLogoLookup(false);
  });
  $('carForm').logoUrl.addEventListener('input', updateBrandPreview);
  $('carForm').model.addEventListener('input', updateCarGeneration);
  $('carForm').year.addEventListener('input', updateCarGeneration);
  $('carForm').year.addEventListener('change', updateCarGeneration);
  $('carForm').model.addEventListener('change', (e) => {
    const m = window.Brands && Brands.findModel($('carForm').make.value, e.target.value);
    if (m) {
      e.target.value = m.name;
      if (m.engine) {
        $('carForm').engine.value = m.engine;
        engineFieldsVisibility(m.engine, $('carForm'));
      }
    }
    updateCarGeneration();
  });
  $('carForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const f = e.target;
    const existing = state.cars.find((x) => x.id === f.id.value);
    const engine = f.engine.value;
    const rec = {
      id: existing ? existing.id : uid('car'),
      make: f.make.value.trim(),
      model: f.model.value.trim(),
      year: f.year.value ? Number(f.year.value) : null,
      generation: Brands.generationOf(f.make.value, f.model.value, f.year.value) || f.generation.value.trim(),
      engineVolume: Number(f.engineVolume.value) || null,
      logo: f.logoUrl.value.trim() || null,
      engine,
      startOdometer: Number(f.startOdometer.value) || 0,
      tankVolume: Number(f.tankVolume.value) || 0,
      defaultFuelUnit: f.defaultFuelUnit.value === 'pct' ? 'pct' : 'l',
      defaultFuelGrade: f.defaultFuelGrade.value || null,
      defaultElecUnit: f.defaultElecUnit.value === 'pct' ? 'pct' : 'l',
      batteryKwh: Number(f.batteryKwh.value) || 0,
      settings: {
        fuelPrice: C.usesFuel(engine) ? Number(f.fuelPrice.value) || 0 : 0,
        elecPrice: C.usesElec(engine) ? Number(f.elecPrice.value) || 0 : 0,
      },
      events: existing ? existing.events : [],
      repairs: existing ? existing.repairs : [],
    };
    if (existing) state.cars[state.cars.indexOf(existing)] = rec; else state.cars.push(rec);
    if (!state.activeCarId || !existing) state.activeCarId = rec.id;
    f.classList.add('hidden');
    save('Машина сохранена');
  });
  $('btnCancelCar').addEventListener('click', () => $('carForm').classList.add('hidden'));
  $('btnNewCar').addEventListener('click', () => openCarForm(null));
  $('carSelect').addEventListener('change', (e) => { state.activeCarId = e.target.value; save(); });

  // Клики по таблицам
  document.addEventListener('click', (e) => {
    const t = e.target.closest('button');
    if (!t) return;
    const c = car();
    if (t.dataset.edit && c) editEventFromAnyTab(t.dataset.edit);
    else if (t.dataset.del && c) {
      if (confirm('Удалить запись?')) { c.events = c.events.filter((x) => x.id !== t.dataset.del); save('Запись удалена'); }
    } else if (t.dataset.redit && c) openRepairForm(c.repairs.find((x) => x.id === t.dataset.redit));
    else if (t.dataset.rdel && c) {
      if (confirm('Удалить ремонт?')) { c.repairs = c.repairs.filter((x) => x.id !== t.dataset.rdel); save('Ремонт удалён'); }
    } else if (t.dataset.cactive) { state.activeCarId = t.dataset.cactive; save(); }
    else if (t.dataset.cedit) openCarForm(state.cars.find((x) => x.id === t.dataset.cedit));
    else if (t.dataset.cdel) {
      const target = state.cars.find((x) => x.id === t.dataset.cdel);
      if (target && confirm('Удалить машину «' + carName(target) + '» и все её записи и ремонты?')) {
        state.cars = state.cars.filter((x) => x.id !== target.id);
        state.activeCarId = state.cars[0] ? state.cars[0].id : null;
        save('Машина удалена');
      }
    }
  });

  // Вкладки
  $$('nav button').forEach((b) => b.addEventListener('click', () => {
    $$('nav button').forEach((x) => x.classList.toggle('active', x === b));
    $$('main > section').forEach((s) => s.classList.toggle('hidden', s.id !== 'tab-' + b.dataset.tab));
    if (b.dataset.tab === 'chart') renderChart();
  }));

  // Период для итогов и графика
  ['totFrom', 'totTo'].forEach((id) => $(id).addEventListener('change', renderTotals));
  $('btnTotAll').addEventListener('click', () => { $('totFrom').value = ''; $('totTo').value = ''; renderTotals(); });
  ['chartFrom', 'chartTo', 'chartMetric'].forEach((id) => $(id).addEventListener('change', renderChart));
  $('btnChart30').addEventListener('click', () => setChartRange(30));
  $('btnChartAll').addEventListener('click', () => {
    const c = car();
    const dates = c ? c.events.map((e) => e.date).sort() : [];
    $('chartFrom').value = dates[0] || '';
    $('chartTo').value = dates[dates.length - 1] || '';
    renderChart();
  });

  function setChartRange(days) {
    const to = new Date();
    const from = new Date(to.getTime() - days * 86400000);
    $('chartFrom').value = ymd(from);
    $('chartTo').value = ymd(to);
    renderChart();
  }

  // ---------- Настройки / файлы ----------
  function renderStorage() {
    const cfgOk = S.isConfigured();
    $('storageInfo').textContent = S.connected
      ? `Подключено к OneDrive: ${S.account}. Данные сохраняются в файл ${window.APP_CONFIG.fileName} в папке приложения.`
      : cfgOk
        ? 'OneDrive не подключён. Данные пока хранятся только в этом браузере.'
        : 'OneDrive не настроен. Данные хранятся в этом браузере; используйте «Скачать копию».';
    $('btnConnect').classList.toggle('hidden', !cfgOk || S.connected);
    $('btnSyncNow').classList.toggle('hidden', !S.connected);
    $('btnDisconnect').classList.toggle('hidden', !S.connected);
  }

  $('btnExport').addEventListener('click', async () => {
    const body = passphrase ? await Vault.encrypt(state, passphrase) : state;
    const blob = new Blob([JSON.stringify(body, null, 1)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'lynk-journal-' + ymd(new Date()) + '.json';
    a.click();
  });

  $('fileImport').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    try {
      const raw = JSON.parse(await file.text());
      // Зашифрованная копия открывается паролем из файла
      const data = migrate(Vault.isEnvelope(raw) ? await unlock(raw) : raw);
      if (!data) throw new Error('неизвестный формат');
      if (!confirm('Заменить текущие данные на содержимое файла?')) return;
      state = data;
      save('Файл загружен');
    } catch (err) {
      alert('Не удалось прочитать файл: ' + err.message);
    }
    e.target.value = '';
  });

  $('btnLoadSeed').addEventListener('click', async () => {
    if (!confirm('Заменить текущие данные записями из таблицы Excel (машина Lynk & Co 08, 95 записей, 7 ремонтов)?')) return;
    try {
      const res = await fetch('lynk-journal-import.json');
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const data = migrate(await res.json());
      if (!data) throw new Error('неизвестный формат');
      state = data;
      save('Данные из Excel загружены');
    } catch (err) {
      alert('Не удалось загрузить файл с данными (' + err.message + '). Загрузите свой JSON-файл кнопкой «Загрузить JSON» или подключите OneDrive.');
    }
  });

  $('btnConnect').addEventListener('click', () => S.connect().catch((e) => alert(e.message)));
  $('btnSyncNow').addEventListener('click', syncNow);
  $('btnDisconnect').addEventListener('click', () => { S.disconnect(); renderStorage(); setStatus('OneDrive отключён'); });

  // ---------- Рендер ----------
  // ---------- Фото машины по марке и модели (Wikimedia Commons, с кешем) ----------
  const PHOTO_KEY = 'lynk-photos-v3';
  function photoCache() {
    try { return JSON.parse(localStorage.getItem(PHOTO_KEY) || '{}'); } catch (e) { return {}; }
  }
  // Ищем фото сбоку, на природе (альбомная ориентация); если не нашли — любое фото машины
  function findPhoto(query) {
    const tries = [query + ' car side view nature landscape', query + ' car'];
    const search = (q) => 'https://commons.wikimedia.org/w/api.php?action=query&format=json&origin=*&generator=search'
      + '&gsrnamespace=6&gsrlimit=20&gsrsearch=' + encodeURIComponent(q)
      + '&prop=imageinfo&iiprop=url|size&iiurlwidth=1200';
    const words = query.toLowerCase().split(/\s+/).filter((w) => w.length > 1 && w !== '&');
    const bad = /plate|licen|number|номер|interior|salon|engine|wheel|detail|logo|badge|emblem|dashboard|seat|trunk|interior|grille|headlight|tail|sticker/i;
    const pick = (d, landscape) => {
      const pages = Object.values((d.query && d.query.pages) || {})
        .filter((p) => p.imageinfo && p.imageinfo[0] && /\.(jpe?g|png|webp)$/i.test(p.title));
      const ok = pages.filter((p) => {
        const t = p.title.replace(/[_-]/g, ' ').toLowerCase();
        if (bad.test(t)) return false;
        if (!words.every((w) => t.includes(w))) return false;
        return !landscape || p.imageinfo[0].width >= p.imageinfo[0].height;
      });
      return ok.length ? ok[0].imageinfo[0].thumburl : '';
    };
    return fetch(search(tries[0])).then((r) => r.json()).then((d) => {
      const hit = pick(d, true);
      if (hit) return hit;
      return fetch(search(tries[1])).then((r) => r.json()).then((d2) => pick(d2, true) || pick(d2, false));
    });
  }
  // ---------- Фото машины: автоподбор + кнопка «Другое фото» ----------
  // Выбранное фото хранится в самой машине (c.photo), поэтому не меняется при перезагрузке.
  // Меняется только по кнопке «Другое фото».
  const PHOTO_POOL_KEY = 'lynk-photo-pool-v2';
  function poolCache() {
    try { return JSON.parse(localStorage.getItem(PHOTO_POOL_KEY) || '{}'); } catch (e) { return {}; }
  }
  // Марка и модель — обязательны. Год и объём двигателя поднимают подходящие фото выше.
  function photoQuery(c) {
    const base = [c.make, c.model].filter(Boolean).join(' ').trim();
    return { base, year: c.year ? String(c.year) : '', generation: String(Brands.generationOf(c.make, c.model, c.year) || c.generation || '').trim(), vol: c.engineVolume ? String(c.engineVolume) : '' };
  }
  function findPhotos(q) {
    const words = q.base.toLowerCase().split(/\s+/).filter((w) => w.length > 1 && w !== '&');
    const bad = /plate|licen|number|interior|salon|engine|wheel|detail|logo|badge|emblem|dashboard|seat|trunk|grille|headlight|tail|sticker|crash|accident|fire|damage|wreck|police|номер/i;
    const volAlt = q.vol ? [q.vol, q.vol.replace('.', ','), q.vol.replace(/\.0$/, '')] : [];
    const search = (term) => 'https://commons.wikimedia.org/w/api.php?action=query&format=json&origin=*&generator=search'
      + '&gsrnamespace=6&gsrlimit=30&gsrsearch=' + encodeURIComponent(term)
      + '&prop=imageinfo&iiprop=url|size&iiurlwidth=1200';
    const generationTerms = q.generation.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((v) => v.length > 1);
    const score = (t) => (generationTerms.some((v) => t.includes(v)) ? 12 : 0) + (q.year && t.includes(q.year) ? 4 : 0) + (volAlt.some((v) => t.includes(v)) ? 1 : 0);
    const pickAll = (d, landscape) => {
      const pages = Object.values((d.query && d.query.pages) || {})
        .filter((p) => p.imageinfo && p.imageinfo[0] && /\.(jpe?g|png|webp)$/i.test(p.title));
      const ok = pages.filter((p) => {
        const t = p.title.replace(/[_-]/g, ' ').toLowerCase();
        if (bad.test(t)) return false;
        if (!words.every((w) => t.includes(w))) return false;
        return !landscape || p.imageinfo[0].width >= p.imageinfo[0].height;
      });
      ok.sort((x, y) => score(y.title.toLowerCase()) - score(x.title.toLowerCase()));
      return ok.map((p) => p.imageinfo[0].thumburl);
    };
    const tries = [
      [q.base, q.generation, q.year, 'car road nature landscape'].filter(Boolean).join(' '),
      [q.base, q.generation, q.year, 'car'].filter(Boolean).join(' '),
      [q.base, q.generation, 'car'].filter(Boolean).join(' '),
      q.base + ' car',
    ];
    const uniq = (arr) => arr.filter((u, i) => arr.indexOf(u) === i);
    const run = (i, acc) => {
      if (i >= tries.length) return Promise.resolve(uniq(acc));
      return fetch(search(tries[i])).then((r) => r.json()).then((d) => {
        const got = pickAll(d, i < 2 ? true : false);
        return run(i + 1, acc.concat(got));
      });
    };
    return run(0, []);
  }
  function poolKey(q) { return [q.base, q.generation, q.year, q.vol].join('|').toLowerCase(); }
  function getPool(q) {
    const key = poolKey(q);
    const cache = poolCache();
    if (Array.isArray(cache[key])) return Promise.resolve(cache[key]);
    return findPhotos(q).then((list) => {
      const next = poolCache();
      next[key] = list;
      try { localStorage.setItem(PHOTO_POOL_KEY, JSON.stringify(next)); } catch (e) { /* не критично */ }
      return list;
    });
  }
  function nextCarPhoto(c) {
    const q = photoQuery(c);
    if (!q.base) return;
    getPool(q).then((list) => {
      if (!list.length) return;
      c.photoIdx = ((c.photoIdx || 0) + 1) % list.length;
      c.photo = list[c.photoIdx];
      c.photoKey = poolKey(q);
      c.photoSource = 'manual';
      save('Фото машины изменено');
      render();
    });
  }
  function loadCarPhoto(c) {
    const box = $('dashPhotoBox'), img = $('dashPhoto');
    if (!box || !img) return;
    const q = photoQuery(c);
    const key = poolKey(q);
    const setPhoto = (url) => {
      if (url) { img.src = url; box.classList.remove('empty'); }
      else { img.removeAttribute('src'); box.classList.add('empty'); }
      const credit = $('dashPhotoCredit');
      if (credit) credit.textContent = c.photoSource === 'upload' ? 'Ваше изображение' : 'Фото: Wikimedia Commons';
    };
    // Выбранное фото не меняется само; меняется только если изменили марку, модель, год или объём
    if (c.photo) {
      if (!c.photoKey) { c.photoKey = key; }
      else if (c.photoKey !== key) { c.photo = ''; c.photoIdx = 0; }
      if (c.photo) { setPhoto(c.photo); return; }
    }
    if (!q.base) { setPhoto(''); return; }
    setPhoto('');
    img.dataset.key = key;
    getPool(q).then((list) => {
      if (c.photo || !list.length) return;
      c.photoIdx = 0;
      c.photo = list[0];
      c.photoKey = key;
      c.photoSource = 'auto';
      save('Фото машины подобрано');
      render();
    }).catch(() => { /* нет сети: остаётся логотип */ });
  }
  $('dashPhotoUpload') && ($('dashPhotoUpload').addEventListener('change', async (e) => {
    const file = e.target.files && e.target.files[0], c = car();
    if (!file || !c) return;
    try {
      const bitmap = await createImageBitmap(file);
      const scale = Math.min(1, 1800 / Math.max(bitmap.width, bitmap.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(bitmap.width * scale); canvas.height = Math.round(bitmap.height * scale);
      canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      bitmap.close && bitmap.close();
      c.photo = canvas.toDataURL('image/webp', 0.84);
      c.photoKey = poolKey(photoQuery(c)); c.photoSource = 'upload'; c.photoIdx = 0;
      save('Фото машины сохранено');
    } catch (err) { alert('Не удалось загрузить это изображение. Попробуйте другой файл.'); }
    e.target.value = '';
  }));
  $('gearBtn') && ($('gearBtn').onclick = () => { const b = document.querySelector('nav button[data-tab=settings]'); if (b) b.click(); });
  $('dashGenPhoto') && ($('dashGenPhoto').onclick = () => { const c = car(); if (c) nextCarPhoto(c); });

  // ---------- Главная сводка (по макету) ----------
  function renderDash() {
    const c = car();
    if (!c || !$('dash')) return;
    const now = new Date();
    const h = now.getHours();
    const greeting = h < 5 ? 'Доброй ночи' : h < 12 ? 'Доброе утро' : h < 18 ? 'Добрый день' : 'Добрый вечер';
    $('dashHi').textContent = state.userName ? `${greeting}, ${state.userName}` : greeting;
    $('dashDate').textContent = now.toLocaleDateString('ru-RU', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
    $('dashNew').onclick = () => $('btnNewEvent').click();
    $('dashLogo').innerHTML = logoHtml(c.make, c.logo);
    $('dashName').textContent = carName(c);
    $('dashSub').textContent = ENGINES[c.engine] || c.engine;
    loadCarPhoto(c);

    const list = C.sortEvents(c.events);
    const last = list[list.length - 1];
    const lastOdo = last ? Number(last.odometer) : Number(c.startOdometer);
    $('dashOdo').textContent = fmt(lastOdo) + ' км';

    const uses = C.usesFuel(c.engine), useE = C.usesElec(c.engine);
    const tank = Number(c.tankVolume), batt = Number(c.batteryKwh);
    const st = last ? C.afterState(last) : null;
    $('dashFuelBox').classList.toggle('hidden', !uses);
    $('dashElecBox').classList.toggle('hidden', !useE);
    if (uses && st && tank > 0) {
      const pct = Math.max(0, Math.min(100, (st.fuelAfter / tank) * 100));
      $('dashFuel').textContent = fmt(st.fuelAfter, 1) + ' л · ' + fmt(pct, 0) + '%';
      $('dashFuelBar').style.width = pct + '%';
    } else if (uses) { $('dashFuel').textContent = '—'; $('dashFuelBar').style.width = '0%'; }
    if (useE && st && batt > 0) {
      const pct = Math.max(0, Math.min(100, (st.elecAfter / batt) * 100));
      $('dashElec').textContent = fmt(st.elecAfter, 1) + ' кВт·ч · ' + fmt(pct, 0) + '%';
      $('dashElecBar').style.width = pct + '%';
    } else if (useE) { $('dashElec').textContent = '—'; $('dashElecBar').style.width = '0%'; }

    const monthKey = (d) => String(d).slice(0, 7);
    const curKey = monthKey(now.toISOString().slice(0, 10));
    const monthEv = list.filter((e) => monthKey(e.date) === curKey);
    const monthSum = monthEv.reduce((s, e) => s + Number(e.fuelSum || 0) + Number(e.elecSum || 0), 0);
    const monthFuel = monthEv.reduce((s, e) => s + (Number(e.fuelSum) > 0 && Number(e.fuelPrice) > 0 ? Number(e.fuelSum) / Number(e.fuelPrice) : 0), 0);
    $('kpiMonth').textContent = fmt(monthSum, 0) + ' тг';
    $('kpiFuel').textContent = uses ? fmt(monthFuel, 1) + ' л' : '—';

    const t = C.totals(c.events, c.repairs || [], c.engine, c.startOdometer, c.tankVolume, c.batteryKwh);
    const cons = t.litersPer100 !== null && t.litersPer100 !== undefined
      ? fmt(t.litersPer100, 1) + ' л/100 км'
      : (t.consumedPerKm !== null && t.consumedPerKm !== undefined ? fmt(t.consumedPerKm, 2) + ' тг/км' : '—');
    $('kpiConsLabel').textContent = (t.litersPer100 !== null && t.litersPer100 !== undefined) ? 'Средний расход' : 'Расход, тг/км';
    $('kpiCons').textContent = cons;
    $('kpiRepairs').textContent = fmt(t.paidRepairs, 0) + ' тг';

    const recent = list.slice().reverse().slice(0, 5);
    $('dashRecent').innerHTML = recent.length ? recent.map((e) => {
      const isFuel = Number(e.fuelSum) > 0;
      const isElec = Number(e.elecSum) > 0;
      const title = isFuel ? 'Заправка' + (e.fuelGrade ? ' ' + esc(e.fuelGrade) : '') : (isElec ? 'Зарядка' : 'Запись');
      const amount = Number(e.fuelSum || 0) + Number(e.elecSum || 0);
      return `<div class="rec">
        <div class="rec-ico ${isFuel ? 'f' : 'e'}"><span class="ri ri-${isFuel ? 'fuel' : (isElec ? 'bolt' : 'tool')}" aria-hidden="true"></span></div>
        <div class="rec-main"><b>${title}</b><span>${esc(e.station || '—')} · ${fmt(+e.odometer)} км</span></div>
        <div class="rec-side"><b>${fmt(amount, 0)} тг</b><span>${fmtDate(e.date)}</span></div>
      </div>`;
    }).join('') : '<div class="hint">Записей пока нет</div>';

    // График: сумма за последние 6 месяцев
    const months = [];
    for (let i = 5; i >= 0; i--) {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
      months.push({ key: d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0'), label: d.toLocaleDateString('ru-RU', { month: 'short' }) });
    }
    // Общий расход, тг/км (топливо + заряд) по месяцам. Отрезок относится к месяцу его конца.
    const monthAgg = {};
    C.computeSegments(list, c.engine, c.tankVolume, c.batteryKwh).forEach((s) => {
      if (!s.valid || !(s.km > 0)) return;
      const k = monthKey(s.toDate);
      const a = monthAgg[k] || (monthAgg[k] = { cost: 0, km: 0 });
      a.cost += s.fuelCost + s.elecCost; a.km += s.km;
    });
    const vals = months.map((m) => {
      const a = monthAgg[m.key];
      return a ? a.cost / a.km : null;
    });
    const sums = vals.map((v) => (v === null ? 0 : v));
    const maxV = Math.max(1, ...sums);
    $('dashChartTitle').textContent = 'Расход, тг/км за 6 месяцев';
    const W = 600, H = 220, pad = 34, step = (W - pad * 2) / 5;
    const pts = sums.map((v, i) => [pad + i * step, H - 30 - (v / maxV) * (H - 60)]);
    const line = pts.map((p, i) => (i ? 'L' : 'M') + p[0].toFixed(1) + ',' + p[1].toFixed(1)).join(' ');
    const area = line + ` L${pts[5][0].toFixed(1)},${H - 30} L${pts[0][0].toFixed(1)},${H - 30} Z`;
    $('dashChart').innerHTML = `
      <defs><linearGradient id="dashFill" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="#1f5fd6" stop-opacity=".22"/><stop offset="1" stop-color="#1f5fd6" stop-opacity="0"/></linearGradient></defs>
      <path d="${area}" fill="url(#dashFill)"/>
      <path d="${line}" fill="none" stroke="#1f5fd6" stroke-width="3" stroke-linejoin="round"/>
      ${pts.map((p, i) => `<circle cx="${p[0].toFixed(1)}" cy="${p[1].toFixed(1)}" r="5" fill="#fff" stroke="#1f5fd6" stroke-width="2.5"/><text x="${p[0].toFixed(1)}" y="${H - 6}" text-anchor="middle" class="ax">${months[i].label}</text><text x="${p[0].toFixed(1)}" y="${(p[1] - 12).toFixed(1)}" text-anchor="middle" class="vl">${vals[i] !== null ? fmt(vals[i], 1) : ''}</text>`).join('')}`;
  }

  function render() {
    renderHeaderLogo();
    ensureCarLogos();
    renderGrades();
    const c = car();
    if (c && state.activeCarId !== c.id) state.activeCarId = c.id;
    document.body.dataset.engine = c ? c.engine : 'hybrid';
    renderCars();
    renderJournal();
    renderDash();
    renderRepairs();
    renderTotals();
    renderChart();
    renderStations();
    const userNameInput = $('userName');
    if (userNameInput && document.activeElement !== userNameInput) userNameInput.value = state.userName || '';
    renderStorage();
    fillBrandList();
    ['eventsTable', 'segmentsTable', 'repairsTable', 'totalsTable', 'carsTable'].forEach((id) => {
      const t = document.getElementById(id);
      if (t) window.Cols.apply(t);
    });
    window.Cols.refresh();
    applySelection();
  }

  // ---------- Выделение строки в таблицах ----------
  // Щелчок по строке выделяет её и оставляет выделение; щелчок по другой строке переносит его,
  // щелчок по пустому месту снимает. Кнопки и поля внутри строки выделение не меняют.
  const SEL_TABLES = ['eventsTable', 'segmentsTable', 'repairsTable', 'totalsTable', 'carsTable'];
  let selection = null;   // { table: id таблицы, key: ключ строки или null }
  function applySelection() {
    document.querySelectorAll('tr.row-sel').forEach((r) => r.classList.remove('row-sel'));
    document.querySelectorAll('tr.linked').forEach((r) => r.remove());
    if (!selection || !selection.key) return;
    const t = document.getElementById(selection.table);
    const tr = t && t.querySelector(`tr[data-key="${CSS.escape(selection.key)}"]`);
    if (tr) { tr.classList.add('row-sel'); syncLinkedRows(tr); } else selection = null;
  }

  // Связанные строки: под выбранной записью — её отрезок; над выбранным отрезком — его исходная запись
  const linkItem = (k, v) => `<span><b>${k}</b> ${v}</span>`;
  function periodDetail(p) {
    const status = p.valid ? '' : `<span class="pill bad">${esc(p.problems.join(', '))}</span>`;
    return `<div class="linked-grid">` +
      linkItem('Отрезок', `${fmtDate(p.fromDate)} → ${p.closed ? fmtDate(p.toDate) : 'сейчас'}`) +
      linkItem('Пробег', `${fmt(p.fromOdo)} → ${fmt(p.toOdo)} (${fmt(p.km)} км)`) +
      linkItem('Топливо', `${fmt(p.fuelL, 2)} л`) +
      linkItem('Заряд', `${fmt(p.elecKwh, 2)} кВт·ч`) +
      linkItem('Л/100 км', fmt(p.litersPer100, 2)) +
      linkItem('кВт·ч/100 км', fmt(p.kwhPer100, 2)) +
      linkItem('тг/км', fmt(p.tengePerKm, 2)) + status + `</div>`;
  }
  function eventDetail(e) {
    return `<div class="linked-grid">` +
      linkItem('Дата', fmtDate(e.date)) +
      linkItem('Пробег', `${fmt(+e.odometer)} км`) +
      linkItem('Место', esc(e.station) || '—') +
      linkItem('Марка', esc(e.fuelGrade) || '—') +
      linkItem('Топливо', e.fuelSum ? `${fmt(+e.fuelSum, 2)} тг` : '—') +
      linkItem('Цена', e.fuelPrice ? `${fmt(+e.fuelPrice, 2)} тг/л` : '—') +
      linkItem('Остаток топлива до', `${fmt(+e.fuelLeftBefore, 3)} л`) +
      linkItem('Заряд', e.elecSum ? `${fmt(+e.elecSum, 2)} тг` : '—') +
      linkItem('Цена заряда', e.elecPrice ? `${fmt(+e.elecPrice, 2)} тг/кВт·ч` : '—') +
      linkItem('Остаток заряда до', `${fmt(+e.elecLeftBefore, 3)} кВт·ч`) +
      (e.multiRefuel ? ' <span class="pill">несколько заправок</span>' : '') + `</div>`;
  }
  function syncLinkedRows(tr) {
    const c = car();
    if (!c) return;
    const span = tr.children.length;
    if (selection.table === 'eventsTable') {
      const p = lastPeriods.find((x) => x.from === selection.key);
      if (p) tr.insertAdjacentHTML('afterend', `<tr class="linked"><td colspan="${span}">${periodDetail(p)}</td></tr>`);
    } else if (selection.table === 'segmentsTable') {
      const e = c.events.find((x) => x.id === selection.key);
      if (e) tr.insertAdjacentHTML('beforebegin', `<tr class="linked"><td colspan="${span}">${eventDetail(e)}</td></tr>`);
    }
  }
  // Прокрутка к форме записи с учётом закреплённой шапки
  function scrollToEventForm() {
    const f = $('eventForm');
    if (!f || f.classList.contains('hidden') || f.offsetParent === null) return;
    const hdr = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--hdr')) || 0;
    const top = f.getBoundingClientRect().top + window.scrollY - hdr - 8;
    window.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
  }
  // «Изм.» из отрезков: форма записи находится в подвкладке «Заправки и зарядки», переключаем на неё
  function editEventFromAnyTab(id) {
    const c = car();
    const ev = c && c.events.find((x) => x.id === id);
    if (!ev) return;
    const segs = $('subSegments');
    const fromSegs = segs && !segs.classList.contains('hidden');
    if (fromSegs) { const b = document.querySelector('.subtabs [data-sub="subEvents"]'); if (b) b.click(); }
    openEventForm(ev);
    if (fromSegs) scrollToEventForm();
  }
  document.addEventListener('click', (e) => {
    if (e.target.closest('button, a, input, select, textarea, label, form')) return;
    const tr = e.target.closest('tr');
    if (tr && tr.classList.contains('linked')) return;   // связанные строки не сбрасывают выделение
    const table = tr && tr.closest('table');
    if (table && SEL_TABLES.includes(table.id) && tr.querySelector('td')) {
      selection = { table: table.id, key: tr.dataset.key || null };
      applySelection();
      tr.classList.add('row-sel');
    } else {
      selection = null;
      applySelection();
    }
  });

  // ---------- Марки бензина ----------
  const DEFAULT_GRADES = ['АИ-92', 'АИ-95', 'АИ-98', 'АИ-100'];
  const grades = () => (Array.isArray(state.fuelGrades) ? state.fuelGrades : DEFAULT_GRADES);
  const takesGrade = (engine) => engine === 'petrol' || engine === 'hybrid';

  // Список «Марка бензина» в форме записи; последний пункт — добавить свою марку
  function fillGradeSelect(selected) {
    const sel = $('eventForm').fuelGrade;
    const list = grades().slice();
    if (selected && !list.includes(selected)) list.push(selected);
    sel.innerHTML = '<option value="">—</option>' +
      list.map((g) => `<option value="${esc(g)}">${esc(g)}</option>`).join('') +
      '<option value="__add">+ Добавить марку…</option>';
    sel.value = selected || '';
  }

  $('eventForm').fuelGrade.addEventListener('change', (e) => {
    if (e.target.value !== '__add') return;
    const name = (prompt('Название марки бензина, например АИ-92 Premium:') || '').trim();
    if (name && !grades().some((g) => g.toLowerCase() === name.toLowerCase())) {
      state.fuelGrades = [...grades(), name];
      fillGradeSelect(name);
    } else {
      fillGradeSelect('');
    }
  });

  // Марка ГСМ по умолчанию для машины (в карточке машины)
  function fillCarGradeSelect(selected) {
    const sel = $('carForm').defaultFuelGrade;
    const list = grades().slice();
    if (selected && !list.includes(selected)) list.push(selected);
    sel.innerHTML = '<option value="">не выбрана</option>' +
      list.map((g) => `<option value="${esc(g)}">${esc(g)}</option>`).join('');
    sel.value = selected || '';
  }

  function renderGrades() {
    const box = $('gradeList');
    if (!box) return;
    box.innerHTML = grades().map((g, i) => `<div class="stn-row">
      <span>${esc(g)}</span>
      <button class="btn small danger" data-gdel="${i}">×</button></div>`).join('') || '<p class="hint">Марок нет. Добавьте хотя бы одну.</p>';
  }

  $('gradeForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const f = e.target;
    const name = f.name.value.trim();
    if (!name) return;
    if (grades().some((g) => g.toLowerCase() === name.toLowerCase())) { alert('Такая марка уже есть.'); return; }
    state.fuelGrades = [...grades(), name];
    f.reset();
    save('Марка добавлена');
  });

  $('gradeList').addEventListener('click', (e) => {
    const b = e.target.closest('[data-gdel]');
    if (!b) return;
    const i = Number(b.dataset.gdel);
    state.fuelGrades = grades().filter((_, j) => j !== i);
    save('Марка удалена');
  });

  // ---------- Места заправки (список в настройках) ----------
  // Частота мест по всем машинам. Порядок для списка выбора: сначала 10 самых частых
  // (по числу записей), затем все остальные места по алфавиту.
  function placeUsage() {
    const count = new Map();   // ключ — в нижнем регистре
    state.cars.forEach((c) => c.events.forEach((e) => {
      const name = String(e.station || '').trim();
      if (!name) return;
      const key = name.toLowerCase();
      const cur = count.get(key) || { name, n: 0 };
      cur.n += 1;
      count.set(key, cur);
    }));
    const used = [...count.values()].sort((a, b) => b.n - a.n || a.name.localeCompare(b.name, 'ru'));
    const top = used.slice(0, 10);
    const topKeys = new Set(top.map((u) => u.name.toLowerCase()));
    const rest = state.stations
      .filter((x) => !topKeys.has(x.toLowerCase()))
      .sort((a, b) => a.localeCompare(b, 'ru'));
    return { top: top.map((u) => u.name), order: [...top.map((u) => u.name), ...rest] };
  }

  // Свой список мест под полем «Место»: 10 частых жирным, остальные обычным шрифтом
  function stationListFor(text) {
    const box = $('stationList');
    if (!box) return;
    const ranked = placeUsage();
    const q = String(text || '').trim().toLowerCase();
    const topSet = new Set(ranked.top.map((t) => t.toLowerCase()));
    const items = ranked.order.filter((s) => !q || s.toLowerCase().includes(q));
    if (!items.length) { box.innerHTML = '<div class="empty">Нет совпадений: будет сохранено как новое место</div>'; return; }
    const lastTop = ranked.top.length - 1;
    box.innerHTML = items.slice(0, 200).map((s) => {
      const idx = ranked.top.findIndex((t) => t.toLowerCase() === s.toLowerCase());
      const cls = topSet.has(s.toLowerCase()) ? (idx === lastTop ? 'top last' : 'top') : '';
      return `<div class="${cls}" data-pick="${esc(s)}">${esc(s)}</div>`;
    }).join('');
  }

  function showStationList() { stationListFor($('eventForm').station.value); $('stationList').classList.remove('hidden'); }
  function hideStationList() { $('stationList').classList.add('hidden'); }

  const stationInput = $('eventForm').station;
  stationInput.addEventListener('focus', showStationList);
  stationInput.addEventListener('input', showStationList);
  stationInput.addEventListener('keydown', (e) => { if (e.key === 'Escape') hideStationList(); });
  stationInput.addEventListener('blur', () => setTimeout(hideStationList, 150));
  // mousedown, а не click: поле не теряет фокус до выбора
  $('stationList').addEventListener('mousedown', (e) => {
    const d = e.target.closest('[data-pick]');
    if (!d) return;
    e.preventDefault();
    stationInput.value = d.dataset.pick;
    hideStationList();
  });

  function renderStations() {
    const box = $('stationsList');
    if (!state.stations.length) { box.innerHTML = '<p class="hint">Список пуст. Добавьте места или введите их в форме заправки.</p>'; return; }
    box.innerHTML = state.stations.map((name, i) => `<div class="stn-row">
      <span>${esc(name)}</span>
      <button class="btn small ghost" data-sedit="${i}">Изменить</button>
      <button class="btn small danger" data-sdel="${i}">×</button></div>`).join('');
  }

  $('profileForm').addEventListener('submit', (e) => {
    e.preventDefault();
    state.userName = $('userName').value.trim().slice(0, 60);
    save('Имя сохранено');
  });

  $('stationForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const name = e.target.name.value.trim();
    if (!name) return;
    if (state.stations.some((x) => x.toLowerCase() === name.toLowerCase())) { alert('Такое место уже есть в списке.'); return; }
    state.stations = [...state.stations, name].sort((a, b) => a.localeCompare(b, 'ru'));
    e.target.reset();
    save('Место добавлено');
  });

  document.addEventListener('click', (e) => {
    const t = e.target.closest('button');
    if (!t) return;
    if (t.dataset.sedit !== undefined) {
      const old = state.stations[Number(t.dataset.sedit)];
      const name = prompt('Новое название места:', old);
      if (!name || !name.trim() || name.trim() === old) return;
      const nu = name.trim();
      if (state.stations.some((x, i) => i !== Number(t.dataset.sedit) && x.toLowerCase() === nu.toLowerCase())) { alert('Такое место уже есть в списке.'); return; }
      // Переименовываем и во всех записях всех машин
      state.cars.forEach((c) => c.events.forEach((ev) => { if (ev.station === old) ev.station = nu; }));
      state.stations = state.stations.map((x, i) => (i === Number(t.dataset.sedit) ? nu : x)).sort((a, b) => a.localeCompare(b, 'ru'));
      save('Место переименовано во всех записях');
    } else if (t.dataset.sdel !== undefined) {
      const name = state.stations[Number(t.dataset.sdel)];
      if (confirm('Убрать «' + name + '» из списка? Записи с этим местом сохранятся.')) {
        state.stations = state.stations.filter((_, i) => i !== Number(t.dataset.sdel));
        save('Место убрано из списка');
      }
    }
  });

  // ---------- Старт ----------
  // ---------- Шифрование: пароль, экран разблокировки ----------
  function showLock(show) { $('lockScreen').classList.toggle('hidden', !show); }

  // Просит пароль и открывает конверт. Пароль остаётся только в памяти вкладки.
  function unlock(env) {
    if (unlocking) return unlocking;
    showLock(true);
    unlocking = new Promise((resolve) => {
      const form = $('lockForm');
      const onSubmit = async (e) => {
        e.preventDefault();
        try {
          const pw = form.pw.value;
          const data = await Vault.decrypt(env, pw);
          passphrase = pw;
          form.pw.value = '';
          $('lockErr').textContent = '';
          form.removeEventListener('submit', onSubmit);
          showLock(false);
          renderCrypto();
          unlocking = null;
          resolve(data);
        } catch (err) {
          $('lockErr').textContent = err.message;
        }
      };
      form.addEventListener('submit', onSubmit);
    });
    return unlocking;
  }

  function renderCrypto() {
    $('cryptoInfo').textContent = passphrase
      ? 'Журнал зашифрован (AES-256, ключ выводится из пароля через PBKDF2). Пароль нужен при каждом открытии сайта.'
      : 'Журнал не зашифрован. Задайте пароль, чтобы шифровать данные в этом браузере и в OneDrive.';
    $('btnCryptoSet').textContent = passphrase ? 'Сменить пароль' : 'Зашифровать журнал';
    $('btnLockNow').classList.toggle('hidden', !passphrase);
  }

  $('cryptoForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    const p1 = f.p1.value, p2 = f.p2.value;
    if (p1.length < 8) { setStatus('Пароль должен быть не короче 8 символов'); return; }
    if (p1 !== p2) { setStatus('Пароли не совпадают'); return; }
    try {
      if (!passphrase) {
        passphrase = p1;
        await persistLocal();
        if (S.connected && !(await syncNow())) throw new Error('не удалось записать в OneDrive, пароль сохранён локально');
      } else {
        // Сначала синхронизируем старым паролем, затем переписываем всё новым
        if (S.connected && !(await syncNow())) throw new Error('сначала синхронизируйте журнал, пароль не изменён');
        passphrase = p1;
        await persistLocal();
        if (S.connected) {
          // Новый пароль: помечаем журнал изменённым, чтобы синхронизация переписала облачный файл
          state.updatedAt = new Date().toISOString();
          await persistLocal();
          if (!(await syncNow())) throw new Error('не удалось записать в OneDrive, пароль изменён только на этом устройстве');
        }
      }
      f.reset();
      renderCrypto();
      setStatus('Журнал зашифрован');
    } catch (err) {
      setStatus('Ошибка шифрования: ' + err.message);
    }
  });

  $('btnLockNow').addEventListener('click', async () => {
    await persistChain;
    location.reload();   // пароль очищается из памяти; при открытии снова спросим
  });

  async function start() {
    setChartRange(30);
    window.Cols.init(() => render());
    const raw = readLocalRaw();
    if (Vault.isEnvelope(raw)) {
      state = migrate(await unlock(raw)) || emptyState();
    } else {
      state = (raw && migrate(raw)) || emptyState();
    }
    render();
    renderCrypto();
    const savedY = Number(sessionStorage.getItem('lynk-scroll'));
    if (savedY > 0) setTimeout(() => window.scrollTo(0, savedY), 300);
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
