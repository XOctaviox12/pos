const net = require('net');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const iconv = require('iconv-lite');

const ESC = 0x1b;
const GS = 0x1d;

// Constructor mínimo de ESC/POS
class EscPos {
  constructor() {
    this.chunks = [];
    this.raw(ESC, 0x40); // inicializar
    this.raw(ESC, 0x74, 19); // tabla de caracteres CP858 (acentos y ñ)
  }
  raw(...bytes) {
    this.chunks.push(Buffer.from(bytes));
    return this;
  }
  text(str) {
    this.chunks.push(iconv.encode(str, 'cp858'));
    return this;
  }
  line(str = '') {
    return this.text(str + '\n');
  }
  align(where) {
    const n = { left: 0, center: 1, right: 2 }[where] ?? 0;
    return this.raw(ESC, 0x61, n);
  }
  bold(on) {
    return this.raw(ESC, 0x45, on ? 1 : 0);
  }
  feed(n = 3) {
    return this.raw(ESC, 0x64, n);
  }
  cut() {
    return this.raw(GS, 0x56, 0x42, 0x00); // corte parcial con avance
  }
  drawer() {
    return this.raw(ESC, 0x70, 0x00, 0x19, 0xfa); // pulso al pin 2
  }
  build() {
    return Buffer.concat(this.chunks);
  }
}

// Envío por red (TCP 9100)
function sendTcp(buffer, { host, port = 9100, timeoutMs = 5000 }) {
  return new Promise((resolve, reject) => {
    const socket = new net.Socket();
    socket.setTimeout(timeoutMs);
    socket.once('timeout', () => {
      socket.destroy();
      reject(new Error('Tiempo agotado conectando a la impresora'));
    });
    socket.once('error', reject);
    socket.connect(port, host, () => {
      socket.end(buffer, () => resolve());
    });
  });
}

// Envío por impresora compartida de Windows (USB)
function sendShared(buffer, { name, computer = 'localhost' }) {
  return new Promise((resolve, reject) => {
    const tmp = path.join(os.tmpdir(), `pos-ticket-${Date.now()}.bin`);
    fs.writeFileSync(tmp, buffer);
    const target = `\\\\${computer}\\${name}`;
    execFile('cmd.exe', ['/c', 'copy', '/b', tmp, target], (err, stdout, stderr) => {
      fs.unlink(tmp, () => {});
      if (err) return reject(new Error(stderr || err.message));
      resolve();
    });
  });
}

function send(buffer, target) {
  if (target?.mode === 'tcp') {
    if (typeof target.host !== 'string' || !target.host.trim()) return Promise.reject(new Error('Indica la dirección de la impresora'));
    const port = Number(target.port ?? 9100);
    if (!Number.isInteger(port) || port < 1 || port > 65535) return Promise.reject(new Error('Puerto de impresora inválido'));
    return sendTcp(buffer, { host: target.host.trim(), port });
  }
  if (target?.mode === 'share') {
    if (!/^[A-Za-z0-9][A-Za-z0-9 _.\-]{0,127}$/.test(String(target.name ?? ''))) {
      return Promise.reject(new Error('Nombre de impresora compartida inválido'));
    }
    if (target.computer && !/^[A-Za-z0-9][A-Za-z0-9.\-]{0,252}$/.test(String(target.computer))) {
      return Promise.reject(new Error('Nombre de equipo inválido'));
    }
    return sendShared(buffer, target);
  }
  return Promise.reject(new Error('Modo de impresora no soportado: ' + target?.mode));
}

function money(cents) {
  return '$' + (cents / 100).toFixed(2);
}

// Ticket de prueba (ancho de 80 mm = 48 columnas; para 58 mm usa 32)
function buildTestTicket({ cols = 48, openDrawer = true } = {}) {
  const sep = '-'.repeat(cols);
  const row = (left, right) =>
    left.padEnd(cols - right.length, ' ').slice(0, cols - right.length) + right;

  const p = new EscPos();
  p.align('center').bold(true).line('TICKET DE PRUEBA').bold(false);
  p.line('POS Multi-sucursal').line(new Date().toLocaleString('es-MX'));
  p.line(sep).align('left');
  p.line(row('2 x Taco al pastor', money(5000)));
  p.line(row('1 x Refresco 600 ml', money(2500)));
  p.line(row('1 x Pan de elote', money(1800)));
  p.line(sep);
  p.bold(true).line(row('TOTAL', money(9300))).bold(false);
  p.line(sep).align('center');
  p.line('Prueba de acentos: ñ á é í ó ú ¡Gracias!');
  p.feed(4).cut();
  if (openDrawer) p.drawer();
  return p.build();
}

async function printTest(target, opts) {
  await send(buildTestTicket(opts), target);
}

async function openDrawer(target) {
  await send(new EscPos().drawer().build(), target);
}

function clean(value, max = 240) {
  return String(value ?? '').replace(/[\x00-\x1f\x7f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

function wrap(text, width) {
  const words = clean(text).split(' ');
  const lines = [];
  let line = '';
  for (const word of words) {
    if (!word) continue;
    if (word.length > width) {
      if (line) lines.push(line);
      line = '';
      for (let index = 0; index < word.length; index += width) lines.push(word.slice(index, index + width));
      continue;
    }
    if (line && line.length + word.length + 1 > width) {
      lines.push(line);
      line = word;
    } else {
      line += `${line ? ' ' : ''}${word}`;
    }
  }
  if (line) lines.push(line);
  return lines.length ? lines : [''];
}

function moneyRow(label, cents, cols) {
  const value = money(Number(cents));
  const left = clean(label, cols);
  const available = Math.max(0, cols - value.length - 1);
  return left.slice(0, available).padEnd(available, ' ') + ' ' + value;
}

function buildReceipt(receipt, { cols = 48 } = {}) {
  if (![32, 48].includes(cols)) throw new Error('El ancho de ticket debe ser 58 mm o 80 mm');
  if (!receipt || !Array.isArray(receipt.items) || receipt.items.length < 1 || receipt.items.length > 200) {
    throw new Error('El recibo no contiene partidas válidas');
  }
  const p = new EscPos();
  p.align('center').bold(true);
  wrap(receipt.organization, cols).forEach((line) => p.line(line));
  wrap(receipt.branch, cols).forEach((line) => p.line(line));
  p.bold(false).line('RECIBO DE VENTA').line(new Date(receipt.created_at).toLocaleString('es-MX'));
  p.line(`Folio ${clean(receipt.id, cols - 6)}`).line('-'.repeat(cols)).align('left');
  for (const item of receipt.items) {
    wrap(item.product_name, cols).forEach((line) => p.line(line));
    const quantity = `${(Number(item.quantity_milli) / 1000).toFixed(3)} ${clean(item.unit, 12)}`;
    p.line(moneyRow(quantity, item.total_cents, cols));
  }
  p.line('-'.repeat(cols));
  p.line(moneyRow('Subtotal', receipt.subtotal_cents, cols));
  if (Number(receipt.tax_cents)) p.line(moneyRow('Impuestos', receipt.tax_cents, cols));
  p.bold(true).line(moneyRow(receipt.status === 'voided' ? 'TOTAL CANCELADO' : 'TOTAL', receipt.total_cents, cols)).bold(false);
  for (const payment of receipt.payments ?? []) {
    p.line(moneyRow(`Pago ${clean(payment.method, 12)}`, payment.amount_cents, cols));
    if (Number(payment.change_cents)) p.line(moneyRow('Cambio', payment.change_cents, cols));
  }
  if (receipt.status === 'voided') p.align('center').bold(true).line('VENTA CANCELADA').bold(false).align('left');
  p.feed(4).cut();
  return p.build();
}

async function printReceipt(receipt, target, cols) {
  await send(buildReceipt(receipt, { cols }), target);
}

module.exports = { printTest, openDrawer, printReceipt };
