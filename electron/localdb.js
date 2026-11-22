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
  `);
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
  const row = db
    .prepare(`select count(*) as n from outbox where status = ?`)
    .get(status);
  return row.n;
}

function stats() {
  const sales = db
    .prepare(`select count(*) as n from sales`)
    .get().n;
  return {
    sales,
    pending: countOutbox('pending'),
    sent: countOutbox('sent'),
  };
}

function pendingBatch(limit = 50) {
  return db
    .prepare(`
      select * from outbox
      where status = 'pending'
      order by created_at
      limit ?
    `)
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
};
