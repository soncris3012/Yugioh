export const MATCH_MODES = Object.freeze({
  BOT: 'bot',
  PRIVATE: 'private',
  RANKED: 'ranked'
});

export const ACTION_TYPES = Object.freeze({
  PHASE: 'phase',
  SUMMON: 'summon',
  SET_SPELL: 'set_spell',
  SPELL: 'spell',
  POSITION: 'position',
  ATTACK: 'attack',
  DISCARD: 'discard',
  SURRENDER: 'surrender'
});

export const CLIENT_TO_SERVER_EVENTS = Object.freeze({
  CREATE_ROOM: 'create_room',
  JOIN_ROOM: 'join_room',
  SET_READY: 'set_ready',
  START_MATCH: 'start_match',
  FIND_MATCH: 'find_match',
  CANCEL_MATCH: 'cancel_match',
  GAME_ACTION: 'game_action',
  RECONNECT_ROOM: 'reconnect_room',
  LEAVE_ROOM: 'leave_room'
});

export const SERVER_TO_CLIENT_EVENTS = Object.freeze({
  ROOM_UPDATED: 'room_updated',
  MATCH_FOUND: 'match_found',
  MATCH_STARTED: 'match_started',
  STATE_UPDATE: 'state_update',
  TURN_TIMER: 'turn_timer',
  OPPONENT_DISCONNECTED: 'opponent_disconnected',
  MATCH_ERROR: 'match_error',
  MATCH_ENDED: 'match_ended'
});

/**
 * Snapshot compact visual fields before an action so the UI can diff FX transitions
 * without requiring access to hidden server-only deck/hand arrays.
 */
export function snapshotDuelState(state) {
  if (!state) return null;
  return {
    lp: [state.players[0].lp, state.players[1].lp],
    field: [0, 1].map(p => state.players[p].field.map(u => {
      if (!u) return null;
      return u.position === 'set'
        ? { uid: u.uid ?? null, id: u.hidden ? null : (u.id ?? null), pos: 'set', atk: !!u.attacked }
        : { uid: u.uid ?? null, id: u.id, pos: u.position, atk: !!u.attacked };
    })),
    stz: [0, 1].map(p => state.players[p].stz.map(u => {
      if (!u) return null;
      return u.faceDown
        ? { uid: u.uid ?? null, id: u.hidden ? null : (u.id ?? null), faceDown: true }
        : { uid: u.uid ?? null, id: u.id, faceDown: false };
    })),
    graveLen: [state.players[0].grave.length, state.players[1].grave.length],
    logLen: state.log.length
  };
}

function normalizeViewerLog(entry, viewerIndex, isPvp = false) {
  if (typeof entry !== 'string') return entry;
  if (viewerIndex === 1) {
    return entry
      .replace(/\bBạn\b/g, '__SELF__')
      .replace(/\b(Đối thủ|CPU)\b/g, 'Bạn')
      .replace(/__SELF__/g, 'Đối thủ');
  }
  if (isPvp) {
    return entry.replace(/\bCPU\b/g, 'Đối thủ');
  }
  return entry;
}

function projectMonsterZone(u, isOwner) {
  if (!u) return null;
  if (!isOwner && u.position === 'set') {
    return { hidden: true, position: 'set', attacked: !!u.attacked };
  }
  return {
    uid: u.uid,
    id: u.id,
    position: u.position,
    placedTurn: u.placedTurn,
    changedTurn: u.changedTurn,
    attacked: !!u.attacked
  };
}

function projectSpellZone(u, isOwner) {
  if (!u) return null;
  if (!isOwner && u.faceDown) {
    return { hidden: true, faceDown: true };
  }
  return {
    uid: u.uid,
    id: u.id,
    faceDown: !!u.faceDown,
    setTurn: u.setTurn
  };
}

/**
 * State Projection: projects full authoritative state into a safe ClientGameState
 * where viewerIndex is always players[0] and opponent hidden cards (hand, deck,
 * extra, face-down zones) never leak card IDs or UIDs.
 */
export function sanitizeStateForPlayer(fullState, viewerIndex = 0, metaByRawPlayer = null) {
  const selfIdx = viewerIndex === 1 ? 1 : 0;
  const oppIdx = 1 - selfIdx;
  const selfRaw = fullState.players[selfIdx];
  const oppRaw = fullState.players[oppIdx];

  const defaultMeta = [
    { id: null, label: 'DUELIST', name: 'Bạn', sideTag: 'BLUE SIDE', deckName: 'Starter Deck', elo: 1000, isBot: false },
    { id: null, label: 'CPU', name: 'Shadow Duelist', sideTag: 'RED SIDE · CPU', deckName: 'Classic Starter', elo: 1000, isBot: true }
  ];

  const selfMeta = { ...defaultMeta[0], ...(metaByRawPlayer?.[selfIdx] || {}) };
  const oppMeta = { ...defaultMeta[1], ...(metaByRawPlayer?.[oppIdx] || {}) };

  const selfView = {
    meta: selfMeta,
    lp: selfRaw.lp,
    handCount: selfRaw.hand.length,
    hand: selfRaw.hand.map(c => ({ uid: c.uid, id: c.id })),
    deckCount: selfRaw.deck.length,
    extraCount: selfRaw.extra?.length || 0,
    extra: (selfRaw.extra || []).map(c => ({ uid: c.uid, id: c.id })),
    field: selfRaw.field.map(u => projectMonsterZone(u, true)),
    stz: selfRaw.stz.map(u => projectSpellZone(u, true)),
    fieldSpell: selfRaw.fieldSpell ? { uid: selfRaw.fieldSpell.uid, id: selfRaw.fieldSpell.id } : null,
    grave: selfRaw.grave.map(c => ({ uid: c.uid, id: c.id })),
    banish: (selfRaw.banish || []).map(c => ({ uid: c.uid, id: c.id })),
    normalUsed: !!selfRaw.normalUsed
  };

  const oppView = {
    meta: oppMeta,
    lp: oppRaw.lp,
    handCount: oppRaw.hand.length,
    hand: Array.from({ length: oppRaw.hand.length }, () => ({ hidden: true })),
    deckCount: oppRaw.deck.length,
    extraCount: oppRaw.extra?.length || 0,
    field: oppRaw.field.map(u => projectMonsterZone(u, false)),
    stz: oppRaw.stz.map(u => projectSpellZone(u, false)),
    fieldSpell: oppRaw.fieldSpell ? { uid: oppRaw.fieldSpell.uid, id: oppRaw.fieldSpell.id } : null,
    grave: oppRaw.grave.map(c => ({ uid: c.uid, id: c.id })),
    banish: (oppRaw.banish || []).map(c => c.faceDown ? { hidden: true, faceDown: true } : { uid: c.uid, id: c.id }),
    normalUsed: !!oppRaw.normalUsed
  };

  let winner = fullState.winner;
  if (winner === 0 || winner === 1) {
    winner = winner === selfIdx ? 0 : 1;
  }

  return {
    viewerIndex: selfIdx,
    turn: fullState.turn,
    active: fullState.active === selfIdx ? 0 : 1,
    phase: fullState.phase,
    winner,
    log: fullState.log.map(line => normalizeViewerLog(line, selfIdx, !oppMeta.isBot)),
    players: [selfView, oppView]
  };
}
