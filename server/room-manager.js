import { act, createDuel } from '../duel-core.js';
import {
  MATCH_MODES,
  SERVER_TO_CLIENT_EVENTS,
  sanitizeStateForPlayer
} from '../shared/contracts.js';
import { computeEloUpdate } from './elo.js';

// Omit visually ambiguous characters: 0, O, 1, I, L
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

export function generateRoomCode(existingRooms, length = 6) {
  for (let attempt = 0; attempt < 64; attempt++) {
    let code = '';
    for (let i = 0; i < length; i++) {
      code += CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)];
    }
    if (!existingRooms.has(code)) return code;
  }
  throw new Error('Không thể tạo mã phòng duy nhất.');
}

export class RoomManager {
  #io;
  #cards;
  #backend;
  #rng;
  #idleRoomTtlMs;
  #turnDurationSec;
  #reconnectGraceMs;
  #rooms = new Map();
  #userToRoom = new Map();
  #socketToSeat = new Map();

  constructor({
    io,
    cards,
    backend,
    rng = Math.random,
    idleRoomTtlMs = 5 * 60 * 1000,
    turnDurationSec = 60,
    reconnectGraceMs = 75 * 1000
  }) {
    this.#io = io;
    this.#cards = cards;
    this.#backend = backend;
    this.#rng = rng;
    this.#idleRoomTtlMs = idleRoomTtlMs;
    this.#turnDurationSec = turnDurationSec;
    this.#reconnectGraceMs = reconnectGraceMs;
  }

  getRoom(code) {
    return this.#rooms.get(String(code || '').toUpperCase()) || null;
  }

  getRoomForUser(userId) {
    const code = this.#userToRoom.get(userId);
    return code ? this.#rooms.get(code) || null : null;
  }

  get roomCount() {
    return this.#rooms.size;
  }

  #buildSeat(user, socket, ready = false) {
    return {
      userId: user.userId,
      username: user.username,
      avatarUrl: user.avatarUrl || null,
      elo: user.elo ?? 1000,
      wins: user.wins ?? 0,
      losses: user.losses ?? 0,
      isGuest: !!user.isGuest,
      deck: this.#backend.sanitizeDeck(user.deck),
      ready,
      connected: true,
      socketId: socket?.id || null,
      reconnectTimer: null,
      reconnectDeadline: null
    };
  }

  #serializeRoom(room) {
    return {
      roomId: room.code,
      mode: room.mode,
      status: room.status,
      players: room.players.map((p, index) => ({
        index,
        userId: p.userId,
        username: p.username,
        avatarUrl: p.avatarUrl,
        elo: p.elo,
        wins: p.wins,
        losses: p.losses,
        deckName: p.deck.name,
        deckCount: p.deck.main.length,
        extraCount: p.deck.extra.length,
        ready: p.ready,
        connected: p.connected
      }))
    };
  }

  #emitRoomUpdate(room) {
    this.#io.to(room.code).emit(SERVER_TO_CLIENT_EVENTS.ROOM_UPDATED, this.#serializeRoom(room));
  }

  #clearRoomTimers(room) {
    clearTimeout(room.idleTimer);
    clearInterval(room.turnInterval);
    clearTimeout(room.cleanupTimer);
    room.idleTimer = null;
    room.turnInterval = null;
    room.cleanupTimer = null;
    for (const seat of room.players) {
      clearTimeout(seat.reconnectTimer);
      seat.reconnectTimer = null;
      seat.reconnectDeadline = null;
    }
  }

  destroyAll() {
    for (const code of [...this.#rooms.keys()]) {
      this.#destroyRoom(code);
    }
  }

  #scheduleIdleExpiry(room) {
    clearTimeout(room.idleTimer);
    if (room.status !== 'waiting' || room.players.length >= 2) return;
    room.idleTimer = setTimeout(() => {
      if (this.#rooms.has(room.code) && room.status === 'waiting' && room.players.length < 2) {
        this.#io.to(room.code).emit(SERVER_TO_CLIENT_EVENTS.MATCH_ERROR, {
          message: 'Phòng chờ đã tự đóng do quá 5 phút không có đối thủ.'
        });
        this.#destroyRoom(room.code);
      }
    }, this.#idleRoomTtlMs);
  }

  #destroyRoom(code) {
    const room = this.#rooms.get(code);
    if (!room) return;
    this.#clearRoomTimers(room);
    for (const p of room.players) {
      if (this.#userToRoom.get(p.userId) === code) this.#userToRoom.delete(p.userId);
      if (p.socketId) {
        this.#socketToSeat.delete(p.socketId);
        this.#io.sockets.sockets.get(p.socketId)?.leave(code);
      }
    }
    this.#rooms.delete(code);
  }

  createRoom(user, socket, { deck } = {}) {
    if (this.getRoomForUser(user.userId)) {
      throw new Error('Bạn đang ở trong một phòng khác.');
    }
    const code = generateRoomCode(this.#rooms);
    const seat = this.#buildSeat({ ...user, deck: deck || user.deck }, socket, false);
    const room = {
      code,
      mode: MATCH_MODES.PRIVATE,
      status: 'waiting',
      players: [seat],
      game: null,
      meta: null,
      turnSecondsLeft: this.#turnDurationSec,
      idleTimer: null,
      turnInterval: null,
      resultSaved: false
    };
    this.#rooms.set(code, room);
    this.#userToRoom.set(user.userId, code);
    this.#socketToSeat.set(socket.id, { roomCode: code, seatIndex: 0 });
    socket.join(code);
    this.#scheduleIdleExpiry(room);
    const serialized = this.#serializeRoom(room);
    socket.emit(SERVER_TO_CLIENT_EVENTS.ROOM_UPDATED, serialized);
    return serialized;
  }

  createMatchedRoom(playerA, playerB, socketA, socketB) {
    const code = generateRoomCode(this.#rooms);
    const room = {
      code,
      mode: MATCH_MODES.RANKED,
      status: 'waiting',
      players: [
        this.#buildSeat(playerA, socketA, true),
        this.#buildSeat(playerB, socketB, true)
      ],
      game: null,
      meta: null,
      turnSecondsLeft: this.#turnDurationSec,
      idleTimer: null,
      turnInterval: null,
      resultSaved: false
    };
    this.#rooms.set(code, room);
    this.#userToRoom.set(playerA.userId, code);
    this.#userToRoom.set(playerB.userId, code);
    this.#socketToSeat.set(socketA.id, { roomCode: code, seatIndex: 0 });
    this.#socketToSeat.set(socketB.id, { roomCode: code, seatIndex: 1 });
    socketA.join(code);
    socketB.join(code);

    const summary = this.#serializeRoom(room);
    this.#io.to(code).emit(SERVER_TO_CLIENT_EVENTS.MATCH_FOUND, summary);
    this.startMatch(code, null, { bypassHostCheck: true });
    return summary;
  }

  joinRoom(code, user, socket, { deck } = {}) {
    const cleanCode = String(code || '').trim().toUpperCase();
    const room = this.#rooms.get(cleanCode);
    if (!room) throw new Error('Mã phòng không tồn tại hoặc đã đóng.');
    if (room.status !== 'waiting') throw new Error('Trận đấu trong phòng này đã bắt đầu.');
    if (room.players.length >= 2) throw new Error('Phòng đã đủ 2 người chơi.');
    if (room.players[0].userId === user.userId) throw new Error('Bạn không thể tự vào phòng của chính mình.');
    if (this.getRoomForUser(user.userId)) throw new Error('Bạn đang ở trong một phòng khác.');

    clearTimeout(room.idleTimer);
    room.idleTimer = null;
    const seat = this.#buildSeat({ ...user, deck: deck || user.deck }, socket, false);
    room.players.push(seat);
    this.#userToRoom.set(user.userId, cleanCode);
    this.#socketToSeat.set(socket.id, { roomCode: cleanCode, seatIndex: 1 });
    socket.join(cleanCode);
    this.#emitRoomUpdate(room);
    return this.#serializeRoom(room);
  }

  setReady(socket, { ready, deck } = {}) {
    const link = this.#socketToSeat.get(socket.id);
    if (!link) throw new Error('Bạn chưa tham gia phòng nào.');
    const room = this.#rooms.get(link.roomCode);
    if (!room || room.status !== 'waiting') throw new Error('Không thể đổi trạng thái Sẵn sàng lúc này.');
    const seat = room.players[link.seatIndex];
    if (deck) seat.deck = this.#backend.sanitizeDeck(deck);
    seat.ready = Boolean(ready);
    this.#emitRoomUpdate(room);
    return this.#serializeRoom(room);
  }

  startMatch(codeOrSocket, socket = null, { bypassHostCheck = false } = {}) {
    const link = socket ? this.#socketToSeat.get(socket.id) : null;
    const code = typeof codeOrSocket === 'string' ? codeOrSocket.toUpperCase() : link?.roomCode;
    const room = this.#rooms.get(code);
    if (!room) throw new Error('Không tìm thấy phòng.');
    if (!bypassHostCheck && link?.seatIndex !== 0) throw new Error('Chỉ chủ phòng mới được bắt đầu trận.');
    if (room.players.length < 2) throw new Error('Cần đủ 2 người chơi để bắt đầu.');
    if (!room.players.every(p => p.ready)) throw new Error('Cả 2 người chơi phải bấm Sẵn sàng.');
    if (room.status === 'active') return;

    clearTimeout(room.idleTimer);
    room.idleTimer = null;
    room.status = 'active';
    room.resultSaved = false;

    const p0 = room.players[0];
    const p1 = room.players[1];
    room.meta = [
      { id: p0.userId, label: 'DUELIST', name: p0.username, sideTag: 'BLUE SIDE', deckName: p0.deck.name, elo: p0.elo, isBot: false },
      { id: p1.userId, label: 'RIVAL', name: p1.username, sideTag: 'RED SIDE · PVP', deckName: p1.deck.name, elo: p1.elo, isBot: false }
    ];
    const firstPlayer = this.#rng() < 0.5 ? 0 : 1;
    room.game = createDuel(
      this.#cards,
      [p0.deck.main, p1.deck.main],
      this.#rng,
      [p0.deck.extra, p1.deck.extra],
      firstPlayer
    );

    room.players.forEach((seat, idx) => {
      if (!seat.socketId) return;
      const clientState = sanitizeStateForPlayer(room.game, idx, room.meta);
      this.#io.to(seat.socketId).emit(SERVER_TO_CLIENT_EVENTS.MATCH_STARTED, {
        roomId: room.code,
        mode: room.mode,
        state: clientState
      });
    });
    this.#resetTurnTimer(room);
  }

  #resetTurnTimer(room) {
    clearInterval(room.turnInterval);
    room.turnInterval = null;
    if (!room.game || room.game.winner !== null || room.players.some(p => !p.connected)) return;
    room.turnSecondsLeft = this.#turnDurationSec;
    this.#broadcastTurnTimer(room);
    room.turnInterval = setInterval(() => {
      if (!room.game || room.game.winner !== null) {
        clearInterval(room.turnInterval);
        return;
      }
      if (room.players.some(p => !p.connected)) return;
      room.turnSecondsLeft -= 1;
      this.#broadcastTurnTimer(room);
      if (room.turnSecondsLeft <= 0) {
        clearInterval(room.turnInterval);
        room.turnInterval = null;
        this.#handleTurnTimeout(room);
      }
    }, 1000);
  }

  #broadcastTurnTimer(room) {
    room.players.forEach((seat, idx) => {
      if (!seat.socketId) return;
      this.#io.to(seat.socketId).emit(SERVER_TO_CLIENT_EVENTS.TURN_TIMER, {
        roomId: room.code,
        remainingSec: room.turnSecondsLeft,
        isYourTurn: room.game.active === idx
      });
    });
  }

  async #handleTurnTimeout(room) {
    if (!room.game || room.game.winner !== null) return;
    const loserSeat = room.game.active;
    try {
      act(room.game, loserSeat, { type: 'surrender' });
      this.#broadcastState(room, { type: 'surrender' }, loserSeat);
      await this.#finalizeMatchIfEnded(room, 'timeout');
    } catch {
      // Ignore already finished state
    }
  }

  #broadcastState(room, action = null, actorSeat = null) {
    room.players.forEach((seat, idx) => {
      if (!seat.socketId) return;
      const clientState = sanitizeStateForPlayer(room.game, idx, room.meta);
      this.#io.to(seat.socketId).emit(SERVER_TO_CLIENT_EVENTS.STATE_UPDATE, {
        roomId: room.code,
        state: clientState,
        action,
        source: actorSeat === null ? 'sync' : (actorSeat === idx ? 'player' : 'opponent')
      });
    });
  }

  async handleGameAction(socket, { action } = {}) {
    const link = this.#socketToSeat.get(socket.id);
    if (!link) throw new Error('Không tìm thấy trận đấu đang hoạt động.');
    const room = this.#rooms.get(link.roomCode);
    if (!room || room.status !== 'active' || !room.game) {
      throw new Error('Trận đấu chưa bắt đầu hoặc đã kết thúc.');
    }

    const prevActive = room.game.active;
    act(room.game, link.seatIndex, action);
    this.#broadcastState(room, action, link.seatIndex);

    if (room.game.winner !== null) {
      await this.#finalizeMatchIfEnded(room, action?.type === 'surrender' ? 'surrender' : 'duel');
    } else if (room.game.active !== prevActive) {
      this.#resetTurnTimer(room);
    }
  }

  async #finalizeMatchIfEnded(room, reason = 'duel') {
    if (!room.game || room.game.winner === null || room.resultSaved) return;
    room.resultSaved = true;
    room.status = 'ended';
    this.#clearRoomTimers(room);

    const winnerRaw = room.game.winner;
    const eloUpdate = computeEloUpdate(room.players[0].elo, room.players[1].elo, winnerRaw);
    await this.#backend.recordMatchResult({
      roomCode: room.code,
      mode: room.mode,
      player1: room.players[0],
      player2: room.players[1],
      winnerIdx: winnerRaw,
      eloUpdate,
      turnCount: room.game.turn
    }).catch(() => {});

    room.players.forEach((seat, idx) => {
      if (!seat.socketId) return;
      this.#io.to(seat.socketId).emit(SERVER_TO_CLIENT_EVENTS.MATCH_ENDED, {
        roomId: room.code,
        mode: room.mode,
        reason,
        winnerIndex: winnerRaw === idx ? 0 : 1,
        eloDelta: idx === 0 ? eloUpdate.p1Delta : eloUpdate.p2Delta,
        newElo: idx === 0 ? eloUpdate.p1New : eloUpdate.p2New,
        opponentNewElo: idx === 0 ? eloUpdate.p2New : eloUpdate.p1New
      });
    });

    room.cleanupTimer = setTimeout(() => this.#destroyRoom(room.code), 5000);
  }

  reconnectRoom(user, socket, { roomId } = {}) {
    const code = String(roomId || this.#userToRoom.get(user.userId) || '').trim().toUpperCase();
    const room = this.#rooms.get(code);
    if (!room) throw new Error('Phòng đấu không còn tồn tại.');
    const seatIdx = room.players.findIndex(p => p.userId === user.userId);
    if (seatIdx < 0) throw new Error('Bạn không thuộc phòng đấu này.');

    const seat = room.players[seatIdx];
    clearTimeout(seat.reconnectTimer);
    seat.reconnectTimer = null;
    seat.reconnectDeadline = null;
    seat.connected = true;
    if (seat.socketId && seat.socketId !== socket.id) {
      this.#socketToSeat.delete(seat.socketId);
    }
    seat.socketId = socket.id;
    this.#socketToSeat.set(socket.id, { roomCode: code, seatIndex: seatIdx });
    socket.join(code);

    if (room.status === 'active' && room.game) {
      const other = room.players[1 - seatIdx];
      if (other?.socketId) {
        this.#io.to(other.socketId).emit(SERVER_TO_CLIENT_EVENTS.OPPONENT_DISCONNECTED, {
          roomId: code,
          reconnected: true,
          remainingSec: 0
        });
      }
      const clientState = sanitizeStateForPlayer(room.game, seatIdx, room.meta);
      socket.emit(SERVER_TO_CLIENT_EVENTS.MATCH_STARTED, {
        roomId: code,
        mode: room.mode,
        state: clientState,
        reconnected: true
      });
      this.#resetTurnTimer(room);
      return { roomId: code, status: room.status, state: clientState };
    }

    this.#emitRoomUpdate(room);
    return this.#serializeRoom(room);
  }

  leaveRoom(socket) {
    const link = this.#socketToSeat.get(socket.id);
    if (!link) return;
    const room = this.#rooms.get(link.roomCode);
    this.#socketToSeat.delete(socket.id);
    socket.leave(link.roomCode);
    if (!room) return;

    if (room.status === 'active' && room.game && room.game.winner === null) {
      act(room.game, link.seatIndex, { type: 'surrender' });
      this.#broadcastState(room, { type: 'surrender' }, link.seatIndex);
      this.#finalizeMatchIfEnded(room, 'leave');
      return;
    }

    const leaving = room.players[link.seatIndex];
    if (this.#userToRoom.get(leaving.userId) === room.code) this.#userToRoom.delete(leaving.userId);
    room.players.splice(link.seatIndex, 1);

    if (room.players.length === 0) {
      this.#destroyRoom(room.code);
      return;
    }
    // Re-index remaining player as host (seat 0)
    const remaining = room.players[0];
    remaining.ready = false;
    if (remaining.socketId) {
      this.#socketToSeat.set(remaining.socketId, { roomCode: room.code, seatIndex: 0 });
    }
    this.#scheduleIdleExpiry(room);
    this.#emitRoomUpdate(room);
  }

  handleDisconnect(socket) {
    const link = this.#socketToSeat.get(socket.id);
    if (!link) return;
    const room = this.#rooms.get(link.roomCode);
    this.#socketToSeat.delete(socket.id);
    if (!room) return;

    if (room.status !== 'active') {
      const seat = room.players[link.seatIndex];
      if (this.#userToRoom.get(seat.userId) === room.code) this.#userToRoom.delete(seat.userId);
      room.players.splice(link.seatIndex, 1);
      if (room.players.length === 0) {
        this.#destroyRoom(room.code);
      } else {
        room.players[0].ready = false;
        if (room.players[0].socketId) {
          this.#socketToSeat.set(room.players[0].socketId, { roomCode: room.code, seatIndex: 0 });
        }
        this.#scheduleIdleExpiry(room);
        this.#emitRoomUpdate(room);
      }
      return;
    }

    if (!room.game || room.game.winner !== null) return;
    const seat = room.players[link.seatIndex];
    seat.connected = false;
    seat.socketId = null;
    clearInterval(room.turnInterval);
    room.turnInterval = null;

    const graceSec = Math.ceil(this.#reconnectGraceMs / 1000);
    seat.reconnectDeadline = Date.now() + this.#reconnectGraceMs;
    const other = room.players[1 - link.seatIndex];
    if (other?.socketId) {
      this.#io.to(other.socketId).emit(SERVER_TO_CLIENT_EVENTS.OPPONENT_DISCONNECTED, {
        roomId: room.code,
        reconnected: false,
        remainingSec: graceSec
      });
    }

    clearTimeout(seat.reconnectTimer);
    seat.reconnectTimer = setTimeout(async () => {
      if (!this.#rooms.has(room.code) || !room.game || room.game.winner !== null || seat.connected) return;
      try {
        act(room.game, link.seatIndex, { type: 'surrender' });
        this.#broadcastState(room, { type: 'surrender' }, link.seatIndex);
        await this.#finalizeMatchIfEnded(room, 'disconnect_timeout');
      } catch {
        // Ignore already finished state
      }
    }, this.#reconnectGraceMs);
  }
}
