const { app, BrowserWindow, ipcMain, Menu, safeStorage } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');

const VALID_AI_PROVIDERS = new Set(['openai', 'anthropic', 'gemini', 'groq', 'openrouter']);
const AI_SECRETS_FILENAME = 'ai-secrets.enc';

let mainWindow = null;

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 1024,
    minHeight: 700,
    title: 'Calculadora de Carga Térmica HVAC',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true
    },
    autoHideMenuBar: false
  });

  const isDev = process.env.NODE_ENV === 'development' || Boolean(process.env.VITE_DEV_SERVER_URL);

  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

  mainWindow.webContents.on('will-navigate', (event, navigationUrl) => {
    try {
      const parsed = new URL(navigationUrl);
      if (isDev && process.env.VITE_DEV_SERVER_URL) {
        const devOrigin = new URL(process.env.VITE_DEV_SERVER_URL).origin;
        if (parsed.origin === devOrigin) return;
      } else if (parsed.protocol === 'file:') {
        return;
      }
    } catch {
      // Invalid URL blocked
    }
    event.preventDefault();
  });

  if (isDev && process.env.VITE_DEV_SERVER_URL) {
    mainWindow.loadURL(process.env.VITE_DEV_SERVER_URL);
    mainWindow.webContents.openDevTools();
  } else {
    mainWindow.loadFile(path.join(__dirname, '../dist/index.html'));
  }

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

ipcMain.handle('get-app-version', () => {
  return app.getVersion();
});

function assertTrustedIpcSender(event) {
  if (!mainWindow || mainWindow.isDestroyed()) {
    throw new Error('Untrusted IPC sender: main window unavailable');
  }
  if (!event || !event.sender || event.sender.id !== mainWindow.webContents.id) {
    throw new Error('Untrusted IPC sender');
  }
  if (
    event.senderFrame &&
    mainWindow.webContents.mainFrame &&
    event.senderFrame.routingId !== mainWindow.webContents.mainFrame.routingId
  ) {
    throw new Error('Untrusted IPC frame');
  }

  const senderUrl = event.senderFrame?.url || event.sender.getURL() || '';
  let parsed;
  try {
    parsed = new URL(senderUrl);
  } catch {
    throw new Error('Untrusted IPC sender URL');
  }

  const isDev = process.env.NODE_ENV === 'development' || Boolean(process.env.VITE_DEV_SERVER_URL);
  if (isDev && process.env.VITE_DEV_SERVER_URL) {
    const devOrigin = new URL(process.env.VITE_DEV_SERVER_URL).origin;
    if (parsed.origin === devOrigin) return;
  }
  if (parsed.protocol === 'file:') {
    return;
  }
  throw new Error('Untrusted IPC sender origin');
}

function assertValidAiProvider(provider) {
  if (typeof provider !== 'string' || !VALID_AI_PROVIDERS.has(provider)) {
    throw new Error(`Invalid AI provider: ${String(provider)}`);
  }
  return provider;
}

function getSecretsFilePath() {
  return path.join(app.getPath('userData'), AI_SECRETS_FILENAME);
}

function readEncryptedSecrets() {
  const secretsPath = getSecretsFilePath();
  if (!fs.existsSync(secretsPath)) {
    return Object.create(null);
  }
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error('Electron safeStorage encryption is unavailable');
  }
  const encryptedBuffer = fs.readFileSync(secretsPath);
  if (!encryptedBuffer || encryptedBuffer.length === 0) {
    return Object.create(null);
  }
  const decrypted = safeStorage.decryptString(encryptedBuffer);
  const parsed = JSON.parse(decrypted);
  const store = Object.create(null);
  if (parsed && typeof parsed === 'object') {
    const keys = Object.keys(parsed);
    for (const provider of VALID_AI_PROVIDERS) {
      if (keys.includes(provider) && typeof parsed[provider] === 'string' && parsed[provider].trim().length > 0) {
        store[provider] = parsed[provider].trim();
      }
    }
  }
  return store;
}

function writeEncryptedSecrets(store) {
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error('Electron safeStorage encryption is unavailable');
  }
  const secretsPath = getSecretsFilePath();
  const dir = path.dirname(secretsPath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const serializable = {};
  for (const provider of VALID_AI_PROVIDERS) {
    if (typeof store[provider] === 'string' && store[provider].trim().length > 0) {
      serializable[provider] = store[provider].trim();
    }
  }
  const encryptedBuffer = safeStorage.encryptString(JSON.stringify(serializable));
  fs.writeFileSync(secretsPath, encryptedBuffer, { mode: 0o600 });
  try {
    fs.chmodSync(secretsPath, 0o600);
  } catch {
    // chmod may be a no-op on Windows
  }
}

ipcMain.handle('ai-secrets-status', (event) => {
  assertTrustedIpcSender(event);
  const available = safeStorage.isEncryptionAvailable();
  if (!available) {
    return { available: false, providers: [] };
  }
  try {
    const store = readEncryptedSecrets();
    return {
      available: true,
      providers: Array.from(VALID_AI_PROVIDERS).filter((provider) => Boolean(store[provider]))
    };
  } catch {
    return { available, providers: [] };
  }
});

ipcMain.handle('ai-secrets-get', (event, provider) => {
  assertTrustedIpcSender(event);
  const validProvider = assertValidAiProvider(provider);
  if (!safeStorage.isEncryptionAvailable()) {
    return null;
  }
  const store = readEncryptedSecrets();
  return store[validProvider] || null;
});

ipcMain.handle('ai-secrets-set', (event, payload, maybeApiKey) => {
  assertTrustedIpcSender(event);
  const provider = typeof payload === 'string' ? payload : payload?.provider;
  const apiKey = typeof payload === 'string' ? maybeApiKey : payload?.apiKey;
  const validProvider = assertValidAiProvider(provider);
  if (typeof apiKey !== 'string' || apiKey.trim().length === 0) {
    throw new Error('API key must be a non-empty string');
  }
  const store = readEncryptedSecrets();
  store[validProvider] = apiKey.trim();
  writeEncryptedSecrets(store);
  return { success: true };
});

ipcMain.handle('ai-secrets-delete', (event, provider) => {
  assertTrustedIpcSender(event);
  const validProvider = assertValidAiProvider(provider);
  const secretsPath = getSecretsFilePath();
  if (!fs.existsSync(secretsPath)) {
    return { success: true };
  }
  const store = readEncryptedSecrets();
  delete store[validProvider];
  writeEncryptedSecrets(store);
  return { success: true };
});

ipcMain.handle('save-copyright-report', async (event, report) => {
  try {
    const userDataPath = app.getPath('userData');
    const reportsDir = path.join(userDataPath, 'copyrightReports');
    if (!fs.existsSync(reportsDir)) {
      fs.mkdirSync(reportsDir, { recursive: true });
    }
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    const filename = path.join(reportsDir, `copyright-report-${timestamp}.json`);
    const content = JSON.stringify(report, null, 2);
    fs.writeFileSync(filename, content, { encoding: 'utf8' });
    return { success: true, filename };
  } catch (error) {
    return { success: false, error: error.message };
  }
});

const setApplicationMenu = () => {
  const isMac = process.platform === 'darwin';
  const template = [
    // { role: 'appMenu' }
    ...(isMac ? [{
      label: app.name,
      submenu: [
        { role: 'about' },
        { type: 'separator' },
        { role: 'services' },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' }
      ]
    }] : []),
    // { role: 'fileMenu' }
    {
      label: 'File',
      submenu: [
        isMac ? { role: 'close' } : { role: 'quit' }
      ]
    },
    // { role: 'editMenu' }
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        ...(isMac ? [
          { role: 'pasteAndMatchStyle' },
          { role: 'delete' },
          { role: 'selectAll' },
          { role: 'speak' }
        ] : [
          { role: 'delete' },
          { role: 'selectAll' }
        ])
      ]
    },
    // { role: 'viewMenu' }
    {
      label: 'View',
      submenu: [
        { role: 'reload' },
        { role: 'forceReload' },
        { role: 'toggleDevTools' },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' }
      ]
    },
    // { role: 'windowMenu' }
    {
      label: 'Window',
      submenu: [
        { role: 'minimize' },
        { role: 'zoom' },
        ...(isMac ? [
          { role: 'front' },
          { role: 'hide' },
          { role: 'hideOthers' },
          { role: 'unhide' }
        ] : [
          { role: 'close' }
        ])
      ]
    },
    {
      label: 'Legal',
      submenu: [
        {
          label: 'Report Copyright Issue',
          click: () => {
            mainWindow?.webContents.send('show-copyright-report');
          }
        }
      ]
    },
    // { role: 'helpMenu' }
    {
      label: 'Help',
      submenu: [
        {
          label: 'Learn More',
          click: async () => {
            const { shell } = require('electron');
            await shell.openExternal('https://electronjs.org');
          }
        }
      ]
    }
  ];
  const menu = Menu.buildFromTemplate(template);
  Menu.setApplicationMenu(menu);
};

app.whenReady().then(() => {
  createWindow();
  setApplicationMenu();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
