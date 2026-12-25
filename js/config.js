/*
 * Настройки подключения к OneDrive.
 * Вставьте Application (client) ID, полученный при регистрации приложения в Microsoft Entra ID.
 * См. README.md, раздел «Регистрация в Azure».
 */
window.APP_CONFIG = {
  // Application (client) ID из Azure. Пока пусто — OneDrive отключён, данные хранятся в браузере.
  clientId: '0a9dd1af-045b-4b7d-b12e-f0cb1282f593',
  // Authority: 'consumers' — личные аккаунты Microsoft (OneDrive). Для рабочих — 'common'.
  authority: 'https://login.microsoftonline.com/consumers',
  // Файл в папке приложения OneDrive (/Приложения/<имя приложения>/)
  fileName: 'lynk-journal.json',
  scopes: ['Files.ReadWrite.AppFolder'],
};
