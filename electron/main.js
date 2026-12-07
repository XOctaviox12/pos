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

ipcMain.handle('printer:receipt', async (_e, receipt, target, columns) => {
  await printer.printReceipt(receipt, target, { cols: columns });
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

// Almacenamiento local del catálogo. La UI solo puede invocar estas operaciones tipadas;
// nunca recibe acceso directo a SQL ni a la conexión SQLite.
function requireText(value, field) {
  if (typeof value !== 'string' || value.length === 0 || value.length > 500) {
    throw new TypeError(`Dato inválido: ${field}`);
  }
  return value;
}
function requireRecord(value, field) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError(`Dato inválido: ${field}`);
  return value;
}

ipcMain.handle('catalog:read', (_event, organizationId, branchId) =>
  localdb.catalogRead(requireText(organizationId, 'organizationId'), requireText(branchId, 'branchId')),
);
ipcMain.handle('catalog:saveCategory', (_event, category, baseUpdatedAt) =>
  localdb.catalogSaveCategory(requireRecord(category, 'category'), baseUpdatedAt ?? null),
);
ipcMain.handle('catalog:saveProduct', (_event, product, branchId, baseUpdatedAt, basePriceUpdatedAt) =>
  localdb.catalogSaveProduct(
    requireRecord(product, 'product'),
    requireText(branchId, 'branchId'),
    baseUpdatedAt ?? null,
    basePriceUpdatedAt ?? null,
  ),
);
ipcMain.handle('catalog:deactivateCategory', (_event, category, baseUpdatedAt) =>
  localdb.catalogDeactivateCategory(requireRecord(category, 'category'), requireText(baseUpdatedAt, 'baseUpdatedAt')),
);
ipcMain.handle('catalog:deactivateProduct', (_event, product, branchId, baseUpdatedAt, basePriceUpdatedAt) =>
  localdb.catalogDeactivateProduct(
    requireRecord(product, 'product'),
    requireText(branchId, 'branchId'),
    requireText(baseUpdatedAt, 'baseUpdatedAt'),
    basePriceUpdatedAt ?? null,
  ),
);
ipcMain.handle('catalog:pending', (_event, organizationId) =>
  localdb.catalogPending(requireText(organizationId, 'organizationId')),
);
ipcMain.handle('catalog:removePending', (_event, id) => localdb.catalogRemovePending(requireText(id, 'id')));
ipcMain.handle('catalog:mergeRemote', (_event, categories, products, prices) => {
  if (![categories, products, prices].every(Array.isArray))
    throw new TypeError('El lote remoto debe contener arreglos.');
  return localdb.catalogMergeRemote(categories, products, prices);
});

function requireSale(sale) {
  requireRecord(sale, 'sale');
  if (!Array.isArray(sale.items) || sale.items.length < 1 || sale.items.length > 200) {
    throw new TypeError('La venta debe contener de 1 a 200 partidas.');
  }
  requireText(sale.sale_id, 'sale_id');
  requireText(sale.organization_id, 'organization_id');
  requireText(sale.branch_id, 'branch_id');
  requireText(sale.created_at, 'created_at');
  if (!['cash', 'card', 'transfer'].includes(sale.payment_method)) throw new TypeError('Forma de pago inválida.');
  for (const field of ['total_cents', 'received_cents', 'change_cents']) {
    if (!Number.isSafeInteger(sale[field]) || sale[field] < 0) throw new TypeError(`Importe inválido: ${field}`);
  }
  for (const item of sale.items) {
    requireRecord(item, 'item');
    requireText(item.product_id, 'product_id');
    requireText(item.product_name, 'product_name');
    requireText(item.unit, 'unit');
    requireText(item.price_updated_at, 'price_updated_at');
    requireText(item.product_updated_at, 'product_updated_at');
    for (const field of ['quantity_milli', 'unit_price_cents', 'total_cents']) {
      if (!Number.isSafeInteger(item[field]) || item[field] < 0) throw new TypeError(`Partida inválida: ${field}`);
    }
  }
  return sale;
}

function requireSaleDraft(draft) {
  requireRecord(draft, 'draft');
  if (!Array.isArray(draft.items) || draft.items.length < 1 || draft.items.length > 200) {
    throw new TypeError('La venta en espera debe contener de 1 a 200 partidas.');
  }
  for (const field of ['id', 'organization_id', 'branch_id', 'saved_at']) requireText(draft[field], field);
  if (!Number.isSafeInteger(draft.estimated_total_cents) || draft.estimated_total_cents < 0)
    throw new TypeError('Total estimado inválido.');
  for (const item of draft.items) {
    requireRecord(item, 'draft item');
    for (const field of ['product_id', 'product_name', 'unit', 'price_updated_at', 'product_updated_at'])
      requireText(item[field], field);
    if (!Number.isInteger(item.quantity_precision) || item.quantity_precision < 0 || item.quantity_precision > 3)
      throw new TypeError('Precisión de cantidad inválida.');
    if (!Number.isSafeInteger(item.quantity_milli) || item.quantity_milli <= 0)
      throw new TypeError('Cantidad inválida.');
    if (!Number.isSafeInteger(item.unit_price_cents) || item.unit_price_cents < 0)
      throw new TypeError('Precio inválido.');
  }
  return draft;
}

ipcMain.handle('sales:local:create', (_event, sale) => localdb.saleCreate(requireSale(sale)));
ipcMain.handle('sales:local:pending', (_event, organizationId, branchId) =>
  localdb.salePending(requireText(organizationId, 'organizationId'), requireText(branchId, 'branchId')),
);
ipcMain.handle('sales:local:list', (_event, organizationId, branchId) =>
  localdb.saleList(requireText(organizationId, 'organizationId'), requireText(branchId, 'branchId')),
);
ipcMain.handle('sales:local:synced', (_event, saleId, total, change) => {
  if (!Number.isSafeInteger(total) || !Number.isSafeInteger(change)) throw new TypeError('Importe de venta inválido.');
  return localdb.saleMarkSynced(requireText(saleId, 'saleId'), total, change);
});
ipcMain.handle('sales:local:conflict', (_event, saleId, error) =>
  localdb.saleMarkConflict(requireText(saleId, 'saleId'), requireText(error, 'error')),
);
ipcMain.handle('sales:local:discard', (_event, saleId) => localdb.saleDiscard(requireText(saleId, 'saleId')));
ipcMain.handle('sales:draft:save', (_event, draft) => localdb.saleDraftSave(requireSaleDraft(draft)));
ipcMain.handle('sales:draft:list', (_event, organizationId, branchId) =>
  localdb.saleDraftList(requireText(organizationId, 'organizationId'), requireText(branchId, 'branchId')),
);
ipcMain.handle('sales:draft:delete', (_event, id, organizationId, branchId) =>
  localdb.saleDraftDelete(
    requireText(id, 'id'),
    requireText(organizationId, 'organizationId'),
    requireText(branchId, 'branchId'),
  ),
);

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
