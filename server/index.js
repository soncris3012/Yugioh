import fs from 'node:fs';
import http from 'node:http';
import { Server } from 'socket.io';
import {
  CLIENT_TO_SERVER_EVENTS,
  SERVER_TO_CLIENT_EVENTS
} from '../shared/contracts.js';
import { createSupabaseBackend } from './supabase-admin.js';
import { RoomManager } from './room-manager.js';
import { MatchmakingQueue } from './matchmaking.js';

export function loadCatalogMap(catalogPath = new URL('../catalog-data.json', import.meta.url)) {
  const list = JSON.parse(fs.readFileSync(catalogPath, 'utf8'));
  return Object.fromEntries(list.map(c => [c.id, c]));
}

export function createPvpServer({
  port = Number(process.env.PORT || 3001),
  corsOrigin = process.env.CORS_ORIGIN || '*',
  cards = loadCatalogMap(),
  backendOptions = {},
  rng = Math.random,
  idleRoomTtlMs = 5 * 60 * 1000,
  turnDurationSec = 60,
  reconnectGraceMs = 75 * 1000,
  queueTickMs = 2000
} = {}) {
  const allowedOrigins = corsOrigin === '*'
    ? '*'
    : corsOrigin.split(',').map(s => s.trim()).filter(Boolean);

  const backend = createSupabaseBackend({ ...backendOptions, cards });
  const httpServer = http.createServer((req, res) => {
    if (req.url === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
      res.end(JSON.stringify({
        ok: true,
        rooms: roomManager.roomCount,
        queued: queue.size,
        supabaseAuthConfigured: backend.hasSupabaseAuth
      }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Yu-Gi-Oh! Duel Arena PvP Server Running');
  });

  const io = new Server(httpServer, {
    cors: { origin: allowedOrigins, methods: ['GET', 'POST'], credentials: true }
  });

  const roomManager = new RoomManager({
    io,
    cards,
    backend,
    rng,
    idleRoomTtlMs,
    turnDurationSec,
    reconnectGraceMs
  });

  const queue = new MatchmakingQueue({
    roomManager,
    io,
    tickMs: queueTickMs
  });
  queue.start();

  io.use(async (socket, next) => {
    try {
      const auth = socket.handshake.auth || {};
      const user = await backend.resolveUser(auth.token, auth);
      socket.data.user = user;
      next();
    } catch (err) {
      next(new Error(err.message || 'Authentication failed'));
    }
  });

  function wrap(socket, handler) {
    return async (payload = {}, ack) => {
      try {
        const result = await handler(payload);
        if (typeof ack === 'function') ack({ ok: true, data: result });
      } catch (err) {
        const message = err?.message || 'Thao tác không hợp lệ.';
        socket.emit(SERVER_TO_CLIENT_EVENTS.MATCH_ERROR, { message });
        if (typeof ack === 'function') ack({ ok: false, error: message });
      }
    };
  }

  io.on('connection', socket => {
    const user = socket.data.user;

    socket.on(CLIENT_TO_SERVER_EVENTS.CREATE_ROOM, wrap(socket, payload => {
      queue.removeByUserId(user.userId);
      return roomManager.createRoom(user, socket, payload);
    }));

    socket.on(CLIENT_TO_SERVER_EVENTS.JOIN_ROOM, wrap(socket, payload => {
      queue.removeByUserId(user.userId);
      return roomManager.joinRoom(payload.roomId, user, socket, payload);
    }));

    socket.on(CLIENT_TO_SERVER_EVENTS.SET_READY, wrap(socket, payload => (
      roomManager.setReady(socket, payload)
    )));

    socket.on(CLIENT_TO_SERVER_EVENTS.START_MATCH, wrap(socket, payload => {
      roomManager.startMatch(payload?.roomId || socket, socket);
      return { started: true };
    }));

    socket.on(CLIENT_TO_SERVER_EVENTS.FIND_MATCH, wrap(socket, payload => {
      const deck = payload?.deck ? backend.sanitizeDeck(payload.deck) : user.deck;
      return queue.enqueue(user, socket, { deck });
    }));

    socket.on(CLIENT_TO_SERVER_EVENTS.CANCEL_MATCH, wrap(socket, () => {
      queue.removeByUserId(user.userId);
      return { cancelled: true };
    }));

    socket.on(CLIENT_TO_SERVER_EVENTS.GAME_ACTION, wrap(socket, async payload => {
      await roomManager.handleGameAction(socket, payload);
      return { applied: true };
    }));

    socket.on(CLIENT_TO_SERVER_EVENTS.RECONNECT_ROOM, wrap(socket, payload => (
      roomManager.reconnectRoom(user, socket, payload)
    )));

    socket.on(CLIENT_TO_SERVER_EVENTS.LEAVE_ROOM, wrap(socket, () => {
      queue.removeByUserId(user.userId);
      roomManager.leaveRoom(socket);
      return { left: true };
    }));

    socket.on('disconnect', () => {
      queue.removeBySocketId(socket.id);
      roomManager.handleDisconnect(socket);
    });
  });

  async function listen() {
    await new Promise(resolve => httpServer.listen(port, resolve));
    const addr = httpServer.address();
    return typeof addr === 'object' && addr ? addr.port : port;
  }

  async function close() {
    queue.stop();
    roomManager.destroyAll();
    await new Promise(resolve => io.close(() => resolve()));
    if (httpServer.listening) {
      await new Promise(resolve => httpServer.close(resolve));
    }
  }

  return { httpServer, io, roomManager, queue, backend, listen, close };
}

const isEntrypoint = process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/'));
if (isEntrypoint) {
  const server = createPvpServer();
  const actualPort = await server.listen();
  console.log(`Yu-Gi-Oh! PvP Socket.IO server listening on port ${actualPort}`);
}
