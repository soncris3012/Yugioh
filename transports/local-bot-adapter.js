import { act, cpuStep, createDuel, STARTER } from '../duel-core.js';
import { MATCH_MODES, sanitizeStateForPlayer, snapshotDuelState } from '../shared/contracts.js';
import { IGameTransport } from './game-transport.js';

/**
 * Local single-player transport wrapping the existing PvE duel engine and CPU turn scheduler.
 */
export class LocalBotAdapter extends IGameTransport {
  #cards;
  #rng;
  #hasPendingFx;
  #rawGame = null;
  #clientState = null;
  #metaByPlayer = null;
  #timer = null;

  constructor({ cards, rng = Math.random, hasPendingFx = () => false }) {
    super(MATCH_MODES.BOT);
    this.#cards = cards;
    this.#rng = rng;
    this.#hasPendingFx = hasPendingFx;
  }

  start({
    deck = STARTER,
    extraDeck = [],
    deckName = 'Khởi đầu',
    playerName = 'Bạn',
    opponentDeck = STARTER,
    opponentExtraDeck = [],
    opponentName = 'Shadow Duelist',
    opponentDeckName = 'Classic Starter'
  } = {}) {
    clearTimeout(this.#timer);
    this.#metaByPlayer = [
      { id: null, label: 'DUELIST', name: playerName, sideTag: 'BLUE SIDE', deckName, elo: 1000, isBot: false },
      { id: null, label: 'CPU', name: opponentName, sideTag: 'RED SIDE · CPU', deckName: opponentDeckName, elo: 1000, isBot: true }
    ];
    this.#rawGame = createDuel(this.#cards, [deck, opponentDeck], this.#rng, [extraDeck, opponentExtraDeck]);
    this.#clientState = sanitizeStateForPlayer(this.#rawGame, 0, this.#metaByPlayer);
    this.emit({ state: this.#clientState, prevSnapshot: null, action: null, source: 'init' });
    this.#scheduleBotTurn();
    return this.#clientState;
  }

  dispatch(action) {
    if (!this.#rawGame || !this.#clientState) {
      return { ok: false, state: this.#clientState, error: 'Trận đấu chưa bắt đầu.' };
    }
    const prevSnapshot = snapshotDuelState(this.#clientState);
    try {
      act(this.#rawGame, 0, action);
      this.#clientState = sanitizeStateForPlayer(this.#rawGame, 0, this.#metaByPlayer);
      this.emit({ state: this.#clientState, prevSnapshot, action, source: 'player' });
      this.#scheduleBotTurn();
      return { ok: true, state: this.#clientState };
    } catch (err) {
      this.emit({ state: this.#clientState, prevSnapshot: null, action, source: 'sync', error: err.message });
      return { ok: false, state: this.#clientState, error: err.message };
    }
  }

  /** Step one CPU action synchronously (useful in deterministic automated tests). */
  stepBotOnce() {
    if (!this.#rawGame || this.#rawGame.active !== 1 || this.#rawGame.winner !== null) return null;
    const prevSnapshot = snapshotDuelState(this.#clientState);
    cpuStep(this.#rawGame);
    this.#clientState = sanitizeStateForPlayer(this.#rawGame, 0, this.#metaByPlayer);
    this.emit({ state: this.#clientState, prevSnapshot, action: null, source: 'bot' });
    return this.#clientState;
  }

  getState() {
    return this.#clientState;
  }

  destroy() {
    clearTimeout(this.#timer);
    this.#timer = null;
    this.#rawGame = null;
    this.#clientState = null;
    super.destroy();
  }

  #scheduleBotTurn() {
    clearTimeout(this.#timer);
    if (!this.#rawGame || this.#rawGame.active !== 1 || this.#rawGame.winner !== null) return;
    const delay = this.#hasPendingFx() ? 900 : 650;
    this.#timer = setTimeout(() => {
      if (!this.#rawGame || this.#rawGame.active !== 1 || this.#rawGame.winner !== null) return;
      const prevSnapshot = snapshotDuelState(this.#clientState);
      let error = null;
      try {
        cpuStep(this.#rawGame);
        this.#clientState = sanitizeStateForPlayer(this.#rawGame, 0, this.#metaByPlayer);
      } catch (err) {
        error = err.message;
      }
      this.emit({ state: this.#clientState, prevSnapshot, action: null, source: 'bot', error });
      if (error) return;
      if (this.#hasPendingFx()) {
        clearTimeout(this.#timer);
        this.#timer = setTimeout(() => this.#scheduleBotTurn(), 1020);
      } else {
        this.#scheduleBotTurn();
      }
    }, delay);
  }
}
