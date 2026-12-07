import { SQLiteConnection, CapacitorSQLite, type SQLiteDBConnection } from '@capacitor-community/sqlite';

import type {
  CatalogOutboxItem,
  CatalogSnapshot,
  LocalCategory,
  LocalPrice,
  LocalProduct,
} from './catalog.local-store';

const DATABASE = 'pos_catalog';
let dbPromise: Promise<SQLiteDBConnection> | null = null;

/** SQLite local para Android/iOS. Los documentos mantienen el mismo contrato que IndexedDB/Electron. */
export class CatalogSqliteStore {
  private async db(): Promise<SQLiteDBConnection> {
    dbPromise ??= (async () => {
      const sqlite = new SQLiteConnection(CapacitorSQLite);
      const consistency = await sqlite.checkConnectionsConsistency();
      if (!consistency.result) await sqlite.closeAllConnections();
      const connected = await sqlite.isConnection(DATABASE, false);
      const connection = connected.result
        ? await sqlite.retrieveConnection(DATABASE, false)
        : await sqlite.createConnection(DATABASE, false, 'no-encryption', 1, false);
      await connection.open();
      await connection.execute(`
        create table if not exists local_schema_migrations(version integer primary key, applied_at text not null);
        create table if not exists catalog_categories(id text primary key, organization_id text not null, data text not null);
        create table if not exists catalog_products(id text primary key, organization_id text not null, data text not null);
        create table if not exists catalog_prices(id text primary key, organization_id text not null, branch_id text not null, product_id text not null, data text not null, unique(product_id,branch_id));
        create table if not exists catalog_outbox(id text primary key, organization_id text not null, entity text not null, entity_id text not null, branch_id text, created_at text not null, data text not null);
        create index if not exists catalog_products_org on catalog_products(organization_id);
        create index if not exists catalog_prices_scope on catalog_prices(organization_id,branch_id);
        create index if not exists catalog_outbox_scope on catalog_outbox(organization_id,created_at);
      `);
      await connection.run('insert or ignore into local_schema_migrations(version,applied_at) values(1,?)', [
        new Date().toISOString(),
      ]);
      return connection;
    })().catch((error) => {
      dbPromise = null;
      throw error;
    });
    return dbPromise;
  }

  async read(org: string, branch: string): Promise<CatalogSnapshot> {
    const db = await this.db();
    const [categories, products, prices, outbox] = await Promise.all([
      db.query('select data from catalog_categories where organization_id=?', [org]),
      db.query('select data from catalog_products where organization_id=?', [org]),
      db.query('select data from catalog_prices where organization_id=? and branch_id=?', [org, branch]),
      db.query('select data from catalog_outbox where organization_id=?', [org]),
    ]);
    const localCategories = this.rows<LocalCategory>(categories.values)
      .filter((row) => !row.deleted_at)
      .sort((a, b) => a.name.localeCompare(b.name, 'es-MX'));
    const localPrices = new Map(this.rows<LocalPrice>(prices.values).map((row) => [row.product_id, row]));
    const localProducts = this.rows<LocalProduct>(products.values)
      .filter((row) => !row.deleted_at)
      .map((row) => {
        const price = localPrices.get(row.id);
        return {
          ...row,
          price_cents: price?.price_cents ?? 0,
          cost_cents: price?.cost_cents ?? null,
          price_updated_at: price?.updated_at ?? null,
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name, 'es-MX'));
    return {
      categories: localCategories,
      products: localProducts,
      pending: this.rows<CatalogOutboxItem>(outbox.values),
    };
  }

  async saveCategory(category: LocalCategory, base: string | null): Promise<void> {
    const db = await this.db();
    const now = new Date().toISOString();
    const outbox: CatalogOutboxItem = {
      id: `category:${category.id}`,
      entity: 'category',
      operation: 'save',
      entity_id: category.id,
      organization_id: category.organization_id,
      branch_id: null,
      payload: { id: category.id, name: category.name, color: category.color },
      base_updated_at: base,
      base_price_updated_at: null,
      created_at: now,
    };
    await this.transaction(db, async () => {
      await db.run('insert or replace into catalog_categories(id,organization_id,data) values(?,?,?)', [
        category.id,
        category.organization_id,
        JSON.stringify(category),
      ]);
      await this.putOutbox(db, outbox);
    });
  }

  async saveProduct(
    product: LocalProduct,
    branch: string,
    base: string | null,
    basePrice: string | null,
  ): Promise<void> {
    const db = await this.db();
    const now = new Date().toISOString();
    const price: LocalPrice = {
      id: `${branch}:${product.id}`,
      product_id: product.id,
      branch_id: branch,
      organization_id: product.organization_id,
      price_cents: product.price_cents,
      cost_cents: product.cost_cents,
      updated_at: product.price_updated_at ?? now,
    };
    const outbox: CatalogOutboxItem = {
      id: `product:${branch}:${product.id}`,
      entity: 'product',
      operation: 'save',
      entity_id: product.id,
      organization_id: product.organization_id,
      branch_id: branch,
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
      base_updated_at: base,
      base_price_updated_at: basePrice,
      created_at: now,
    };
    await this.transaction(db, async () => {
      await db.run('insert or replace into catalog_products(id,organization_id,data) values(?,?,?)', [
        product.id,
        product.organization_id,
        JSON.stringify(product),
      ]);
      await db.run(
        'insert or replace into catalog_prices(id,organization_id,branch_id,product_id,data) values(?,?,?,?,?)',
        [price.id, price.organization_id, branch, product.id, JSON.stringify(price)],
      );
      await this.putOutbox(db, outbox);
    });
  }

  async deactivateCategory(category: LocalCategory, base: string): Promise<void> {
    const db = await this.db();
    const now = new Date().toISOString();
    const outbox: CatalogOutboxItem = {
      id: `category:${category.id}`,
      entity: 'category',
      operation: 'deactivate',
      entity_id: category.id,
      organization_id: category.organization_id,
      branch_id: null,
      payload: {},
      base_updated_at: base,
      base_price_updated_at: null,
      created_at: now,
    };
    await this.transaction(db, async () => {
      await db.run('insert or replace into catalog_categories(id,organization_id,data) values(?,?,?)', [
        category.id,
        category.organization_id,
        JSON.stringify({ ...category, deleted_at: now }),
      ]);
      await this.putOutbox(db, outbox);
    });
  }

  async deactivateProduct(
    product: LocalProduct,
    branch: string,
    base: string,
    basePrice: string | null,
  ): Promise<void> {
    const db = await this.db();
    const now = new Date().toISOString();
    const outbox: CatalogOutboxItem = {
      id: `product:${branch}:${product.id}`,
      entity: 'product',
      operation: 'deactivate',
      entity_id: product.id,
      organization_id: product.organization_id,
      branch_id: branch,
      payload: {},
      base_updated_at: base,
      base_price_updated_at: basePrice,
      created_at: now,
    };
    await this.transaction(db, async () => {
      await db.run('insert or replace into catalog_products(id,organization_id,data) values(?,?,?)', [
        product.id,
        product.organization_id,
        JSON.stringify({ ...product, active: false, deleted_at: now }),
      ]);
      await this.putOutbox(db, outbox);
    });
  }

  async pending(org: string): Promise<CatalogOutboxItem[]> {
    const { values } = await (
      await this.db()
    ).query('select data from catalog_outbox where organization_id=? order by created_at', [org]);
    return this.rows<CatalogOutboxItem>(values);
  }
  async removePending(id: string): Promise<void> {
    await (await this.db()).run('delete from catalog_outbox where id=?', [id]);
  }

  async mergeRemote(categories: LocalCategory[], products: LocalProduct[], prices: LocalPrice[]): Promise<void> {
    const db = await this.db();
    await this.transaction(db, async () => {
      const { values } = await db.query('select data from catalog_outbox');
      const pending = this.rows<CatalogOutboxItem>(values);
      const pendingCategoryIds = new Set(
        pending.filter((item) => item.entity === 'category').map((item) => item.entity_id),
      );
      const pendingProductIds = new Set(
        pending.filter((item) => item.entity === 'product').map((item) => item.entity_id),
      );
      for (const category of categories)
        if (!pendingCategoryIds.has(category.id))
          await db.run('insert or replace into catalog_categories(id,organization_id,data) values(?,?,?)', [
            category.id,
            category.organization_id,
            JSON.stringify(category),
          ]);
      for (const product of products)
        if (!pendingProductIds.has(product.id))
          await db.run('insert or replace into catalog_products(id,organization_id,data) values(?,?,?)', [
            product.id,
            product.organization_id,
            JSON.stringify(product),
          ]);
      for (const price of prices)
        if (!pendingProductIds.has(price.product_id))
          await db.run(
            'insert or replace into catalog_prices(id,organization_id,branch_id,product_id,data) values(?,?,?,?,?)',
            [price.id, price.organization_id, price.branch_id, price.product_id, JSON.stringify(price)],
          );
    });
  }

  private async putOutbox(db: SQLiteDBConnection, item: CatalogOutboxItem): Promise<void> {
    await db.run(
      'insert or replace into catalog_outbox(id,organization_id,entity,entity_id,branch_id,created_at,data) values(?,?,?,?,?,?,?)',
      [
        item.id,
        item.organization_id,
        item.entity,
        item.entity_id,
        item.branch_id,
        item.created_at,
        JSON.stringify(item),
      ],
    );
  }
  private rows<T>(values: Record<string, unknown>[] | undefined): T[] {
    return (values ?? []).map((row) => JSON.parse(String(row['data'])) as T);
  }
  private async transaction(db: SQLiteDBConnection, action: () => Promise<void>): Promise<void> {
    await db.beginTransaction();
    try {
      await action();
      await db.commitTransaction();
    } catch (error) {
      await db.rollbackTransaction();
      throw error;
    }
  }
}
