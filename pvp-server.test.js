import test from 'node:test';
import assert from 'node:assert/strict';
import { createPvpServer } from './server/index.js';
import { computeEloUpdate } from './server/elo.js';
import { MatchmakingQueue } from './server/matchmaking.js';
import { OnlineSocketAdapter } from './transports/online-socket-adapter.js';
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
