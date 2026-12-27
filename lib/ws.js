'use strict';
// Minimal RFC 6455 WebSocket server side (text frames only), so the app has no dependencies.
const { createHash } = require('crypto');
const { EventEmitter } = require('events');

const MAX = 16 * 1024;

class Socket extends EventEmitter {
  constructor(sock) {
    super();
    this.sock = sock;
    this.buf = Buffer.alloc(0);
    this.parts = [];
    this.open = true;
    this.alive = true;
    sock.setNoDelay(true);
    sock.on('data', d => this.read(d));
    sock.on('error', () => this.terminate());
    sock.on('close', () => this.done());
    sock.on('end', () => this.terminate());
  }

  read(data) {
    this.buf = Buffer.concat([this.buf, data]);
    while (this.open && this.buf.length >= 2) {
      const fin = this.buf[0] & 0x80;
      const op = this.buf[0] & 0x0f;
      const masked = this.buf[1] & 0x80;
      let len = this.buf[1] & 0x7f;
      let at = 2;
      if (len === 126) {
        if (this.buf.length < 4) return;
        len = this.buf.readUInt16BE(2);
        at = 4;
      } else if (len === 127) return this.terminate();
      if (!masked || len > MAX) return this.terminate();
      if (this.buf.length < at + 4 + len) return;
      const mask = this.buf.subarray(at, at + 4);
      const body = Buffer.from(this.buf.subarray(at + 4, at + 4 + len));
      for (let i = 0; i < body.length; i++) body[i] ^= mask[i % 4];
      this.buf = this.buf.subarray(at + 4 + len);
      this.alive = true;
      if (op === 8) return this.terminate();
      if (op === 9) this.frame(10, body);
      else if (op === 0 || op === 1) {
        this.parts.push(body);
        if (this.parts.reduce((n, b) => n + b.length, 0) > MAX) return this.terminate();
        if (fin) {
          const text = Buffer.concat(this.parts).toString('utf8');
          this.parts = [];
          this.emit('message', text);
        }
      }
    }
  }

  frame(op, body) {
    if (!this.open) return;
    const len = body.length;
    let head;
    if (len < 126) head = Buffer.from([0x80 | op, len]);
    else if (len < 65536) head = Buffer.from([0x80 | op, 126, len >> 8, len & 255]);
    else {
      head = Buffer.alloc(10);
      head[0] = 0x80 | op;
      head[1] = 127;
      head.writeBigUInt64BE(BigInt(len), 2);
    }
    this.sock.write(Buffer.concat([head, body]));
  }

  send(obj) { this.frame(1, Buffer.from(JSON.stringify(obj))); }
  ping() { this.frame(9, Buffer.alloc(0)); }
  terminate() { this.sock.destroy(); this.done(); }
  done() {
    if (!this.open) return;
    this.open = false;
    this.emit('close');
  }
}

function accept(req, sock) {
  const key = req.headers['sec-websocket-key'];
  if (!key || String(req.headers.upgrade).toLowerCase() !== 'websocket') {
    sock.destroy();
    return null;
  }
  const hash = createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  sock.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
    `Sec-WebSocket-Accept: ${hash}\r\n\r\n`);
  return new Socket(sock);
}

module.exports = { accept };
