const { app, BrowserWindow, ipcMain } = require('electron');
const path = require('path');
const printer = require('./printer');
const localdb = require('./localdb');

const useDist = process.env.POS_DIST === '1' || app.isPackaged;
const DEV_URL = 'http://localhost:8100';

function createWindow() {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  if (useDist) {
    win.loadFile(path.join(__dirname, '..', 'www', 'index.html'));
  } else {
    win.loadURL(DEV_URL);
    win.webContents.openDevTools({ mode: 'detach' });
  }
}

ipcMain.handle('ping', () => ({
  ok: true,
  version: app.getVersion(),
  platform: process.platform,
  ts: new Date().toISOString(),
}));

// Impresión (prototipo A)
ipcMain.handle('printer:test', async (_e, target, opts) => {
  await printer.printTest(target, opts);
  return { ok: true };
});

ipcMain.handle('printer:openDrawer', async (_e, target) => {
  await printer.openDrawer(target);
  return { ok: true };
});

// Offline + sincronización (prototipo B)
async function syncNow() {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_ANON_KEY;
  if (!url || !key) throw new Error('Faltan SUPABASE_URL o SUPABASE_ANON_KEY');

  const batch = localdb.pendingBatch();
  if (batch.length === 0) return { received: 0, inserted: 0 };
  const ids = batch.map((b) => b.id);

  try {
    const res = await fetch(`${url}/rest/v1/rpc/sync_push`, {
      method: 'POST',
      headers: {
        apikey: key,
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ p_sales: batch.map((b) => JSON.parse(b.payload)) }),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${await res.text()}`);
    const result = await res.json();
    localdb.markSent(ids);
    return result;
  } catch (err) {
    localdb.markFailed(ids);
    throw new Error('Sincronización fallida: ' + err.message);
  }
}

ipcMain.handle('proto:createSale', (_e, totalCents) => localdb.createSale(totalCents));
ipcMain.handle('proto:stats', () => localdb.stats());
ipcMain.handle('proto:sync', () => syncNow());
ipcMain.handle('proto:requeue', () => {
  localdb.requeueAll();
  return localdb.stats();
});

app.whenReady().then(() => {
  localdb.init();
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
