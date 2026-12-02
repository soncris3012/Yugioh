/**
 * In-memory ranked auto-matchmaking queue:
 * - Sorted by ascending ELO every tick (default 2s)
 * - 0..10s: max 100 ELO gap
 * - 11..25s: max 250 ELO gap
 * - >25s: open to any available opponent
 */
export class MatchmakingQueue {
  #roomManager;
  #io;
  #now;
  #tickMs;
  #queue = [];
  #timer = null;

  constructor({ roomManager, io, now = () => Date.now(), tickMs = 2000 }) {
    this.#roomManager = roomManager;
    this.#io = io;
    this.#now = now;
    this.#tickMs = tickMs;
  }

  start() {
    if (this.#timer) return;
    this.#timer = setInterval(() => this.tick(), this.#tickMs);
  }

  stop() {
    clearInterval(this.#timer);
    this.#timer = null;
    this.#queue = [];
  }

  get size() {
    return this.#queue.length;
  }

  enqueue(user, socket, { deck } = {}) {
    if (this.#roomManager.getRoomForUser(user.userId)) {
      throw new Error('Bạn đang ở trong một phòng đấu khác.');
    }
    this.removeByUserId(user.userId);
    const entry = {
      userId: user.userId,
      socketId: socket.id,
      username: user.username,
      avatarUrl: user.avatarUrl || null,
      elo: user.elo ?? 1000,
      wins: user.wins ?? 0,
      losses: user.losses ?? 0,
      isGuest: !!user.isGuest,
      deck: deck || user.deck,
      joinedAt: this.#now()
    };
    this.#queue.push(entry);
    return { queued: true, elo: entry.elo, queueSize: this.#queue.length };
  }

  removeByUserId(userId) {
    this.#queue = this.#queue.filter(entry => entry.userId !== userId);
  }

  removeBySocketId(socketId) {
    this.#queue = this.#queue.filter(entry => entry.socketId !== socketId);
  }

  static allowedGapMs(waitMs) {
    if (waitMs > 25000) return Infinity;
    if (waitMs > 10000) return 250;
    return 100;
  }

  tick() {
    if (this.#queue.length < 2) return [];
    const currentNow = this.#now();
    // Prune disconnected sockets before pairing
    this.#queue = this.#queue.filter(entry => {
      const sock = this.#io.sockets.sockets.get(entry.socketId);
      return Boolean(sock && sock.connected);
    });
    if (this.#queue.length < 2) return [];

    this.#queue.sort((a, b) => a.elo - b.elo);
    const pairedIds = new Set();
    const matches = [];

    for (let i = 0; i < this.#queue.length; i++) {
      const a = this.#queue[i];
      if (pairedIds.has(a.userId)) continue;
      const gapA = MatchmakingQueue.allowedGapMs(currentNow - a.joinedAt);

      for (let j = i + 1; j < this.#queue.length; j++) {
        const b = this.#queue[j];
        if (pairedIds.has(b.userId) || a.userId === b.userId) continue;
        const gapB = MatchmakingQueue.allowedGapMs(currentNow - b.joinedAt);
        const allowed = Math.max(gapA, gapB);
        if (Math.abs(a.elo - b.elo) <= allowed) {
          pairedIds.add(a.userId);
          pairedIds.add(b.userId);
          matches.push([a, b]);
          break;
        }
      }
    }

    if (pairedIds.size === 0) return [];
    this.#queue = this.#queue.filter(entry => !pairedIds.has(entry.userId));

    const created = [];
    for (const [a, b] of matches) {
      const sockA = this.#io.sockets.sockets.get(a.socketId);
      const sockB = this.#io.sockets.sockets.get(b.socketId);
      if (!sockA || !sockB) continue;
      created.push(this.#roomManager.createMatchedRoom(a, b, sockA, sockB));
    }
    return created;
  }
}
