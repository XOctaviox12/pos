import { Capacitor } from '@capacitor/core';

import { SalesSqliteStore } from './sales.sqlite-store';

export interface LocalSaleItem {
  product_id: string;
  product_name: string;
  sku: string;
  unit: string;
  quantity_milli: number;
  unit_price_cents: number;
  price_updated_at: string;
  product_updated_at: string;
  tax_id: string | null;
  tax_updated_at: string | null;
  tax_link_updated_at: string | null;
  total_cents: number;
}

export interface LocalSale {
  sale_id: string;
  organization_id: string;
  branch_id: string;
  cash_session_id: string | null;
  payment_method: 'cash' | 'card' | 'transfer';
  items: LocalSaleItem[];
  total_cents: number;
  received_cents: number;
  change_cents: number;
  created_at: string;
  status: 'pending' | 'conflict' | 'synced';
  error: string | null;
}

export interface HeldSaleItem {
  product_id: string;
  product_name: string;
  sku: string;
  barcode: string;
  unit: string;
  quantity_precision: number;
  quantity_milli: number;
  unit_price_cents: number;
  price_updated_at: string;
  product_updated_at: string;
  tax_id: string | null;
  tax_rate_basis_points: number;
  tax_included_in_price: boolean;
  tax_updated_at: string | null;
  tax_link_updated_at: string | null;
}

export interface HeldSaleDraft {
  id: string;
  organization_id: string;
  branch_id: string;
  saved_at: string;
  estimated_total_cents: number;
  items: HeldSaleItem[];
}

const DB_NAME = 'pos-sales';

export class SalesLocalStore {
  private dbPromise?: Promise<IDBDatabase>;
  private readonly mobileSqlite = new SalesSqliteStore();

  async create(sale: LocalSale): Promise<void> {
    const bridge = window.posBridge?.sales;
    if (bridge) return bridge.create(sale);
    if (Capacitor.isNativePlatform()) return this.mobileSqlite.create(sale);
    const db = await this.open();
    const tx = db.transaction(['sales', 'outbox'], 'readwrite');
    tx.objectStore('sales').put(sale);
    tx.objectStore('outbox').put({
      id: sale.sale_id,
      organization_id: sale.organization_id,
      created_at: sale.created_at,
    });
    await this.finish(tx);
  }

  async pending(organizationId: string, branchId: string): Promise<LocalSale[]> {
    const bridge = window.posBridge?.sales;
    if (bridge) return bridge.pending(organizationId, branchId);
    if (Capacitor.isNativePlatform()) return this.mobileSqlite.pending(organizationId, branchId);
    const db = await this.open();
    const tx = db.transaction(['sales', 'outbox'], 'readonly');
    const [sales, outbox] = await Promise.all([
      this.all<LocalSale>(tx.objectStore('sales')),
      this.all<{ id: string; organization_id: string }>(tx.objectStore('outbox')),
    ]);
    const pendingIds = new Set(outbox.filter((row) => row.organization_id === organizationId).map((row) => row.id));
    return sales
      .filter((sale) => pendingIds.has(sale.sale_id) && sale.status === 'pending' && sale.branch_id === branchId)
      .sort((a, b) => a.created_at.localeCompare(b.created_at));
  }

  async list(organizationId: string, branchId: string): Promise<LocalSale[]> {
    const bridge = window.posBridge?.sales;
    if (bridge) return bridge.list(organizationId, branchId);
    if (Capacitor.isNativePlatform()) return this.mobileSqlite.list(organizationId, branchId);
    const db = await this.open();
    const tx = db.transaction('sales', 'readonly');
    return (await this.all<LocalSale>(tx.objectStore('sales')))
      .filter((sale) => sale.organization_id === organizationId && sale.branch_id === branchId)
      .sort((a, b) => b.created_at.localeCompare(a.created_at));
  }

  async saveDraft(draft: HeldSaleDraft): Promise<void> {
    const bridge = window.posBridge?.sales;
    if (bridge) return bridge.saveDraft(draft);
    if (Capacitor.isNativePlatform()) return this.mobileSqlite.saveDraft(draft);
    const db = await this.open();
    const tx = db.transaction('drafts', 'readwrite');
    tx.objectStore('drafts').put(draft);
    await this.finish(tx);
  }

  async listDrafts(organizationId: string, branchId: string): Promise<HeldSaleDraft[]> {
    const bridge = window.posBridge?.sales;
    if (bridge) return bridge.listDrafts(organizationId, branchId);
    if (Capacitor.isNativePlatform()) return this.mobileSqlite.listDrafts(organizationId, branchId);
    const db = await this.open();
    const tx = db.transaction('drafts', 'readonly');
    return (await this.all<HeldSaleDraft>(tx.objectStore('drafts')))
      .filter((draft) => draft.organization_id === organizationId && draft.branch_id === branchId)
      .sort((a, b) => b.saved_at.localeCompare(a.saved_at));
  }

  async deleteDraft(draft: Pick<HeldSaleDraft, 'id' | 'organization_id' | 'branch_id'>): Promise<void> {
    const bridge = window.posBridge?.sales;
    if (bridge) return bridge.deleteDraft(draft.id, draft.organization_id, draft.branch_id);
    if (Capacitor.isNativePlatform())
      return this.mobileSqlite.deleteDraft(draft.id, draft.organization_id, draft.branch_id);
    const db = await this.open();
    const tx = db.transaction('drafts', 'readwrite');
    tx.objectStore('drafts').delete(draft.id);
    await this.finish(tx);
  }

  async markSynced(saleId: string, totalCents: number, changeCents: number): Promise<void> {
    const bridge = window.posBridge?.sales;
    if (bridge) return bridge.markSynced(saleId, totalCents, changeCents);
    if (Capacitor.isNativePlatform()) return this.mobileSqlite.markSynced(saleId, totalCents, changeCents);
    const db = await this.open();
    const tx = db.transaction(['sales', 'outbox'], 'readwrite');
    const store = tx.objectStore('sales');
    const request = store.get(saleId);
    request.onsuccess = () => {
      const sale = request.result as LocalSale | undefined;
      if (sale)
        store.put({ ...sale, status: 'synced', error: null, total_cents: totalCents, change_cents: changeCents });
      tx.objectStore('outbox').delete(saleId);
    };
    await this.finish(tx);
  }

  async markConflict(saleId: string, error: string): Promise<void> {
    const bridge = window.posBridge?.sales;
    if (bridge) return bridge.markConflict(saleId, error);
    if (Capacitor.isNativePlatform()) return this.mobileSqlite.markConflict(saleId, error);
    const db = await this.open();
    const tx = db.transaction('sales', 'readwrite');
    const store = tx.objectStore('sales');
    const request = store.get(saleId);
    request.onsuccess = () => {
      const sale = request.result as LocalSale | undefined;
      if (sale) store.put({ ...sale, status: 'conflict', error });
    };
    await this.finish(tx);
  }

  async discard(saleId: string): Promise<void> {
    const bridge = window.posBridge?.sales;
    if (bridge) return bridge.discard(saleId);
    if (Capacitor.isNativePlatform()) return this.mobileSqlite.discard(saleId);
    const db = await this.open();
    const tx = db.transaction(['sales', 'outbox'], 'readwrite');
    tx.objectStore('sales').delete(saleId);
    tx.objectStore('outbox').delete(saleId);
    await this.finish(tx);
  }

  private open(): Promise<IDBDatabase> {
    this.dbPromise ??= new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, 3);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains('sales')) db.createObjectStore('sales', { keyPath: 'sale_id' });
        if (!db.objectStoreNames.contains('outbox')) db.createObjectStore('outbox', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('drafts')) db.createObjectStore('drafts', { keyPath: 'id' });
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error ?? new Error('No se pudo abrir el almacenamiento local de ventas.'));
    });
    return this.dbPromise;
  }

  private all<T>(store: IDBObjectStore): Promise<T[]> {
    return new Promise((resolve, reject) => {
      const request = store.getAll();
      request.onsuccess = () => resolve(request.result as T[]);
      request.onerror = () => reject(request.error ?? new Error('No se pudieron leer las ventas locales.'));
    });
  }

  private finish(tx: IDBTransaction): Promise<void> {
    return new Promise((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('No se pudo guardar la venta local.'));
      tx.onabort = () => reject(tx.error ?? new Error('La operación local fue cancelada.'));
    });
  }
}
