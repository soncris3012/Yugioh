import {
  CLIENT_TO_SERVER_EVENTS,
  MATCH_MODES,
  SERVER_TO_CLIENT_EVENTS,
  snapshotDuelState
} from '../shared/contracts.js';
import { IGameTransport } from './game-transport.js';

/**
 * WebSocket transport connecting the Duel Arena UI and PvP Lobby to the
 * authoritative Node.js + Socket.IO server while preserving IGameTransport.
 */
export class OnlineSocketAdapter extends IGameTransport {
  #serverUrl;
  #token;
  #profile;
  #deck;
  #ioFactory;
  #socket = null;
  #clientState = null;
  #room = null;
  #lobbyListeners = new Set();

  constructor({
    serverUrl,
    token,
    profile = {},
    deck = null,
    mode = MATCH_MODES.PRIVATE,
    ioFactory = null
  }) {
    super(mode);
    this.#serverUrl = String(serverUrl || '').replace(/\/+$/, '');
    this.#token = token;
    this.#profile = profile;
    this.#deck = deck;
    this.#ioFactory = ioFactory;
  }

  onLobbyEvent(listener) {
    this.#lobbyListeners.add(listener);
    return () => this.#lobbyListeners.delete(listener);
  }

  #emitLobby(type, payload) {
    for (const listener of this.#lobbyListeners) {
      listener({ type, payload });
    }
  }

  get connected() {
    return Boolean(this.#socket?.connected);
  }

  get room() {
    return this.#room;
  }

  async #loadIo() {
    if (this.#ioFactory) return this.#ioFactory;
    const mod = typeof window === 'undefined'
      ? await import('socket.io-client')
      : await import('/vendor/socket.io-client.js');
    return mod.io || mod.default?.io || mod.default;
  }

  async connect() {
    if (this.#socket?.connected) return this.#socket;
    if (!this.#serverUrl) throw new Error('Chưa cấu hình URL Server PvP.');
    const ioFn = await this.#loadIo();
    return new Promise((resolve, reject) => {
      const socket = ioFn(this.#serverUrl, {
        auth: {
          token: this.#token,
          username: this.#profile?.username || 'Duelist',
          elo: this.#profile?.elo ?? 1000,
          deck: this.#deck
        },
        transports: ['websocket', 'polling'],
        reconnection: true,
        reconnectionAttempts: 5
      });
      this.#socket = socket;
      let settled = false;

      socket.once('connect', () => {
        settled = true;
        this.#emitLobby('connected', { socketId: socket.id });
        resolve(socket);
      });

      socket.once('connect_error', err => {
        if (!settled) {
          settled = true;
          reject(new Error(err?.message || 'Không kết nối được Server PvP.'));
        }
      });

      socket.on('disconnect', reason => {
        this.#emitLobby('disconnected', { reason });
      });

      socket.on(SERVER_TO_CLIENT_EVENTS.ROOM_UPDATED, room => {
        this.#room = room;
        this.mode = room.mode || this.mode;
        this.#emitLobby('room_updated', room);
      });

      socket.on(SERVER_TO_CLIENT_EVENTS.MATCH_FOUND, room => {
        this.#room = room;
        this.mode = room.mode || MATCH_MODES.RANKED;
        this.#emitLobby('match_found', room);
      });

      socket.on(SERVER_TO_CLIENT_EVENTS.MATCH_STARTED, payload => {
        this.#clientState = payload.state;
        this.mode = payload.mode || this.mode;
        this.#emitLobby('match_started', payload);
        this.emit({
          state: this.#clientState,
          prevSnapshot: null,
          action: null,
          source: payload.reconnected ? 'sync' : 'init',
          roomId: payload.roomId,
          mode: this.mode
        });
      });

      socket.on(SERVER_TO_CLIENT_EVENTS.STATE_UPDATE, payload => {
        const prevSnapshot = snapshotDuelState(this.#clientState);
        this.#clientState = payload.state;
        this.emit({
          state: this.#clientState,
          prevSnapshot,
          action: payload.action || null,
          source: payload.source || 'opponent',
          roomId: payload.roomId,
          mode: this.mode
        });
      });

      socket.on(SERVER_TO_CLIENT_EVENTS.TURN_TIMER, payload => {
        this.emit({ timer: payload });
      });

      socket.on(SERVER_TO_CLIENT_EVENTS.OPPONENT_DISCONNECTED, payload => {
        this.emit({ disconnectBanner: payload });
      });

      socket.on(SERVER_TO_CLIENT_EVENTS.MATCH_ENDED, payload => {
        this.#emitLobby('match_ended', payload);
        this.emit({ matchEnded: payload });
      });

      socket.on(SERVER_TO_CLIENT_EVENTS.MATCH_ERROR, payload => {
        const msg = payload?.message || 'Lỗi phòng đấu.';
        this.#emitLobby('error', { message: msg });
        this.emit({ state: this.#clientState, error: msg });
      });
    });
  }

  #call(event, payload = {}) {
    if (!this.#socket?.connected) {
      return Promise.reject(new Error('Chưa kết nối tới Server PvP.'));
    }
    return new Promise((resolve, reject) => {
      this.#socket.emit(event, payload, res => {
        if (res?.ok) resolve(res.data);
        else reject(new Error(res?.error || 'Thao tác thất bại.'));
      });
    });
  }

  createRoom(deck = this.#deck) {
    return this.#call(CLIENT_TO_SERVER_EVENTS.CREATE_ROOM, { deck });
  }

  joinRoom(roomId, deck = this.#deck) {
    return this.#call(CLIENT_TO_SERVER_EVENTS.JOIN_ROOM, { roomId, deck });
  }

  setReady(ready, deck = this.#deck) {
    return this.#call(CLIENT_TO_SERVER_EVENTS.SET_READY, { ready, deck });
  }

  startMatch(roomId = this.#room?.roomId) {
    return this.#call(CLIENT_TO_SERVER_EVENTS.START_MATCH, { roomId });
  }

  findMatch(deck = this.#deck) {
    this.mode = MATCH_MODES.RANKED;
    return this.#call(CLIENT_TO_SERVER_EVENTS.FIND_MATCH, { deck });
  }

  cancelMatch() {
    return this.#call(CLIENT_TO_SERVER_EVENTS.CANCEL_MATCH, {});
  }

  reconnectRoom(roomId) {
    return this.#call(CLIENT_TO_SERVER_EVENTS.RECONNECT_ROOM, { roomId });
  }

  leaveRoom() {
    this.#room = null;
    return this.#call(CLIENT_TO_SERVER_EVENTS.LEAVE_ROOM, {});
  }

  start() {
    return this.#clientState;
  }

  dispatch(action) {
    if (!this.#socket?.connected) {
      const error = 'Mất kết nối tới Server PvP.';
      this.emit({ state: this.#clientState, prevSnapshot: null, action, source: 'sync', error });
      return Promise.resolve({ ok: false, error });
    }
    return this.#call(CLIENT_TO_SERVER_EVENTS.GAME_ACTION, { action })
      .then(() => ({ ok: true, state: this.#clientState }))
      .catch(err => ({ ok: false, state: this.#clientState, error: err.message }));
  }

  getState() {
    return this.#clientState;
  }

  destroy() {
    if (this.#socket) {
      this.#socket.removeAllListeners();
      this.#socket.disconnect();
      this.#socket = null;
    }
    this.#room = null;
    this.#clientState = null;
    this.#lobbyListeners.clear();
    super.destroy();
  }
}
