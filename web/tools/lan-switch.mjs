// Virtual LAN WebSocket switch (/lan) for ProStreet co-op / LAN play.
// Implements the control and binary frame protocol expected by web/src/net/index.ts.
import crypto from 'node:crypto';

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const NET_KIND_BUNDLE = 32;
const NET_BUNDLE_STAMPED = 0x01;
const NET_BROADCAST = 0xffffffff;
const SUBNET_BASE = 0x0a4d0000; // 10.77.0.0/21
const SUBNET_MASK = '255.255.248.0';
const SUBNET_BCAST = 0x0a4d07ff;

function encodeWsFrame(opcode, payload) {
  const buf = typeof payload === 'string' ? Buffer.from(payload, 'utf8') : Buffer.from(payload);
  const len = buf.length;
  let hdr;
  if (len < 126) {
    hdr = Buffer.allocUnsafe(2);
    hdr[0] = 0x80 | opcode;
    hdr[1] = len;
  } else if (len < 65536) {
    hdr = Buffer.allocUnsafe(4);
    hdr[0] = 0x80 | opcode;
    hdr[1] = 126;
    hdr.writeUInt16BE(len, 2);
  } else {
    hdr = Buffer.allocUnsafe(10);
    hdr[0] = 0x80 | opcode;
    hdr[1] = 127;
    hdr.writeUInt32BE(0, 2);
    hdr.writeUInt32BE(len, 6);
  }
  return Buffer.concat([hdr, buf]);
}

function attachWs(socket, onMsg, onClose) {
  let buf = Buffer.alloc(0);
  let closed = false;
  let fragOp = 0;
  let fragChunks = [];

  const sendText = (s) => { if (!closed && !socket.destroyed) socket.write(encodeWsFrame(0x1, s)); };
  const sendBin = (b) => { if (!closed && !socket.destroyed) socket.write(encodeWsFrame(0x2, b)); };
  const close = (code = 1000) => {
    if (closed) return;
    closed = true;
    if (!socket.destroyed) {
      const p = Buffer.allocUnsafe(2);
      p.writeUInt16BE(code, 0);
      try { socket.end(encodeWsFrame(0x8, p)); } catch {}
    }
    onClose();
  };

  socket.on('data', (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    while (buf.length >= 2) {
      const b0 = buf[0], b1 = buf[1];
      const fin = (b0 & 0x80) !== 0;
      const op = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let len = b1 & 0x7f;
      let off = 2;
      if (len === 126) {
        if (buf.length < 4) return;
        len = buf.readUInt16BE(2);
        off = 4;
      } else if (len === 127) {
        if (buf.length < 10) return;
        len = buf.readUInt32BE(6);
        off = 10;
      }
      if (masked) {
        if (buf.length < off + 4 + len) return;
        const mask = buf.subarray(off, off + 4);
        off += 4;
        const payload = Buffer.from(buf.subarray(off, off + len));
        for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];
        buf = buf.subarray(off + len);
        if (op === 0x8) { close(1000); return; }
        if (op === 0x9) { if (!socket.destroyed) socket.write(encodeWsFrame(0xA, payload)); continue; }
        if (op === 0xA) continue;
        if (op === 0x0) {
          fragChunks.push(payload);
          if (fin) {
            const full = Buffer.concat(fragChunks);
            fragChunks = [];
            onMsg(fragOp === 0x1 ? full.toString('utf8') : full);
          }
        } else if (!fin) {
          fragOp = op;
          fragChunks = [payload];
        } else {
          onMsg(op === 0x1 ? payload.toString('utf8') : payload);
        }
      } else {
        close(1002);
        return;
      }
    }
  });
  socket.on('close', () => { if (!closed) { closed = true; onClose(); } });
  socket.on('error', () => { if (!closed) { closed = true; onClose(); } });
  return { sendText, sendBin, close };
}

export function attachLanSwitch(server) {
  const peersByVip = new Map();
  let nextHost = 2;

  function allocVip() {
    for (let i = 0; i < 2000; i++) {
      const host = nextHost;
      nextHost = nextHost >= 2046 ? 2 : nextHost + 1;
      const vip = (SUBNET_BASE | host) >>> 0;
      if (!peersByVip.has(vip)) return vip;
    }
    return null;
  }

  function peerListPayload() {
    const peers = [];
    for (const p of peersByVip.values()) peers.push({ vip: p.vip, name: p.name });
    return JSON.stringify({ t: 'peers', peers });
  }

  function broadcastPeers() {
    const msg = peerListPayload();
    for (const p of peersByVip.values()) p.ws.sendText(msg);
  }

  function broadcastRoom(room) {
    if (!room) return;
    const members = [];
    for (const p of peersByVip.values()) {
      if (p.room === room) members.push({ vip: p.vip, name: p.name, car: p.car || '' });
    }
    const msg = JSON.stringify({ t: 'room_peers', room, peers: members });
    for (const p of peersByVip.values()) {
      if (p.room === room) p.ws.sendText(msg);
    }
  }

  function relayFrame(sender, frame) {
    if (frame.length < 16) return;
    frame.writeUInt32BE(sender.vip >>> 0, 4);
    const kind = frame[0];
    const dst = frame.readUInt32BE(8);
    const dport = frame.readUInt16BE(14);
    const isBcast = dst === NET_BROADCAST || dst === SUBNET_BCAST || dst === 0x0a4d00fd;
    if (isBcast) {
      if (kind === 1 /* NET_KIND_UDP: co-op / event room */) {
        for (const p of peersByVip.values()) {
          if (p.vip === sender.vip) continue;
          if (!sender.room || p.room === sender.room) p.ws.sendBin(frame);
        }
        return;
      }
      const bit = 1 << (dport % 31);
      for (const p of peersByVip.values()) {
        if (p.vip === sender.vip) continue;
        if (p.lan && (!p.udp || (p.udp & bit))) p.ws.sendBin(frame);
      }
    } else {
      const target = peersByVip.get(dst >>> 0);
      if (target && target.vip !== sender.vip) target.ws.sendBin(frame);
    }
  }

  function handleBinary(sender, data) {
    if (data.length < 4) return;
    if (data[0] !== NET_KIND_BUNDLE) {
      relayFrame(sender, Buffer.from(data));
      return;
    }
    let off = (data[1] & NET_BUNDLE_STAMPED) ? 16 : 4;
    while (off + 4 <= data.length) {
      const k = data[off];
      const len = data.readUInt16BE(off + 2);
      off += 4;
      const dsts = [];
      for (let i = 0; i < k && off + 4 <= data.length; i++) {
        dsts.push(data.readUInt32BE(off));
        off += 4;
      }
      if (off + len > data.length) break;
      const frame = Buffer.from(data.subarray(off, off + len));
      off += len;
      if (dsts.length > 0 && frame.length >= 16) {
        for (const d of dsts) {
          const copy = Buffer.from(frame);
          copy.writeUInt32BE(d >>> 0, 8);
          relayFrame(sender, copy);
        }
      } else {
        relayFrame(sender, frame);
      }
    }
  }

  server.on('upgrade', (req, socket) => {
    const u = new URL(req.url, 'http://localhost');
    if (u.pathname !== '/lan') { socket.destroy(); return; }
    const key = req.headers['sec-websocket-key'];
    if (!key) { socket.destroy(); return; }
    const accept = crypto.createHash('sha1').update(key + WS_GUID).digest('base64');
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n' +
      'Upgrade: websocket\r\n' +
      'Connection: Upgrade\r\n' +
      `Sec-WebSocket-Accept: ${accept}\r\n\r\n`
    );

    let peer = null;
    const ws = attachWs(socket, (msg) => {
      if (typeof msg !== 'string') {
        if (peer) handleBinary(peer, msg);
        return;
      }
      let m;
      try { m = JSON.parse(msg); } catch { return; }
      if (m.t === 'hello') {
        if (!peer) {
          const vip = allocVip();
          if (!vip) { ws.close(1013); return; }
          peer = {
            vip,
            name: String(m.name || 'player').slice(0, 32),
            lan: !!m.lan,
            udp: (m.udp >>> 0) || 0,
            room: '',
            car: '',
            token: crypto.randomBytes(8).toString('hex'),
            ws,
          };
          peersByVip.set(vip, peer);
          ws.sendText(JSON.stringify({ t: 'welcome', vip, mask: SUBNET_MASK, token: peer.token }));
          broadcastPeers();
        }
      } else if (m.t === 'join_event' && peer) {
        const prev = peer.room;
        peer.room = String(m.room || '').slice(0, 64);
        peer.car = String(m.car || '').slice(0, 32);
        if (prev && prev !== peer.room) broadcastRoom(prev);
        broadcastRoom(peer.room);
      } else if (m.t === 'leave_event' && peer) {
        const prev = peer.room;
        peer.room = '';
        peer.car = '';
        if (prev) {
          ws.sendText(JSON.stringify({ t: 'room_peers', room: '', peers: [] }));
          broadcastRoom(prev);
        }
      } else if (m.t === 'lan' && peer) {
        peer.lan = !!m.lan;
        if ('udp' in m) peer.udp = (m.udp >>> 0) || 0;
      } else if (m.t === 'ping') {
        ws.sendText(JSON.stringify({ t: 'pong', id: m.id }));
      }
    }, () => {
      if (peer) {
        const prev = peer.room;
        peersByVip.delete(peer.vip);
        if (prev) broadcastRoom(prev);
        broadcastPeers();
        peer = null;
      }
    });
  });

  return {
    peerCount: () => peersByVip.size,
    peerList: () => [...peersByVip.values()].map(p => ({ name: p.name, room: p.room || '', car: p.car || '' })),
  };
}
