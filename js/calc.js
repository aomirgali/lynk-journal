/*
 * Расчётное ядро журнала. Работает с одним автомобилем за раз.
 *
 * Типы двигателя (engine):
 *   petrol   — бензин: только литры
 *   diesel   — дизель: только литры
 *   electric — электро: только кВт·ч
 *   hybrid   — гибрид: топливо + заряд (заряд переводится в литры по ценам)
 *
 * Запись (event): заправка и/или зарядка на дату
 *   { id, date (YYYY-MM-DD), odometer, station,
 *     fuelSum, fuelPrice, fuelLeftBefore (л до записи),
 *     elecSum, elecPrice, elecLeftBefore (кВт·ч до записи) }
 *
 * Отрезок (segment) — путь между соседними по пробегу записями i → i+1:
 *   км = odo[i+1] − odo[i]
 *   топливо, л = остаток после i − остаток перед i+1
 *   заряд, кВт·ч = заряд после i − заряд перед i+1
 *   литры на 100 км (гибрид) = (литры + заряд·цена кВт·ч / цена топлива) × 100 / км
 */
(function (root) {
  'use strict';

  const ENGINES = { petrol: 'Бензин', diesel: 'Дизель', electric: 'Электро', hybrid: 'Гибрид' };

  function num(v) {
    const n = typeof v === 'number' ? v : parseFloat(String(v).replace(',', '.'));
    return Number.isFinite(n) ? n : 0;
  }

  function usesFuel(engine) { return engine === 'petrol' || engine === 'diesel' || engine === 'hybrid'; }
  function usesElec(engine) { return engine === 'electric' || engine === 'hybrid'; }

  function sortEvents(events) {
    return (events || [])
      .map((e, i) => ({ e, i }))
      .sort((a, b) => num(a.e.odometer) - num(b.e.odometer)
        || String(a.e.date).localeCompare(String(b.e.date))
        || a.i - b.i)
      .map((x) => x.e);
  }

  function afterState(ev) {
    const fuelPrice = num(ev.fuelPrice);
    const elecPrice = num(ev.elecPrice);
    const fuelAdded = fuelPrice > 0 ? num(ev.fuelSum) / fuelPrice : 0;
    const elecAdded = elecPrice > 0 ? num(ev.elecSum) / elecPrice : 0;
    return {
      fuelAdded,
      elecAdded,
      fuelAfter: num(ev.fuelLeftBefore) + fuelAdded,
      elecAfter: num(ev.elecLeftBefore) + elecAdded,
    };
  }

  /**
   * Отрезки между соседними записями (по пробегу).
   *
   * Стоимость по реальным покупкам: литры топлива и кВт·ч батареи списываются из запасов по порядку
   * (FIFO), каждая заправка и зарядка добавляет запас по своей цене. Энергия, которую батарея получила
   * от двигателя (гибрид), идёт в запас без своей цены: топливо, сожжённое на неё, уже учтено.
   *
   * Периоды: граница — запись с заправкой или зарядкой (бензин — только заправка, электро — только
   * зарядка, гибрид — любая). Тг/км периода считает computePeriods по его пробегу от границы до границы.
   *
   * Запись «бак полный (100% по щитку)» (fuelFull / elecFull): точный остаток неизвестен, поэтому
   * он берётся из предыдущей записи (расход на отрезке не измерен, считаем 0), а не из 60 л «по паспорту».
   */
  function computeSegments(events, engine, tank, battery) {
    const eng = engine || 'hybrid';
    const cap = num(tank) > 0 ? num(tank) : Infinity;   // объём бака: остаток выше бака — ошибка ввода
    const batt = num(battery) > 0 ? num(battery) : Infinity;  // ёмкость батареи: то же правило для кВт·ч
    const useF = usesFuel(eng);
    const useE = usesElec(eng);
    const hybrid = eng === 'hybrid';
    const list = sortEvents(events);
    const segments = [];
    // Топливо в баке смешивается: расход идёт по средней цене запаса (не по отдельным партиям).
    // Пул: q — литры (кВт·ч), c — общая стоимость запаса. Новая заправка пересчитывает среднюю цену.
    const fuelPool = { q: 0, c: 0 };
    const elecPool = { q: 0, c: 0 };
    const push = (pool, q, p) => { if (q > 1e-9) { pool.q += q; pool.c += q * p; } };
    const take = (pool, q, fallback) => {
      const avg = pool.q > 1e-9 ? pool.c / pool.q : fallback;
      const t = Math.min(pool.q, q);
      const cost = t * avg + (q - t) * fallback;   // то, чего не хватило в запасе, — по цене фолбэка
      pool.q -= t;
      pool.c -= t * avg;
      if (pool.q <= 1e-9) { pool.q = 0; pool.c = 0; }
      return cost;
    };
    const sync = (pool, target, price) => {
      const diff = target - pool.q;
      if (diff > 1e-9) push(pool, diff, price);
      else if (diff < -1e-9) take(pool, -diff, price);
    };

    // Граница периода: заправка (если топливо используется) или зарядка (если используется электро)
    const isBoundary = (ev) => (useF && num(ev.fuelSum) > 0) || (useE && num(ev.elecSum) > 0);
    let prevFuelAfter = 0;
    let prevElecAfter = 0;
    for (let i = 0; i < list.length - 1; i++) {
      const a = list[i];
      const b = list[i + 1];
      const fuelPrice = num(a.fuelPrice);
      const elecPrice = num(a.elecPrice);
      const st = afterState(a);

      let leftFuelA = Math.min(cap, (i > 0 && a.fuelFull) ? prevFuelAfter : num(a.fuelLeftBefore));
      // Остаток вводится по стрелке и приблизителен: если остаток + заправка не влезают в бак,
      // остаток был меньше. Уменьшаем его до (бак − заправка). Для «нескольких заправок» не трогаем.
      if (!a.multiRefuel && Number.isFinite(cap)) leftFuelA = Math.min(leftFuelA, Math.max(0, cap - st.fuelAdded));
      let leftElecA = (i > 0 && a.elecFull) ? prevElecAfter : num(a.elecLeftBefore);
      // Остаток заряда тоже приблизителен: если остаток + зарядка не влезают в батарею, остаток был меньше
      if (!a.multiRefuel && Number.isFinite(batt)) leftElecA = Math.min(leftElecA, Math.max(0, batt - st.elecAdded));
      const capE = a.multiRefuel ? Infinity : batt;
      const elecExcess = Math.max(0, leftElecA + st.elecAdded - capE);   // заряд выше батареи
      // Несколько заправок без учёта: сумма и литры реальны, бак тут не ограничивает
      const capA = a.multiRefuel ? Infinity : cap;
      const fuelExcess = Math.max(0, leftFuelA + st.fuelAdded - capA);   // объём выше бака
      const fuelAfterA = Math.min(capA, leftFuelA + st.fuelAdded);
      const elecAfterA = Math.min(capE, leftElecA + st.elecAdded);
      prevFuelAfter = fuelAfterA;
      prevElecAfter = elecAfterA;
      const leftFuelB = Math.min(cap, b.fuelFull ? fuelAfterA : num(b.fuelLeftBefore));
      const leftElecB = b.elecFull ? elecAfterA : num(b.elecLeftBefore);

      if (useF) sync(fuelPool, leftFuelA, fuelPrice);
      if (useE) sync(elecPool, leftElecA, elecPrice);
      if (useF) push(fuelPool, st.fuelAdded, fuelPrice);
      // Остаток выше бака: лишний объём списываем из запаса без расхода и обрезаем до бака
      if (useF && fuelExcess > 1e-9) take(fuelPool, fuelExcess, 0);
      if (useE) push(elecPool, st.elecAdded, elecPrice);
      if (useE && elecExcess > 1e-9) take(elecPool, elecExcess, 0);   // лишнее сверх батареи: без стоимости

      const km = num(b.odometer) - num(a.odometer);
      const fuelL = useF ? fuelAfterA - leftFuelB : 0;
      const elecKwh = useE ? elecAfterA - leftElecB : 0;

      let fuelCost = 0;
      let elecCost = 0;
      if (useF) {
        if (fuelL > 0) fuelCost = take(fuelPool, fuelL, fuelPrice);
        else if (fuelL < 0) push(fuelPool, -fuelL, fuelPrice);   // остаток вырос без заправки: расхождение
      }
      if (useE) {
        if (elecKwh > 0) elecCost = take(elecPool, elecKwh, elecPrice);
        else if (elecKwh < 0) push(elecPool, -elecKwh, 0);      // батарея заряжена двигателем: уже оплачено топливом
      }
      const elecLiters = hybrid && fuelPrice > 0 ? elecCost / fuelPrice : 0;

      const problems = [];
      const warnings = [];
      if (km <= 0) problems.push('пробег ≤ 0');
      if (!hybrid && useF && fuelL < 0) problems.push('отрицательный расход топлива');
      if (!hybrid && useE && elecKwh < 0) problems.push('отрицательный расход заряда');
      if (hybrid && fuelL < 0) warnings.push('остаток топлива вырос без заправки');
      const valid = problems.length === 0;
      const startsPeriod = isBoundary(a);

      let litersPer100 = null;
      if (valid) {
        if (eng === 'petrol' || eng === 'diesel') litersPer100 = (fuelL * 100) / km;
        if (hybrid) litersPer100 = ((fuelL + elecLiters) * 100) / km;
      }

      segments.push({
        from: a.id, to: b.id,
        fromDate: a.date, toDate: b.date,
        fromOdo: num(a.odometer), toOdo: num(b.odometer),
        station: a.station || '',
        km, fuelL, elecKwh, fuelCost, elecCost, elecLiters,
        litersPer100,
        fuelPer100: valid && useF ? (fuelL * 100) / km : null,
        kwhPer100: valid && useE ? (elecKwh * 100) / km : null,
        tengeRaw: valid ? (fuelCost + elecCost) / km : null,
        valid, problems, warnings,
        startsPeriod,
        endsPeriod: isBoundary(b),
      });
    }
    return segments;
  }

  /**
   * Периоды «заправка/зарядка → заправка/зарядка» (граница — см. computeSegments).
   * Пробег периода — разница одометра между его границами. Стоимость — сумма стоимости отрезков
   * (FIFO по ценам покупок). Тг/км считается только у закрытого периода (конец — тоже граница)
   * и только если все отрезки периода учтены. Открытый период (после последней заправки) — без тг/км.
   */
  function computePeriods(events, engine, tank, battery) {
    const eng = engine || 'hybrid';
    const hybrid = eng === 'hybrid';
    const segs = computeSegments(events, eng, tank, battery);
    const groups = [];
    let cur = [];
    segs.forEach((s, idx) => {
      if (idx > 0 && s.startsPeriod) { groups.push(cur); cur = []; }
      cur.push(s);
    });
    if (cur.length) groups.push(cur);
    const per100 = (x, km) => (km > 0 ? (x * 100) / km : null);
    return groups.map((g) => {
      const first = g[0];
      const last = g[g.length - 1];
      const km = last.toOdo - first.fromOdo;
      const fuelL = g.reduce((s, x) => s + x.fuelL, 0);
      const elecKwh = g.reduce((s, x) => s + x.elecKwh, 0);
      const elecLiters = g.reduce((s, x) => s + x.elecLiters, 0);
      const cost = g.reduce((s, x) => s + x.fuelCost + x.elecCost, 0);
      const valid = g.every((x) => x.valid);
      const closed = last.endsPeriod;
      const problems = [...new Set(g.flatMap((x) => x.problems))];
      return {
        from: first.from, to: last.to,
        fromDate: first.fromDate, toDate: last.toDate,
        fromOdo: first.fromOdo, toOdo: last.toOdo,
        station: first.station,
        km, fuelL, elecKwh, elecLiters, cost,
        litersPer100: valid && usesFuel(eng) && km > 0
          ? per100(hybrid ? fuelL + elecLiters : fuelL, km) : null,
        fuelPer100: valid && usesFuel(eng) ? per100(fuelL, km) : null,
        kwhPer100: valid && usesElec(eng) ? per100(elecKwh, km) : null,
        tengePerKm: valid && closed && km > 0 ? cost / km : null,
        closed, valid, problems,
      };
    });
  }

  /**
   * Итоги за набор записей (уже отфильтрованный по периоду).
   *  costPerKm — фактические оплаты (топливо + электро + ремонты) / пробег по одометру
   *  litersPer100 — среднее по отрезкам без ошибок (для бензина — только литры, для гибрида — с зарядом)
   */
  function totals(events, repairs, engine, startOdometer, tank, battery) {
    const eng = engine || 'hybrid';
    const list = sortEvents(events);
    const segments = computeSegments(list, eng, tank, battery);
    const paidFuel = list.reduce((s, e) => s + num(e.fuelSum), 0);
    const paidElec = list.reduce((s, e) => s + num(e.elecSum), 0);
    const paidRepairs = (repairs || []).reduce((s, r) => s + num(r.cost), 0);

    const ok = segments.filter((s) => s.valid);
    const km = ok.reduce((s, x) => s + x.km, 0);
    const fuelL = ok.reduce((s, x) => s + x.fuelL, 0);
    const elecKwh = ok.reduce((s, x) => s + x.elecKwh, 0);
    const elecLiters = ok.reduce((s, x) => s + x.elecLiters, 0);
    const consumedCost = ok.reduce((s, x) => s + x.fuelCost + x.elecCost, 0);

    const odoSpan = list.length > 1 ? num(list[list.length - 1].odometer) - num(list[0].odometer) : 0;
    const sinceStart = list.length && startOdometer != null
      ? num(list[list.length - 1].odometer) - num(startOdometer) : null;

    const perKm = (x) => (km > 0 ? x / km : null);
    let litersPer100 = null;
    if (eng === 'petrol' || eng === 'diesel') litersPer100 = km > 0 ? (fuelL * 100) / km : null;
    if (eng === 'hybrid') litersPer100 = km > 0 ? ((fuelL + elecLiters) * 100) / km : null;

    return {
      engine: eng,
      km, odoSpan, sinceStart,
      paidFuel, paidElec, paidRepairs,
      paidTotal: paidFuel + paidElec + paidRepairs,
      costPerKm: odoSpan > 0 ? (paidFuel + paidElec + paidRepairs) / odoSpan : null,
      fuelPaidPerKm: odoSpan > 0 ? (paidFuel + paidElec) / odoSpan : null,
      repairsPerKm: odoSpan > 0 ? paidRepairs / odoSpan : null,
      consumedPerKm: perKm(consumedCost),
      fuelL, elecKwh, elecLiters,
      litersPer100,
      fuelPer100: km > 0 && usesFuel(eng) ? (fuelL * 100) / km : null,
      kwhPer100: km > 0 && usesElec(eng) ? (elecKwh * 100) / km : null,
      invalidSegments: segments.filter((s) => !s.valid).length,
      segmentCount: segments.length,
    };
  }

  /** Записи, попавшие в период [from, to] включительно (даты YYYY-MM-DD). */
  function inPeriod(events, from, to) {
    return (events || []).filter((e) => (!from || e.date >= from) && (!to || e.date <= to));
  }

  /** Точки для графика: метрика по каждому отрезку, дата — конец отрезка. */
  function series(segments, metric) {
    return segments
      .filter((s) => s.valid && s[metric] !== null && s[metric] !== undefined)
      .map((s) => ({ date: s.toDate, value: s[metric], km: s.km }));
  }

  const api = { ENGINES, computeSegments, computePeriods, totals, inPeriod, series, afterState, sortEvents, usesFuel, usesElec };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.FuelCalc = api;
})(typeof window !== 'undefined' ? window : globalThis);
