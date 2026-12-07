import { SQLiteConnection, CapacitorSQLite, type SQLiteDBConnection } from '@capacitor-community/sqlite';

import type { HeldSaleDraft, LocalSale } from './sales.local-store';

const DATABASE = 'pos_sales';
let dbPromise: Promise<SQLiteDBConnection> | null = null;

/** Outbox de ventas offline para Android/iOS. */
export class SalesSqliteStore {
  private async db(): Promise<SQLiteDBConnection> {
    dbPromise ??= (async () => {
      const sqlite = new SQLiteConnection(CapacitorSQLite);
      const check = await sqlite.checkConnectionsConsistency();
      if (!check.result) await sqlite.closeAllConnections();
      const connected = await sqlite.isConnection(DATABASE, false);
      const db = connected.result
        ? await sqlite.retrieveConnection(DATABASE, false)
        : await sqlite.createConnection(DATABASE, false, 'no-encryption', 1, false);
      await db.open();
      await db.execute(`
        create table if not exists local_schema_migrations(version integer primary key,applied_at text not null);
        create table if not exists local_sales(id text primary key,organization_id text not null,branch_id text not null,created_at text not null,status text not null,data text not null);
        create table if not exists sales_outbox(sale_id text primary key,organization_id text not null,branch_id text not null,created_at text not null,payload text not null);
        create table if not exists held_sales(id text primary key,organization_id text not null,branch_id text not null,saved_at text not null,data text not null);
        create index if not exists local_sales_scope on local_sales(organization_id,branch_id,created_at desc);
        create index if not exists sales_outbox_scope on sales_outbox(organization_id,branch_id,created_at);
        create index if not exists held_sales_scope on held_sales(organization_id,branch_id,saved_at desc);
      `);
      await db.run('insert or ignore into local_schema_migrations(version,applied_at) values(1,?)', [
        new Date().toISOString(),
      ]);
      return db;
    })().catch((error) => {
      dbPromise = null;
      throw error;
    });
    return dbPromise;
  }
  async create(sale: LocalSale): Promise<void> {
    const db = await this.db();
    await db.beginTransaction();
    try {
      const data = JSON.stringify(sale);
      await db.run(
        'insert or replace into local_sales(id,organization_id,branch_id,created_at,status,data) values(?,?,?,?,?,?)',
        [sale.sale_id, sale.organization_id, sale.branch_id, sale.created_at, sale.status, data],
      );
      await db.run(
        'insert or replace into sales_outbox(sale_id,organization_id,branch_id,created_at,payload) values(?,?,?,?,?)',
        [sale.sale_id, sale.organization_id, sale.branch_id, sale.created_at, data],
      );
      await db.commitTransaction();
    } catch (error) {
      await db.rollbackTransaction();
      throw error;
    }
  }
  async pending(org: string, branch: string): Promise<LocalSale[]> {
    const { values } = await (
      await this.db()
    ).query('select payload from sales_outbox where organization_id=? and branch_id=? order by created_at', [
      org,
      branch,
    ]);
    return (values ?? []).map((row) => JSON.parse(String(row['payload'])) as LocalSale);
  }
  async list(org: string, branch: string): Promise<LocalSale[]> {
    const { values } = await (
      await this.db()
    ).query('select data from local_sales where organization_id=? and branch_id=? order by created_at desc', [
      org,
      branch,
    ]);
    return (values ?? []).map((row) => JSON.parse(String(row['data'])) as LocalSale);
  }
  async saveDraft(draft: HeldSaleDraft): Promise<void> {
    await (
      await this.db()
    ).run('insert or replace into held_sales(id,organization_id,branch_id,saved_at,data) values(?,?,?,?,?)', [
      draft.id,
      draft.organization_id,
      draft.branch_id,
      draft.saved_at,
      JSON.stringify(draft),
    ]);
  }
  async listDrafts(org: string, branch: string): Promise<HeldSaleDraft[]> {
    const { values } = await (
      await this.db()
    ).query('select data from held_sales where organization_id=? and branch_id=? order by saved_at desc', [
      org,
      branch,
    ]);
    return (values ?? []).map((row) => JSON.parse(String(row['data'])) as HeldSaleDraft);
  }
  async deleteDraft(id: string, org: string, branch: string): Promise<void> {
    await (
      await this.db()
    ).run('delete from held_sales where id=? and organization_id=? and branch_id=?', [id, org, branch]);
  }
  async markSynced(id: string, total: number, change: number): Promise<void> {
    const db = await this.db();
    await db.beginTransaction();
    try {
      const { values } = await db.query('select data from local_sales where id=?', [id]);
      if (values?.[0]) {
        const sale = JSON.parse(String(values[0]['data'])) as LocalSale;
        const updated = { ...sale, status: 'synced' as const, error: null, total_cents: total, change_cents: change };
        await db.run('update local_sales set status=?,data=? where id=?', ['synced', JSON.stringify(updated), id]);
      }
      await db.run('delete from sales_outbox where sale_id=?', [id]);
      await db.commitTransaction();
    } catch (error) {
      await db.rollbackTransaction();
      throw error;
    }
  }
  async markConflict(id: string, errorText: string): Promise<void> {
    const db = await this.db();
    const { values } = await db.query('select data from local_sales where id=?', [id]);
    if (!values?.[0]) return;
    const sale = JSON.parse(String(values[0]['data'])) as LocalSale;
    const updated = { ...sale, status: 'conflict' as const, error: errorText };
    await db.run('update local_sales set status=?,data=? where id=?', ['conflict', JSON.stringify(updated), id]);
  }
  async discard(id: string): Promise<void> {
    const db = await this.db();
    await db.beginTransaction();
    try {
      const { values } = await db.query('select status from local_sales where id=?', [id]);
      if (!values?.[0] || values[0]['status'] !== 'conflict')
        throw new Error('Solo se pueden descartar borradores en conflicto.');
      await db.run('delete from sales_outbox where sale_id=?', [id]);
      await db.run('delete from local_sales where id=?', [id]);
      await db.commitTransaction();
    } catch (error) {
      await db.rollbackTransaction();
      throw error;
    }
  }
}
