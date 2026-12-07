import { Capacitor } from '@capacitor/core';

import { CatalogSqliteStore } from './catalog.sqlite-store';

export interface LocalCategory {
  id: string;
  organization_id: string;
  name: string;
  color: string;
  deleted_at: string | null;
  updated_at: string;
}

export interface LocalProduct {
  id: string;
  organization_id: string;
  category_id: string | null;
  sku: string;
  barcode: string;
  name: string;
  description: string;
  unit: string;
  quantity_precision: number;
  active: boolean;
  deleted_at: string | null;
  updated_at: string;
  price_cents: number;
  cost_cents: number | null;
  price_updated_at: string | null;
}

export interface LocalPrice {
  id: string;
  product_id: string;
  branch_id: string;
  organization_id: string;
  price_cents: number;
  cost_cents: number | null;
  updated_at: string;
}

export interface CatalogOutboxItem {
  id: string;
  entity: 'category' | 'product';
  operation: 'save' | 'deactivate';
  entity_id: string;
  organization_id: string;
  branch_id: string | null;
  payload: Record<string, unknown>;
  base_updated_at: string | null;
  base_price_updated_at: string | null;
  created_at: string;
}

export interface CatalogSnapshot {
  categories: LocalCategory[];
  products: LocalProduct[];
  pending: CatalogOutboxItem[];
}

const DATABASE_NAME = 'pos-catalog';
const DATABASE_VERSION = 1;

export class CatalogLocalStore {
  private database?: Promise<IDBDatabase>;
  private readonly mobileSqlite = new CatalogSqliteStore();

  async read(organizationId: string, branchId: string): Promise<CatalogSnapshot> {
    const bridge = window.posBridge?.catalog;
    if (bridge) return bridge.read(organizationId, branchId);
    if (Capacitor.isNativePlatform()) return this.mobileSqlite.read(organizationId, branchId);
    const db = await this.open();
    const tx = db.transaction(['categories', 'products', 'prices', 'outbox'], 'readonly');
    const [categories, products, prices, outbox] = await Promise.all([
      this.getAll<LocalCategory>(tx.objectStore('categories')),
      this.getAll<LocalProduct>(tx.objectStore('products')),
      this.getAll<LocalPrice>(tx.objectStore('prices')),
      this.getAll<CatalogOutboxItem>(tx.objectStore('outbox')),
    ]);
    const orgCategories = categories.filter((item) => item.organization_id === organizationId && !item.deleted_at);
    const orgProducts = products.filter((item) => item.organization_id === organizationId && !item.deleted_at);
    const branchPrices = new Map(
      prices
        .filter((item) => item.organization_id === organizationId && item.branch_id === branchId)
        .map((item) => [item.product_id, item]),
    );
    return {
      categories: orgCategories.sort((a, b) => a.name.localeCompare(b.name, 'es-MX')),
      products: orgProducts
        .map((product) => {
          const price = branchPrices.get(product.id);
          return {
            ...product,
            price_cents: price?.price_cents ?? 0,
            cost_cents: price?.cost_cents ?? null,
            price_updated_at: price?.updated_at ?? null,
          };
        })
        .sort((a, b) => a.name.localeCompare(b.name, 'es-MX')),
      pending: outbox.filter((item) => item.organization_id === organizationId),
    };
  }

  async saveCategory(category: LocalCategory, baseUpdatedAt: string | null): Promise<void> {
    const bridge = window.posBridge?.catalog;
    if (bridge) return bridge.saveCategory(category, baseUpdatedAt);
    if (Capacitor.isNativePlatform()) return this.mobileSqlite.saveCategory(category, baseUpdatedAt);
    const db = await this.open();
    const tx = db.transaction(['categories', 'outbox'], 'readwrite');
    tx.objectStore('categories').put(category);
    tx.objectStore('outbox').put({
      id: `category:${category.id}`,
      entity: 'category',
      operation: 'save',
      entity_id: category.id,
      organization_id: category.organization_id,
      branch_id: null,
      payload: { id: category.id, name: category.name, color: category.color },
      base_updated_at: baseUpdatedAt,
      base_price_updated_at: null,
      created_at: new Date().toISOString(),
    } satisfies CatalogOutboxItem);
    await this.complete(tx);
  }

  async saveProduct(
    product: LocalProduct,
    branchId: string,
    baseUpdatedAt: string | null,
    basePriceUpdatedAt: string | null,
  ): Promise<void> {
    const bridge = window.posBridge?.catalog;
    if (bridge) return bridge.saveProduct(product, branchId, baseUpdatedAt, basePriceUpdatedAt);
    if (Capacitor.isNativePlatform())
      return this.mobileSqlite.saveProduct(product, branchId, baseUpdatedAt, basePriceUpdatedAt);
    const db = await this.open();
    const tx = db.transaction(['products', 'prices', 'outbox'], 'readwrite');
    tx.objectStore('products').put(product);
    tx.objectStore('prices').put({
      id: `${branchId}:${product.id}`,
      product_id: product.id,
      branch_id: branchId,
      organization_id: product.organization_id,
      price_cents: product.price_cents,
      cost_cents: product.cost_cents,
      updated_at: product.price_updated_at ?? new Date().toISOString(),
    } satisfies LocalPrice);
    tx.objectStore('outbox').put({
      id: `product:${branchId}:${product.id}`,
      entity: 'product',
      operation: 'save',
      entity_id: product.id,
      organization_id: product.organization_id,
      branch_id: branchId,
      payload: {
        category_id: product.category_id,
        sku: product.sku,
        barcode: product.barcode,
        name: product.name,
        description: product.description,
        unit: product.unit,
        quantity_precision: product.quantity_precision,
        price_cents: product.price_cents,
        cost_cents: product.cost_cents,
      },
      base_updated_at: baseUpdatedAt,
      base_price_updated_at: basePriceUpdatedAt,
      created_at: new Date().toISOString(),
    } satisfies CatalogOutboxItem);
    await this.complete(tx);
  }

  async deactivateCategory(category: LocalCategory, baseUpdatedAt: string): Promise<void> {
    const bridge = window.posBridge?.catalog;
    if (bridge) return bridge.deactivateCategory(category, baseUpdatedAt);
    if (Capacitor.isNativePlatform()) return this.mobileSqlite.deactivateCategory(category, baseUpdatedAt);
    const timestamp = new Date().toISOString();
    const db = await this.open();
    const tx = db.transaction(['categories', 'outbox'], 'readwrite');
    tx.objectStore('categories').put({ ...category, deleted_at: timestamp });
    tx.objectStore('outbox').put({
      id: `category:${category.id}`,
      entity: 'category',
      operation: 'deactivate',
      entity_id: category.id,
      organization_id: category.organization_id,
      branch_id: null,
      payload: {},
      base_updated_at: baseUpdatedAt,
      base_price_updated_at: null,
      created_at: timestamp,
    } satisfies CatalogOutboxItem);
    await this.complete(tx);
  }

  async deactivateProduct(
    product: LocalProduct,
    branchId: string,
    baseUpdatedAt: string,
    basePriceUpdatedAt: string | null,
  ): Promise<void> {
    const bridge = window.posBridge?.catalog;
    if (bridge) return bridge.deactivateProduct(product, branchId, baseUpdatedAt, basePriceUpdatedAt);
    if (Capacitor.isNativePlatform())
      return this.mobileSqlite.deactivateProduct(product, branchId, baseUpdatedAt, basePriceUpdatedAt);
    const timestamp = new Date().toISOString();
    const db = await this.open();
    const tx = db.transaction(['products', 'outbox'], 'readwrite');
    tx.objectStore('products').put({ ...product, active: false, deleted_at: timestamp });
    tx.objectStore('outbox').put({
      id: `product:${branchId}:${product.id}`,
      entity: 'product',
      operation: 'deactivate',
      entity_id: product.id,
      organization_id: product.organization_id,
      branch_id: branchId,
      payload: {},
      base_updated_at: baseUpdatedAt,
      base_price_updated_at: basePriceUpdatedAt,
      created_at: timestamp,
    } satisfies CatalogOutboxItem);
    await this.complete(tx);
  }

  async pending(organizationId: string): Promise<CatalogOutboxItem[]> {
    const bridge = window.posBridge?.catalog;
    if (bridge) return bridge.pending(organizationId);
    if (Capacitor.isNativePlatform()) return this.mobileSqlite.pending(organizationId);
    const db = await this.open();
    const tx = db.transaction('outbox', 'readonly');
    const all = await this.getAll<CatalogOutboxItem>(tx.objectStore('outbox'));
    return all
      .filter((item) => item.organization_id === organizationId)
      .sort((a, b) => a.created_at.localeCompare(b.created_at));
  }

  async removePending(id: string): Promise<void> {
    const bridge = window.posBridge?.catalog;
    if (bridge) return bridge.removePending(id);
    if (Capacitor.isNativePlatform()) return this.mobileSqlite.removePending(id);
    const db = await this.open();
    const tx = db.transaction('outbox', 'readwrite');
    tx.objectStore('outbox').delete(id);
    await this.complete(tx);
  }

  async mergeRemote(categories: LocalCategory[], products: LocalProduct[], prices: LocalPrice[]): Promise<void> {
    const bridge = window.posBridge?.catalog;
    if (bridge) return bridge.mergeRemote(categories, products, prices);
    if (Capacitor.isNativePlatform()) return this.mobileSqlite.mergeRemote(categories, products, prices);
    const db = await this.open();
    const tx = db.transaction(['categories', 'products', 'prices', 'outbox'], 'readwrite');
    const outbox = await this.getAll<CatalogOutboxItem>(tx.objectStore('outbox'));
    const pendingIds = new Set(outbox.map((item) => `${item.entity}:${item.entity_id}`));
    for (const category of categories) {
      if (!pendingIds.has(`category:${category.id}`)) tx.objectStore('categories').put(category);
    }
    for (const product of products) {
      if (!pendingIds.has(`product:${product.id}`)) tx.objectStore('products').put(product);
    }
    for (const price of prices) {
      if (!pendingIds.has(`product:${price.product_id}`)) tx.objectStore('prices').put(price);
    }
    await this.complete(tx);
  }

  private open(): Promise<IDBDatabase> {
    this.database ??= new Promise((resolve, reject) => {
      const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains('categories')) db.createObjectStore('categories', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('products')) db.createObjectStore('products', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('prices')) db.createObjectStore('prices', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('outbox')) db.createObjectStore('outbox', { keyPath: 'id' });
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error ?? new Error('No se pudo abrir la base local del catálogo.'));
    });
    return this.database;
  }

  private getAll<T>(store: IDBObjectStore): Promise<T[]> {
    return new Promise((resolve, reject) => {
      const request = store.getAll();
      request.onsuccess = () => resolve(request.result as T[]);
      request.onerror = () => reject(request.error ?? new Error('No se pudieron leer los datos locales.'));
    });
  }

  private complete(tx: IDBTransaction): Promise<void> {
    return new Promise((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('No se pudo guardar en la base local.'));
      tx.onabort = () => reject(tx.error ?? new Error('La operación local fue cancelada.'));
    });
  }
}
