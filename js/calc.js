/*
 * Расчётное ядро журнала LynkCo 08 (гибрид: бензин + электро).
 *
 * Модель данных:
 *  fuelEvent / chargeEvent — одна запись = заправка и/или зарядка на дату
 *    { id, date, odometer, fuelSum, fuelPrice, fuelLeftBefore,
 *      elecSum, elecPrice, elecLeftBefore, station }
 *    fuelLeftBefore  — остаток топлива (л) ДО заправки по показанию на колонке
 *    elecLeftBefore  — остаток заряда батареи (кВт·ч) ДО зарядки
 *  repair — { id, date, item, cost, odometer, note }
 *
 * Отрезок (segment) — путь между двумя соседними по пробегу записями i → i+1:
 *   км            = odo[i+1] − odo[i]
 *   топливо, л    = (остаток после записи i) − (остаток перед записью i+1)
 *   батарея, кВт·ч = (заряд после записи i)  − (заряд перед записью i+1)
 *   затраты на топливо = литры × цена топлива на записи i
 *   затраты на заряд   = кВт·ч × цена кВт·ч на записи i
 *   заряд в литрах (эквивалент) = затраты на заряд / цена топлива
 *   расход, л/100 км (с электро) = (литры + эквивалент заряда) × 100 / км
 *
 * Итоги по фактическим оплатам — суммы чеков (fuelSum, elecSum) и ремонтов.
 */
(function (root) {
  'use strict';

  function num(v) {
    const n = typeof v === 'number' ? v : parseFloat(String(v).replace(',', '.'));
    return Number.isFinite(n) ? n : 0;
  }

  function sortEvents(events) {
    return events
      .map((e, i) => ({ e, i }))
      .sort((a, b) => num(a.e.odometer) - num(b.e.odometer)
        || String(a.e.date).localeCompare(String(b.e.date))
        || a.i - b.i)
      .map((x) => x.e);
  }

  // Литры и кВт·ч, добавленные записью, и остатки после неё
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
   * Считает отрезки между соседними записями.
   * Отрезок с нулевым/отрицательным пробегом или отрицательным расходом помечается invalid
   * и в итоги не попадает (обычно это ошибка ввода одного из показаний).
   */
  function computeSegments(events) {
    const list = sortEvents(events);
    const segments = [];
    for (let i = 0; i < list.length - 1; i++) {
      const a = list[i];
      const b = list[i + 1];
      const st = afterState(a);
      const km = num(b.odometer) - num(a.odometer);
      const fuelL = st.fuelAfter - num(b.fuelLeftBefore);
      const elecKwh = st.elecAfter - num(b.elecLeftBefore);
      const fuelPrice = num(a.fuelPrice);
      const elecPrice = num(a.elecPrice);
      const fuelCost = fuelL * fuelPrice;
      const elecCost = elecKwh * elecPrice;
      const elecLiters = fuelPrice > 0 ? elecCost / fuelPrice : 0;

      const problems = [];
      if (km <= 0) problems.push('пробег ≤ 0');
      if (fuelL < 0) problems.push('отрицательный расход топлива');
      if (elecKwh < 0) problems.push('отрицательный расход заряда');
      const valid = problems.length === 0;

      segments.push({
        from: a.id,
        to: b.id,
        fromDate: a.date,
        toDate: b.date,
        station: a.station,
        km,
        fuelL,
        elecKwh,
        fuelCost,
        elecCost,
        elecLiters,
        litersPer100: valid ? ((fuelL + elecLiters) * 100) / km : null,
        fuelPer100: valid ? (fuelL * 100) / km : null,
        kwhPer100: valid ? (elecKwh * 100) / km : null,
        tengePerKm: valid ? (fuelCost + elecCost) / km : null,
        valid,
        problems,
      });
    }
    return segments;
  }

  /**
   * Итоги:
   *  paidFuel, paidElec, paidRepairs — фактически оплаченные суммы
   *  km — пробег за период (сумма отрезков без ошибок)
   *  costPerKm — фактические затраты на км: (топливо + электро + ремонты) / пробег
   *  consumedPerKm — расчётные затраты по расходу (без ремонтов)
   *  litersPer100 — средний расход л/100 км с учётом заряда, переведённого в литры
   */
  function totals(events, repairs, segments) {
    const list = sortEvents(events);
    const paidFuel = list.reduce((s, e) => s + num(e.fuelSum), 0);
    const paidElec = list.reduce((s, e) => s + num(e.elecSum), 0);
    const paidRepairs = (repairs || []).reduce((s, r) => s + num(r.cost), 0);

    const ok = segments.filter((s) => s.valid);
    const km = ok.reduce((s, x) => s + x.km, 0);
    const fuelL = ok.reduce((s, x) => s + x.fuelL, 0);
    const elecKwh = ok.reduce((s, x) => s + x.elecKwh, 0);
    const elecLiters = ok.reduce((s, x) => s + x.elecLiters, 0);
    const consumedFuelCost = ok.reduce((s, x) => s + x.fuelCost, 0);
    const consumedElecCost = ok.reduce((s, x) => s + x.elecCost, 0);

    const odoSpan = list.length > 1
      ? num(list[list.length - 1].odometer) - num(list[0].odometer)
      : 0;

    return {
      km,
      odoSpan,
      paidFuel,
      paidElec,
      paidRepairs,
      paidTotal: paidFuel + paidElec + paidRepairs,
      costPerKm: odoSpan > 0 ? (paidFuel + paidElec + paidRepairs) / odoSpan : null,
      fuelPaidPerKm: odoSpan > 0 ? (paidFuel + paidElec) / odoSpan : null,
      repairsPerKm: odoSpan > 0 ? paidRepairs / odoSpan : null,
      consumedPerKm: km > 0 ? (consumedFuelCost + consumedElecCost) / km : null,
      fuelL,
      elecKwh,
      elecLiters,
      litersPer100: km > 0 ? ((fuelL + elecLiters) * 100) / km : null,
      fuelPer100: km > 0 ? (fuelL * 100) / km : null,
      kwhPer100: km > 0 ? (elecKwh * 100) / km : null,
      invalidSegments: segments.filter((s) => !s.valid).length,
    };
  }

  const api = { computeSegments, totals, afterState, sortEvents };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.FuelCalc = api;
})(typeof window !== 'undefined' ? window : globalThis);
