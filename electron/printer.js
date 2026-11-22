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
  if (target.mode === 'tcp') return sendTcp(buffer, target);
  if (target.mode === 'share') return sendShared(buffer, target);
  return Promise.reject(new Error('Modo de impresora no soportado: ' + target.mode));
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

module.exports = { printTest, openDrawer };
