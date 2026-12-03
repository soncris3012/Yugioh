import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { MONSTERS, SPELLS, STARTER, createDuel, act, cpuStep, validateFullDeck, sanitizeDeckPayload, cardRarity, resolveSpellEffect, isMainMonster } from './duel-core.js';
import { createSupabaseBackend } from './server/supabase-admin.js';
import {
  ACTION_TYPES,
  CLIENT_TO_SERVER_EVENTS,
  MATCH_MODES,
  SERVER_TO_CLIENT_EVENTS,
  sanitizeStateForPlayer,
  snapshotDuelState
} from './shared/contracts.js';
import { LocalBotAdapter } from './transports/local-bot-adapter.js';
import { IGameTransport } from './transports/game-transport.js';

const stats = [
  [8, 3000, 2500], [7, 2500, 2100], [6, 2500, 1200], [7, 2300, 2100],
  [4, 800, 2000], [4, 1400, 1200], [4, 1700, 1000], [4, 1800, 1000],
  [3, 1300, 2000], [4, 1700, 1150], [4, 1800, 800], [4, 1900, 1200]
];
const cards = Object.fromEntries(
  MONSTERS.map((id, i) => [id, { id, name: String(id), type: 'Normal Monster', level: stats[i][0], atk: stats[i][1], def: stats[i][2] }])
    .concat(Object.keys(SPELLS).map(id => [id, { id: Number(id), name: id, type: 'Spell Card' }]))
);

test('shared contracts expose locked event and action constants', () => {
  assert.equal(MATCH_MODES.BOT, 'bot');
  assert.equal(CLIENT_TO_SERVER_EVENTS.JOIN_ROOM, 'join_room');
  assert.equal(SERVER_TO_CLIENT_EVENTS.STATE_UPDATE, 'state_update');
  assert.equal(ACTION_TYPES.ATTACK, 'attack');
});

test('sanitizeStateForPlayer hides opponent hand, deck, extra, and face-down IDs', () => {
  const s = createDuel(cards, undefined, () => 0.5, [[89631139], [46986414]]);
  s.players[1].hand = [{ id: 89631139, uid: 701 }, { id: 46986414, uid: 702 }];
  s.players[1].field[0] = { id: 15025844, uid: 703, position: 'set', placedTurn: 1, changedTurn: 0, attacked: false };
  s.players[1].stz[0] = { id: 53129443, uid: 704, faceDown: true, setTurn: 1 };
  s.players[1].field[1] = { id: 91152256, uid: 705, position: 'attack', placedTurn: 1, changedTurn: 0, attacked: false };

  const view = sanitizeStateForPlayer(s, 0);
  const opp = view.players[1];

  assert.equal(view.players[0].hand.length, 5);
  assert.equal(opp.handCount, 2);
  assert.deepEqual(opp.hand, [{ hidden: true }, { hidden: true }]);
  assert.equal(opp.deck, undefined);
  assert.equal(opp.extra, undefined);
  assert.equal(opp.deckCount, s.players[1].deck.length);
  assert.equal(opp.extraCount, 1);

  assert.deepEqual(opp.field[0], { hidden: true, position: 'set', attacked: false });
  assert.deepEqual(opp.stz[0], { hidden: true, faceDown: true });
  assert.equal(opp.field[1].id, 91152256);

  const serialized = JSON.stringify(opp);
  for (const secretId of [89631139, 46986414, 15025844, 53129443, 701, 702, 703, 704]) {
    assert.equal(serialized.includes(String(secretId)), false, `secret ${secretId} leaked`);
  }
});

test('sanitizeStateForPlayer maps perspective cleanly for viewerIndex 1', () => {
  const s = createDuel(cards, undefined, () => 0.5);
  act(s, 0, { type: 'phase', phase: 'end' });
  const p2View = sanitizeStateForPlayer(s, 1);
  assert.equal(p2View.viewerIndex, 1);
  assert.equal(p2View.active, 0);
  assert.equal(p2View.players[0].hand.length, 6);
  assert.equal(p2View.players[1].handCount, 5);
  assert.equal(p2View.players[1].deck, undefined);
});

test('LocalBotAdapter fulfills IGameTransport and completes a full PvE duel cleanly', () => {
  const events = [];
  const adapter = new LocalBotAdapter({ cards, rng: () => 0.5 });
  assert.ok(adapter instanceof IGameTransport);
  const unsub = adapter.subscribe(ev => events.push(ev));

  let state = adapter.start({ deckName: 'Starter Test' });
  assert.equal(state.active, 0);
  assert.equal(events[0].source, 'init');

  let guard = 0;
  while (state.winner === null && guard++ < 80) {
    if (state.active === 0) {
      const summonable = state.players[0].hand.find(c => cards[c.id].type === 'Normal Monster' && cards[c.id].level <= 4);
      if (summonable && !state.players[0].normalUsed && state.players[0].field.includes(null)) {
        const res = adapter.dispatch({ type: ACTION_TYPES.SUMMON, uid: summonable.uid });
        assert.equal(res.ok, true);
        state = res.state;
        assert.ok(snapshotDuelState(state));
      }
      const endRes = adapter.dispatch({ type: ACTION_TYPES.PHASE, phase: 'end' });
      if (!endRes.ok && endRes.state.phase === 'end' && endRes.state.players[0].hand.length > 6) {
        const drop = adapter.dispatch({ type: ACTION_TYPES.DISCARD, uid: endRes.state.players[0].hand[0].uid });
        assert.equal(drop.ok, true);
        state = drop.state;
      } else {
        state = endRes.state;
      }
    } else {
      state = adapter.stepBotOnce() || adapter.getState();
    }
  }

  assert.notEqual(state.winner, null);
  unsub();
  adapter.destroy();
  assert.equal(adapter.getState(), null);
});

test('all YgoMaster preset decks validate against full catalog-data and support diverse monsters/spells', () => {
  const cat = JSON.parse(fs.readFileSync(new URL('./catalog-data.json', import.meta.url), 'utf8'));
  const presets = JSON.parse(fs.readFileSync(new URL('./preset-decks.json', import.meta.url), 'utf8'));
  const allCards = Object.fromEntries(cat.map(c => [c.id, c]));

  assert.ok(cat.length >= 14000, `expected >= 14000 catalog cards, got ${cat.length}`);
  assert.ok(presets.length >= 450, `expected >= 450 preset decks, got ${presets.length}`);
  assert.equal(allCards[89631139]?.race, 'Dragon');
  assert.equal(allCards[46986414]?.race, 'Spellcaster');

  for (const p of presets) {
    const errs = validateFullDeck({ main: p.main, extra: p.extra, side: [] }, allCards);
    assert.deepEqual(errs, [], `${p.name} invalid: ${errs.join('; ')}`);
  }

  // Test Effect Monster summon + Raigeki + Monster Reborn + Pot of Greed + Field Spell
  assert.equal(isMainMonster(allCards[38033121]), true); // Dark Magician Girl
  assert.equal(resolveSpellEffect(allCards[12580477]), 'raigeki');
  assert.equal(resolveSpellEffect(allCards[83764718]), 'reborn');
  assert.equal(cardRarity(allCards[89631139]), 'UR');

  const p0 = presets[0];
  const p1 = presets[15];
  const s = createDuel(allCards, [p0.main, p1.main], () => 0.5, [p0.extra, p1.extra]);
  assert.equal(s.players[0].hand.length, 5);
  assert.equal(s.players[1].extra.length, p1.extra.length);

  // Run one Bot duel between two YgoMaster Structure Decks to confirm no crashes
  let guard = 0;
  while (s.winner === null && guard++ < 200) {
    if (s.active === 1) { cpuStep(s); continue; }
    const playMon = s.players[0].hand.find(u => isMainMonster(allCards[u.id]) && (allCards[u.id].level || 4) <= 4);
    if (playMon && !s.players[0].normalUsed && s.players[0].field.includes(null)) {
      act(s, 0, { type: 'summon', uid: playMon.uid });
    }
    act(s, 0, { type: 'phase', phase: 'end' });
    if (s.phase === 'end' && s.players[0].hand.length > 6) {
      act(s, 0, { type: 'discard', uid: s.players[0].hand[0].uid });
    }
  }
  assert.notEqual(s.winner, null);
});

test('sanitizeDeckPayload and createSupabaseBackend handle valid decks, fallbacks, and dev auth', async () => {
  const invalidFallback = sanitizeDeckPayload({ main: [1, 2, 3], name: 'Too Short' }, cards);
  assert.equal(invalidFallback.name, 'Khởi đầu');
  assert.equal(invalidFallback.main.length, STARTER.length);

  const valid = sanitizeDeckPayload({ deck_name: 'My Blue Deck', main: [...STARTER], extra: [89631139], side: [] }, cards);
  assert.equal(valid.name, 'My Blue Deck');
  assert.equal(valid.extra.length, 1);

  const backend = createSupabaseBackend({ allowDevGuestAuth: true, supabaseUrl: '', serviceRoleKey: '', publishableKey: '', cards });
  assert.equal(backend.hasSupabaseAuth, false);
  const resolved = await backend.resolveUser('dev:guest1:KaibaTest', { deck: { name: 'Dev', main: [...STARTER] } });
  assert.equal(resolved.username, 'KaibaTest');
  assert.equal(resolved.isGuest, true);
  assert.equal(resolved.deck.name, 'Dev');

  await assert.rejects(() => backend.resolveUser(''), /chưa cấu hình|JWT/);
});
