import fs from 'node:fs';
import path from 'node:path';
import { createClient } from '@supabase/supabase-js';
import { act, createDuel, STARTER, validateFullDeck } from '../duel-core.js';
import { MATCH_MODES, sanitizeStateForPlayer } from '../shared/contracts.js';
import { computeEloUpdate } from '../server/elo.js';

const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const TURN_DURATION_SEC = 60;

let cachedCards = null;
function loadCards() {
  if (cachedCards) return cachedCards;
  const candidates = [
    path.join(process.cwd(), 'catalog-data.json'),
    path.join(process.cwd(), 'dist', 'catalog-data.json'),
    new URL('../catalog-data.json', import.meta.url)
  ];
  for (const p of candidates) {
    try {
      const list = JSON.parse(fs.readFileSync(p, 'utf8'));
      cachedCards = Object.fromEntries(list.map(c => [c.id, c]));
      return cachedCards;
    } catch {}
  }
  throw new Error('catalog-data.json not found on server');
}

function getServerEnv() {
  return {
    supabaseUrl: process.env.SUPABASE_URL || 'https://bnvnjuqsekqwqmoiqvcl.supabase.co',
    supabaseKey: process.env.SUPABASE_PUBLISHABLE_KEY || process.env.SUPABASE_ANON_KEY || 'sb_publishable_EYHOqPwRcb9tSCFxYfBR7Q_kHKF-det',
    serverSecret: process.env.YGO_PVP_API_SECRET || ''
  };
}

function genRoomCode() {
  let code = '';
  for (let i = 0; i < 6; i++) code += CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)];
  return code;
}

function sanitizeDeck(deckPayload, cards) {
  const fallback = { name: 'Khởi đầu', main: [...STARTER], extra: [], side: [] };
  if (!deckPayload || !Array.isArray(deckPayload.main)) return fallback;
  const candidate = {
    name: String(deckPayload.name || deckPayload.deck_name || 'Bộ bài').trim().slice(0, 45) || 'Bộ bài',
    main: deckPayload.main.map(Number).filter(Boolean),
    extra: Array.isArray(deckPayload.extra) ? deckPayload.extra.map(Number).filter(Boolean) : [],
    side: Array.isArray(deckPayload.side) ? deckPayload.side.map(Number).filter(Boolean) : []
  };
  return validateFullDeck(candidate, cards).length === 0 ? candidate : fallback;
}

function leanGameState(game) {
  if (!game) return null;
  const { cards: _omit, ...rest } = game;
  return rest;
}

function serializeRoom(room) {
  if (!room) return null;
  const players = (room.players_json || []).map((p, index) => ({
    index,
    userId: p.userId,
    username: p.username,
    elo: p.elo ?? 1000,
    wins: p.wins ?? 0,
    losses: p.losses ?? 0,
    deckName: p.deck?.name || 'Khởi đầu',
    deckCount: p.deck?.main?.length || 40,
    extraCount: p.deck?.extra?.length || 0,
    ready: Boolean(p.ready),
    connected: true
  }));
  return {
    roomId: room.code,
    mode: room.mode,
    status: room.status,
    version: room.version,
    players
  };
}

function viewForCaller(room, callerId) {
  if (!room) return { seatIndex: -1, state: null, matchEnded: null };
  const seatIndex = room.player1_id === callerId ? 0 : (room.player2_id === callerId ? 1 : -1);
  if (seatIndex < 0) return { seatIndex: -1, state: null, matchEnded: null };
  const state = seatIndex === 0 ? room.view1_json : room.view2_json;
  const matchEnded = room.result_json
    ? {
        roomId: room.code,
        mode: room.mode,
        reason: room.result_json.reason || 'duel',
        winnerIndex: room.result_json.winnerRaw === null ? null : (room.result_json.winnerRaw === seatIndex ? 0 : 1),
        eloDelta: seatIndex === 0 ? room.result_json.eloUpdate.p1Delta : room.result_json.eloUpdate.p2Delta,
        newElo: seatIndex === 0 ? room.result_json.eloUpdate.p1New : room.result_json.eloUpdate.p2New,
        opponentNewElo: seatIndex === 0 ? room.result_json.eloUpdate.p2New : room.result_json.eloUpdate.p1New
      }
    : null;
  return { seatIndex, state, matchEnded };
}

function turnSecondsRemaining(room) {
  if (!room?.turn_deadline || room.status !== 'active') return null;
  return Math.max(0, Math.ceil((new Date(room.turn_deadline).getTime() - Date.now()) / 1000));
}

function buildFinalization(room, game, reason) {
  const players = room.players_json;
  const p0 = players[0];
  const p1 = players[1];
  const eloUpdate = computeEloUpdate(p0.elo, p1.elo, game.winner);
  const winnerId = game.winner === 0 ? p0.userId : (game.winner === 1 ? p1.userId : null);
  return {
    resultJson: { reason, winnerRaw: game.winner, eloUpdate },
    finalizePayload: {
      player1_id: p0.userId,
      player2_id: p1.userId,
      winner_id: winnerId,
      p1_delta: eloUpdate.p1Delta,
      p2_delta: eloUpdate.p2Delta,
      p1_new_elo: eloUpdate.p1New,
      p2_new_elo: eloUpdate.p2New,
      turn_count: game.turn
    }
  };
}

/** Build shared match-end room patch & finalization payload so action/timeout/leave stay consistent. */
function buildEndedRoomUpdate(room, game, reason) {
  const fin = buildFinalization(room, game, reason);
  return {
    roomPatch: {
      status: 'ended',
      game_json: leanGameState(game),
      view1_json: sanitizeStateForPlayer(game, 0, room.meta_json),
      view2_json: sanitizeStateForPlayer(game, 1, room.meta_json),
      turn_deadline: null,
      result_json: fin.resultJson
    },
    finalizePayload: fin.finalizePayload
  };
}

/** Retry room creation cleanly on rare 6-char code collisions. */
async function createRoomWithRetry(rpc, serverSecret, pRoom, maxAttempts = 3) {
  let lastErr = null;
  for (let i = 0; i < maxAttempts; i++) {
    try {
      return await rpc('ygo_rpc_room_write', {
        p_secret: serverSecret,
        p_room_code: genRoomCode(),
        p_expected_version: 0,
        p_op: 'create',
        p_room: pRoom
      });
    } catch (err) {
      lastErr = err;
      if (!/duplicate|unique|23505/i.test(err?.message || '')) throw err;
    }
  }
  throw lastErr;
}

async function readJsonBody(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const raw = Buffer.concat(chunks).toString('utf8');
  return raw ? JSON.parse(raw) : {};
}

export function createPvpHandler({
  createSupabase = createClient,
  loadCatalog = loadCards,
  envOverride = null
} = {}) {
  return async function handler(req, res) {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    const { supabaseUrl, supabaseKey, serverSecret } = envOverride ? envOverride() : getServerEnv();

  if (req.method === 'GET') {
    res.statusCode = 200;
    res.end(JSON.stringify({
      ok: Boolean(serverSecret && supabaseUrl && supabaseKey),
      mode: 'vercel-supabase-pvp',
      supabaseConfigured: Boolean(supabaseUrl && supabaseKey),
      pvpSecretConfigured: Boolean(serverSecret)
    }));
    return;
  }

  if (req.method !== 'POST') {
    res.statusCode = 405;
    res.end(JSON.stringify({ ok: false, error: 'Method not allowed' }));
    return;
  }

  const authHeader = String(req.headers.authorization || '');
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  if (!token) {
    res.statusCode = 401;
    res.end(JSON.stringify({ ok: false, error: 'Thiếu JWT đăng nhập.' }));
    return;
  }
  if (!serverSecret) {
    res.statusCode = 500;
    res.end(JSON.stringify({ ok: false, error: 'Server chưa cấu hình YGO_PVP_API_SECRET.' }));
    return;
  }

  try {
    const body = await readJsonBody(req);
    const op = String(body.op || '').trim();
    const cards = loadCatalog();

    const sb = createSupabase(supabaseUrl, supabaseKey, {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { headers: { Authorization: `Bearer ${token}` } }
    });

    const rpc = async (fn, args) => {
      const { data, error } = await sb.rpc(fn, args);
      if (error) throw new Error(error.message || 'Database RPC error');
      return data;
    };

    const jsonOk = (payload, code = 200) => {
      res.statusCode = code;
      res.end(JSON.stringify({ ok: true, data: payload }));
    };

    if (op === 'create_room') {
      const ctx = await rpc('ygo_rpc_room_read', { p_secret: serverSecret, p_room_code: null });
      if (ctx.room) {
        if (ctx.room.status === 'active') throw new Error('Bạn đang trong một trận đấu khác.');
        await rpc('ygo_rpc_room_write', {
          p_secret: serverSecret, p_room_code: ctx.room.code, p_expected_version: ctx.room.version, p_op: 'delete'
        });
      }
      const deck = sanitizeDeck(body.deck || ctx.activeDeck?.cards_json, cards);
      if (body.deck?.name) deck.name = String(body.deck.name).trim().slice(0, 45) || deck.name;
      else if (!body.deck && ctx.activeDeck?.deck_name) deck.name = ctx.activeDeck.deck_name;

      const seat = {
        userId: ctx.callerId,
        username: ctx.profile.username,
        elo: ctx.profile.elo ?? 1000,
        wins: ctx.profile.wins ?? 0,
        losses: ctx.profile.losses ?? 0,
        deck,
        ready: false
      };
      const saved = await createRoomWithRetry(rpc, serverSecret, {
        mode: MATCH_MODES.PRIVATE,
        status: 'waiting',
        player1_id: ctx.callerId,
        player2_id: null,
        players_json: [seat]
      });
      return jsonOk({ room: serializeRoom(saved) });
    }

    if (op === 'join_room') {
      const code = String(body.roomId || '').trim().toUpperCase();
      if (!code) throw new Error('Hãy nhập mã phòng.');
      const ctx = await rpc('ygo_rpc_room_read', { p_secret: serverSecret, p_room_code: code });
      const room = ctx.room;
      if (!room) throw new Error('Mã phòng không tồn tại hoặc đã đóng.');
      if (room.status !== 'waiting') throw new Error('Trận đấu trong phòng này đã bắt đầu.');
      if ((room.players_json || []).length >= 2) throw new Error('Phòng đã đủ 2 người chơi.');
      if (room.player1_id === ctx.callerId) throw new Error('Bạn không thể tự vào phòng của chính mình.');

      const deck = sanitizeDeck(body.deck || ctx.activeDeck?.cards_json, cards);
      if (!body.deck && ctx.activeDeck?.deck_name) deck.name = ctx.activeDeck.deck_name;
      const seat2 = {
        userId: ctx.callerId,
        username: ctx.profile.username,
        elo: ctx.profile.elo ?? 1000,
        wins: ctx.profile.wins ?? 0,
        losses: ctx.profile.losses ?? 0,
        deck,
        ready: false
      };
      const updated = await rpc('ygo_rpc_room_write', {
        p_secret: serverSecret,
        p_room_code: code,
        p_expected_version: room.version,
        p_op: 'update',
        p_room: {
          player2_id: ctx.callerId,
          players_json: [...room.players_json, seat2]
        }
      });
      return jsonOk({ room: serializeRoom(updated) });
    }

    if (op === 'set_ready') {
      const code = String(body.roomId || '').trim().toUpperCase();
      for (let attempt = 0; attempt < 2; attempt++) {
        const ctx = await rpc('ygo_rpc_room_read', { p_secret: serverSecret, p_room_code: code || null });
        const room = ctx.room;
        if (!room || room.status !== 'waiting') throw new Error('Phòng không ở trạng thái chờ.');
        const players = [...(room.players_json || [])];
        const idx = players.findIndex(p => p.userId === ctx.callerId);
        if (idx < 0) throw new Error('Bạn không thuộc phòng này.');

        const updatedDeck = body.deck ? sanitizeDeck(body.deck, cards) : players[idx].deck;
        players[idx] = { ...players[idx], ready: Boolean(body.ready), deck: updatedDeck };

        try {
          const updated = await rpc('ygo_rpc_room_write', {
            p_secret: serverSecret,
            p_room_code: room.code,
            p_expected_version: room.version,
            p_op: 'update',
            p_room: { players_json: players }
          });
          return jsonOk({ room: serializeRoom(updated) });
        } catch (err) {
          if (attempt === 0 && /VERSION_CONFLICT/i.test(err?.message || '')) continue;
          throw err;
        }
      }
    }

    if (op === 'start_match') {
      const code = String(body.roomId || '').trim().toUpperCase();
      const ctx = await rpc('ygo_rpc_room_read', { p_secret: serverSecret, p_room_code: code || null });
      const room = ctx.room;
      if (!room) throw new Error('Không tìm thấy phòng.');
      if (room.player1_id !== ctx.callerId) throw new Error('Chỉ chủ phòng mới được bắt đầu trận.');
      if ((room.players_json || []).length < 2) throw new Error('Cần đủ 2 người chơi.');
      if (!room.players_json.every(p => p.ready)) throw new Error('Cả 2 người chơi phải bấm Sẵn sàng.');
      if (room.status === 'active') {
        const view = viewForCaller(room, ctx.callerId);
        return jsonOk({ room: serializeRoom(room), ...view, turnRemainingSec: turnSecondsRemaining(room) });
      }

      const [p0, p1] = room.players_json;
      const meta = [
        { id: p0.userId, label: 'DUELIST', name: p0.username, sideTag: 'BLUE SIDE', deckName: p0.deck.name, elo: p0.elo, isBot: false },
        { id: p1.userId, label: 'RIVAL', name: p1.username, sideTag: 'RED SIDE · PVP', deckName: p1.deck.name, elo: p1.elo, isBot: false }
      ];
      const firstPlayer = Math.random() < 0.5 ? 0 : 1;
      const game = createDuel(cards, [p0.deck.main, p1.deck.main], Math.random, [p0.deck.extra, p1.deck.extra], firstPlayer);
      const view1 = sanitizeStateForPlayer(game, 0, meta);
      const view2 = sanitizeStateForPlayer(game, 1, meta);
      const deadline = new Date(Date.now() + TURN_DURATION_SEC * 1000).toISOString();

      const updated = await rpc('ygo_rpc_room_write', {
        p_secret: serverSecret,
        p_room_code: room.code,
        p_expected_version: room.version,
        p_op: 'update',
        p_room: {
          status: 'active',
          game_json: leanGameState(game),
          meta_json: meta,
          view1_json: view1,
          view2_json: view2,
          turn_deadline: deadline
        }
      });
      const view = viewForCaller(updated, ctx.callerId);
      return jsonOk({ room: serializeRoom(updated), ...view, turnRemainingSec: TURN_DURATION_SEC });
    }

    if (op === 'game_action') {
      const code = String(body.roomId || '').trim().toUpperCase();
      const ctx = await rpc('ygo_rpc_room_read', { p_secret: serverSecret, p_room_code: code || null });
      const room = ctx.room;
      if (!room || room.status !== 'active' || !room.game_json) throw new Error('Trận đấu không còn hoạt động.');
      const seatIdx = room.player1_id === ctx.callerId ? 0 : (room.player2_id === ctx.callerId ? 1 : -1);
      if (seatIdx < 0) throw new Error('Bạn không thuộc trận đấu này.');

      const game = { ...room.game_json, cards };
      const prevActive = game.active;
      act(game, seatIdx, body.action);

      let roomPatch;
      let finalizePayload = null;
      if (game.winner !== null) {
        const endUpdate = buildEndedRoomUpdate(room, game, body.action?.type === 'surrender' ? 'surrender' : 'duel');
        roomPatch = endUpdate.roomPatch;
        finalizePayload = endUpdate.finalizePayload;
      } else {
        roomPatch = {
          status: 'active',
          game_json: leanGameState(game),
          view1_json: sanitizeStateForPlayer(game, 0, room.meta_json),
          view2_json: sanitizeStateForPlayer(game, 1, room.meta_json),
          turn_deadline: game.active !== prevActive
            ? new Date(Date.now() + TURN_DURATION_SEC * 1000).toISOString()
            : room.turn_deadline,
          result_json: null
        };
      }

      let updated;
      try {
        updated = await rpc('ygo_rpc_room_write', {
          p_secret: serverSecret,
          p_room_code: room.code,
          p_expected_version: room.version,
          p_op: 'update',
          p_room: roomPatch,
          p_finalize: finalizePayload
        });
      } catch (err) {
        if (/VERSION_CONFLICT/i.test(err?.message || '')) {
          const latest = await rpc('ygo_rpc_room_read', { p_secret: serverSecret, p_room_code: room.code }).catch(() => null);
          if (latest?.room?.status === 'ended') {
            throw new Error('Trận đấu đã kết thúc.');
          }
          throw new Error('Trạng thái phòng vừa cập nhật, vui lòng thử lại.');
        }
        throw err;
      }

      const view = viewForCaller(updated, ctx.callerId);
      return jsonOk({
        room: serializeRoom(updated),
        ...view,
        turnRemainingSec: turnSecondsRemaining(updated)
      });
    }

    if (op === 'poll_room' || op === 'reconnect_room') {
      const code = String(body.roomId || '').trim().toUpperCase();
      const ctx = await rpc('ygo_rpc_room_read', { p_secret: serverSecret, p_room_code: code || null });
      let room = ctx.room;
      if (!room) {
        return jsonOk({ room: null, state: null, turnRemainingSec: null, matchEnded: null });
      }
      if (room.player1_id !== ctx.callerId && room.player2_id !== ctx.callerId) {
        throw new Error('Bạn không thuộc phòng này.');
      }

      // Auto-resolve turn timeout cleanly if deadline elapsed
      if (room.status === 'active' && room.turn_deadline && Date.now() > new Date(room.turn_deadline).getTime() + 4000) {
        const game = { ...room.game_json, cards };
        if (game.winner === null) {
          act(game, game.active, { type: 'surrender' });
          const endUpdate = buildEndedRoomUpdate(room, game, 'timeout');
          try {
            room = await rpc('ygo_rpc_room_write', {
              p_secret: serverSecret,
              p_room_code: room.code,
              p_expected_version: room.version,
              p_op: 'update',
              p_room: endUpdate.roomPatch,
              p_finalize: endUpdate.finalizePayload
            });
          } catch {}
        }
      }

      const view = viewForCaller(room, ctx.callerId);
      return jsonOk({
        room: serializeRoom(room),
        ...view,
        turnRemainingSec: turnSecondsRemaining(room)
      });
    }

    if (op === 'find_match') {
      const deck = sanitizeDeck(body.deck, cards);
      const qres = await rpc('ygo_rpc_queue_sync', { p_secret: serverSecret, p_op: 'find', p_deck: deck });
      if (!qres.matched) {
        return jsonOk(qres);
      }

      if (qres.room) {
        // Safe load via room_read so callerId is verified
        const ctx = await rpc('ygo_rpc_room_read', { p_secret: serverSecret, p_room_code: qres.room.code });
        const callerView = viewForCaller(ctx.room, ctx.callerId);
        return jsonOk({
          matched: true,
          room: serializeRoom(ctx.room),
          ...callerView,
          turnRemainingSec: turnSecondsRemaining(ctx.room)
        });
      }

      // Caller popped the matched pair -> create authoritative Ranked room immediately!
      const { player1, player2 } = qres.pair;
      const d1 = sanitizeDeck(player1.deck_json, cards);
      const d2 = sanitizeDeck(player2.deck_json, cards);
      const seat1 = { userId: player1.user_id, username: player1.username, elo: player1.elo, wins: player1.wins, losses: player1.losses, deck: d1, ready: true };
      const seat2 = { userId: player2.user_id, username: player2.username, elo: player2.elo, wins: player2.wins, losses: player2.losses, deck: d2, ready: true };
      const meta = [
        { id: seat1.userId, label: 'DUELIST', name: seat1.username, sideTag: 'BLUE SIDE', deckName: d1.name, elo: seat1.elo, isBot: false },
        { id: seat2.userId, label: 'RIVAL', name: seat2.username, sideTag: 'RED SIDE · PVP', deckName: d2.name, elo: seat2.elo, isBot: false }
      ];
      const firstPlayer = Math.random() < 0.5 ? 0 : 1;
      const game = createDuel(cards, [d1.main, d2.main], Math.random, [d1.extra, d2.extra], firstPlayer);
      const view1 = sanitizeStateForPlayer(game, 0, meta);
      const view2 = sanitizeStateForPlayer(game, 1, meta);
      const deadline = new Date(Date.now() + TURN_DURATION_SEC * 1000).toISOString();

      const createdRoom = await createRoomWithRetry(rpc, serverSecret, {
        mode: MATCH_MODES.RANKED,
        status: 'active',
        player1_id: seat1.userId,
        player2_id: seat2.userId,
        players_json: [seat1, seat2],
        game_json: leanGameState(game),
        meta_json: meta,
        view1_json: view1,
        view2_json: view2,
        turn_deadline: deadline
      });

      const callerView = viewForCaller(createdRoom, seat1.userId);
      return jsonOk({
        matched: true,
        room: serializeRoom(createdRoom),
        ...callerView,
        turnRemainingSec: TURN_DURATION_SEC
      });
    }

    if (op === 'cancel_match') {
      const qres = await rpc('ygo_rpc_queue_sync', { p_secret: serverSecret, p_op: 'cancel' });
      return jsonOk(qres);
    }

    if (op === 'leave_room') {
      const code = String(body.roomId || '').trim().toUpperCase();
      const ctx = await rpc('ygo_rpc_room_read', { p_secret: serverSecret, p_room_code: code || null });
      const room = ctx.room;
      if (!room) return jsonOk({ left: true });

      if (room.status === 'active' && room.game_json) {
        const seatIdx = room.player1_id === ctx.callerId ? 0 : (room.player2_id === ctx.callerId ? 1 : -1);
        if (seatIdx >= 0) {
          const game = { ...room.game_json, cards };
          if (game.winner === null) {
            act(game, seatIdx, { type: 'surrender' });
            const endUpdate = buildEndedRoomUpdate(room, game, 'leave');
            await rpc('ygo_rpc_room_write', {
              p_secret: serverSecret,
              p_room_code: room.code,
              p_expected_version: room.version,
              p_op: 'update',
              p_room: endUpdate.roomPatch,
              p_finalize: endUpdate.finalizePayload
            });
          }
        }
        return jsonOk({ left: true });
      }

      if (room.player1_id === ctx.callerId) {
        await rpc('ygo_rpc_room_write', {
          p_secret: serverSecret, p_room_code: room.code, p_expected_version: room.version, p_op: 'delete'
        });
      } else if (room.player2_id === ctx.callerId) {
        const players = room.players_json.filter(p => p.userId !== ctx.callerId).map(p => ({ ...p, ready: false }));
        await rpc('ygo_rpc_room_write', {
          p_secret: serverSecret,
          p_room_code: room.code,
          p_expected_version: room.version,
          p_op: 'update',
          p_room: { player2_id: null, players_json: players }
        });
      }
      return jsonOk({ left: true });
    }

    throw new Error(`Thao tác PvP không hợp lệ: ${op}`);
  } catch (err) {
    res.statusCode = 400;
    res.end(JSON.stringify({ ok: false, error: err?.message || 'Lỗi xử lý PvP.' }));
  }
  };
}

export default createPvpHandler();
