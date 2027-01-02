/*
 * Синхронизация журнала с OneDrive через Microsoft Graph.
 * Файл лежит в папке приложения OneDrive (approot), доступ только к нему.
 * Данные в браузере (localStorage) — основная копия; OneDrive — облачная.
 */
(function (root) {
  'use strict';

  const GRAPH = 'https://graph.microsoft.com/v1.0/me/drive/special/approot:/';
  let msal = null;
  let account = null;

  function cfg() { return root.APP_CONFIG || {}; }

  function isConfigured() { return !!cfg().clientId && typeof root.msal !== 'undefined'; }

  // Адрес возврата должен точно совпадать с зарегистрированным в Azure.
  // Сайт на GitHub Pages возвращаем на index.html, даже если страница открыта без него (…/lynk-journal/).
  function redirectUriFor(loc) {
    if (loc.origin === 'https://aomirgali.github.io') return 'https://aomirgali.github.io/lynk-journal/index.html';
    return loc.origin + loc.pathname;
  }

  async function init() {
    if (!isConfigured()) return { configured: false };
    msal = new root.msal.PublicClientApplication({
      auth: {
        clientId: cfg().clientId,
        authority: cfg().authority,
        redirectUri: redirectUriFor(root.location),
      },
      cache: { cacheLocation: 'localStorage' },
    });
    await msal.initialize();
    // Возврат после входа по перенаправлению
    const redirect = await msal.handleRedirectPromise().catch(() => null);
    if (redirect && redirect.account) msal.setActiveAccount(redirect.account);
    account = msal.getActiveAccount() || msal.getAllAccounts()[0] || null;
    if (account) msal.setActiveAccount(account);
    return { configured: true, connected: !!account, account: account && account.username };
  }

  async function connect() {
    if (!msal) throw new Error('OneDrive не настроен: укажите clientId в js/config.js');
    await msal.loginRedirect({ scopes: cfg().scopes });
  }

  function disconnect() {
    if (!msal) return;
    const acc = msal.getActiveAccount();
    account = null;
    msal.clearCache(acc ? { account: acc } : undefined);
  }

  async function token() {
    if (!account) throw new Error('Не подключено к OneDrive');
    try {
      const r = await msal.acquireTokenSilent({ scopes: cfg().scopes, account });
      return r.accessToken;
    } catch (e) {
      await msal.acquireTokenRedirect({ scopes: cfg().scopes, account });
      throw new Error('Требуется повторный вход');
    }
  }

  const url = () => GRAPH + encodeURIComponent(cfg().fileName) + ':/content';

  /** Читает журнал из OneDrive. Возвращает null, если файла ещё нет. */
  async function download() {
    const t = await token();
    const res = await fetch(url(), { headers: { Authorization: 'Bearer ' + t } });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error('OneDrive: ошибка чтения ' + res.status);
    return res.json();
  }

  /** Записывает журнал в OneDrive (перезаписывает файл целиком). */
  async function upload(data) {
    const t = await token();
    const res = await fetch(url(), {
      method: 'PUT',
      headers: { Authorization: 'Bearer ' + t, 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
    if (!res.ok) throw new Error('OneDrive: ошибка записи ' + res.status);
    return res.json();
  }

  root.JournalSync = {
    init, connect, disconnect, download, upload, isConfigured,
    get connected() { return !!account; },
    get account() { return account && account.username; },
  };
})(typeof window !== 'undefined' ? window : globalThis);
