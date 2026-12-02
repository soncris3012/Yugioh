import { MATCH_MODES, snapshotDuelState } from '../shared/contracts.js';
import { getSupabaseClient } from '../services/supabase-client.js';
import { IGameTransport } from './game-transport.js';

/**
 * Serverless HTTP + Supabase Realtime PvP transport adapter implementing IGameTransport.
 * Routes authoritative game actions through /api/pvp (Vercel / local dev-preview)
 * and subscribes to public.ygo_room_signals for instant turn updates with adaptive polling fallback.
 */
export class SupabasePvpAdapter extends IGameTransport {
  #apiUrl;
  #token;
  #profile;
  #deck;
  #fetchImpl;
  #supabaseLoader;
  #connected = false;
  #destroyed = false;
  #room = null;
  #clientState = null;
  #lastVersion = 0;
  #matchStartedEmitted = false;
  #matchEndedEmitted = false;
  #searching = false;
  #searchPollTimer = null;
  #roomPollTimer = null;
  #countdownTimer = null;
  #remainingSec = null;
  #realtimeChannel = null;
  #subscribedCode = null;
  #pollInFlight = false;
  #actionInFlight = false;
  #lastAction = null;
  #lobbyListeners = new Set();

  constructor({
    apiUrl = '/api/pvp',
    token,
    profile = {},
    deck = null,
    mode = MATCH_MODES.PRIVATE,
    fetchImpl = null,
    supabaseLoader = null
  } = {}) {
    super(mode);
    this.#apiUrl = String(apiUrl || '/api/pvp').replace(/\/+$/, '') || '/api/pvp';
    this.#token = String(token || '');
    this.#profile = profile;
    this.#deck = deck;
    this.#fetchImpl = fetchImpl || ((...args) => globalThis.fetch(...args));
    this.#supabaseLoader = supabaseLoader || getSupabaseClient;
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
    return this.#connected && !this.#destroyed;
  }

  get room() {
    return this.#room;
  }

  async connect() {
    if (this.#destroyed) throw new Error('Kết nối PvP đã đóng.');
    if (!this.#token) throw new Error('Vui lòng đăng nhập tài khoản Supabase để đấu PvP.');
    if (!this.#connected) {
      this.#connected = true;
      this.#emitLobby('connected', { mode: 'vercel-supabase-pvp' });
    }
    return this;
  }

  async #rpcOp(op, payload = {}) {
    if (this.#destroyed) throw new Error('Kết nối PvP đã đóng.');
    if (!this.#token) throw new Error('Thiếu phiên đăng nhập.');
    const res = await this.#fetchImpl(this.#apiUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${this.#token}`
      },
      body: JSON.stringify({ op, ...payload })
    });
    const json = await res.json().catch(() => null);
    if (!res.ok || !json?.ok) {
      throw new Error(json?.error || `Máy chủ PvP phản hồi lỗi (${res.status}).`);
    }
    return json.data;
  }

  #stopSearchPolling() {
    this.#searching = false;
    clearTimeout(this.#searchPollTimer);
    this.#searchPollTimer = null;
  }

  #stopRoomPolling() {
    clearTimeout(this.#roomPollTimer);
    this.#roomPollTimer = null;
  }

  #stopCountdown() {
    clearInterval(this.#countdownTimer);
    this.#countdownTimer = null;
  }

  async #unsubscribeRealtime() {
    const ch = this.#realtimeChannel;
    this.#realtimeChannel = null;
    this.#subscribedCode = null;
    if (ch) {
      try {
        const sb = await this.#supabaseLoader();
        await sb?.removeChannel?.(ch);
      } catch {
        try { await ch.unsubscribe?.(); } catch {}
      }
    }
  }

  #syncCountdown(remainingSec) {
    if (remainingSec === null || remainingSec === undefined || this.#room?.status !== 'active') {
      this.#stopCountdown();
      return;
    }
    this.#remainingSec = Math.max(0, Number(remainingSec) || 0);
    this.emit({ timer: { remainingSec: this.#remainingSec } });
    if (this.#countdownTimer) return;
    this.#countdownTimer = setInterval(() => {
      if (this.#destroyed || this.#room?.status !== 'active') {
        this.#stopCountdown();
        return;
      }
      if (this.#remainingSec !== null && this.#remainingSec > 0) {
        this.#remainingSec -= 1;
        this.emit({ timer: { remainingSec: this.#remainingSec } });
        if (this.#remainingSec === 0) {
          this.#pollRoomOnce().catch(() => {});
        }
      }
    }, 1000);
  }

  async #ensureRealtime(roomCode) {
    if (this.#destroyed || !roomCode || this.#subscribedCode === roomCode) return;
    await this.#unsubscribeRealtime();
    const sb = await this.#supabaseLoader();
    if (!sb?.channel || this.#destroyed) return;
    this.#subscribedCode = roomCode;
    const ch = sb.channel(`ygo-room-${roomCode}`)
      .on('postgres_changes', {
        event: '*',
        schema: 'public',
        table: 'ygo_room_signals',
        filter: `room_code=eq.${roomCode}`
      }, () => {
        if (!this.#destroyed) {
          this.#pollRoomOnce().catch(() => {});
        }
      })
      .subscribe();
    this.#realtimeChannel = ch;
  }

  #scheduleRoomPoll() {
    clearTimeout(this.#roomPollTimer);
    if (this.#destroyed || !this.#room || this.#room.status === 'ended' || this.#matchEndedEmitted) return;
    const intervalMs = this.#room.status === 'waiting'
      ? 1500
      : (this.#clientState?.active === 0 ? 3500 : 1400);
    this.#roomPollTimer = setTimeout(async () => {
      await this.#pollRoomOnce();
      this.#scheduleRoomPoll();
    }, intervalMs);
  }

  async #pollRoomOnce() {
    if (this.#destroyed || !this.#room?.roomId || this.#pollInFlight || this.#actionInFlight) return;
    this.#pollInFlight = true;
    try {
      const data = await this.#rpcOp('poll_room', { roomId: this.#room.roomId });
      this.#applyServerPayload(data, { fromAction: false });
    } catch {
      // Transient network hiccup; next timer tick or Realtime signal will retry.
    } finally {
      this.#pollInFlight = false;
    }
  }

  #applyServerPayload(data, { fromAction = false, suppressMatchStarted = false, rankedFound = false } = {}) {
    if (!data || this.#destroyed) return;

    if (!data.room) {
      const hadWaitingRoom = Boolean(this.#room && !this.#matchStartedEmitted);
      this.#room = null;
      this.#stopRoomPolling();
      this.#stopCountdown();
      this.#unsubscribeRealtime().catch(() => {});
      if (hadWaitingRoom) {
        this.#emitLobby('room_updated', null);
      }
      return;
    }

    const prevVersion = this.#lastVersion;
    const nextRoom = data.room;
    const nextVer = Number(nextRoom.version ?? 0);
    if (prevVersion > 0 && nextVer > 0 && nextVer < prevVersion) {
      return;
    }
    const versionChanged = nextVer > prevVersion;
    this.#room = nextRoom;
    this.mode = nextRoom.mode || this.mode;
    if (nextVer > this.#lastVersion) {
      this.#lastVersion = nextVer;
    }

    if (nextRoom.status === 'waiting') {
      this.#ensureRealtime(nextRoom.roomId).catch(() => {});
      this.#scheduleRoomPoll();
      if (versionChanged || fromAction) {
        this.#emitLobby('room_updated', nextRoom);
      }
      return;
    }

    if (data.state && !this.#matchStartedEmitted) {
      this.#matchStartedEmitted = true;
      this.#stopSearchPolling();
      this.#clientState = data.state;
      if (rankedFound) {
        this.#emitLobby('match_found', nextRoom);
      }
      if (nextRoom.status === 'active') {
        this.#ensureRealtime(nextRoom.roomId).catch(() => {});
        this.#scheduleRoomPoll();
        this.#syncCountdown(data.turnRemainingSec);
      }
      const startPayload = {
        roomId: nextRoom.roomId,
        mode: this.mode,
        state: this.#clientState,
        seatIndex: data.seatIndex,
        reconnected: suppressMatchStarted
      };
      if (!suppressMatchStarted) {
        this.#emitLobby('match_started', startPayload);
      }
      this.emit({
        state: this.#clientState,
        prevSnapshot: null,
        action: null,
        source: suppressMatchStarted ? 'sync' : 'init',
        roomId: nextRoom.roomId,
        mode: this.mode
      });
    } else if (data.state && (versionChanged || fromAction)) {
      const prevSnapshot = snapshotDuelState(this.#clientState);
      this.#clientState = data.state;
      const action = fromAction ? this.#lastAction : null;
      if (fromAction) this.#lastAction = null;
      const source = fromAction ? 'player' : 'opponent';
      if (nextRoom.status === 'active') {
        this.#syncCountdown(data.turnRemainingSec);
        this.#scheduleRoomPoll();
      }
      this.emit({
        state: this.#clientState,
        prevSnapshot,
        action,
        source,
        roomId: nextRoom.roomId,
        mode: this.mode
      });
    } else if (nextRoom.status === 'active' && data.turnRemainingSec !== undefined) {
      this.#syncCountdown(data.turnRemainingSec);
    }

    if (data.matchEnded && !this.#matchEndedEmitted) {
      this.#matchEndedEmitted = true;
      this.#stopSearchPolling();
      this.#stopRoomPolling();
      this.#stopCountdown();
      this.#unsubscribeRealtime().catch(() => {});
      this.#emitLobby('match_ended', data.matchEnded);
      this.emit({ matchEnded: data.matchEnded });
    }
  }

  async createRoom(deck = this.#deck) {
    await this.connect();
    this.#stopSearchPolling();
    this.#lastVersion = 0;
    this.#matchStartedEmitted = false;
    this.#matchEndedEmitted = false;
    const data = await this.#rpcOp('create_room', { deck });
    this.#applyServerPayload(data, { fromAction: true });
    return this.#room;
  }

  async joinRoom(roomId, deck = this.#deck) {
    await this.connect();
    this.#stopSearchPolling();
    this.#lastVersion = 0;
    this.#matchStartedEmitted = false;
    this.#matchEndedEmitted = false;
    const data = await this.#rpcOp('join_room', { roomId, deck });
    this.#applyServerPayload(data, { fromAction: true });
    return this.#room;
  }

  async setReady(ready, deck = this.#deck) {
    const data = await this.#rpcOp('set_ready', { roomId: this.#room?.roomId, ready, deck });
    this.#applyServerPayload(data, { fromAction: true });
    return this.#room;
  }

  async startMatch(roomId = this.#room?.roomId) {
    const data = await this.#rpcOp('start_match', { roomId });
    this.#applyServerPayload(data, { fromAction: true });
    return data;
  }

  #scheduleQueuePoll(deck) {
    clearTimeout(this.#searchPollTimer);
    if (this.#destroyed || !this.#searching) return;
    this.#searchPollTimer = setTimeout(async () => {
      if (this.#destroyed || !this.#searching) return;
      try {
        const res = await this.#rpcOp('find_match', { deck });
        if (this.#destroyed || !this.#searching) return;
        if (res.matched && res.room) {
          this.#applyServerPayload(res, { rankedFound: true });
          return;
        }
      } catch (err) {
        this.#stopSearchPolling();
        this.#emitLobby('error', { message: err?.message || 'Lỗi ghép trận.' });
        return;
      }
      this.#scheduleQueuePoll(deck);
    }, 1800);
  }

  async findMatch(deck = this.#deck) {
    await this.connect();
    this.mode = MATCH_MODES.RANKED;
    this.#lastVersion = 0;
    this.#matchStartedEmitted = false;
    this.#matchEndedEmitted = false;
    this.#searching = true;
    const res = await this.#rpcOp('find_match', { deck });
    if (res.matched && res.room) {
      this.#applyServerPayload(res, { rankedFound: true });
      return res;
    }
    this.#scheduleQueuePoll(deck);
    return res;
  }

  async cancelMatch() {
    this.#stopSearchPolling();
    if (!this.#token || this.#destroyed) return { cancelled: true };
    return this.#rpcOp('cancel_match', {});
  }

  async reconnectRoom(roomId) {
    await this.connect();
    const data = await this.#rpcOp('reconnect_room', { roomId });
    if (!data?.room || !data?.state) {
      throw new Error('Phòng đấu không còn tồn tại.');
    }
    this.#applyServerPayload(data, { suppressMatchStarted: true });
    return {
      roomId: data.room.roomId,
      mode: data.room.mode,
      state: this.#clientState,
      matchEnded: data.matchEnded || null
    };
  }

  async leaveRoom() {
    const roomId = this.#room?.roomId;
    this.#stopSearchPolling();
    this.#stopRoomPolling();
    this.#stopCountdown();
    await this.#unsubscribeRealtime();
    this.#room = null;
    if (!this.#token || this.#destroyed) return { left: true };
    return this.#rpcOp('leave_room', { roomId });
  }

  start() {
    return this.#clientState;
  }

  async dispatch(action) {
    if (!this.connected || !this.#room?.roomId) {
      const error = 'Mất kết nối tới phòng PvP.';
      this.emit({ state: this.#clientState, prevSnapshot: null, action, source: 'sync', error });
      return { ok: false, error };
    }
    this.#actionInFlight = true;
    this.#lastAction = action;
    try {
      const data = await this.#rpcOp('game_action', { roomId: this.#room.roomId, action });
      this.#applyServerPayload(data, { fromAction: true });
      return { ok: true, state: this.#clientState };
    } catch (err) {
      this.#lastAction = null;
      const error = err?.message || 'Thao tác không hợp lệ.';
      this.emit({ state: this.#clientState, error });
      return { ok: false, state: this.#clientState, error };
    } finally {
      this.#actionInFlight = false;
    }
  }

  getState() {
    return this.#clientState;
  }

  destroy() {
    this.#destroyed = true;
    this.#connected = false;
    this.#stopSearchPolling();
    this.#stopRoomPolling();
    this.#stopCountdown();
    this.#unsubscribeRealtime().catch(() => {});
    this.#room = null;
    this.#clientState = null;
    this.#lobbyListeners.clear();
    super.destroy();
  }
}
