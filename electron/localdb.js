const Database = require('better-sqlite3');
const { app } = require('electron');
const path = require('path');
const crypto = require('crypto');

let db;

function init() {
  const file = path.join(app.getPath('userData'), 'pos-local.db');
  db = new Database(file);
  db.pragma('journal_mode = WAL');
  db.exec(`
    create table if not exists sales (
      id text primary key,
      total_cents integer not null,
      created_at text not null
    );
    create table if not exists outbox (
      id text primary key,
      entity text not null,
      op text not null,
      payload text not null,
      created_at text not null,
      attempts integer not null default 0,
      status text not null default 'pending'
    );
    create table if not exists local_schema_migrations (
      version integer primary key,
      applied_at text not null
    );
  `);
  const catalogMigration = db.transaction(() => {
    if (db.prepare('select 1 from local_schema_migrations where version = 1').get()) return;
    db.exec(`
      create table local_categories (
        id text primary key, organization_id text not null, name text not null,
        color text not null, deleted_at text, updated_at text not null
      );
      create index local_categories_org on local_categories(organization_id);
      create table local_products (
        id text primary key, organization_id text not null, category_id text,
        sku text not null, barcode text not null, name text not null, description text not null,
        unit text not null, quantity_precision integer not null, active integer not null,
        deleted_at text, updated_at text not null
      );
      create index local_products_org on local_products(organization_id);
      create table local_prices (
        id text primary key, product_id text not null, branch_id text not null,
        organization_id text not null, price_cents integer not null, cost_cents integer,
        updated_at text not null, unique(product_id, branch_id)
      );
      create index local_prices_branch on local_prices(organization_id, branch_id);
      create table catalog_outbox (
        id text primary key, entity text not null, operation text not null,
        entity_id text not null, organization_id text not null, branch_id text,
        payload text not null, base_updated_at text, base_price_updated_at text,
        created_at text not null
      );
      create index catalog_outbox_org on catalog_outbox(organization_id, created_at);
    `);
    db.prepare('insert into local_schema_migrations(version, applied_at) values (1, ?)').run(new Date().toISOString());
  });
  catalogMigration();
  const salesMigration = db.transaction(() => {
    if (db.prepare('select 1 from local_schema_migrations where version = 2').get()) return;
    db.exec(`
      create table local_sales (
        id text primary key, organization_id text not null, branch_id text not null,
        payment_method text not null, total_cents integer not null, received_cents integer not null,
        change_cents integer not null, created_at text not null, status text not null default 'pending', error text
      );
      create table local_sale_items (
        sale_id text not null, product_id text not null, product_name text not null, sku text not null,
        unit text not null, quantity_milli integer not null, unit_price_cents integer not null,
        price_updated_at text not null, product_updated_at text not null, total_cents integer not null,
        primary key (sale_id, product_id), foreign key(sale_id) references local_sales(id)
      );
      create table sales_outbox (
        sale_id text primary key, organization_id text not null, created_at text not null,
        payload text not null, attempts integer not null default 0,
        foreign key(sale_id) references local_sales(id)
      );
      create index local_sales_org_created on local_sales(organization_id, created_at desc);
      create index sales_outbox_org_created on sales_outbox(organization_id, created_at);
    `);
    db.prepare('insert into local_schema_migrations(version, applied_at) values (2, ?)').run(new Date().toISOString());
  });
  salesMigration();
  const cashSalesMigration = db.transaction(() => {
    if (db.prepare('select 1 from local_schema_migrations where version = 3').get()) return;
    db.exec('alter table local_sales add column cash_session_id text');
    db.prepare('insert into local_schema_migrations(version, applied_at) values (3, ?)').run(new Date().toISOString());
  });
  cashSalesMigration();
  const saleTaxMigration = db.transaction(() => {
    if (db.prepare('select 1 from local_schema_migrations where version = 4').get()) return;
    db.exec(`
      alter table local_sale_items add column tax_id text;
      alter table local_sale_items add column tax_updated_at text;
      alter table local_sale_items add column tax_link_updated_at text;
    `);
    db.prepare('insert into local_schema_migrations(version, applied_at) values (4, ?)').run(new Date().toISOString());
  });
  saleTaxMigration();
  const heldSalesMigration = db.transaction(() => {
    if (db.prepare('select 1 from local_schema_migrations where version = 5').get()) return;
    db.exec(`
      create table held_sales (
        id text primary key, organization_id text not null, branch_id text not null,
        saved_at text not null, data text not null
      );
      create index held_sales_scope on held_sales(organization_id, branch_id, saved_at desc);
    `);
    db.prepare('insert into local_schema_migrations(version, applied_at) values (5, ?)').run(new Date().toISOString());
  });
  heldSalesMigration();
}

function saleCreate(sale) {
  const write = db.transaction(() => {
    db.prepare(
      `insert into local_sales(id,organization_id,branch_id,payment_method,total_cents,received_cents,change_cents,created_at,status,cash_session_id)
      values (@sale_id,@organization_id,@branch_id,@payment_method,@total_cents,@received_cents,@change_cents,@created_at,'pending',@cash_session_id)
      on conflict(id) do nothing`,
    ).run({
      sale_id: sale.sale_id,
      organization_id: sale.organization_id,
      branch_id: sale.branch_id,
      payment_method: sale.payment_method,
      total_cents: sale.total_cents,
      received_cents: sale.received_cents,
      change_cents: sale.change_cents,
      created_at: sale.created_at,
      cash_session_id: sale.cash_session_id,
    });
    const line =
      db.prepare(`insert into local_sale_items (sale_id,product_id,product_name,sku,unit,quantity_milli,unit_price_cents,price_updated_at,product_updated_at,total_cents,tax_id,tax_updated_at,tax_link_updated_at)
      values (@sale_id,@product_id,@product_name,@sku,@unit,@quantity_milli,@unit_price_cents,@price_updated_at,@product_updated_at,@total_cents,@tax_id,@tax_updated_at,@tax_link_updated_at)
      on conflict(sale_id,product_id) do nothing`);
    for (const item of sale.items)
      line.run({
        ...item,
        sale_id: sale.sale_id,
        tax_id: item.tax_id ?? null,
        tax_updated_at: item.tax_updated_at ?? null,
        tax_link_updated_at: item.tax_link_updated_at ?? null,
      });
    db.prepare(
      `insert into sales_outbox(sale_id,organization_id,created_at,payload) values (?,?,?,?)
      on conflict(sale_id) do nothing`,
    ).run(sale.sale_id, sale.organization_id, sale.created_at, JSON.stringify(sale));
  });
  write();
}

function salePending(organizationId, branchId) {
  return db
    .prepare(
      `select o.payload from sales_outbox o join local_sales s on s.id=o.sale_id
    where o.organization_id=? and s.branch_id=? and s.status='pending' order by o.created_at`,
    )
    .all(organizationId, branchId)
    .map((row) => JSON.parse(row.payload));
}

function saleList(organizationId, branchId) {
  return db
    .prepare(
      'select id as sale_id, * from local_sales where organization_id=? and branch_id=? order by created_at desc',
    )
    .all(organizationId, branchId)
    .map((row) => ({
      ...row,
      items: db.prepare('select * from local_sale_items where sale_id=? order by product_name').all(row.id),
    }));
}

function saleMarkSynced(saleId, totalCents, changeCents) {
  const write = db.transaction(() => {
    db.prepare(`update local_sales set status='synced',error=null,total_cents=?,change_cents=? where id=?`).run(
      totalCents,
      changeCents,
      saleId,
    );
    db.prepare('delete from sales_outbox where sale_id=?').run(saleId);
  });
  write();
}

function saleMarkConflict(saleId, error) {
  db.prepare(`update local_sales set status='conflict',error=? where id=?`).run(String(error).slice(0, 1000), saleId);
}

function saleDiscard(saleId) {
  const remove = db.transaction(() => {
    const sale = db.prepare('select status from local_sales where id=?').get(saleId);
    if (!sale || sale.status !== 'conflict') throw new Error('Solo se pueden descartar borradores en conflicto.');
    db.prepare('delete from sales_outbox where sale_id=?').run(saleId);
    db.prepare('delete from local_sale_items where sale_id=?').run(saleId);
    db.prepare("delete from local_sales where id=? and status='conflict'").run(saleId);
  });
  remove();
}

function saleDraftSave(draft) {
  db.prepare(
    `insert into held_sales(id,organization_id,branch_id,saved_at,data) values(?,?,?,?,?)
     on conflict(id) do update set saved_at=excluded.saved_at,data=excluded.data
     where held_sales.organization_id=excluded.organization_id and held_sales.branch_id=excluded.branch_id`,
  ).run(draft.id, draft.organization_id, draft.branch_id, draft.saved_at, JSON.stringify(draft));
}

function saleDraftList(organizationId, branchId) {
  return db
    .prepare('select data from held_sales where organization_id=? and branch_id=? order by saved_at desc')
    .all(organizationId, branchId)
    .map((row) => JSON.parse(row.data));
}

function saleDraftDelete(id, organizationId, branchId) {
  db.prepare('delete from held_sales where id=? and organization_id=? and branch_id=?').run(
    id,
    organizationId,
    branchId,
  );
}

function catalogRead(organizationId, branchId) {
  const categories = db
    .prepare(`select * from local_categories where organization_id = ? and deleted_at is null order by name`)
    .all(organizationId);
  const products = db
    .prepare(
      `
    select p.*, coalesce(pr.price_cents, 0) as price_cents, pr.cost_cents,
      pr.updated_at as price_updated_at
    from local_products p left join local_prices pr
      on pr.product_id = p.id and pr.organization_id = p.organization_id and pr.branch_id = ?
    where p.organization_id = ? and p.deleted_at is null order by p.name
  `,
    )
    .all(branchId, organizationId)
    .map((p) => ({
      ...p,
      active: Boolean(p.active),
      cost_cents: p.cost_cents ?? null,
      price_updated_at: p.price_updated_at ?? null,
    }));
  return { categories, products, pending: catalogPending(organizationId) };
}

function catalogPending(organizationId) {
  return db
    .prepare('select * from catalog_outbox where organization_id = ? order by created_at')
    .all(organizationId)
    .map((row) => ({ ...row, payload: JSON.parse(row.payload) }));
}

function catalogWrite(categorySql, category, productSql, product, price, outbox) {
  const run = db.transaction(() => {
    if (category) db.prepare(categorySql).run(category);
    if (product) db.prepare(productSql).run(product);
    if (price)
      db.prepare(
        `insert into local_prices(id, product_id, branch_id, organization_id, price_cents, cost_cents, updated_at)
      values (@id,@product_id,@branch_id,@organization_id,@price_cents,@cost_cents,@updated_at)
      on conflict(id) do update set price_cents=excluded.price_cents,cost_cents=excluded.cost_cents,updated_at=excluded.updated_at`,
      ).run(price);
    db.prepare(
      `insert into catalog_outbox(id,entity,operation,entity_id,organization_id,branch_id,payload,base_updated_at,base_price_updated_at,created_at)
      values (@id,@entity,@operation,@entity_id,@organization_id,@branch_id,@payload,@base_updated_at,@base_price_updated_at,@created_at)
      on conflict(id) do update set operation=excluded.operation,payload=excluded.payload,base_updated_at=excluded.base_updated_at,
      base_price_updated_at=excluded.base_price_updated_at,created_at=excluded.created_at`,
    ).run({ ...outbox, payload: JSON.stringify(outbox.payload) });
  });
  run();
}

function catalogSaveCategory(category, baseUpdatedAt) {
  catalogWrite(
    `insert into local_categories values (@id,@organization_id,@name,@color,@deleted_at,@updated_at)
    on conflict(id) do update set name=excluded.name,color=excluded.color,deleted_at=excluded.deleted_at,updated_at=excluded.updated_at`,
    category,
    null,
    null,
    null,
    {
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
    },
  );
}

function catalogSaveProduct(product, branchId, baseUpdatedAt, basePriceUpdatedAt) {
  const { price_cents, cost_cents, price_updated_at, ...row } = product;
  catalogWrite(
    null,
    null,
    `insert into local_products values (@id,@organization_id,@category_id,@sku,@barcode,@name,@description,@unit,@quantity_precision,@active,@deleted_at,@updated_at)
    on conflict(id) do update set category_id=excluded.category_id,sku=excluded.sku,barcode=excluded.barcode,name=excluded.name,description=excluded.description,
    unit=excluded.unit,quantity_precision=excluded.quantity_precision,active=excluded.active,deleted_at=excluded.deleted_at,updated_at=excluded.updated_at`,
    row,
    {
      id: `${branchId}:${product.id}`,
      product_id: product.id,
      branch_id: branchId,
      organization_id: product.organization_id,
      price_cents,
      cost_cents,
      updated_at: price_updated_at || new Date().toISOString(),
    },
    {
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
        price_cents,
        cost_cents,
      },
      base_updated_at: baseUpdatedAt,
      base_price_updated_at: basePriceUpdatedAt,
      created_at: new Date().toISOString(),
    },
  );
}

function catalogDeactivateCategory(category, baseUpdatedAt) {
  const timestamp = new Date().toISOString();
  catalogWrite(
    `insert into local_categories values (@id,@organization_id,@name,@color,@deleted_at,@updated_at)
    on conflict(id) do update set deleted_at=excluded.deleted_at,updated_at=excluded.updated_at`,
    { ...category, deleted_at: timestamp, updated_at: timestamp },
    null,
    null,
    null,
    {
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
    },
  );
}

function catalogDeactivateProduct(product, branchId, baseUpdatedAt, basePriceUpdatedAt) {
  const timestamp = new Date().toISOString();
  const { price_cents, cost_cents, price_updated_at, ...row } = product;
  catalogWrite(
    null,
    null,
    `insert into local_products values (@id,@organization_id,@category_id,@sku,@barcode,@name,@description,@unit,@quantity_precision,@active,@deleted_at,@updated_at)
    on conflict(id) do update set active=excluded.active,deleted_at=excluded.deleted_at,updated_at=excluded.updated_at`,
    { ...row, active: 0, deleted_at: timestamp, updated_at: timestamp },
    null,
    null,
    {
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
    },
  );
}

function catalogRemovePending(id) {
  db.prepare('delete from catalog_outbox where id = ?').run(id);
}

function catalogMergeRemote(categories, products, prices) {
  const run = db.transaction(() => {
    const pending = db.prepare('select entity, entity_id from catalog_outbox').all();
    const hasPending = (entity, id) => pending.some((item) => item.entity === entity && item.entity_id === id);
    const putCategory =
      db.prepare(`insert into local_categories values (@id,@organization_id,@name,@color,@deleted_at,@updated_at)
      on conflict(id) do update set name=excluded.name,color=excluded.color,deleted_at=excluded.deleted_at,updated_at=excluded.updated_at`);
    const putProduct =
      db.prepare(`insert into local_products values (@id,@organization_id,@category_id,@sku,@barcode,@name,@description,@unit,@quantity_precision,@active,@deleted_at,@updated_at)
      on conflict(id) do update set category_id=excluded.category_id,sku=excluded.sku,barcode=excluded.barcode,name=excluded.name,description=excluded.description,
      unit=excluded.unit,quantity_precision=excluded.quantity_precision,active=excluded.active,deleted_at=excluded.deleted_at,updated_at=excluded.updated_at`);
    const putPrice =
      db.prepare(`insert into local_prices values (@id,@product_id,@branch_id,@organization_id,@price_cents,@cost_cents,@updated_at)
      on conflict(id) do update set price_cents=excluded.price_cents,cost_cents=excluded.cost_cents,updated_at=excluded.updated_at`);
    for (const c of categories) if (!hasPending('category', c.id)) putCategory.run(c);
    for (const p of products) if (!hasPending('product', p.id)) putProduct.run({ ...p, active: Number(p.active) });
    for (const p of prices) if (!hasPending('product', p.product_id)) putPrice.run(p);
  });
  run();
}

// Venta + fila de outbox en una sola transacción
function createSale(totalCents) {
  const sale = {
    id: crypto.randomUUID(),
    total_cents: totalCents,
    created_at: new Date().toISOString(),
  };
  const insertSale = db.prepare(`
    insert into sales (id, total_cents, created_at)
    values (@id, @total_cents, @created_at)
  `);
  const insertOutbox = db.prepare(`
    insert into outbox (id, entity, op, payload, created_at)
    values (@id, 'sale', 'insert', @payload, @created_at)
  `);
  const run = db.transaction(() => {
    insertSale.run(sale);
    insertOutbox.run({
      id: crypto.randomUUID(),
      payload: JSON.stringify(sale),
      created_at: sale.created_at,
    });
  });
  run();
  return sale;
}

function countOutbox(status) {
  const row = db.prepare(`select count(*) as n from outbox where status = ?`).get(status);
  return row.n;
}

function stats() {
  const sales = db.prepare(`select count(*) as n from sales`).get().n;
  return {
    sales,
    pending: countOutbox('pending'),
    sent: countOutbox('sent'),
  };
}

function pendingBatch(limit = 50) {
  return db
    .prepare(
      `
      select * from outbox
      where status = 'pending'
      order by created_at
      limit ?
    `,
    )
    .all(limit);
}

function markSent(ids) {
  const stmt = db.prepare(`
    update outbox set status = 'sent' where id = ?
  `);
  const run = db.transaction(() => {
    ids.forEach((id) => stmt.run(id));
  });
  run();
}

function markFailed(ids) {
  const stmt = db.prepare(`
    update outbox set attempts = attempts + 1 where id = ?
  `);
  const run = db.transaction(() => {
    ids.forEach((id) => stmt.run(id));
  });
  run();
}

// Solo para la prueba de duplicados: todo vuelve a pendiente
function requeueAll() {
  db.prepare(`update outbox set status = 'pending'`).run();
}

module.exports = {
  init,
  createSale,
  stats,
  pendingBatch,
  markSent,
  markFailed,
  requeueAll,
  catalogRead,
  catalogSaveCategory,
  catalogSaveProduct,
  catalogDeactivateCategory,
  catalogDeactivateProduct,
  catalogPending,
  catalogRemovePending,
  catalogMergeRemote,
  saleCreate,
  salePending,
  saleList,
  saleMarkSynced,
  saleMarkConflict,
  saleDiscard,
  saleDraftSave,
  saleDraftList,
  saleDraftDelete,
};
