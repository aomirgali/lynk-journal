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

  // Ссылка на логотип марки или null (тогда показываем буквенный значок)
  function logoUrl(make) {
    const b = findBrand(make);
    return b && b.slug ? LOGO_CDN + b.slug + '.svg' : null;
  }

  window.Brands = {
    list: BRANDS.map((b) => b.name),
    findBrand,
    findModel,
    modelsOf: (make) => { const b = findBrand(make); return b ? b.models.map(([n]) => n) : []; },
    logoUrl,
  };
})();
