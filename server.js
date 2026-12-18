'use strict';

const express = require('express');
const http = require('http');
const { WebSocketServer, WebSocket } = require('ws');

const app = express();
const srv = http.createServer(app);

// Render gibi reverse proxy arkasında istemci IP'sini al.
// Render'ın x-forwarded-for başlığının ilk adresini kullanırız.
function getClientIp(req) {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.length) {
    return forwarded.split(',')[0].trim().slice(0, 64) || 'unknown';
  }
  return req.socket.remoteAddress || 'unknown';
}

// Basit, bellekte tutulan pencere tabanlı limit.
// Tek Render instance'ı için uygundur; çoklu instance'ta ortak Redis gerekir.
const buckets = new Map();

function allowed(key, limit, windowMs) {
  const now = Date.now();
  let item = buckets.get(key);
  if (!item || now >= item.resetAt) {
    item = { count: 0, resetAt: now + windowMs };
    buckets.set(key, item);
  }
  item.count += 1;
  return item.count <= limit;
}

// Eski sayaçları temizle.
setInterval(() => {
  const now = Date.now();
  for (const [key, value] of buckets) {
    if (now >= value.resetAt) buckets.delete(key);
  }
}, 60_000).unref();

// Ana sayfa isteklerine basit sınır: IP başına dakikada 120 istek.
app.use((req, res, next) => {
  const ip = getClientIp(req);
  if (!allowed(`http:${ip}`, 120, 60_000)) {
    res.set('Retry-After', '60');
    return res.status(429).send('Çok fazla istek. Bir dakika sonra tekrar deneyin.');
  }
  next();
});

app.get('/', (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.sendFile(__dirname + '/index.html');
});

app.get('/healthz', (req, res) => res.status(200).send('ok'));

const wss = new WebSocketServer({
  server: srv,
  path: '/ws',
  maxPayload: 16 * 1024,
  perMessageDeflate: false
});

const rooms = new Map();
const activeByIp = new Map();
let nextPeer = 0;

function send(ws, value) {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(value));
  }
}

function cleanRoom(room) {
  const set = rooms.get(room);
  if (set && set.size === 0) rooms.delete(room);
}

wss.on('connection', (ws, req) => {
  const ip = getClientIp(req);

  // Bağlantı denemesi ve aynı IP'den açık bağlantı sınırı.
  if (!allowed(`ws-connect:${ip}`, 30, 60_000)) {
    ws.close(1013, 'Too many connection attempts');
    return;
  }

  const active = activeByIp.get(ip) || 0;
  if (active >= 8) {
    ws.close(1013, 'Too many open connections');
    return;
  }

  const room = (new URL(req.url, 'http://localhost').searchParams.get('room') || '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
    .slice(0, 12);

  if (!room) {
    ws.close(1008, 'Invalid room');
    return;
  }

  // Oda başına IP'nin hızlı oda denemelerini sınırla.
  if (!allowed(`room:${ip}`, 20, 60_000)) {
    ws.close(1013, 'Too many room attempts');
    return;
  }

  let peers = rooms.get(room);
  if (!peers) {
    peers = new Map();
    rooms.set(room, peers);
  }

  if (peers.size >= 2) {
    send(ws, { type: 'full' });
    ws.close(1008, 'Room is full');
    return;
  }

  // Bağlantı yalnızca geçerli ve boş bir odaya kabul edilince sayaca eklenir.
  activeByIp.set(ip, active + 1);

  const id = 'p' + (++nextPeer).toString(36) + Math.random().toString(36).slice(2, 6);
  peers.set(id, ws);

  let closed = false;
  const messageWindows = new Map();

  function overLimit(topic, limit, windowMs) {
    const now = Date.now();
    let item = messageWindows.get(topic);
    if (!item || now >= item.resetAt) {
      item = { count: 0, resetAt: now + windowMs };
      messageWindows.set(topic, item);
    }
    item.count += 1;
    return item.count > limit;
  }

  function broadcastPeers() {
    const ids = [...peers.keys()];
    for (const [peerId, peerWs] of peers) {
      send(peerWs, { type: 'peers', me: peerId, peers: ids });
    }
  }

  broadcastPeers();

  ws.on('message', (raw) => {
    if (raw.length > 12 * 1024) return;

    let message;
    try {
      message = JSON.parse(raw.toString());
    } catch {
      return;
    }

    if (!message || typeof message.topic !== 'string' || !message.data ||
        typeof message.data !== 'object' || Array.isArray(message.data)) return;

    // Tüm mesajlara genel hız sınırı.
    if (overLimit('all', 30, 10_000)) {
      ws.close(1008, 'Message rate exceeded');
      return;
    }

    const { topic, data } = message;

    if (topic === 'chat') {
      if (overLimit('chat', 8, 10_000)) return;
      if (typeof data.t !== 'string' || !data.t.trim() || data.t.length > 400) return;

      for (const [peerId, peerWs] of peers) {
        if (peerId !== id) send(peerWs, { topic, data: { t: data.t.slice(0, 400) }, from: id });
      }
      return;
    }

    if (topic === 'load') {
      if (overLimit('load', 5, 10_000)) return;
      if (typeof data.src !== 'string' || data.src.length > 2048 ||
          !/^https:\/\//i.test(data.src)) return;

      for (const [peerId, peerWs] of peers) {
        if (peerId !== id) send(peerWs, { topic, data: { src: data.src }, from: id });
      }
      return;
    }

    if (topic === 'ctl') {
      if (overLimit('ctl', 20, 10_000)) return;
      const actions = ['play', 'pause', 'seek'];
      if (typeof data.a !== 'string' || !actions.includes(data.a)) return;
      if (typeof data.t !== 'number' || !Number.isFinite(data.t) ||
          data.t < 0 || data.t > 86_400) return;

      for (const [peerId, peerWs] of peers) {
        if (peerId !== id) send(peerWs, { topic, data: { a: data.a, t: data.t }, from: id });
      }
      return;
    }

    if (topic === 'sig') {
      if (overLimit('sig', 60, 10_000)) return;
      if (typeof data.to !== 'string' || data.to === id) return;

      const target = peers.get(data.to);
      if (!target || target.readyState !== WebSocket.OPEN) return;

      // Yalnızca WebRTC offer/answer veya ICE candidate aktar.
      const hasDescription = data.d && typeof data.d === 'object' &&
        ['offer', 'answer', 'pranswer', 'rollback'].includes(data.d.type) &&
        typeof data.d.sdp === 'string' && data.d.sdp.length <= 10_000;
      const hasCandidate = data.c && typeof data.c === 'object' &&
        typeof data.c.candidate === 'string' && data.c.candidate.length <= 2_000;

      if (!hasDescription && !hasCandidate) return;

      const payload = { to: data.to };
      if (hasDescription) payload.d = data.d;
      if (hasCandidate) payload.c = data.c;
      send(target, { topic, data: payload, from: id });
    }
  });

  ws.on('close', () => {
    if (closed) return;
    closed = true;

    const count = Math.max(0, (activeByIp.get(ip) || 1) - 1);
    if (count === 0) activeByIp.delete(ip);
    else activeByIp.set(ip, count);

    peers.delete(id);
    cleanRoom(room);
    if (peers.size) broadcastPeers();
  });

  ws.on('error', () => {
    // close olayı sayaçları ve oda üyeliğini temizler.
  });
});

// WebSocket ping/pong ile kopmuş bağlantıları temizle.
const heartbeat = setInterval(() => {
  for (const ws of wss.clients) {
    if (ws.isAlive === false) {
      ws.terminate();
      continue;
    }
    ws.isAlive = false;
    ws.ping();
  }
}, 25_000);

wss.on('connection', (ws) => {
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });
});

wss.on('close', () => clearInterval(heartbeat));

srv.listen(process.env.PORT || 3000, () => console.log('EVIN hazır'));
