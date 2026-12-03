import test from 'node:test';
import assert from 'node:assert/strict';
import { createPvpServer } from './server/index.js';
import { computeEloUpdate } from './server/elo.js';
import { MatchmakingQueue } from './server/matchmaking.js';
import { OnlineSocketAdapter } from './transports/online-socket-adapter.js';
import { SupabasePvpAdapter } from './transports/supabase-pvp-adapter.js';
import { createPvpHandler } from './api/pvp.js';
import { MATCH_MODES } from './shared/contracts.js';

function waitForLobbyEvent(adapter, type, predicate = () => true, timeoutMs = 4000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      unsub();
      reject(new Error(`Timed out waiting for ${type}`));
    }, timeoutMs);
    const unsub = adapter.onLobbyEvent(evt => {
      if (evt.type === type && predicate(evt.payload)) {
        clearTimeout(timer);
        unsub();
        resolve(evt.payload);
      }
    });
  });
}

function waitForTransportEvent(adapter, predicate, timeoutMs = 4000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      unsub();
      reject(new Error('Timed out waiting for transport event'));
    }, timeoutMs);
    const unsub = adapter.subscribe(evt => {
      if (predicate(evt)) {
        clearTimeout(timer);
        unsub();
        resolve(evt);
      }
    });
  });
}

test('computeEloUpdate calculates balanced and upset rating changes accurately', () => {
  const even = computeEloUpdate(1000, 1000, 0);
  assert.deepEqual(even, { p1New: 1016, p2New: 984, p1Delta: 16, p2Delta: -16 });

  const upset = computeEloUpdate(900, 1300, 0);
  assert.ok(upset.p1Delta >= 28 && upset.p2Delta === -upset.p1Delta);

  const draw = computeEloUpdate(1100, 1200, null);
  assert.deepEqual(draw, { p1New: 1100, p2New: 1200, p1Delta: 0, p2Delta: 0 });
});

test('PvP Server handles Private Room, strict State Projection, F5 reconnect, and Match End over Socket.IO', async () => {
  // Deterministic RNG: coin flip (<0.5 => player 0 goes first), then distinct shuffle numbers
  let step = 0;
  const rng = () => {
    step += 1;
    if (step === 1) return 0.1;
    return ((step * 2654435761) >>> 0) / 4294967296;
  };
  const server = createPvpServer({
    port: 0,
    backendOptions: { allowDevGuestAuth: true },
    rng,
    turnDurationSec: 30,
    reconnectGraceMs: 5000,
    queueTickMs: 5000
  });
  const port = await server.listen();
  const url = `http://127.0.0.1:${port}`;

  const a1 = new OnlineSocketAdapter({ serverUrl: url, token: 'dev:p1:YugiMuto', profile: { username: 'YugiMuto', elo: 1000 } });
  const a2 = new OnlineSocketAdapter({ serverUrl: url, token: 'dev:p2:SetoKaiba', profile: { username: 'SetoKaiba', elo: 1000 } });
  let a1Reconnected = null;

  try {
    await Promise.all([a1.connect(), a2.connect()]);

    const created = await a1.createRoom();
    assert.match(created.roomId, /^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{6}$/);

    // Cannot join own room
    await assert.rejects(() => a1.joinRoom(created.roomId), /chính mình|khác/);

    const joined = await a2.joinRoom(created.roomId);
    assert.equal(joined.players.length, 2);

    // Cannot start before both Ready
    await assert.rejects(() => a1.startMatch(created.roomId), /Sẵn sàng/);

    await a1.setReady(true);
    await a2.setReady(true);

    const startP1 = waitForLobbyEvent(a1, 'match_started');
    const startP2 = waitForLobbyEvent(a2, 'match_started');
    await a1.startMatch(created.roomId);
    const [m1, m2] = await Promise.all([startP1, startP2]);

    assert.equal(m1.state.active, 0);
    assert.equal(m2.state.active, 1);

    // Verify zero hidden card leaks over Socket.IO wire
    assert.ok(m1.state.players[1].hand.every(c => c.hidden === true && c.id === undefined));
    assert.ok(m2.state.players[1].hand.every(c => c.hidden === true && c.id === undefined));

    // Player 2 cannot act out of turn
    const illegal = await a2.dispatch({ type: 'phase', phase: 'end' });
    assert.equal(illegal.ok, false);

    // Player 1 sets a face-down monster -> hidden for Player 2
    const catalogMap = server.roomManager.getRoom(created.roomId).game.cards;
    const summonMon = m1.state.players[0].hand.find(u => catalogMap[u.id]?.type?.includes('Monster') && (catalogMap[u.id].level || 4) <= 4);
    assert.ok(summonMon, 'Expected at least one <=4 monster in opening hand');

    const p2Update = waitForTransportEvent(a2, evt => evt.state?.players?.[1]?.field?.some(f => f?.position === 'set'));
    const summonRes = await a1.dispatch({ type: 'summon', uid: summonMon.uid, set: true });
    assert.equal(summonRes.ok, true);
    const p2Evt = await p2Update;
    const setUnitOnP2 = p2Evt.state.players[1].field.find(Boolean);
    assert.equal(setUnitOnP2.hidden, true);
    assert.equal(setUnitOnP2.id, undefined);
    assert.ok(a1.getState().players[0].field[0].id > 0);

    // Simulate F5 disconnect + reconnectRoom
    const oppDcWait = waitForTransportEvent(a2, evt => evt.disconnectBanner && evt.disconnectBanner.reconnected === false);
    a1.destroy();
    const dcEvt = await oppDcWait;
    assert.ok(dcEvt.disconnectBanner.remainingSec >= 1);

    a1Reconnected = new OnlineSocketAdapter({ serverUrl: url, token: 'dev:p1:YugiMuto', profile: { username: 'YugiMuto', elo: 1000 } });
    await a1Reconnected.connect();
    const oppBackWait = waitForTransportEvent(a2, evt => evt.disconnectBanner?.reconnected === true);
    const reconnectedData = await a1Reconnected.reconnectRoom(created.roomId);
    await oppBackWait;
    assert.equal(reconnectedData.roomId, created.roomId);
    assert.equal(reconnectedData.state.players[0].field[0].id, summonMon.id);

    // Surrender and verify ELO update emitted
    const endP1 = waitForLobbyEvent(a1Reconnected, 'match_ended');
    const endP2 = waitForLobbyEvent(a2, 'match_ended');
    await a1Reconnected.dispatch({ type: 'surrender' });
    const [res1, res2] = await Promise.all([endP1, endP2]);
    assert.equal(res1.winnerIndex, 1);
    assert.equal(res1.eloDelta, -16);
    assert.equal(res2.winnerIndex, 0);
    assert.equal(res2.eloDelta, 16);
  } finally {
    a1.destroy();
    a1Reconnected?.destroy();
    a2.destroy();
    await server.close();
  }
});

test('Auto Matchmaking pairs close ELO immediately and widens bracket over wait time without ghost matches', async () => {
  assert.equal(MatchmakingQueue.allowedGapMs(5000), 100);
  assert.equal(MatchmakingQueue.allowedGapMs(15000), 250);
  assert.equal(MatchmakingQueue.allowedGapMs(30000), Infinity);

  const server = createPvpServer({
    port: 0,
    backendOptions: { allowDevGuestAuth: true },
    queueTickMs: 60000 // manually trigger ticks for deterministic assertion
  });
  const port = await server.listen();
  const url = `http://127.0.0.1:${port}`;

  const q1 = new OnlineSocketAdapter({ serverUrl: url, token: 'dev:q1:LowElo', profile: { username: 'LowElo', elo: 1000 }, mode: MATCH_MODES.RANKED });
  const q2 = new OnlineSocketAdapter({ serverUrl: url, token: 'dev:q2:MidElo', profile: { username: 'MidElo', elo: 1380 }, mode: MATCH_MODES.RANKED });
  const q3 = new OnlineSocketAdapter({ serverUrl: url, token: 'dev:q3:NearElo', profile: { username: 'NearElo', elo: 1050 }, mode: MATCH_MODES.RANKED });

  try {
    await Promise.all([q1.connect(), q2.connect(), q3.connect()]);

    await q1.findMatch();
    await q2.findMatch();
    // 380 ELO gap should NOT match within first 10s
    let paired = server.queue.tick();
    assert.equal(paired.length, 0);
    assert.equal(server.queue.size, 2);

    // NearElo (1050) joins and matches LowElo (1000) cleanly!
    const found1 = waitForLobbyEvent(q1, 'match_found');
    const found3 = waitForLobbyEvent(q3, 'match_found');
    await q3.findMatch();
    paired = server.queue.tick();
    assert.equal(paired.length, 1);
    const [f1, f3] = await Promise.all([found1, found3]);
    assert.equal(f1.roomId, f3.roomId);
    assert.equal(f1.mode, MATCH_MODES.RANKED);
    assert.equal(server.queue.size, 1); // Only q2 remains

    // Cancel q2 -> queue becomes empty cleanly (no ghost match)
    await q2.cancelMatch();
    assert.equal(server.queue.size, 0);
  } finally {
    q1.destroy();
    q2.destroy();
    q3.destroy();
    await server.close();
  }
});

test('Serverless /api/pvp + SupabasePvpAdapter handle health check, Auth guard, Private Room, hidden projection, reconnect, surrender ELO, and Ranked queue', async () => {
  const secret = 'test-pvp-secret';
  const profiles = new Map([
    ['u1', { id: 'u1', username: 'YugiWeb', elo: 1000, wins: 0, losses: 0 }],
    ['u2', { id: 'u2', username: 'KaibaWeb', elo: 1000, wins: 0, losses: 0 }],
    ['u3', { id: 'u3', username: 'JoeyWeb', elo: 1040, wins: 0, losses: 0 }]
  ]);
  const rooms = new Map();
  const queue = new Map();

  function clone(v) {
    return v === undefined ? undefined : JSON.parse(JSON.stringify(v));
  }

  function createMockSupabase(_url, _key, opts) {
    const token = String(opts?.global?.headers?.Authorization || '').replace(/^Bearer\s+/i, '').trim();
    const uid = token.replace(/^jwt:/, '');
    return {
      async rpc(fn, args) {
        if (!profiles.has(uid)) return { data: null, error: { message: 'Chưa đăng nhập hoặc JWT hết hạn.' } };
        if (args.p_secret !== secret) return { data: null, error: { message: 'Không có quyền truy cập PvP server.' } };
        const prof = profiles.get(uid);

        if (fn === 'ygo_rpc_room_read') {
          const code = String(args.p_room_code || '').trim().toUpperCase();
          let room = code ? rooms.get(code) || null : null;
          if (!code) {
            room = [...rooms.values()]
              .filter(r => (r.player1_id === uid || r.player2_id === uid) && (r.status === 'waiting' || r.status === 'active'))
              .at(-1) || null;
          }
          return { data: { callerId: uid, profile: clone(prof), activeDeck: null, room: clone(room) }, error: null };
        }

        if (fn === 'ygo_rpc_room_write') {
          const code = String(args.p_room_code || '').trim().toUpperCase();
          if (args.p_op === 'delete') {
            const cur = rooms.get(code);
            if (cur && (cur.player1_id === uid || cur.player2_id === uid)) {
              cur.status = 'ended';
            }
            return { data: { deleted: true, code }, error: null };
          }
          if (args.p_op === 'create') {
            const next = {
              code,
              mode: args.p_room.mode,
              status: args.p_room.status,
              player1_id: args.p_room.player1_id,
              player2_id: args.p_room.player2_id || null,
              players_json: args.p_room.players_json || [],
              game_json: args.p_room.game_json || null,
              meta_json: args.p_room.meta_json || null,
              view1_json: args.p_room.view1_json || null,
              view2_json: args.p_room.view2_json || null,
              turn_deadline: args.p_room.turn_deadline || null,
              result_json: args.p_room.result_json || null,
              version: 1,
              created_at: new Date().toISOString()
            };
            rooms.set(code, clone(next));
            return { data: clone(next), error: null };
          }
          if (args.p_op === 'update') {
            const cur = rooms.get(code);
            if (!cur || cur.version !== args.p_expected_version) {
              return { data: null, error: { message: 'VERSION_CONFLICT' } };
            }
            Object.assign(cur, clone(args.p_room));
            cur.version += 1;
            if (args.p_finalize) {
              const fin = args.p_finalize;
              const p1 = profiles.get(fin.player1_id);
              const p2 = profiles.get(fin.player2_id);
              p1.elo = fin.p1_new_elo;
              p2.elo = fin.p2_new_elo;
              if (fin.winner_id === p1.id) { p1.wins += 1; p2.losses += 1; }
              else if (fin.winner_id === p2.id) { p2.wins += 1; p1.losses += 1; }
            }
            return { data: clone(cur), error: null };
          }
        }

        if (fn === 'ygo_rpc_queue_sync') {
          if (args.p_op === 'cancel') {
            const entry = queue.get(uid);
            if (entry) entry.active = false;
            return { data: { cancelled: true }, error: null };
          }
          const activeRoom = [...rooms.values()].find(
            r => (r.player1_id === uid || r.player2_id === uid) && r.mode === MATCH_MODES.RANKED && (r.status === 'waiting' || r.status === 'active')
          );
          if (activeRoom) {
            const entry = queue.get(uid);
            if (entry) entry.active = false;
            return { data: { matched: true, room: clone(activeRoom) }, error: null };
          }
          const self = {
            user_id: uid,
            username: prof.username,
            elo: prof.elo,
            wins: prof.wins,
            losses: prof.losses,
            deck_json: clone(args.p_deck || {}),
            joined_at: new Date().toISOString(),
            active: true
          };
          queue.set(uid, self);
          const opp = [...queue.values()].find(q => q.active && q.user_id !== uid && Math.abs(q.elo - self.elo) <= 100);
          if (opp) {
            self.active = false;
            opp.active = false;
            return { data: { matched: true, pair: { player1: clone(self), player2: clone(opp) } }, error: null };
          }
          const qSize = [...queue.values()].filter(q => q.active).length;
          return { data: { matched: false, waitSec: 0, queueSize: qSize }, error: null };
        }
        return { data: null, error: { message: `Unknown RPC ${fn}` } };
      }
    };
  }

  const handler = createPvpHandler({
    createSupabase: createMockSupabase,
    envOverride: () => ({ supabaseUrl: 'https://mock.supabase.co', supabaseKey: 'pk', serverSecret: secret })
  });

  async function mockFetch(_url, init = {}) {
    let bodyRaw = '';
    const req = {
      method: init.method || 'GET',
      headers: Object.fromEntries(Object.entries(init.headers || {}).map(([k, v]) => [k.toLowerCase(), v])),
      body: init.body ? JSON.parse(init.body) : undefined,
      async *[Symbol.asyncIterator]() { if (bodyRaw) yield Buffer.from(bodyRaw); }
    };
    const resState = { statusCode: 200, body: '', headers: {} };
    const res = {
      set statusCode(v) { resState.statusCode = v; },
      get statusCode() { return resState.statusCode; },
      setHeader(k, v) { resState.headers[k] = v; },
      end(chunk = '') { resState.body += String(chunk); }
    };
    await handler(req, res);
    return {
      ok: resState.statusCode >= 200 && resState.statusCode < 300,
      status: resState.statusCode,
      async json() { return JSON.parse(resState.body); }
    };
  }

  // 1. GET health check + 401 auth guard
  const healthRes = await mockFetch('/api/pvp', { method: 'GET' });
  const healthJson = await healthRes.json();
  assert.equal(healthJson.ok, true);
  assert.equal(healthJson.pvpSecretConfigured, true);

  const unauthRes = await mockFetch('/api/pvp', { method: 'POST', body: JSON.stringify({ op: 'create_room' }) });
  assert.equal(unauthRes.status, 401);

  const noSupabase = async () => null;
  const p1 = new SupabasePvpAdapter({ token: 'jwt:u1', profile: profiles.get('u1'), fetchImpl: mockFetch, supabaseLoader: noSupabase });
  const p2 = new SupabasePvpAdapter({ token: 'jwt:u2', profile: profiles.get('u2'), fetchImpl: mockFetch, supabaseLoader: noSupabase });
  const p3 = new SupabasePvpAdapter({ token: 'jwt:u3', profile: profiles.get('u3'), fetchImpl: mockFetch, supabaseLoader: noSupabase });
  let p1Reconn = null;

  try {
    // 2. Private Room + Ready + Start + Hidden Card Projection + Action + Reconnect + Surrender ELO
    await Promise.all([p1.connect(), p2.connect()]);
    const created = await p1.createRoom();
    assert.match(created.roomId, /^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{6}$/);
    await assert.rejects(() => p1.joinRoom(created.roomId), /chính mình/);

    const joined = await p2.joinRoom(created.roomId);
    assert.equal(joined.players.length, 2);

    await p1.setReady(true);
    await p2.setReady(true);
    const startedP1 = await p1.startMatch(created.roomId);
    assert.equal(startedP1.state.players[1].hand.every(c => c.hidden === true && c.id === undefined), true);

    const p2StartWait = waitForLobbyEvent(p2, 'match_started', () => true, 3000);
    // Reconnect immediately pulls latest active state if poll hadn't fired yet
    const p2Started = await p2StartWait;
    assert.equal(p2Started.state.players[1].hand.every(c => c.hidden === true && c.id === undefined), true);

    const firstAdapter = p1.getState().active === 0 ? p1 : p2;
    const secondAdapter = firstAdapter === p1 ? p2 : p1;
    const roomObj = rooms.get(created.roomId);
    const catalog = Object.fromEntries((await import('node:fs/promises').then(m => m.readFile('./catalog-data.json', 'utf8').then(JSON.parse))).map(c => [c.id, c]));
    const monster = firstAdapter.getState().players[0].hand.find(u => catalog[u.id]?.type?.includes('Monster') && (catalog[u.id].level || 4) <= 4);
    assert.ok(monster, 'Expected <=4 monster in opening hand');

    const oppUpdate = waitForTransportEvent(secondAdapter, evt => evt.state?.players?.[1]?.field?.some(f => f?.position === 'set'), 3500);
    const sumRes = await firstAdapter.dispatch({ type: 'summon', uid: monster.uid, set: true });
    assert.equal(sumRes.ok, true);
    assert.equal(firstAdapter.getState().players[0].field[0].id, monster.id);

    const oppEvt = await oppUpdate;
    const setUnit = oppEvt.state.players[1].field.find(Boolean);
    assert.equal(setUnit.hidden, true);
    assert.equal(setUnit.id, undefined);

    // Reconnect check for p1
    p1Reconn = new SupabasePvpAdapter({ token: 'jwt:u1', profile: profiles.get('u1'), fetchImpl: mockFetch, supabaseLoader: noSupabase });
    const rec = await p1Reconn.reconnectRoom(created.roomId);
    assert.equal(rec.roomId, created.roomId);
    assert.ok(rec.state.players[0].lp === 8000);

    // Surrender triggers ELO update
    const endRes = waitForLobbyEvent(p1Reconn, 'match_ended', () => true, 3000);
    await p1Reconn.dispatch({ type: 'surrender' });
    const ended = await endRes;
    assert.equal(ended.winnerIndex, 1);
    assert.equal(ended.eloDelta, -16);
    assert.equal(profiles.get('u1').elo, 984);
    assert.equal(profiles.get('u2').elo, 1016);
    assert.equal(profiles.get('u2').wins, 1);
    assert.equal(profiles.get('u1').losses, 1);

    // 3. Ranked queue matching & cancel
    await p1Reconn.findMatch();
    const cancelRes = await p1Reconn.cancelMatch();
    assert.equal(cancelRes.cancelled, true);

    await p2.findMatch();
    const matchRes = await p3.findMatch();
    assert.equal(matchRes.matched, true);
    assert.equal(matchRes.room.mode, MATCH_MODES.RANKED);
  } finally {
    p1.destroy();
    p1Reconn?.destroy();
    p2.destroy();
    p3.destroy();
  }
});

test('Serverless /api/pvp retries room creation collisions, retries set_ready conflicts, and localizes game_action VERSION_CONFLICT', async () => {
  const secret = 'test-pvp-secret';
  let createCalls = 0;
  let readyWrites = 0;
  let forceGameActionConflict = false;
  let roomVersion = 1;
  let roomStatus = 'active';
  const baseRoom = {
    code: 'ROOM22',
    mode: MATCH_MODES.PRIVATE,
    status: 'waiting',
    player1_id: 'u1',
    player2_id: 'u2',
    players_json: [
      { userId: 'u1', username: 'A', elo: 1000, wins: 0, losses: 0, deck: { name: 'D1', main: [], extra: [] }, ready: false },
      { userId: 'u2', username: 'B', elo: 1000, wins: 0, losses: 0, deck: { name: 'D2', main: [], extra: [] }, ready: false }
    ],
    game_json: { turn: 1, active: 0, phase: 'main1', winner: null, log: [], players: [{ lp: 8000, hand: [], deck: [], grave: [], field: Array(5).fill(null), stz: Array(5).fill(null), emz: Array(2).fill(null), extra: [] }, { lp: 8000, hand: [], deck: [], grave: [], field: Array(5).fill(null), stz: Array(5).fill(null), emz: Array(2).fill(null), extra: [] }] },
    meta_json: [{ id: 'u1', name: 'A' }, { id: 'u2', name: 'B' }],
    view1_json: null,
    view2_json: null,
    version: 1
  };

  const handler = createPvpHandler({
    envOverride: () => ({ supabaseUrl: 'https://mock.supabase.co', supabaseKey: 'pk', serverSecret: secret }),
    createSupabase: () => ({
      async rpc(fn, args) {
        if (fn === 'ygo_rpc_room_read') {
          return {
            data: {
              callerId: 'u1',
              profile: { id: 'u1', username: 'A', elo: 1000, wins: 0, losses: 0 },
              activeDeck: null,
              room: { ...JSON.parse(JSON.stringify(baseRoom)), status: roomStatus, version: roomVersion }
            },
            error: null
          };
        }
        if (fn === 'ygo_rpc_room_write') {
          if (args.p_op === 'delete') return { data: { deleted: true }, error: null };
          if (args.p_op === 'create') {
            createCalls += 1;
            if (createCalls === 1) return { data: null, error: { message: 'duplicate key value violates unique constraint (23505)' } };
            return { data: { ...JSON.parse(JSON.stringify(baseRoom)), code: args.p_room_code }, error: null };
          }
          if (args.p_op === 'update') {
            if (forceGameActionConflict) return { data: null, error: { message: 'VERSION_CONFLICT' } };
            readyWrites += 1;
            if (readyWrites === 1) return { data: null, error: { message: 'VERSION_CONFLICT' } };
            return {
              data: { ...JSON.parse(JSON.stringify(baseRoom)), players_json: args.p_room.players_json, version: roomVersion + 1 },
              error: null
            };
          }
        }
        return { data: null, error: { message: `Unknown ${fn}` } };
      }
    })
  });

  async function callOp(body) {
    const req = { method: 'POST', headers: { authorization: 'Bearer jwt:u1' }, body };
    const state = { statusCode: 200, body: '' };
    await handler(req, { set statusCode(v) { state.statusCode = v; }, setHeader() {}, end(s) { state.body += s; } });
    return { status: state.statusCode, json: JSON.parse(state.body) };
  }

  const created = await (() => {
    roomStatus = 'waiting';
    return callOp({ op: 'create_room' });
  })();
  assert.equal(created.status, 200);
  assert.equal(createCalls, 2);

  const readyRes = await callOp({ op: 'set_ready', roomId: 'ROOM22', ready: true });
  assert.equal(readyRes.status, 200);
  assert.equal(readyWrites, 2);
  assert.equal(readyRes.json.data.room.players[0].ready, true);

  roomStatus = 'active';
  forceGameActionConflict = true;
  const activeConflict = await callOp({ op: 'game_action', roomId: 'ROOM22', action: { type: 'surrender' } });
  assert.equal(activeConflict.status, 400);
  assert.match(activeConflict.json.error, /vừa cập nhật/);
});

test('Serverless /api/pvp localizes ended room on VERSION_CONFLICT', async () => {
  let reads = 0;
  const handler = createPvpHandler({
    envOverride: () => ({ supabaseUrl: 'https://mock.supabase.co', supabaseKey: 'pk', serverSecret: 's' }),
    createSupabase: () => ({
      async rpc(fn) {
        if (fn === 'ygo_rpc_room_read') {
          reads += 1;
          return {
            data: {
              callerId: 'u1',
              profile: { id: 'u1', username: 'A', elo: 1000, wins: 0, losses: 0 },
              room: {
                code: 'END123',
                mode: MATCH_MODES.PRIVATE,
                status: reads === 1 ? 'active' : 'ended',
                player1_id: 'u1',
                player2_id: 'u2',
                players_json: [{ userId: 'u1', elo: 1000 }, { userId: 'u2', elo: 1000 }],
                game_json: { turn: 1, active: 0, phase: 'main1', winner: null, log: [], players: [{ lp: 8000, hand: [], deck: [], grave: [], field: Array(5).fill(null), stz: Array(5).fill(null), emz: Array(2).fill(null), extra: [] }, { lp: 8000, hand: [], deck: [], grave: [], field: Array(5).fill(null), stz: Array(5).fill(null), emz: Array(2).fill(null), extra: [] }] },
                meta_json: [{ id: 'u1', name: 'A' }, { id: 'u2', name: 'B' }],
                version: 1
              }
            },
            error: null
          };
        }
        return { data: null, error: { message: 'VERSION_CONFLICT' } };
      }
    })
  });
  const req = { method: 'POST', headers: { authorization: 'Bearer jwt:u1' }, body: { op: 'game_action', roomId: 'END123', action: { type: 'surrender' } } };
  const state = { statusCode: 200, body: '' };
  await handler(req, { set statusCode(v) { state.statusCode = v; }, setHeader() {}, end(s) { state.body += s; } });
  assert.equal(state.statusCode, 400);
  assert.match(JSON.parse(state.body).error, /đã kết thúc/);
});

test('SupabasePvpAdapter guards missing token, offline dispatch, stale version updates, and leaveRoom cleanup', async () => {
  const noSupabase = async () => null;
  const unauthEvents = [];
  const unauth = new SupabasePvpAdapter({ token: '', fetchImpl: async () => ({ ok: true, status: 200, async json() { return { ok: true, data: {} }; } }), supabaseLoader: noSupabase });
  unauth.subscribe(evt => unauthEvents.push(evt));
  await assert.rejects(() => unauth.connect(), /đăng nhập/);
  const offlineRes = await unauth.dispatch({ type: 'end_turn' });
  assert.equal(offlineRes.ok, false);
  assert.match(offlineRes.error, /Mất kết nối/);
  assert.equal(unauthEvents.some(e => /Mất kết nối/.test(e.error || '')), true);
  unauth.destroy();

  let leftPayload = null;
  const adapter = new SupabasePvpAdapter({
    token: 'jwt:u1',
    supabaseLoader: noSupabase,
    fetchImpl: async (_url, init) => {
      const reqBody = JSON.parse(init.body);
      if (reqBody.op === 'create_room') {
        return {
          ok: true,
          status: 200,
          async json() {
            return {
              ok: true,
              data: {
                room: { roomId: 'ROOM88', mode: MATCH_MODES.PRIVATE, status: 'active', version: 5, players: [] },
                state: { turn: 5, active: 0, players: [{ lp: 8000 }, { lp: 7000 }] },
                turnRemainingSec: 45
              }
            };
          }
        };
      }
      if (reqBody.op === 'reconnect_room' || reqBody.op === 'poll_room') {
        return {
          ok: true,
          status: 200,
          async json() {
            return {
              ok: true,
              data: {
                room: { roomId: 'ROOM88', mode: MATCH_MODES.PRIVATE, status: 'active', version: 3, players: [] },
                state: { turn: 3, active: 0, players: [{ lp: 8000 }, { lp: 8000 }] }
              }
            };
          }
        };
      }
      if (reqBody.op === 'leave_room') {
        leftPayload = reqBody;
        return { ok: true, status: 200, async json() { return { ok: true, data: { left: true } }; } };
      }
      return { ok: true, status: 200, async json() { return { ok: true, data: {} }; } };
    }
  });
  try {
    await adapter.createRoom();
    assert.equal(adapter.getState().players[1].lp, 7000);
    // Delayed lower-version response (version 3 < 5) must be ignored cleanly
    const stale = await adapter.reconnectRoom('ROOM88');
    assert.equal(stale.state.players[1].lp, 7000);
    assert.equal(adapter.getState().players[1].lp, 7000);
    const leaveRes = await adapter.leaveRoom();
    assert.equal(leaveRes.left, true);
    assert.equal(leftPayload.roomId, 'ROOM88');
    assert.equal(adapter.room, null);
  } finally {
    adapter.destroy();
  }
});

test('OnlineSocketAdapter validates serverUrl, connect_error rejection, and disconnected dispatch', async () => {
  const missingUrl = new OnlineSocketAdapter({ serverUrl: '', token: 't' });
  await assert.rejects(() => missingUrl.connect(), /URL Server PvP/);
  const offRes = await missingUrl.dispatch({ type: 'end_turn' });
  assert.equal(offRes.ok, false);
  assert.match(offRes.error, /Mất kết nối/);
  missingUrl.destroy();

  const handlers = {};
  const failingSocket = new OnlineSocketAdapter({
    serverUrl: 'https://pvp.example.com/',
    token: 't',
    ioFactory: () => ({
      connected: false,
      once(ev, fn) { handlers[ev] = fn; },
      on() {},
      removeAllListeners() {},
      disconnect() {}
    })
  });
  const pending = failingSocket.connect();
  queueMicrotask(() => handlers.connect_error?.(new Error('Socket timeout')));
  await assert.rejects(() => pending, /Socket timeout/);
  failingSocket.destroy();
});
