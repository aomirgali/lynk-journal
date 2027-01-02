// Шифрование журнала паролем (Web Crypto API, встроено в браузер).
// Ключ: PBKDF2-SHA256, 600 000 итераций, случайная соль 16 байт на каждое сохранение.
// Данные: AES-GCM 256 бит, случайный вектор 12 байт на каждое сохранение.
// Пароль нигде не хранится: ни в localStorage, ни в OneDrive. Без пароля данные не открыть.
(function (root) {
  'use strict';

  const FORMAT = 'AES-GCM-PBKDF2';
  const ITER = 600000;
  // Допустимый диапазон итераций из файла (защита от зависания и отказа в обслуживании)
  const MIN_ITER = 100000;
  const MAX_ITER = 2000000;
  const enc = new TextEncoder();
  const dec = new TextDecoder();

  const toB64 = (bytes) => {
    let s = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) s += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    return btoa(s);
  };
  const fromB64 = (str) => Uint8Array.from(atob(str), (c) => c.charCodeAt(0));

  async function deriveKey(passphrase, salt, iterations) {
    const base = await crypto.subtle.importKey('raw', enc.encode(passphrase), 'PBKDF2', false, ['deriveKey']);
    return crypto.subtle.deriveKey(
      { name: 'PBKDF2', salt, iterations, hash: 'SHA-256' },
      base,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt']
    );
  }

  /** Есть ли у объекта зашифрованный вид (то, что лежит в файле или хранилище). */
  function isEnvelope(o) {
    return !!o && o.format === FORMAT && typeof o.data === 'string';
  }

  /** Шифрует объект (журнал) паролем. Возвращает конверт, который можно сохранить как JSON. */
  async function encrypt(obj, passphrase) {
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const key = await deriveKey(passphrase, salt, ITER);
    const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(JSON.stringify(obj)));
    return {
      format: FORMAT,
      version: 1,
      iterations: ITER,
      salt: toB64(salt),
      iv: toB64(iv),
      data: toB64(new Uint8Array(data)),
    };
  }

  /** Открывает конверт паролем. Неверный пароль → понятная ошибка. */
  async function decrypt(env, passphrase) {
    if (!isEnvelope(env)) throw new Error('Данные не зашифрованы');
    // Проверяем параметры из файла до работы PBKDF2: повреждённый конверт не должен вешать вкладку
    const iterations = env.iterations === undefined ? ITER : env.iterations;
    if (env.version !== undefined && env.version !== 1) throw new Error('Неизвестная версия шифрования');
    if (!Number.isInteger(iterations) || iterations < MIN_ITER || iterations > MAX_ITER) {
      throw new Error('Повреждённые данные: недопустимое число итераций');
    }
    let salt, iv, cipher;
    try {
      salt = fromB64(env.salt);
      iv = fromB64(env.iv);
      cipher = fromB64(env.data);
    } catch (e) {
      throw new Error('Повреждённые данные: не читается base64');
    }
    if (salt.length !== 16 || iv.length !== 12) throw new Error('Повреждённые данные: неверный размер соли или IV');
    try {
      const key = await deriveKey(passphrase, salt, iterations);
      const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, cipher);
      return JSON.parse(dec.decode(plain));
    } catch (e) {
      throw new Error('Неверный пароль или повреждённые данные');
    }
  }

  root.Vault = { isEnvelope, encrypt, decrypt, FORMAT };
})(typeof window !== 'undefined' ? window : globalThis);
