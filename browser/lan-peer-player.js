/*
 * lan-peer — player side. Attach after socket.io-client is loaded.
 *
 *   const peer = LanPeer.player(sock, {
 *     mode: 'prefer',                              // 'off' | 'prefer' | 'require'
 *     timeoutMs: 2500,
 *     fallbackEmit: (msg) => sock.emit('player:buzz', msg),
 *     onTransportChange: (t) => { ... },
 *   });
 *
 *   peer.send({ type: 'buzz' });
 *   // returns 'rtc' | 'ws' | 'blocked' — which transport carried it
 *
 * Auto-opens a DataChannel to the first board registered in the room,
 * silently falls back to Socket.IO if WebRTC never comes up within the
 * timeout. The game layer calls send() and doesn't care.
 */
(function (global) {
  function player(sock, opts) {
    opts = opts || {};
    const mode = opts.mode || 'prefer';
    const timeoutMs = opts.timeoutMs || 2500;
    const iceServers = opts.iceServers || [];
    const onTransportChange = typeof opts.onTransportChange === 'function' ? opts.onTransportChange : null;
    const fallbackEmit = typeof opts.fallbackEmit === 'function' ? opts.fallbackEmit : null;

    const listeners = new Map();
    const st = {
      mode,
      transport: 'ws',   // starts on ws; promotes to 'rtc' only when the DC opens
      pc: null,
      dc: null,
      boardId: null,
      timeoutHandle: null,
    };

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

    function setTransport(t) {
      if (st.transport === t) return;
      st.transport = t;
      if (onTransportChange) try { onTransportChange(t); } catch (_) {}
      emit('transportChange', t);
    }

    function teardown() {
      if (st.timeoutHandle) { clearTimeout(st.timeoutHandle); st.timeoutHandle = null; }
      if (st.dc) { try { st.dc.close(); } catch (_) {} st.dc = null; }
      if (st.pc) { try { st.pc.close(); } catch (_) {} st.pc = null; }
    }

    async function connectTo(boardId) {
      if (st.mode === 'off') return;
      teardown();
      st.boardId = boardId;

      const pc = new RTCPeerConnection({ iceServers });
      st.pc = pc;

      // Unreliable, unordered — one-shot buzz semantics.
      const dc = pc.createDataChannel('buzz', { ordered: false, maxRetransmits: 0 });
      st.dc = dc;

      dc.onopen = () => setTransport('rtc');
      dc.onclose = () => {
        if (st.transport === 'rtc' && st.mode !== 'require') setTransport('ws');
      };
      dc.onmessage = (ev) => {
        let obj;
        try { obj = JSON.parse(ev.data); } catch (_) { return; }
        emit('message', obj);
      };

      pc.onicecandidate = (ev) => {
        if (!ev.candidate) return;
        sock.emit('lanpeer:signal', { to: boardId, kind: 'ice', data: ev.candidate });
      };
      pc.onconnectionstatechange = () => {
        if (pc.connectionState === 'failed') {
          if (st.mode !== 'require') setTransport('ws');
          teardown();
        }
      };

      try {
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        sock.emit('lanpeer:signal', { to: boardId, kind: 'offer', data: offer });
      } catch (e) {
        console.warn('[lan-peer] offer failed', e);
        if (st.mode !== 'require') setTransport('ws');
        teardown();
        return;
      }

      st.timeoutHandle = setTimeout(() => {
        if (!st.dc || st.dc.readyState !== 'open') {
          if (st.mode !== 'require') setTransport('ws');
          teardown();
        }
      }, timeoutMs);
    }

    function kickoff() {
      if (st.mode === 'off') return;
      sock.emit('lanpeer:listBoards', null, (reply) => {
        if (!reply || !reply.ok || !reply.boards || !reply.boards.length) return;
        connectTo(reply.boards[0]);
      });
    }

    sock.on('lanpeer:signal', async (msg) => {
      if (!msg || !msg.from || !msg.kind) return;
      if (st.boardId && msg.from !== st.boardId) return;
      if (msg.kind === 'answer' && st.pc) {
        try { await st.pc.setRemoteDescription(msg.data); } catch (e) { console.warn('[lan-peer] setRemoteDescription', e); }
      } else if (msg.kind === 'ice' && st.pc) {
        try { await st.pc.addIceCandidate(msg.data); } catch (_) {}
      }
    });

    sock.on('lanpeer:boardAvailable', (msg) => {
      if (st.mode === 'off') return;
      if (st.transport === 'rtc') return;
      if (!msg || !msg.boardId) return;
      connectTo(msg.boardId);
    });

    sock.on('lanpeer:boardGone', (msg) => {
      if (!msg || !msg.boardId) return;
      if (st.boardId === msg.boardId) {
        teardown();
        st.boardId = null;
        setTransport('ws');
      }
    });

    sock.on('disconnect', () => {
      teardown();
      st.boardId = null;
      setTransport('ws');
    });

    if (st.mode !== 'off') {
      if (sock.connected) kickoff();
      else sock.once('connect', kickoff);
    }

    return {
      on,
      get mode() { return st.mode; },
      get transport() { return st.transport; },
      send(msg) {
        if (st.mode !== 'off' && st.dc && st.dc.readyState === 'open') {
          try { st.dc.send(JSON.stringify(msg)); return 'rtc'; } catch (_) {}
        }
        if (st.mode === 'require') { emit('sendBlocked', msg); return 'blocked'; }
        if (fallbackEmit) { fallbackEmit(msg); return 'ws'; }
        return 'dropped';
      },
      setMode(m) {
        if (m === st.mode) return;
        st.mode = m;
        if (m === 'off') { teardown(); setTransport('ws'); }
        else if (st.transport !== 'rtc') kickoff();
      },
      close() { teardown(); },
    };
  }

  global.LanPeer = global.LanPeer || {};
  global.LanPeer.player = player;
})(typeof window !== 'undefined' ? window : globalThis);
