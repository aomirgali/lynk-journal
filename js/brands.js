// Справочник марок и моделей: подсказки в форме машины, автоподстановка и логотипы.
// Логотипы берутся из открытого каталога Simple Icons (CDN jsDelivr). Наружу уходит
// только название марки, никаких данных о машине или владельце.
(function () {
  const LOGO_CDN = 'https://cdn.jsdelivr.net/npm/simple-icons@latest/icons/';

  // slug — имя логотипа в каталоге (null — логотипа нет, покажем буквенный значок)
  // models: [название, тип двигателя по умолчанию или null]
  const BRANDS = [
    { name: 'Lynk & Co', slug: null, models: [['01', 'hybrid'], ['02', 'hybrid'], ['03', 'hybrid'], ['05', 'hybrid'], ['06', 'hybrid'], ['08', 'hybrid'], ['09', 'hybrid']] },
    { name: 'Volvo', slug: 'volvo', models: [['XC90', 'petrol'], ['XC60', 'petrol'], ['XC40', 'petrol'], ['XC40 Recharge', 'electric'], ['S90', 'petrol'], ['V90', 'petrol'], ['C40 Recharge', 'electric']] },
    { name: 'Toyota', slug: 'toyota', models: [['Camry', 'hybrid'], ['RAV4', 'hybrid'], ['Land Cruiser', 'diesel'], ['Prado', 'diesel'], ['Corolla', 'hybrid']] },
    { name: 'BMW', slug: 'bmw', models: [['X5', 'diesel'], ['X3', 'diesel'], ['X5 xDrive45e', 'hybrid'], ['3 Series', 'petrol'], ['i4', 'electric']] },
    { name: 'Mercedes-Benz', slug: 'mercedes', models: [['GLE', 'diesel'], ['E-Class', 'petrol'], ['S-Class', 'petrol'], ['EQS', 'electric']] },
    { name: 'Audi', slug: 'audi', models: [['Q7', 'diesel'], ['Q5', 'petrol'], ['A6', 'petrol'], ['Q4 e-tron', 'electric']] },
    { name: 'Hyundai', slug: 'hyundai', models: [['Tucson', 'petrol'], ['Santa Fe', 'diesel'], ['Ioniq 5', 'electric']] },
    { name: 'Kia', slug: 'kia', models: [['Sportage', 'petrol'], ['Sorento', 'diesel'], ['EV6', 'electric']] },
    { name: 'Chevrolet', slug: 'chevrolet', models: [['Cruze', 'petrol'], ['Tahoe', 'petrol'], ['Niva', 'petrol']] },
    { name: 'Tesla', slug: 'tesla', models: [['Model 3', 'electric'], ['Model Y', 'electric'], ['Model S', 'electric'], ['Model X', 'electric']] },
    { name: 'Ford', slug: 'ford', models: [['Focus', 'petrol'], ['Kuga', 'petrol'], ['Explorer', 'petrol']] },
    { name: 'Skoda', slug: 'skoda', models: [['Octavia', 'petrol'], ['Kodiaq', 'petrol'], ['Superb', 'petrol']] },
    { name: 'Renault', slug: 'renault', models: [['Duster', 'petrol'], ['Logan', 'petrol'], ['Megane', 'petrol']] },
    { name: 'Peugeot', slug: 'peugeot', models: [['3008', 'diesel'], ['208', 'petrol']] },
    { name: 'Nissan', slug: 'nissan', models: [['X-Trail', 'petrol'], ['Qashqai', 'petrol'], ['Leaf', 'electric']] },
    { name: 'Honda', slug: 'honda', models: [['CR-V', 'petrol'], ['Accord', 'hybrid']] },
    { name: 'Mazda', slug: 'mazda', models: [['CX-5', 'petrol'], ['CX-9', 'petrol']] },
    { name: 'Mitsubishi', slug: 'mitsubishi', models: [['Outlander', 'petrol'], ['Pajero', 'diesel']] },
    { name: 'Subaru', slug: 'subaru', models: [['Forester', 'petrol'], ['Outback', 'petrol']] },
    { name: 'Porsche', slug: 'porsche', models: [['Cayenne', 'petrol'], ['Macan', 'petrol'], ['Taycan', 'electric']] },
    { name: 'Land Rover', slug: 'landrover', models: [['Range Rover', 'diesel'], ['Discovery', 'diesel']] },
    { name: 'Jeep', slug: 'jeep', models: [['Grand Cherokee', 'petrol'], ['Wrangler', 'petrol']] },
    { name: 'Volkswagen', slug: 'volkswagen', models: [['Tiguan', 'petrol'], ['Touareg', 'diesel'], ['Passat', 'petrol']] },
    { name: 'Citroen', slug: 'citroen', models: [['C4', 'petrol'], ['Berlingo', 'diesel']] },
    { name: 'Opel', slug: 'opel', models: [['Astra', 'petrol'], ['Mokka', 'petrol']] },
    { name: 'Fiat', slug: 'fiat', models: [['Ducato', 'diesel'], ['500', 'petrol']] },
    { name: 'Lada', slug: 'lada', models: [['Vesta', 'petrol'], ['Granta', 'petrol'], ['Niva Legend', 'petrol']] },
    { name: 'Geely', slug: null, models: [['Coolray', 'petrol'], ['Monjaro', 'petrol'], ['Atlas', 'petrol']] },
    { name: 'Haval', slug: null, models: [['H6', 'petrol'], ['Jolion', 'petrol']] },
    { name: 'Chery', slug: null, models: [['Tiggo 7', 'petrol'], ['Tiggo 8', 'petrol']] },
    { name: 'BYD', slug: null, models: [['Song Plus', 'hybrid'], ['Han', 'electric'], ['Tang', 'hybrid']] },
  ];

  const norm = (s) => String(s || '').trim().replace(/\s+/g, ' ').toLowerCase();

  // Найти марку по названию (без учёта регистра и пробелов)
  function findBrand(make) {
    const n = norm(make);
    return BRANDS.find((b) => norm(b.name) === n) || null;
  }

  // Найти модель в марке: возвращает { name, engine } или null
  function findModel(make, model) {
    const b = findBrand(make);
    if (!b) return null;
    const n = norm(model);
    const m = b.models.find(([name]) => norm(name) === n);
    return m ? { name: m[0], engine: m[1] } : null;
  }


  // Периоды поколений по модельному году. Если год — переходный, границы выбраны по началу выпуска нового кузова.
  const GENERATIONS = {
    'lynk & co|01': [[2017, 2023, '1-е поколение'], [2024, 9999, '2-е поколение']],
    'lynk & co|08': [[2023, 9999, '1-е поколение']],
    'lynk & co|09': [[2021, 9999, '1-е поколение']],
    'toyota|rav4': [[1994, 2000, '1-е поколение (XA10)'], [2000, 2005, '2-е поколение (XA20)'], [2005, 2012, '3-е поколение (XA30)'], [2012, 2018, '4-е поколение (XA40)'], [2018, 2024, '5-е поколение (XA50)'], [2025, 9999, '6-е поколение (XA60)']],
    'toyota|camry': [[2006, 2011, '6-е поколение (XV40)'], [2011, 2017, '7-е поколение (XV50)'], [2017, 2023, '8-е поколение (XV70)'], [2024, 9999, '9-е поколение (XV80)']],
    'toyota|land cruiser': [[1998, 2007, 'J100'], [2007, 2021, 'J200'], [2021, 9999, 'J300']],
    'toyota|prado': [[2002, 2009, 'J120'], [2009, 2023, 'J150'], [2023, 9999, 'J250']],
    'toyota|corolla': [[2006, 2013, '10-е поколение (E140/E150)'], [2013, 2018, '11-е поколение (E170)'], [2018, 9999, '12-е поколение (E210)']],
    'volvo|xc90': [[2002, 2014, '1-е поколение'], [2015, 9999, '2-е поколение']],
    'volvo|xc60': [[2008, 2017, '1-е поколение'], [2017, 9999, '2-е поколение']],
    'bmw|x5': [[1999, 2006, 'E53'], [2006, 2013, 'E70'], [2013, 2018, 'F15'], [2018, 9999, 'G05']],
    'bmw|x3': [[2003, 2010, 'E83'], [2010, 2017, 'F25'], [2017, 2024, 'G01'], [2024, 9999, 'G45']],
    'bmw|3 series': [[2005, 2012, 'E90'], [2012, 2018, 'F30'], [2018, 9999, 'G20']],
    'mercedes-benz|gle': [[2015, 2019, 'W166'], [2019, 9999, 'V167']],
    'mercedes-benz|e-class': [[2016, 2023, 'W213'], [2023, 9999, 'W214']],
    'mercedes-benz|s-class': [[2013, 2020, 'W222'], [2020, 9999, 'W223']],
    'audi|q7': [[2005, 2015, '4L'], [2015, 9999, '4M']],
    'audi|q5': [[2008, 2017, '8R'], [2017, 9999, 'FY']],
    'audi|a6': [[2011, 2018, 'C7'], [2018, 9999, 'C8']],
    'hyundai|tucson': [[2004, 2009, 'JM'], [2009, 2015, 'LM'], [2015, 2020, 'TL'], [2020, 9999, 'NX4']],
    'hyundai|santa fe': [[2000, 2006, 'SM'], [2006, 2012, 'CM'], [2012, 2018, 'DM'], [2018, 2023, 'TM'], [2023, 9999, 'MX5']],
    'kia|sportage': [[1993, 2004, '1-е поколение'], [2004, 2010, '2-е поколение'], [2010, 2015, '3-е поколение'], [2015, 2021, '4-е поколение'], [2021, 9999, '5-е поколение (NQ5)']],
    'kia|sorento': [[2002, 2009, '1-е поколение'], [2009, 2014, '2-е поколение'], [2014, 2020, '3-е поколение'], [2020, 9999, '4-е поколение (MQ4)']],
    'ford|focus': [[1998, 2004, 'Mk1'], [2004, 2010, 'Mk2'], [2010, 2018, 'Mk3'], [2018, 9999, 'Mk4']],
    'ford|kuga': [[2008, 2012, '1-е поколение'], [2012, 2019, '2-е поколение'], [2019, 9999, '3-е поколение']],
    'skoda|octavia': [[1996, 2004, '1-е поколение'], [2004, 2013, '2-е поколение'], [2012, 2020, '3-е поколение'], [2019, 9999, '4-е поколение']],
    'skoda|kodiaq': [[2016, 2023, '1-е поколение'], [2023, 9999, '2-е поколение']],
    'nissan|x-trail': [[2000, 2007, 'T30'], [2007, 2013, 'T31'], [2013, 2021, 'T32'], [2021, 9999, 'T33']],
    'nissan|qashqai': [[2006, 2013, 'J10'], [2013, 2021, 'J11'], [2021, 9999, 'J12']],
    'mazda|cx-5': [[2012, 2017, 'KE'], [2017, 9999, 'KF']],
    'volkswagen|tiguan': [[2007, 2016, '1-е поколение (5N)'], [2016, 2024, '2-е поколение (AD1)'], [2024, 9999, '3-е поколение']],
    'volkswagen|passat': [[2005, 2010, 'B6'], [2010, 2014, 'B7'], [2014, 2023, 'B8'], [2023, 9999, 'B9']],
  };

  function generationOf(make, model, year) {
    const y = Number(year);
    if (!Number.isFinite(y) || y < 1900) return '';
    const key = norm(make) + '|' + norm(model);
    // Если интервалы пересекаются (граничный год), берём поколение, которое началось позже
    const matches = (GENERATIONS[key] || []).filter(([from, to]) => y >= from && y <= to);
    const entry = matches.sort((a, b) => b[0] - a[0])[0];
    return entry ? entry[2] + ` (${entry[0]}–${entry[1] === 9999 ? 'н.в.' : entry[1]})` : '';
  }

  // ---------- Поиск логотипа в интернете ----------
  // Порядок: 1) статический slug, 2) полный индекс Simple Icons, 3) Wikidata -> файл логотипа на Wikimedia Commons.
  // Результат кэшируется в браузере (localStorage), пустой результат тоже запоминается.
  const CACHE_KEY = 'lynk-logo-cache-v1';
  const SI_INDEX = 'https://cdn.jsdelivr.net/npm/simple-icons@latest/data/simple-icons.json';
  const slugify = (s) => norm(s).replace(/[^a-z0-9]/g, '');

  function readCache() {
    try { return JSON.parse(localStorage.getItem(CACHE_KEY) || '{}'); } catch (e) { return {}; }
  }
  function writeCache(c) {
    try { localStorage.setItem(CACHE_KEY, JSON.stringify(c)); } catch (e) { /* без кэша тоже работает */ }
  }

  // Ссылка из кэша или статического списка; undefined — ещё не искали, '' — не нашли
  function logoUrl(make) {
    const b = findBrand(make);
    if (b && b.slug) return LOGO_CDN + b.slug + '.svg';
    const cached = readCache()[norm(make)];
    return cached || null;
  }

  let siIndexPromise = null;
  function siIndex() {
    if (!siIndexPromise) {
      siIndexPromise = fetch(SI_INDEX).then((r) => (r.ok ? r.json() : [])).catch(() => []);
    }
    return siIndexPromise;
  }

  async function fetchJSON(url) {
    const r = await fetch(url);
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return r.json();
  }

  async function findInSimpleIcons(make) {
    const k = slugify(make);
    if (!k) return null;
    const idx = await siIndex();
    const hit = idx.find((i) => slugify(i.title) === k || slugify(i.slug) === k ||
      Object.values(i.aliases || {}).flat().some((a) => slugify(a) === k));
    return hit ? LOGO_CDN + hit.slug + '.svg' : null;
  }

  async function findInWikidata(make) {
    const q = encodeURIComponent(make);
    const sr = await fetchJSON('https://www.wikidata.org/w/api.php?action=wbsearchentities&search=' + q +
      '&language=en&format=json&origin=*&limit=6');
    const pick = (sr.search || []).find((c) => /car|automobile|vehicle|motor/i.test(c.description || ''));
    if (!pick) return null;
    const ent = await fetchJSON('https://www.wikidata.org/w/api.php?action=wbgetentities&ids=' + pick.id +
      '&props=claims&format=json&origin=*');
    const files = ((ent.entities[pick.id] || {}).claims || {}).P154 || [];
    const logo = files.map((x) => x.mainsnak.datavalue.value)
      .find((f) => !/truck|bus|marine|motorsport|racing|moto|bike/i.test(f));
    if (!logo) return null;
    return 'https://commons.wikimedia.org/wiki/Special:FilePath/' + encodeURIComponent(logo.replace(/ /g, '_')) + '?width=128';
  }

  // Главная функция: ищет логотип марки в интернете, возвращает ссылку или null
  async function lookupLogo(make) {
    const key = norm(make);
    if (!key) return null;
    const known = logoUrl(make);
    if (known) return known;
    const cache = readCache();
    if (key in cache) return cache[key] || null;
    let url = null;
    try { url = await findInSimpleIcons(make); } catch (e) { url = null; }
    if (!url) { try { url = await findInWikidata(make); } catch (e) { url = null; } }
    const fresh = readCache();
    fresh[key] = url || '';
    writeCache(fresh);
    return url;
  }

  window.Brands = {
    list: BRANDS.map((b) => b.name),
    findBrand,
    findModel,
    modelsOf: (make) => { const b = findBrand(make); return b ? b.models.map(([n]) => n) : []; },
    generationOf,
    logoUrl,
    lookupLogo,
  };
})();
