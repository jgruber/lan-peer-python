/*
 * lan-peer — board side. Attach after socket.io-client is loaded.
 *
 *   const peer = LanPeer.board(sock);
 *   peer.on('message', (fromSocketId, obj, meta) => { ... });
 *
 * The board registers with the server as the race judge for its room,
 * answers incoming RTCPeerConnection offers from phones, and surfaces
 * every data-channel message with its arrival timestamp.
 *
 * Uses the browser's native RTCPeerConnection — no simple-peer, no build
 * step. iceServers is empty: on the same LAN, host candidates (plain or
 * mDNS) suffice. A STUN entry can be added via opts.iceServers if any
 * client turns up on a different L2 segment.
 */
(function (global) {
  function board(sock, opts) {
    opts = opts || {};
    const iceServers = opts.iceServers || [];
    const listeners = new Map(); // type -> cb[]
    const peers = new Map();     // socketId -> { pc, dc, state }
    let registered = false;

    function emit(type) {
      const list = listeners.get(type);
      if (!list) return;
      const args = Array.prototype.slice.call(arguments, 1);
      for (let i = 0; i < list.length; i++) {
        try { list[i].apply(null, args); } catch (e) { console.warn('[lan-peer] listener error', e); }
      }
    }

    function on(type, cb) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(cb);
    }

    function register() {
      sock.emit('lanpeer:registerBoard', null, (ack) => {
        registered = !!(ack && ack.ok);
        if (registered) emit('registered');
        else emit('registerFailed', ack && ack.error);
      });
    }

    function wirePeer(fromId, pc) {
      const p = { pc, dc: null, state: 'connecting' };
      peers.set(fromId, p);
      emit('peerState', fromId, p.state);

      pc.ondatachannel = (ev) => {
        p.dc = ev.channel;
        p.dc.onopen = () => {
          p.state = 'open';
          emit('peerState', fromId, p.state);
        };
        p.dc.onmessage = (mev) => {
          const receivedAt = performance.now();
          const wallAt = Date.now();
          let obj;
          try { obj = JSON.parse(mev.data); } catch (_) { return; }
          emit('message', fromId, obj, { transport: 'rtc', receivedAt, wallAt });
        };
        p.dc.onclose = () => {
          p.state = 'closed';
          emit('peerState', fromId, p.state);
        };
      };
      pc.onicecandidate = (ev) => {
        if (!ev.candidate) return;
        sock.emit('lanpeer:signal', { to: fromId, kind: 'ice', data: ev.candidate });
      };
      pc.onconnectionstatechange = () => {
        if (pc.connectionState === 'failed' || pc.connectionState === 'disconnected') {
          p.state = 'failed';
          emit('peerState', fromId, p.state);
        }
      };
      return p;
    }

    async function handleOffer(fromId, data) {
      // Fresh pc per offer. If one exists, tear it down.
      const existing = peers.get(fromId);
      if (existing) {
        try { existing.pc.close(); } catch (_) {}
        peers.delete(fromId);
      }
      const pc = new RTCPeerConnection({ iceServers });
      wirePeer(fromId, pc);
      try {
        await pc.setRemoteDescription(data);
        const ans = await pc.createAnswer();
        await pc.setLocalDescription(ans);
        sock.emit('lanpeer:signal', { to: fromId, kind: 'answer', data: ans });
      } catch (e) {
        console.warn('[lan-peer] board offer handling failed', e);
      }
    }

    async function handleIce(fromId, candidate) {
      const p = peers.get(fromId);
      if (!p || !p.pc) return;
      try { await p.pc.addIceCandidate(candidate); } catch (_) {
        // Trickle race — some candidates land before setRemoteDescription;
        // the browser retries, so swallow.
      }
    }

    sock.on('lanpeer:signal', (msg) => {
      if (!msg || !msg.from || !msg.kind) return;
      if (msg.kind === 'offer') handleOffer(msg.from, msg.data);
      else if (msg.kind === 'ice') handleIce(msg.from, msg.data);
      // 'answer' is only for the player side; board ignores.
    });

    if (sock.connected) register();
    sock.on('connect', register);

    return {
      on,
      isRegistered() { return registered; },
      peerIds() { return [...peers.keys()]; },
      peerState(socketId) {
        const p = peers.get(socketId);
        return p ? p.state : 'none';
      },
      sendTo(socketId, msg) {
        const p = peers.get(socketId);
        if (!p || !p.dc || p.dc.readyState !== 'open') return false;
        try { p.dc.send(JSON.stringify(msg)); return true; } catch (_) { return false; }
      },
      broadcast(msg) {
        const s = JSON.stringify(msg);
        for (const p of peers.values()) {
          if (p.dc && p.dc.readyState === 'open') {
            try { p.dc.send(s); } catch (_) {}
          }
        }
      },
      close() {
        for (const p of peers.values()) {
          try { p.pc.close(); } catch (_) {}
        }
        peers.clear();
        sock.emit('lanpeer:unregisterBoard');
      },
    };
  }

  global.LanPeer = global.LanPeer || {};
  global.LanPeer.board = board;
})(typeof window !== 'undefined' ? window : globalThis);
