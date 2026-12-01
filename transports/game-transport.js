import { MATCH_MODES } from '../shared/contracts.js';

/**
 * Abstract transport interface decoupling the duel UI from local bot execution
 * and remote WebSocket room state synchronization.
 */
export class IGameTransport {
  constructor(mode = MATCH_MODES.BOT) {
    this.mode = mode;
    this.listeners = new Set();
  }

  subscribe(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  emit(event) {
    for (const listener of this.listeners) {
      listener(event);
    }
  }

  start() {
    throw new Error('IGameTransport.start() must be implemented by subclass.');
  }

  dispatch() {
    throw new Error('IGameTransport.dispatch() must be implemented by subclass.');
  }

  getState() {
    return null;
  }

  destroy() {
    this.listeners.clear();
  }
}
