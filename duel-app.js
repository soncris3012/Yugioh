import { STARTER, SPELLS, validateDeck, cardRarity, isMainMonster, isSpellOrTrap, resolveSpellEffect } from './duel-core.js';
import { MATCH_MODES } from './shared/contracts.js';
import { LocalBotAdapter } from './transports/local-bot-adapter.js';
import { OnlineSocketAdapter } from './transports/online-socket-adapter.js';
import { SupabasePvpAdapter } from './transports/supabase-pvp-adapter.js';
import { getCloudConfig, loadRuntimeDefaults } from './services/config.js';
import { fetchMyProfile, getCurrentSession, listMyCloudDecks, subscribeAuthChanges } from './services/supabase-client.js';
import { openAuthModal, openPvpLobbyModal } from './ui/pvp-modals.js';
import { openDeckEditor } from './deck.js';
import { openCatalog } from './catalog.js';

const app = document.querySelector('#app');
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const PVP_SESSION_KEY = 'yugioh-pvp-session-v1';

let cards = {};
let presets = [];
let localArtIds = new Set();
let game = null;
let transport = null;
let unbindTransport = null;
let selection = null;
let tributes = [];
let fxTimer = null;
let notice = '';
let screen = 'home';
let logOpen = false;
let deckChoice = 'starter'; // 'starter' | 'saved' | 'ygomaster'
let viewMode = localStorage.getItem('yugioh-view-v1') === 'wcs' ? 'wcs' : 'h5';
let matchScore = { player: 0, cpu: 0 };
let scoredCurrentGame = false;
let fx = null;
let authSession = null;
let authProfile = null;
let activeRoomId = null;
let pvpTurnTimer = null;
let oppDisconnectInfo = null;
let matchEndedMeta = null;

const holoCache = new Map();
const holoLoading = new Set();
const holoFailed = new Set();
const holoSourceUrl = id => localArtIds.has(id) ? `/cards/${id}.jpg` : `/api/card-art?id=${id}`;

function ensureHoloSprite(id) {
  if (!id || holoFailed.has(id)) return null;
  if (holoCache.has(id)) return holoCache.get(id);
  if (holoLoading.has(id)) return null;
  holoLoading.add(id);

  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.onload = () => {
    try {
      const S = 192;
      const cv = document.createElement('canvas');
      cv.width = S;
      cv.height = S;
      const ctx = cv.getContext('2d');
      // Tight crop inside the artwork window so zero card border frame leaks
      const sx = Math.round(img.width * 0.145);
      const sy = Math.round(img.height * 0.20);
      const sw = Math.round(img.width * 0.71);
      const sh = Math.round(img.height * 0.475);
      ctx.drawImage(img, sx, sy, sw, sh, 0, 0, S, S);
      const imgData = ctx.getImageData(0, 0, S, S);
      const px = imgData.data;

      // 4-edge BFS background removal with subject-core protection
      const visited = new Uint8Array(S * S);
      const queue = new Int32Array(S * S);
      const seedR = new Uint8Array(S * S);
      const seedG = new Uint8Array(S * S);
      const seedB = new Uint8Array(S * S);
      const alpha = new Float32Array(S * S).fill(255);
      let head = 0, tail = 0, cleared = 0;

      const enqueue = (idx, r, g, b) => {
        if (visited[idx]) return;
        visited[idx] = 1;
        seedR[idx] = r;
        seedG[idx] = g;
        seedB[idx] = b;
        queue[tail++] = idx;
      };

      for (let x = 0; x < S; x++) {
        const top = x, bot = (S - 1) * S + x;
        enqueue(top, px[top * 4], px[top * 4 + 1], px[top * 4 + 2]);
        enqueue(bot, px[bot * 4], px[bot * 4 + 1], px[bot * 4 + 2]);
      }
      for (let y = 0; y < S; y++) {
        const l = y * S, rIdx = y * S + (S - 1);
        enqueue(l, px[l * 4], px[l * 4 + 1], px[l * 4 + 2]);
        enqueue(rIdx, px[rIdx * 4], px[rIdx * 4 + 1], px[rIdx * 4 + 2]);
      }

      while (head < tail) {
        const idx = queue[head++];
        const x = idx % S;
        const y = (idx / S) | 0;
        const p = idx * 4;
        const dx = (x - S * 0.5) / (S * 0.5);
        const dy = (y - S * 0.5) / (S * 0.5);
        const distCenter = Math.hypot(dx, dy);
        if (distCenter < 0.34) continue;

        const nextA = distCenter < 0.45 ? Math.round(160 * (0.45 - distCenter) / 0.11) : 0;
        if (nextA < alpha[idx]) alpha[idx] = nextA;
        if (nextA === 0) cleared++;

        const sr = seedR[idx], sg = seedG[idx], sb = seedB[idx];
        const cr = px[p], cg = px[p + 1], cb = px[p + 2];
        const neighbors = [];
        if (x > 0) neighbors.push(idx - 1);
        if (x + 1 < S) neighbors.push(idx + 1);
        if (y > 0) neighbors.push(idx - S);
        if (y + 1 < S) neighbors.push(idx + S);

        for (const n of neighbors) {
          if (visited[n]) continue;
          const np = n * 4;
          const stepDiff = Math.abs(px[np] - cr) + Math.abs(px[np + 1] - cg) + Math.abs(px[np + 2] - cb);
          const seedDiff = Math.abs(px[np] - sr) + Math.abs(px[np + 1] - sg) + Math.abs(px[np + 2] - sb);
          if (stepDiff < 28 && seedDiff < 78) {
            enqueue(n, sr, sg, sb);
          }
        }
      }

      // If dense painted background stopped flood-fill (<28% cleared), apply organic vignette silhouette feather
      const busyScene = cleared / (S * S) < 0.28;
      for (let y = 0; y < S; y++) {
        for (let x = 0; x < S; x++) {
          const idx = y * S + x;
          let a = alpha[idx];
          const nx = x / S - 0.5;
          const ny = y / S - 0.46;
          if (busyScene) {
            const d = Math.hypot(nx / 0.41, ny / 0.46);
            if (d > 0.54) {
              const fade = Math.max(0, 1 - Math.pow((d - 0.54) / 0.41, 1.45));
              a = Math.min(a, 255 * fade);
            }
          }
          // Smooth bottom emitter & side edge feathering so hologram rises organically from card
          const yNorm = y / S;
          const xAbs = Math.abs(nx) * 2;
          if (yNorm > 0.85) a = Math.min(a, 255 * (1 - (yNorm - 0.85) / 0.15));
          if (xAbs > 0.86) a = Math.min(a, 255 * (1 - (xAbs - 0.86) / 0.14));
          alpha[idx] = Math.max(0, Math.min(255, a));
        }
      }

      // 3x3 edge alpha feather pass to eliminate jagged pixelated edges
      for (let y = 1; y < S - 1; y++) {
        for (let x = 1; x < S - 1; x++) {
          const idx = y * S + x;
          const center = alpha[idx];
          const sum =
            alpha[idx - S - 1] + alpha[idx - S] + alpha[idx - S + 1] +
            alpha[idx - 1] + center * 2 + alpha[idx + 1] +
            alpha[idx + S - 1] + alpha[idx + S] + alpha[idx + S + 1];
          const blended = sum / 10;
          px[idx * 4 + 3] = Math.round(center === 255 && blended > 235 ? 255 : blended);
        }
      }

      ctx.putImageData(imgData, 0, 0);
      const url = cv.toDataURL('image/png');
      holoCache.set(id, url);
      document.querySelectorAll(`[data-holo="${id}"]`).forEach(el => {
        el.src = url;
        el.classList.remove('pending');
        el.classList.add('ready');
      });
    } catch {
      holoFailed.add(id);
    } finally {
      holoLoading.delete(id);
    }
  };
  img.onerror = () => {
    holoFailed.add(id);
    holoLoading.delete(id);
  };
  img.src = holoSourceUrl(id);
  return null;
}

const art = id => localArtIds.has(id) ? `/cards/${id}.jpg` : `https://images.ygoprodeck.com/images/cards_small/${id}.jpg`;
const cardImage = (id, cls = '') => `<img class="${cls}" src="${art(id)}" alt="${esc(cards[id]?.name)}" onerror="if(!this.dataset.fb){this.dataset.fb=1;this.src='/card-back.webp';}" draggable="false">`;
const cardBack = (cls = '') => `<img class="card-back ${cls}" src="/card-back.webp" alt="Mặt sau lá bài" draggable="false">`;
const spellShort = {
  84257639: 'Hồi 1000 LP cho bản thân.',
  19523799: 'Gây 800 sát thương LP cho đối thủ.',
  66788016: 'Phá hủy quái thú ngửa có ATK thấp nhất của đối thủ.',
  53129443: 'Phá hủy toàn bộ quái thú trên sân.',
  12580477: 'Phá hủy toàn bộ quái thú đối thủ.',
  83764718: 'Hồi sinh quái thú mạnh nhất từ Mộ lên sân.',
  55144522: 'Rút thêm 2 lá bài.',
  18144506: 'Phá hủy toàn bộ Phép & Bẫy của đối thủ.'
};
const phaseLabels = { draw: 'Draw Phase', standby: 'Standby Phase', main1: 'Main Phase 1', battle: 'Battle Phase', main2: 'Main Phase 2', end: 'End Phase' };

const icons = {
  home: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 10.5L12 3l9 7.5"/><path d="M5 9.5V20h5v-5h4v5h5V9.5"/></svg>`,
  reset: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/></svg>`,
  deck: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="4" y="5" width="11" height="15" rx="1.5"/><path d="M9 3h10a1 1 0 0 1 1 1v14"/></svg>`,
  catalog: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 5h6a3 3 0 0 1 3 3v12a2 2 0 0 0-2-2H4z"/><path d="M20 5h-6a3 3 0 0 0-3 3v12a2 2 0 0 1 2-2h7z"/></svg>`,
  log: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01"/></svg>`,
  help: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"/><path d="M9.5 9a2.5 2.5 0 1 1 3.5 2.3c-.9.4-1 .9-1 1.7"/><circle cx="12" cy="17" r=".6" fill="currentColor"/></svg>`,
  flag: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M5 21V4"/><path d="M5 4h11l-2 4 2 4H5"/></svg>`,
  grave: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M7 20v-9a5 5 0 0 1 10 0v9"/><path d="M4 20h16"/><path d="M12 8v5M9.5 10.5h5"/></svg>`,
  banish: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="8"/><path d="M7.5 16.5l9-9"/></svg>`,
  sword: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14.5 4.5L19.5 4.5 19.5 9.5 9 20 4 15z"/><path d="M6.5 17.5L3 21"/><path d="M11 9l4 4"/></svg>`,
  layout: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M12 4v16"/></svg>`,
  cards: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="6" width="10" height="14" rx="1.5"/><rect x="8" y="4" width="10" height="14" rx="1.5" transform="rotate(8 13 11)"/></svg>`,
  eye: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M2 12s4-6 10-6 10 6 10 6-4 6-10 6-10-6-10-6z"/><circle cx="12" cy="12" r="2.5"/></svg>`
};

const avatarHero = `<img class="duelist-portrait" src="/avatar-hero.webp?v=8" alt="Duelist Hero">`;

const avatarRival = `<img class="duelist-portrait" src="/avatar-rival.webp?v=8" alt="Shadow Duelist">`;

const heroStand = `<img class="hero-stand-img" src="/hero-duelist.webp?v=8" alt="Duelist Hero">`;

const impactSvgs = {
  blade: `<svg viewBox="0 0 120 120" class="slash-svg blade" aria-hidden="true"><path d="M12 108 L108 12" stroke="#ffffff" stroke-width="11" stroke-linecap="round"/><path d="M10 110 L110 10" stroke="#7de5ff" stroke-width="5" stroke-linecap="round"/></svg>`,
  cleave: `<svg viewBox="0 0 120 120" class="slash-svg cleave" aria-hidden="true"><path d="M14 98 L106 18" stroke="#ffe794" stroke-width="12" stroke-linecap="round"/><path d="M18 22 L102 102" stroke="#ff4558" stroke-width="11" stroke-linecap="round"/><circle cx="60" cy="60" r="24" fill="none" stroke="#fff3c4" stroke-width="3" stroke-dasharray="10 6"/></svg>`,
  dragon: `<svg viewBox="0 0 120 120" class="slash-svg dragon" aria-hidden="true"><circle cx="60" cy="60" r="36" fill="none" stroke="#e8fbff" stroke-width="5"/><polygon points="60,4 72,44 114,44 79,68 92,108 60,84 28,108 41,68 6,44 48,44" fill="rgba(165,245,255,.45)" stroke="#ffffff" stroke-width="2.5"/></svg>`,
  magic: `<svg viewBox="0 0 120 120" class="slash-svg magic" aria-hidden="true"><circle cx="60" cy="60" r="46" fill="rgba(135,55,255,.22)" stroke="#d88cff" stroke-width="3"/><polygon points="60,12 102,84 18,84" fill="none" stroke="#65ffe1" stroke-width="2.5"/><polygon points="60,108 18,36 102,36" fill="none" stroke="#d88cff" stroke-width="2.5"/></svg>`,
  thunder: `<svg viewBox="0 0 120 120" class="slash-svg thunder" aria-hidden="true"><polygon points="68,6 30,62 56,62 42,114 92,50 64,50" fill="#fff59d" stroke="#cf7dff" stroke-width="3.5" stroke-linejoin="round"/></svg>`,
  water: `<svg viewBox="0 0 120 120" class="slash-svg water" aria-hidden="true"><circle cx="60" cy="60" r="44" fill="none" stroke="#6ae9ff" stroke-width="4" stroke-dasharray="14 8"/><path d="M60 10 L60 110 M10 60 L110 60 M24 24 L96 96 M96 24 L24 96" stroke="#d7fbff" stroke-width="4" stroke-linecap="round"/></svg>`,
  earth: `<svg viewBox="0 0 120 120" class="slash-svg earth" aria-hidden="true"><path d="M16 96 L48 64 L36 46 L72 24 L104 42 L80 68 L96 100" fill="none" stroke="#ffd269" stroke-width="6" stroke-linejoin="round"/><path d="M26 84 L58 60 L78 76 L102 64" fill="none" stroke="#ff5e3a" stroke-width="4"/></svg>`,
  fire: `<svg viewBox="0 0 120 120" class="slash-svg fire" aria-hidden="true"><circle cx="60" cy="60" r="38" fill="rgba(255,95,40,.35)" stroke="#ffb869" stroke-width="4"/><path d="M60 12 Q82 44 68 62 Q92 64 78 96 Q60 110 42 96 Q28 64 52 62 Q38 44 60 12Z" fill="#ffdf85" stroke="#ff5722" stroke-width="3"/></svg>`,
  wind: `<svg viewBox="0 0 120 120" class="slash-svg wind" aria-hidden="true"><path d="M16 74 Q54 14 104 46" fill="none" stroke="#75ffbf" stroke-width="7" stroke-linecap="round"/><path d="M22 96 Q64 42 102 78" fill="none" stroke="#d4ffea" stroke-width="5" stroke-linecap="round"/></svg>`
};

const slashSvg = impactSvgs.cleave;

const CARD_COMBAT_STYLE = {
  89631139: 'dragon',
  46986414: 'magic',
  15025844: 'magic',
  70781052: 'thunder',
  97590747: 'thunder',
  6368038: 'blade',
  91152256: 'blade',
  5053103: 'cleave',
  14898066: 'cleave',
  48305365: 'cleave',
  13039848: 'earth',
  23771716: 'water'
};

const RACE_STYLE_MAP = {
  dragon: 'dragon', wyrm: 'dragon', 'divine-beast': 'dragon', 'creator god': 'dragon',
  spellcaster: 'magic', psychic: 'magic', illusion: 'magic', zombie: 'magic',
  thunder: 'thunder', fiend: 'thunder', cyberse: 'thunder',
  warrior: 'blade',
  'beast-warrior': 'cleave', beast: 'cleave', dinosaur: 'cleave', reptile: 'cleave', machine: 'cleave',
  fish: 'water', aqua: 'water', 'sea serpent': 'water',
  rock: 'earth', insect: 'earth',
  pyro: 'fire',
  'winged beast': 'wind', fairy: 'wind', plant: 'wind',
  8192: 'dragon', 8388608: 'dragon', 2097152: 'dragon', 4194304: 'dragon',
  2: 'magic', 1048576: 'magic', 33554432: 'magic', 16: 'magic',
  4096: 'thunder', 8: 'thunder', 16777216: 'thunder',
  1: 'blade',
  32768: 'cleave', 16384: 'cleave', 65536: 'cleave', 524288: 'cleave', 32: 'cleave',
  131072: 'water', 64: 'water', 262144: 'water',
  256: 'earth', 2048: 'earth',
  128: 'fire',
  512: 'wind', 4: 'wind', 1024: 'wind'
};

function attackStyleFor(card) {
  if (!card) return 'cleave';
  if (CARD_COMBAT_STYLE[card.id]) return CARD_COMBAT_STYLE[card.id];
  const raceKey = String(card.race ?? '').trim().toLowerCase();
  const raceStyle = RACE_STYLE_MAP[raceKey];
  if (raceStyle) return raceStyle;
  return { LIGHT: 'dragon', DARK: 'magic', WATER: 'water', FIRE: 'fire', EARTH: 'earth', WIND: 'wind' }[card.attribute] || 'cleave';
}

const magicCircleSvg = `
<svg viewBox="0 0 120 120" class="magic-circle-svg" aria-hidden="true">
  <circle cx="60" cy="60" r="54" fill="none" stroke="currentColor" stroke-width="2.5" stroke-dasharray="10 5"/>
  <circle cx="60" cy="60" r="42" fill="none" stroke="currentColor" stroke-width="1.8"/>
  <polygon points="60,8 105,86 15,86" fill="none" stroke="currentColor" stroke-width="2"/>
  <polygon points="60,112 15,34 105,34" fill="none" stroke="currentColor" stroke-width="2"/>
  <circle cx="60" cy="60" r="14" fill="none" stroke="currentColor" stroke-width="2"/>
</svg>`;

function getSavedDeckInfo() {
  try {
    const saved = JSON.parse(localStorage.getItem('yugioh-deck-v1'));
    if (!saved?.main) return null;
    const errors = validateDeck(saved.main, cards);
    return {
      name: saved.name || 'Bộ bài đã lưu',
      main: saved.main,
      extra: Array.isArray(saved.extra) ? saved.extra : [],
      side: Array.isArray(saved.side) ? saved.side : [],
      valid: errors.length === 0,
      error: errors[0] || ''
    };
  } catch {
    return null;
  }
}

function setViewMode(mode) {
  viewMode = mode === 'wcs' ? 'wcs' : 'h5';
  localStorage.setItem('yugioh-view-v1', viewMode);
}

function getActiveDeckForPvp() {
  const saved = getSavedDeckInfo();
  if (saved?.valid) {
    return { name: saved.name, main: saved.main, extra: saved.extra, side: saved.side };
  }
  return { name: 'Classic Starter', main: [...STARTER], extra: [], side: [] };
}

function syncCloudDeckToLocal(cloudRow) {
  if (!cloudRow?.cards_json?.main) return;
  localStorage.setItem('yugioh-deck-v1', JSON.stringify({
    cloudId: cloudRow.id,
    name: cloudRow.deck_name,
    main: cloudRow.cards_json.main || [],
    extra: cloudRow.cards_json.extra || [],
    side: cloudRow.cards_json.side || []
  }));
  deckChoice = 'saved';
}

async function refreshAuthState() {
  try {
    authSession = await getCurrentSession();
    if (authSession?.user) {
      authProfile = await fetchMyProfile(authSession.user).catch(() => null);
      const cloudDecks = await listMyCloudDecks(authSession.user.id).catch(() => []);
      const activeDeck = cloudDecks.find(d => d.is_active) || cloudDecks[0];
      if (activeDeck && !getSavedDeckInfo()?.cloudId) {
        syncCloudDeckToLocal(activeDeck);
      }
    } else {
      authProfile = null;
    }
  } catch {
    authSession = null;
    authProfile = null;
  }
  if (screen === 'home') home();
}

function cleanupTransport({ leaveActivePvp = false } = {}) {
  if (leaveActivePvp && transport && transport.mode !== MATCH_MODES.BOT) {
    try { transport.leaveRoom?.(); } catch {}
    sessionStorage.removeItem(PVP_SESSION_KEY);
  }
  if (unbindTransport) {
    unbindTransport();
    unbindTransport = null;
  }
  if (transport) {
    transport.destroy();
    transport = null;
  }
  activeRoomId = null;
  pvpTurnTimer = null;
  oppDisconnectInfo = null;
  matchEndedMeta = null;
}

function openAccountFlow() {
  openAuthModal({
    session: authSession,
    profile: authProfile,
    onAuthUpdated: refreshAuthState,
    onOpenDeckEditor: openDeckEditor,
    onSyncDeckToLocal: syncCloudDeckToLocal
  });
}

function openPvpFlow() {
  openPvpLobbyModal({
    session: authSession,
    profile: authProfile,
    getActiveDeck: getActiveDeckForPvp,
    onStartPvpDuel: startOnlineMatch,
    onStartBotMatch: () => {
      const opp = pickRandomPreset();
      const mine = getActiveDeckForPvp();
      start(mine.main, mine.extra, mine.name, null, opp);
    },
    onOpenAuth: openAccountFlow
  });
}

function home() {
  screen = 'home';
  cleanupTransport({ leaveActivePvp: true });
  clearTimeout(fxTimer);
  fx = null;
  const saved = getSavedDeckInfo();
  if (deckChoice === 'saved' && (!saved || !saved.valid)) deckChoice = 'starter';
  const activeDeckLabel = deckChoice === 'saved' && saved?.valid
    ? `${saved.name} (${saved.main.length})`
    : (deckChoice === 'ygomaster' && presets.length ? `YgoMaster Ngẫu nhiên (${presets.length} bộ)` : 'Khởi đầu (40)');
  const userTag = authProfile ? `${authProfile.elo ?? 1000} ELO · ${authProfile.wins ?? 0}W-${authProfile.losses ?? 0}L` : 'DUELIST · CHẾ ĐỘ KHÁCH';
  const userTitle = authProfile ? authProfile.username : 'YU-GI-OH! ARENA';

  app.innerHTML = `
    <div class="cosmic-bg dash-bg">
      <div class="stars"></div>
      <div class="city-skyline" aria-hidden="true"></div>
      <div class="magic-ring"></div>

      <header class="dash-top">
        <button class="dash-profile dash-profile-btn" data-auth title="Hồ sơ Duelist &amp; Đăng nhập">
          <div class="dash-avatar">${avatarHero}</div>
          <div class="dash-user">
            <div class="dash-user-tag">${esc(userTag)}</div>
            <b>${esc(userTitle)}</b>
            <small>${esc(activeDeckLabel)} · ${matchScore.player}W - ${matchScore.cpu}L</small>
          </div>
        </button>

        <div class="dash-top-right">
          <div class="dash-stat-pills">
            <span class="stat-pill gold"><b>${presets.length || 34}</b> Bộ YgoMaster</span>
            <span class="stat-pill cyan"><b>${Object.keys(cards).length.toLocaleString('vi-VN')}</b> Lá bài</span>
          </div>
          <nav class="dash-circle-nav">
            <button class="circle-btn" data-pvp title="Đấu PvP Online" aria-label="Đấu PvP Online">${icons.sword}<small>PvP</small></button>
            <button class="circle-btn" data-catalog title="Kho lá bài" aria-label="Kho lá bài">${icons.catalog}<small>Thư viện</small></button>
            <button class="circle-btn" data-deck title="Deck Studio" aria-label="Deck Studio">${icons.deck}<small>Bộ bài</small></button>
            <button class="circle-btn" data-guide title="Quy chuẩn luật" aria-label="Quy chuẩn luật">${icons.help}<small>Luật</small></button>
          </nav>
        </div>
      </header>

      <main class="dash-stage">
        <section class="dash-hero" aria-label="Nhân vật và lá bài tiêu biểu">
          <div class="hero-duelist-stand" aria-hidden="true">${heroStand}</div>
          <div class="hero-showcase">
            <div class="summon-halo"></div>
            <button class="hero-card card-l rarity-ur" data-inspect="46986414">
              <span class="rarity-pill ur">UR</span>
              ${cardImage(46986414)}
            </button>
            <button class="hero-card card-c rarity-ur" data-inspect="89631139">
              <span class="rarity-pill ur">UR</span>
              ${cardImage(89631139)}
            </button>
            <button class="hero-card card-r rarity-sr" data-inspect="70781052">
              <span class="rarity-pill sr">SR</span>
              ${cardImage(70781052)}
            </button>
            <div class="dash-hero-title">
              <small>MASTER RULE 2020 · H5 &amp; WCS</small>
              <h1>DUEL ARENA</h1>
            </div>
          </div>
        </section>

        <section class="dash-hub" aria-label="Menu chính">
          <div class="kc-crest">DUEL CITY · ARENA</div>
          <div class="hex-cluster">
            <button class="hex-btn hex-deck" data-deck>
              <div class="hex-inner">
                ${icons.deck}
                <b>BỘ BÀI</b>
                <span>${saved ? saved.main.length : 40}</span>
              </div>
            </button>

            <button class="hex-btn hex-catalog" data-catalog>
              <div class="hex-inner">
                ${icons.catalog}
                <b>KHO BÀI</b>
                <span>${Object.keys(cards).length}</span>
              </div>
            </button>

            <button class="hex-btn hex-vs" data-start>
              <div class="hex-inner">
                <strong class="vs-mark">VS</strong>
                <b>ĐẤU NGAY</b>
                <span>${viewMode === 'wcs' ? 'WCS' : 'H5'} · CPU</span>
              </div>
            </button>

            <button class="hex-btn hex-pick-deck ${deckChoice !== 'starter' ? 'alt' : ''}" data-cycle-deck>
              <div class="hex-inner">
                ${icons.cards}
                <b>${deckChoice === 'saved' ? 'DECK LƯU' : deckChoice === 'ygomaster' ? 'YGOMASTER' : 'KHỞI ĐẦU'}</b>
                <span>${deckChoice === 'ygomaster' ? `${presets.length} Bộ` : saved?.valid ? 'Đổi Deck' : '40 Lá'}</span>
              </div>
            </button>

            <button class="hex-btn hex-view ${viewMode === 'wcs' ? 'alt' : ''}" data-pick-view="${viewMode === 'h5' ? 'wcs' : 'h5'}">
              <div class="hex-inner">
                ${icons.layout}
                <b>${viewMode === 'wcs' ? 'WCS BÀN ĐẤU' : 'H5 ARENA'}</b>
                <span>Đổi kiểu sân</span>
              </div>
            </button>

            <button class="hex-btn hex-rules" data-guide>
              <div class="hex-inner">
                ${icons.help}
                <b>LUẬT CHUẨN</b>
                <span>Master Rule</span>
              </div>
            </button>
          </div>
          <div class="pvp-cta-strip">
            <button class="btn-pvp-primary" data-pvp>${icons.sword}<span>ĐẤU PVP ONLINE · PHÒNG MÃ / XẾP HẠNG</span></button>
            <button class="btn-pvp-account" data-auth>${authProfile ? `★ ${esc(authProfile.username)} (${authProfile.elo ?? 1000})` : 'ĐĂNG NHẬP / TÀI KHOẢN'}</button>
          </div>
          ${notice ? `<p class="home-notice">${esc(notice)}</p>` : ''}
        </section>
      </main>
    </div>
  `;

  bindCommon();
  app.querySelector('[data-cycle-deck]').onclick = () => {
    const info = getSavedDeckInfo();
    if (deckChoice === 'starter') {
      deckChoice = info?.valid ? 'saved' : (presets.length ? 'ygomaster' : 'starter');
    } else if (deckChoice === 'saved') {
      deckChoice = presets.length ? 'ygomaster' : 'starter';
    } else {
      deckChoice = 'starter';
    }
    notice = '';
    home();
  };

  app.querySelectorAll('[data-pick-view]').forEach(btn => {
    btn.onclick = () => {
      setViewMode(btn.dataset.pickView);
      home();
    };
  });

  app.querySelector('[data-start]').onclick = launchSelectedMatch;

  app.querySelectorAll('[data-inspect]').forEach(b => {
    b.onclick = () => inspect(Number(b.dataset.inspect));
  });
}

function pickRandomPreset(excludeId = null) {
  const pool = presets.filter(p => p.id !== excludeId && p.main?.length >= 40 && validateDeck(p.main, cards).length === 0);
  if (!pool.length) return null;
  return pool[Math.floor(Math.random() * pool.length)];
}

function launchSelectedMatch() {
  if (deckChoice === 'saved') {
    const info = getSavedDeckInfo();
    if (!info || !info.valid) {
      notice = info?.error || 'Bạn chưa lưu bộ bài hợp lệ.';
      home();
      return;
    }
    const opp = pickRandomPreset();
    start(info.main, info.extra, info.name, null, opp);
    return;
  }
  if (deckChoice === 'ygomaster') {
    const mine = pickRandomPreset();
    const opp = pickRandomPreset(mine?.id);
    if (mine) {
      start(mine.main, mine.extra, mine.name, null, opp);
      return;
    }
  }
  start(STARTER, [], 'Classic Starter');
}

function handleTransportEvent({ state, prevSnapshot, action, source, error, timer, disconnectBanner, matchEnded }) {
  if (timer) {
    pvpTurnTimer = timer;
    document.querySelectorAll('[data-pvp-timer]').forEach(el => {
      el.textContent = `⏱ ${Math.max(0, timer.remainingSec ?? 0)}s`;
      el.classList.toggle('low', (timer.remainingSec ?? 99) <= 10);
    });
    return;
  }
  if (disconnectBanner) {
    oppDisconnectInfo = disconnectBanner.reconnected ? null : disconnectBanner;
    if (screen === 'duel') render();
    return;
  }
  if (matchEnded) {
    matchEndedMeta = matchEnded;
    sessionStorage.removeItem(PVP_SESSION_KEY);
    if (authSession?.user) refreshAuthState();
    if (screen === 'duel') render();
    return;
  }
  if (state) game = state;
  if (error) {
    notice = error;
    if (screen === 'duel') render();
    return;
  }
  if (source === 'init') return;
  if (prevSnapshot) triggerFxFromDiff(prevSnapshot, action);
  if (source === 'player') {
    notice = game.phase === 'end' && game.active === 0 ? `Chọn ${game.players[0].hand.length - 6} lá để bỏ xuống mộ.` : '';
    selection = null;
    tributes = [];
  } else {
    notice = game.active === 1 ? (game.log.at(-1) || '') : '';
  }
  if (screen === 'duel') render();
}

function startOnlineMatch({ adapter, state, roomId, mode }) {
  cleanupTransport();
  clearTimeout(fxTimer);
  selection = null;
  tributes = [];
  logOpen = false;
  notice = '';
  fx = null;
  scoredCurrentGame = false;
  activeRoomId = roomId;
  matchEndedMeta = null;
  oppDisconnectInfo = null;
  screen = 'duel';
  transport = adapter;
  unbindTransport = transport.subscribe(handleTransportEvent);
  game = state;
  sessionStorage.setItem(PVP_SESSION_KEY, JSON.stringify({ roomId, mode }));
  render();
}

function start(deck = STARTER, extraDeck = [], deckName = 'Classic Starter', customTransport = null, opponentPreset = null) {
  cleanupTransport();
  clearTimeout(fxTimer);
  selection = null;
  tributes = [];
  logOpen = false;
  notice = '';
  fx = null;
  scoredCurrentGame = false;
  screen = 'duel';
  transport = customTransport || new LocalBotAdapter({ cards, hasPendingFx: () => Boolean(fx) });
  unbindTransport = transport.subscribe(handleTransportEvent);
  game = transport.start({
    deck,
    extraDeck,
    deckName,
    playerName: authProfile?.username || 'Bạn',
    opponentDeck: opponentPreset?.main || STARTER,
    opponentExtraDeck: opponentPreset?.extra || [],
    opponentName: opponentPreset ? opponentPreset.name.replace(/\s*\(.*?\)\s*/g, '') : 'Shadow Duelist',
    opponentDeckName: opponentPreset?.name || 'Classic Starter'
  });
  render();
}

function bindCommon() {
  app.querySelectorAll('[data-home]').forEach(el => el.onclick = e => { e.preventDefault(); notice = ''; home(); });
  app.querySelectorAll('[data-auth]').forEach(el => el.onclick = openAccountFlow);
  app.querySelectorAll('[data-pvp]').forEach(el => el.onclick = openPvpFlow);
  app.querySelectorAll('[data-catalog]').forEach(el => el.onclick = openCatalog);
  app.querySelectorAll('[data-deck]').forEach(el => el.onclick = openDeckEditor);
  app.querySelectorAll('[data-guide]').forEach(el => el.onclick = guide);
  app.querySelectorAll('[data-new]').forEach(el => el.onclick = launchSelectedMatch);
}

function guide() {
  dialog(`
    <span class="eyebrow">CHUẨN MASTER RULE 2020 &amp; KONAMI</span>
    <h2>Quy chuẩn thi đấu</h2>
    <div class="rules-grid">
      <div class="rule-card">
        <h3>1. Bộ bài</h3>
        <ul>
          <li><b>Main Deck:</b> 40–60 lá (Quái thú, Phép, Bẫy).</li>
          <li><b>Extra Deck:</b> 0–15 lá (Fusion, Synchro, Xyz, Link).</li>
          <li><b>Side Deck:</b> 0–15 lá (đổi 1:1 giữa các ván BO3).</li>
          <li><b>Giới hạn:</b> Tối đa 3 bản cùng tên trên tổng cả 3 phần (Cấm: 0 · Giới hạn: 1 · Bán giới hạn: 2).</li>
        </ul>
      </div>
      <div class="rule-card">
        <h3>2. Sơ đồ Bàn đấu &amp; Cột</h3>
        <ul>
          <li><b>EMZ 1 &amp; EMZ 2:</b> Nằm giữa sân, thẳng hàng với <b>Cột 2</b> (MMZ 2 / STZ 2) và <b>Cột 4</b> (MMZ 4 / STZ 4).</li>
          <li><b>MMZ 1–5:</b> Tối đa 5 quái thú chính (công đặt dọc, thủ/úp xoay ngang 90°).</li>
          <li><b>STZ 1–5:</b> 5 ô Phép/Bẫy; <b>STZ 1 (P)</b> &amp; <b>STZ 5 (P)</b> kiêm Pendulum Zones.</li>
          <li><b>2 Chế độ hiển thị:</b> Đổi trực tiếp giữa <b>H5 Arena</b> (Trên–Dưới) và <b>WCS Quốc Tế</b> (Trái Xanh – Phải Đỏ).</li>
        </ul>
      </div>
      <div class="rule-card">
        <h3>3. Lượt chơi (6 Phase) &amp; Triệu hồi</h3>
        <ul>
          <li><b>Khởi đầu:</b> 8000 LP · Rút 5 lá. Người đi trước bỏ qua rút bài và không có Battle Phase ở lượt 1.</li>
          <li><b>6 Phase:</b> Draw (DP) → Standby (SP) → Main 1 (MP1) → Battle (BP) → Main 2 (MP2) → End (EP).</li>
          <li><b>Normal Summon:</b> 1 lần/lượt. Lv 1–4 trực tiếp · Lv 5–6 hiến tế 1 · Lv 7+ hiến tế 2.</li>
          <li><b>Cuối lượt:</b> Giới hạn 6 lá trên tay; thừa phải bỏ xuống Mộ.</li>
        </ul>
      </div>
      <div class="rule-card">
        <h3>4. Chiến đấu &amp; Điều kiện thắng</h3>
        <ul>
          <li>Đánh thẳng (Direct Attack) khi sân đối thủ không có quái thú.</li>
          <li>Thắng: LP đối thủ về 0, đối thủ hết bài khi rút (Deck Out), hoặc đối thủ Đầu hàng.</li>
        </ul>
      </div>
    </div>
  `);
}

function dialog(html) {
  const d = document.createElement('div');
  d.className = 'modal';
  d.innerHTML = `<section class="modal-body" role="dialog" aria-modal="true"><button class="close" aria-label="Đóng">×</button>${html}</section>`;
  document.body.append(d);
  d.querySelector('.close').onclick = () => d.remove();
  d.onclick = e => { if (e.target === d) d.remove(); };
}

function inspect(id) {
  const c = cards[id];
  if (!c) return;
  const r = cardRarity(c);
  dialog(`
    <div class="inspect">
      ${cardImage(id)}
      <div>
        <div class="inspect-head"><span class="rarity-pill ${r.toLowerCase()}">${r}</span><small>#${id} · ${esc(c.type)}${c.level ? ` · ★ ${c.level}` : ''}</small></div>
        <h2>${esc(c.name)}</h2>
        ${c.atk != null ? `<div class="inspect-stats"><span>ATK <b>${c.atk}</b></span><span>DEF <b>${c.def}</b></span></div>` : ''}
        <p>${esc(spellShort[id] || c.desc)}</p>
      </div>
    </div>
  `);
}

function canSummonSelected() {
  if (!selection || selection.kind !== 'hand' || game.active !== 0 || !['main1', 'main2'].includes(game.phase)) return false;
  const u = game.players[0].hand.find(x => x.uid === selection.uid);
  const c = u && cards[u.id];
  return isMainMonster(c) && !game.players[0].normalUsed && (c.level || 4) >= 5;
}

function triggerFxFromDiff(prev, action) {
  const nextFx = {
    summon: null,
    attacker: null,
    target: null,
    spellCast: null,
    shattered: [],
    lpDelta: [game.players[0].lp - prev.lp[0], game.players[1].lp - prev.lp[1]],
    cutin: null
  };

  // Detect summoned / flipped / destroyed monsters
  for (let p = 0; p < 2; p++) {
    for (let i = 0; i < 5; i++) {
      const before = prev.field[p][i];
      const after = game.players[p].field[i];
      if (!before && after) {
        const c = cards[after.id];
        nextFx.summon = { p, i, boss: c.level >= 7, set: after.position === 'set' };
        if (c.level >= 7 && after.position !== 'set') {
          nextFx.cutin = { kind: 'summon', id: after.id, name: c.name, sub: `★${c.level} · ATK ${c.atk} / DEF ${c.def}`, attr: c.attribute || 'LIGHT' };
        }
      } else if (before && !after) {
        nextFx.shattered.push({ p, i, id: before.id });
      } else if (before && after && !before.atk && after.attacked) {
        nextFx.attacker = { p, i };
      }
    }
  }

  // Detect attack target
  if (action?.type === 'attack') {
    const atkId = prev.field[game.active][action.from]?.id;
    nextFx.attacker = { p: game.active, i: action.from, id: atkId, style: attackStyleFor(cards[atkId]) };
    nextFx.target = action.to != null ? { p: 1 - game.active, i: action.to } : { direct: 1 - game.active };
  } else if (nextFx.attacker) {
    const atkId = prev.field[nextFx.attacker.p][nextFx.attacker.i]?.id;
    nextFx.attacker.id = atkId;
    nextFx.attacker.style = attackStyleFor(cards[atkId]);
    const foe = 1 - nextFx.attacker.p;
    const destroyedFoe = nextFx.shattered.find(s => s.p === foe);
    if (destroyedFoe) {
      nextFx.target = { p: foe, i: destroyedFoe.i };
    } else if (nextFx.lpDelta[foe] < 0) {
      const flipped = prev.field[foe].findIndex((b, idx) => b?.pos === 'set' && game.players[foe].field[idx]?.position === 'defense');
      nextFx.target = flipped >= 0 ? { p: foe, i: flipped } : { direct: foe };
    }
  }

  // Detect spell activation 3D cast & cut-in (all YgoMaster Spells/Traps)
  const lastLog = game.log.slice(prev.logLen).find(l => l.includes('kích hoạt '));
  if (lastLog) {
    const caster = lastLog.startsWith('Bạn') ? 0 : 1;
    const activatedName = lastLog.split(' kích hoạt ')[1]?.replace(/\.$/, '');
    const latestGrave = game.players[caster].grave.at(-1);
    const latestField = game.players[caster].fieldSpell;
    let spellId = null;
    if (latestField && cards[latestField.id]?.name === activatedName) spellId = latestField.id;
    else if (latestGrave && cards[latestGrave.id]?.name === activatedName) spellId = latestGrave.id;
    else if (action?.uid && prev.stz[caster].concat(game.players[caster].grave).some(x => x?.id && cards[x.id]?.name === activatedName)) {
      spellId = latestGrave?.id;
    } else {
      spellId = Object.keys(SPELLS).map(Number).find(id => cards[id]?.name === activatedName) || latestGrave?.id || latestField?.id;
    }
    if (spellId && cards[spellId]) {
      const effect = resolveSpellEffect(cards[spellId]) || 'tactical';
      const vacated = prev.stz[caster].findIndex((u, idx) => u && !game.players[caster].stz[idx]);
      const slot = Number.isInteger(action?.stzSlot) ? action.stzSlot : (vacated >= 0 ? vacated : Math.max(0, prev.stz[caster].indexOf(null)));
      const foe = 1 - caster;
      const fissureHit = effect === 'fissure' ? nextFx.shattered.find(x => x.p === foe) : null;
      const revived = effect === 'reborn' && nextFx.summon?.p === caster ? nextFx.summon : null;
      nextFx.spellCast = {
        p: caster,
        i: slot,
        id: spellId,
        effect,
        target: fissureHit
          ? { p: foe, i: fissureHit.i }
          : (revived
            ? { p: revived.p, i: revived.i }
            : (effect === 'burn' || effect === 'backrow'
              ? { direct: foe }
              : (effect === 'heal' || effect === 'draw1' || effect === 'draw2' || effect === 'field' || effect === 'tactical'
                ? { self: caster }
                : { board: true })))
      };
      nextFx.cutin = { kind: 'spell', id: spellId, name: cards[spellId].name, sub: spellShort[spellId] || cards[spellId].type || 'KÍCH HOẠT PHÉP', attr: effect };
    }
  }

  const eff = nextFx.spellCast?.effect;
  const killStyle = nextFx.attacker?.style
    || (eff === 'fissure' ? 'earth' : eff === 'raigeki' ? 'thunder' : eff === 'darkhole' ? 'magic' : 'cleave');
  for (const s of nextFx.shattered) {
    s.style = killStyle;
    s.fromSpell = Boolean(nextFx.spellCast && !nextFx.attacker);
  }

  const hasAny = nextFx.summon || nextFx.attacker || nextFx.target || nextFx.spellCast || nextFx.shattered.length || nextFx.lpDelta[0] || nextFx.lpDelta[1] || nextFx.cutin;
  if (!hasAny) return false;

  fx = nextFx;
  clearTimeout(fxTimer);
  fxTimer = setTimeout(() => {
    fx = null;
    if (screen === 'duel') render();
  }, nextFx.cutin ? 1100 : (nextFx.attacker ? 950 : 800));
  return true;
}

function runAttackFlight() {
  if (!fx?.attacker || !fx?.target) return;
  const layer = document.querySelector('.fx-layer');
  const aEl = document.querySelector(`[data-zone="${fx.attacker.p},${fx.attacker.i}"]`);
  let tEl = null;
  if (fx.target.p != null) {
    tEl = document.querySelector(`[data-zone="${fx.target.p},${fx.target.i}"]`);
  } else if (fx.target.direct != null) {
    tEl = document.querySelector(viewMode === 'wcs'
      ? (fx.target.direct === 1 ? '.wcs-wing.red .wcs-scoreboard' : '.wcs-wing.blue .wcs-scoreboard')
      : (fx.target.direct === 1 ? '.hud-banner.opponent' : '.hud-banner.player'));
  }
  if (!layer || !aEl || !tEl) return;

  const ar = aEl.getBoundingClientRect();
  const tr = tEl.getBoundingClientRect();
  const ax = ar.left + ar.width / 2;
  const ay = ar.top + ar.height / 2;
  const tx = tr.left + tr.width / 2;
  const ty = tr.top + tr.height / 2;
  const dx = tx - ax;
  const dy = ty - ay;
  const dist = Math.hypot(dx, dy);
  const angle = Math.atan2(dy, dx) * 180 / Math.PI;
  const atkId = fx.attacker.id;
  const spriteSrc = (atkId && holoCache.get(atkId)) || '';
  const attr = atkId ? (cards[atkId]?.attribute || 'LIGHT') : 'LIGHT';
  const style = fx.attacker.style || attackStyleFor(cards[atkId]);
  const hitSvg = impactSvgs[style] || slashSvg;

  if (dist > 10) {
    const beam = document.createElement('div');
    beam.className = `fx-beam style-${style} attr-${attr.toLowerCase()}`;
    beam.style.cssText = `left:${ax}px;top:${ay}px;width:${dist}px;transform:translateY(-50%) rotate(${angle}deg)`;
    if (style === 'thunder') {
      beam.innerHTML = `<svg viewBox="0 0 240 40" preserveAspectRatio="none" class="lightning-arc"><polyline points="0,20 26,6 52,32 82,8 112,34 142,10 174,30 206,8 240,20" fill="none" stroke="#fff6a8" stroke-width="4.5" stroke-linejoin="round"/></svg>`;
    }
    layer.append(beam);
  }

  const rangedStyles = new Set(['dragon', 'magic', 'thunder', 'water', 'fire', 'wind', 'earth']);
  if (rangedStyles.has(style)) {
    const proj = document.createElement('div');
    proj.className = `fx-projectile style-${style}`;
    proj.style.cssText = `left:${ax}px;top:${ay}px;--dx:${dx}px;--dy:${dy}px;`;
    if (style === 'magic') proj.innerHTML = magicCircleSvg;
    layer.append(proj);
  }

  if (spriteSrc && (style === 'blade' || style === 'cleave' || style === 'water' || style === 'dragon')) {
    const flyer = document.createElement('div');
    flyer.className = `fx-flyer style-${style} attr-${attr.toLowerCase()}`;
    flyer.style.cssText = `left:${ax}px;top:${ay}px;--dx:${dx}px;--dy:${dy}px;`;
    flyer.innerHTML = `<img src="${spriteSrc}" alt="">`;
    layer.append(flyer);
  }

  const impact = document.createElement('div');
  impact.className = `fx-impact style-${style}`;
  impact.style.cssText = `left:${tx}px;top:${ty}px;`;
  impact.innerHTML = `<span class="impact-ring style-${style}"></span>${hitSvg}`;
  layer.append(impact);
}

function runSpellCastFX() {
  const sc = fx?.spellCast;
  if (!sc) return;
  const layer = document.querySelector('.fx-layer');
  const sEl = document.querySelector(`[data-stz="${sc.p},${sc.i}"]`);
  if (!layer || !sEl) return;

  const sr = sEl.getBoundingClientRect();
  const sx = sr.left + sr.width / 2;
  const sy = sr.top + sr.height / 2;
  let tEl = null;
  if (sc.target?.p != null) {
    tEl = document.querySelector(`[data-zone="${sc.target.p},${sc.target.i}"]`);
  } else if (sc.target?.direct != null || sc.target?.self != null) {
    const side = sc.target.direct ?? sc.target.self;
    tEl = document.querySelector(viewMode === 'wcs'
      ? (side === 1 ? '.wcs-wing.red .wcs-scoreboard' : '.wcs-wing.blue .wcs-scoreboard')
      : (side === 1 ? '.hud-banner.opponent' : '.hud-banner.player'));
  } else {
    tEl = document.querySelector(viewMode === 'wcs' ? '.wcs-mat' : '.duel-board');
  }
  if (!tEl) return;

  const tr = tEl.getBoundingClientRect();
  const tx = tr.left + tr.width / 2;
  const ty = tr.top + tr.height / 2;
  const dx = tx - sx;
  const dy = ty - sy;
  const dist = Math.hypot(dx, dy);
  const angle = Math.atan2(dy, dx) * 180 / Math.PI;

  if (dist > 12) {
    const bolt = document.createElement('div');
    bolt.className = `fx-spell-bolt spell-${sc.effect}`;
    bolt.style.cssText = `left:${sx}px;top:${sy}px;width:${dist}px;transform:translateY(-50%) rotate(${angle}deg);`;
    layer.append(bolt);
  }

  if (sc.effect === 'darkhole') {
    const vortex = document.createElement('div');
    vortex.className = 'fx-darkhole-vortex';
    vortex.style.cssText = `left:${tx}px;top:${ty}px;`;
    vortex.innerHTML = `<span class="vortex-ring r1"></span><span class="vortex-ring r2"></span><span class="vortex-core"></span>`;
    layer.append(vortex);
  } else if (sc.effect === 'raigeki') {
    const storm = document.createElement('div');
    storm.className = 'fx-impact style-thunder';
    storm.style.cssText = `left:${tx}px;top:${ty}px;width:190px;height:190px;`;
    storm.innerHTML = `<span class="impact-ring style-thunder"></span>${impactSvgs.thunder}`;
    layer.append(storm);
  } else if (sc.effect === 'fissure') {
    const rift = document.createElement('div');
    rift.className = 'fx-fissure-rift';
    rift.style.cssText = `left:${tx}px;top:${ty}px;`;
    rift.innerHTML = `<span class="rift-crack"></span>${impactSvgs.earth}`;
    layer.append(rift);
  } else if (sc.effect === 'burn') {
    const orb = document.createElement('div');
    orb.className = 'fx-spell-orb spell-burn';
    orb.style.cssText = `left:${sx}px;top:${sy}px;--dx:${dx}px;--dy:${dy}px;`;
    layer.append(orb);
    const impact = document.createElement('div');
    impact.className = 'fx-impact style-fire';
    impact.style.cssText = `left:${tx}px;top:${ty}px;`;
    impact.innerHTML = `<span class="impact-ring style-fire"></span>${impactSvgs.fire}`;
    layer.append(impact);
  } else if (sc.effect === 'backrow') {
    const impact = document.createElement('div');
    impact.className = 'fx-impact style-wind';
    impact.style.cssText = `left:${tx}px;top:${ty}px;`;
    impact.innerHTML = `<span class="impact-ring style-wind"></span>${impactSvgs.wind}`;
    layer.append(impact);
  } else {
    const pillar = document.createElement('div');
    pillar.className = 'fx-heal-pillar';
    pillar.style.cssText = `left:${tx}px;top:${ty}px;`;
    pillar.innerHTML = `${magicCircleSvg}<span class="heal-beam"></span>`;
    layer.append(pillar);
  }
}

function mmzSlot(u, p, i) {
  const s = game;
  const hidden = u?.position === 'set';
  const selected = selection?.kind === 'field' && selection.p === p && selection.index === i;
  const isTribute = tributes.includes(i) && p === 0;
  const isTargetable = s.active === 0 && s.phase === 'battle' && selection?.kind === 'field' && selection.p === 0 && p === 1 && u;
  const isReadyAttacker = s.active === 0 && s.phase === 'battle' && p === 0 && u && u.position === 'attack' && !u.attacked;
  const c = u ? cards[u.id] : null;
  const rCls = u && !hidden && c ? `rarity-${cardRarity(c).toLowerCase()}` : '';
  const highLevel = u && !hidden && c?.level >= 7;

  const isSummoned = fx?.summon?.p === p && fx?.summon?.i === i;
  const isAttacker = fx?.attacker?.p === p && fx?.attacker?.i === i;
  const isTarget = fx?.target?.p === p && fx?.target?.i === i;
  const shattered = !u && fx?.shattered?.find(x => x.p === p && x.i === i);

  let inner = `<span class="zone-corner tl"></span><span class="zone-corner tr"></span><span class="zone-corner bl"></span><span class="zone-corner br"></span>`;
  if (isSummoned) {
    inner += `<span class="summon-ring ${fx.summon.boss ? 'boss' : ''}"></span>`;
  }
  if (u) {
    const posCls = u.position === 'defense' ? 'defense' : '';
    const isHolo = !hidden;
    const holoSrc = isHolo ? ensureHoloSprite(u.id) : null;
    inner += `
      <div class="zone-card ${isHolo ? 'has-holo' : ''} ${highLevel ? 'aura-high' : ''}" ${c?.attribute ? `data-attr="${c.attribute}"` : ''}>
        ${hidden ? cardBack('defense-back') : cardImage(u.id, `card-pedestal ${posCls}`)}
      </div>
      ${isHolo ? `
        <div class="holo-projection ${highLevel ? 'boss-holo' : ''} ${u.position === 'defense' ? 'def-stance' : 'atk-stance'} ${isSummoned ? 'summoning' : ''}" ${c?.attribute ? `data-attr="${c.attribute}"` : ''}>
          ${highLevel ? `<span class="boss-circle-3d">${magicCircleSvg}</span>` : ''}
          <span class="holo-beam"></span>
          <img class="holo-sprite ${holoSrc ? 'ready' : 'pending'}" data-holo="${u.id}" ${holoSrc ? `src="${holoSrc}"` : ''} alt="" draggable="false">
        </div>
      ` : ''}
      ${hidden
        ? `<span class="zone-badge set">ÚP</span>`
        : `<div class="zone-plate ${u.position}">
            <span class="lv-stars">★${c.level}</span>
            <span class="vals"><b class="atk">${c.atk}</b><em>/</em><b class="def">${c.def}</b></span>
          </div>`
      }
      ${u.attacked ? '<span class="spent-tag">ĐÃ ĐÁNH</span>' : ''}
      ${isTribute ? '<span class="tribute-tag">HIẾN TẾ</span>' : ''}
      ${isTarget ? `<div class="fx-slash">${impactSvgs[fx?.attacker?.style] || slashSvg}</div>` : ''}
    `;
  } else if (shattered) {
    const sStyle = shattered.style || 'cleave';
    const isSplit = sStyle === 'blade' || sStyle === 'cleave';
    inner += isSplit
      ? `
        <div class="fx-shatter style-${sStyle}">
          <span class="split-half l">${cardImage(shattered.id)}</span>
          <span class="split-half r">${cardImage(shattered.id)}</span>
        </div>
        ${!shattered.fromSpell ? `<div class="fx-slash">${impactSvgs[sStyle] || slashSvg}</div>` : ''}
      `
      : `
        <div class="fx-shatter style-${sStyle}">${cardImage(shattered.id)}</div>
        ${!shattered.fromSpell ? `<div class="fx-slash">${impactSvgs[sStyle] || slashSvg}</div>` : ''}
      `;
  } else {
    inner += `<span class="zone-tag">MMZ ${i + 1}</span>`;
  }

  const cls = [
    'zone mmz',
    u ? 'filled' : 'empty',
    rCls,
    selected ? 'selected' : '',
    isTribute ? 'tribute' : '',
    isTargetable ? 'targetable' : '',
    isReadyAttacker ? 'ready-atk' : '',
    isSummoned ? (fx.summon.boss ? 'fx-summon-boss' : 'fx-summon') : '',
    isAttacker ? (p === 0 ? 'fx-lunge-p0' : 'fx-lunge-p1') : '',
    isTarget ? 'fx-hit' : ''
  ].filter(Boolean).join(' ');

  return `<button class="${cls}" data-zone="${p},${i}" aria-label="${hidden ? 'Quái thú úp' : u ? esc(c.name) : `MMZ ${i + 1} ${p ? 'đối thủ' : 'của bạn'}`}">${inner}</button>`;
}

function stzSlot(u, p, i) {
  const isPendulum = i === 0 || i === 4;
  const selected = selection?.kind === 'stz' && selection.p === p && selection.index === i;
  const label = isPendulum ? `STZ ${i + 1} (P)` : `STZ ${i + 1}`;
  const castingSpell = !u && fx?.spellCast?.p === p && fx?.spellCast?.i === i ? fx.spellCast : null;
  let inner = `<span class="zone-corner tl"></span><span class="zone-corner tr"></span><span class="zone-corner bl"></span><span class="zone-corner br"></span>`;
  if (u) {
    inner += `
      <div class="zone-card stz-card">
        ${u.faceDown ? cardBack('stz-back') : cardImage(u.id)}
      </div>
      <span class="zone-badge ${u.faceDown ? 'set' : 'spell-on'}">${u.faceDown ? 'ÚP' : 'PHÉP'}</span>
    `;
  } else if (castingSpell) {
    const holoSrc = ensureHoloSprite(castingSpell.id);
    inner += `
      <span class="spell-ring-3d spell-${castingSpell.effect}">${magicCircleSvg}</span>
      <div class="zone-card stz-card has-holo">
        ${cardImage(castingSpell.id, 'card-pedestal')}
      </div>
      <div class="spell-holo-projection spell-${castingSpell.effect}">
        <span class="holo-beam spell"></span>
        <img class="holo-sprite ${holoSrc ? 'ready' : 'pending'}" data-holo="${castingSpell.id}" ${holoSrc ? `src="${holoSrc}"` : ''} alt="" draggable="false">
      </div>
      <span class="zone-badge spell-on">KÍCH HOẠT</span>
    `;
  } else {
    inner += `<span class="zone-tag ${isPendulum ? 'pendulum' : ''}">${isPendulum ? '◇ ' : ''}${label}</span>`;
  }
  const cls = [
    'zone stz',
    (u || castingSpell) ? 'filled' : 'empty',
    isPendulum ? 'pendulum-slot' : '',
    selected ? 'selected' : '',
    castingSpell ? `fx-spell-cast spell-${castingSpell.effect}` : ''
  ].filter(Boolean).join(' ');
  return `<button class="${cls}" data-stz="${p},${i}" aria-label="${label} ${p ? 'đối thủ' : 'của bạn'}">${inner}</button>`;
}

function auxZone(kind, p, count = 0, topCard = null) {
  if (kind === 'main-deck') {
    return `
      <div class="mat-aux deck-zone ${p ? 'opp' : 'self'}" title="Main Deck (${count})">
        <div class="aux-stack">${count > 0 ? cardBack('aux-back') : '<span class="aux-empty">0</span>'}</div>
        <span class="aux-label">DECK <b>${count}</b></span>
      </div>
    `;
  }
  if (kind === 'extra-deck') {
    return `
      <button class="mat-aux extra-zone ${p ? 'opp' : 'self'}" ${!p ? 'data-extra="0"' : ''} title="Extra Deck (${count})">
        <div class="aux-stack extra-back">${count > 0 ? cardBack('aux-back') : '<span>EXTRA</span>'}</div>
        <span class="aux-label">EXTRA <b>${count}</b></span>
      </button>
    `;
  }
  if (kind === 'field-spell') {
    return `
      <div class="mat-aux field-zone ${p ? 'opp' : 'self'} ${topCard ? 'filled' : ''}" title="${topCard ? esc(cards[topCard.id]?.name || 'Field Spell') : 'Field Spell Zone'}">
        ${topCard ? cardImage(topCard.id, 'gy-top') : '<span class="aux-tag">FIELD</span>'}
      </div>
    `;
  }
  if (kind === 'grave') {
    return `
      <button class="mat-aux gy-zone ${p ? 'opp' : 'self'}" data-grave="${p}" title="Nghĩa địa / Mộ (${count})">
        ${topCard ? cardImage(topCard.id, 'gy-top') : icons.grave}
        <span class="aux-label">MỘ <b>${count}</b></span>
      </button>
    `;
  }
  return '';
}

function handCardHTML(u, isDiscard) {
  const c = cards[u.id];
  const r = cardRarity(c);
  const rCls = r.toLowerCase();
  const isSpell = isSpellOrTrap(c);
  const isSelected = selection?.kind === 'hand' && selection.uid === u.uid;
  const canPlay = game.active === 0 && ['main1', 'main2'].includes(game.phase) && (isSpell || !game.players[0].normalUsed);
  const lvLabel = isSpell ? (c.type.includes('Trap') ? 'BẪY' : 'PHÉP') : `★${c.level || 4}`;

  return `
    <button data-hand="${u.uid}" class="hand-card rarity-${rCls} ${isSpell ? 'is-spell' : 'is-monster'} ${isSelected ? 'selected' : ''} ${canPlay ? 'playable' : ''} ${isDiscard ? 'discard-pick' : ''}" aria-label="${esc(c.name)} (${r})">
      <div class="hc-top">
        <span class="rarity-pill ${rCls}">${r}</span>
        <span class="hc-lv">${lvLabel}</span>
      </div>
      <div class="hc-art">${cardImage(u.id)}</div>
      <div class="hc-foot">
        ${isSpell ? `<b>${c.type.includes('Trap') ? 'BẪY' : 'PHÉP'}</b>` : `<b>${c.atk ?? 0}</b><span>/${c.def ?? 0}</span>`}
      </div>
      ${isDiscard ? '<span class="discard-tag">BỎ</span>' : ''}
    </button>
  `;
}

function getSelectedData() {
  if (!selection) return null;
  let u = null;
  if (selection.kind === 'hand') {
    u = game.players[0].hand.find(x => x.uid === selection.uid);
  } else if (selection.kind === 'field') {
    u = game.players[selection.p].field[selection.index];
  } else if (selection.kind === 'stz') {
    u = game.players[selection.p].stz[selection.index];
  }
  if (!u) return null;

  const owner = selection.kind === 'hand' ? 0 : selection.p;
  const isEnemyHidden = (selection.kind === 'field' && selection.p === 1 && u.position === 'set')
    || (selection.kind === 'stz' && selection.p === 1 && u.faceDown);

  if (isEnemyHidden) return { u, owner, hidden: true };

  const c = cards[u.id];
  const main = ['main1', 'main2'].includes(game.phase);
  const myTurn = game.active === 0;
  const isSpell = isSpellOrTrap(c);
  const isMySet = (selection.kind === 'field' && selection.p === 0 && u.position === 'set')
    || (selection.kind === 'stz' && selection.p === 0 && u.faceDown);

  let actions = '';
  if (selection.kind === 'hand' && myTurn && main) {
    if (!isSpell) {
      const cost = (c.level || 4) >= 7 ? 2 : (c.level || 4) >= 5 ? 1 : 0;
      const missing = cost > 0 && tributes.length !== cost;
      const fullNoTribute = cost === 0 && !game.players[0].field.includes(null);
      const disabled = game.players[0].normalUsed || missing || fullNoTribute;
      actions = `
        ${cost > 0 ? `<div class="tribute-counter ${tributes.length === cost ? 'ready' : ''}">Hiến tế: <b>${tributes.length} / ${cost}</b> ${tributes.length < cost ? '· Chọn quái trên sân' : '· Sẵn sàng'}</div>` : ''}
        <div class="action-pair">
          <button class="btn-summon" data-summon ${disabled ? 'disabled' : ''}>TRIỆU HỒI</button>
          <button class="btn-set" data-set ${disabled ? 'disabled' : ''}>ĐẶT ÚP</button>
        </div>
      `;
    } else {
      const noStz = !game.players[0].stz.includes(null);
      actions = `
        <div class="action-pair">
          <button class="btn-summon" data-spell ${noStz ? 'disabled' : ''}>KÍCH HOẠT</button>
          <button class="btn-set" data-set-spell ${noStz ? 'disabled' : ''}>ÚP STZ</button>
        </div>
      `;
    }
  } else if (selection.kind === 'stz' && selection.p === 0 && myTurn && main) {
    actions = `<button class="btn-activate" data-spell-stz="${selection.index}">KÍCH HOẠT PHÉP</button>`;
  } else if (selection.kind === 'field' && selection.p === 0 && myTurn) {
    if (main) {
      const canFlip = u.placedTurn !== game.turn && u.changedTurn !== game.turn && !u.attacked;
      const btnText = u.position === 'set' ? 'LẬT NGỬA (ATK)' : u.position === 'attack' ? 'SANG PHÒNG THỦ' : 'SANG TẤN CÔNG';
      actions = `<button class="btn-activate" data-position ${canFlip ? '' : 'disabled'}>${btnText}</button>`;
    } else if (game.phase === 'battle' && u.position === 'attack' && !u.attacked) {
      actions = game.players[1].field.some(Boolean)
        ? `<div class="target-hint">Chọn quái thú đối thủ để tấn công</div>`
        : `<button class="btn-attack" data-direct>${icons.sword}<span>TẤN CÔNG TRỰC TIẾP</span></button>`;
    }
  }

  return { u, c, owner, hidden: false, isSpell, isMySet, actions };
}

function detail() {
  const data = getSelectedData();
  if (!data) return '';
  if (data.hidden) {
    return `
      <aside class="card-inspector">
        <button class="inspector-close" data-close-info aria-label="Đóng">×</button>
        <div class="inspector-art">${cardBack()}</div>
        <div class="inspector-meta">
          <small class="card-type">LÁ ÚP · ĐỐI THỦ</small>
          <h2>Lá bài đang úp</h2>
          <p class="effect-text">Chưa được lật ngửa trên bàn đấu.</p>
        </div>
      </aside>
    `;
  }
  const { u, c, isSpell, isMySet, actions } = data;
  const r = cardRarity(c);
  return `
    <aside class="card-inspector rarity-${r.toLowerCase()}">
      <button class="inspector-close" data-close-info aria-label="Đóng">×</button>
      <div class="inspector-art">${cardImage(u.id)}</div>
      <div class="inspector-meta">
        <div class="inspect-head"><span class="rarity-pill ${r.toLowerCase()}">${r}</span><small class="card-type">${isMySet ? 'ĐANG ÚP · ' : ''}${isSpell ? 'PHÉP THUẬT' : `QUÁI THÚ · ★${c.level}`}</small></div>
        <h2>${esc(c.name)}</h2>
        ${c.atk != null ? `<div class="inspector-stats"><span class="atk">ATK <b>${c.atk}</b></span><span class="def">DEF <b>${c.def}</b></span></div>` : ''}
        <p class="effect-text">${esc(spellShort[c.id] || c.desc)}</p>
        ${actions ? `<div class="inspector-actions">${actions}</div>` : ''}
      </div>
    </aside>
  `;
}

function wcsFeatureCard(side) {
  const data = getSelectedData();
  const matchSide = data && data.owner === side;
  if (!matchSide) {
    return `
      <div class="wcs-feature-idle">
        ${cardBack('wcs-idle-back')}
      </div>
    `;
  }
  if (data.hidden) {
    return `
      <div class="wcs-feature-card">
        <button class="wcs-clear" data-close-info aria-label="Đóng">×</button>
        ${cardBack('wcs-feat-img')}
        <div class="wcs-feat-meta">
          <small>LÁ ÚP · ĐỐI THỦ</small>
          <h3>Lá bài đang úp</h3>
        </div>
      </div>
    `;
  }
  const { u, c, isSpell, isMySet, actions } = data;
  const r = cardRarity(c);
  return `
    <div class="wcs-feature-card">
      <button class="wcs-clear" data-close-info aria-label="Đóng">×</button>
      ${cardImage(u.id, 'wcs-feat-img')}
      <div class="wcs-feat-meta">
        <small><span class="rarity-pill ${r.toLowerCase()}">${r}</span> ${isMySet ? 'ĐANG ÚP · ' : ''}${isSpell ? 'PHÉP' : `★${c.level} · ATK ${c.atk} / DEF ${c.def}`}</small>
        <h3>${esc(c.name)}</h3>
        ${actions ? `<div class="wcs-feat-actions">${actions}</div>` : ''}
      </div>
    </div>
  `;
}

function orbControl() {
  const s = game;
  const me = s.players[0];
  const oppLabel = s.players[1]?.meta?.isBot === false ? 'ĐỐI THỦ' : 'CPU';
  if (s.winner !== null) return { label: 'XONG', action: null, disabled: true, cls: 'done' };
  if (s.active === 1) return { label: oppLabel, action: null, disabled: true, cls: 'cpu' };
  if (s.phase === 'end') return { label: `BỎ ${Math.max(0, me.hand.length - 6)}`, action: null, disabled: true, cls: 'warn' };
  if (s.phase === 'main1' && s.turn > 1) return { label: 'BATTLE', action: 'battle', disabled: false, cls: 'battle' };
  return { label: 'HẾT LƯỢT', action: 'end', disabled: false, cls: 'end' };
}

function hudIconCluster() {
  return `
    <div class="hud-icons">
      <button class="hud-icon view-btn" data-toggle-view title="Đổi góc nhìn H5 / WCS Quốc tế" aria-label="Đổi góc nhìn">${icons.layout}<span>${viewMode === 'h5' ? 'WCS' : 'H5'}</span></button>
      <button class="hud-icon" data-home title="Trang chủ" aria-label="Trang chủ">${icons.home}</button>
      <button class="hud-icon" data-new title="Trận mới" aria-label="Trận mới">${icons.reset}</button>
      <button class="hud-icon" data-deck title="Deck Studio" aria-label="Deck Studio">${icons.deck}</button>
      <button class="hud-icon" data-catalog title="Kho bài" aria-label="Kho bài">${icons.catalog}</button>
      <button class="hud-icon ${logOpen ? 'active' : ''}" data-log-toggle title="Nhật ký trận" aria-label="Nhật ký trận">${icons.log}</button>
      <button class="hud-icon" data-guide title="Luật chuẩn" aria-label="Luật chuẩn">${icons.help}</button>
      <button class="hud-icon danger" data-surrender title="Đầu hàng" aria-label="Đầu hàng" ${game.winner !== null ? 'disabled' : ''}>${icons.flag}</button>
    </div>
  `;
}

function phaseStripHTML() {
  const s = game;
  const phases = [
    { key: 'draw', label: 'DP' },
    { key: 'standby', label: 'SP' },
    { key: 'main1', label: 'MP1' },
    { key: 'battle', label: 'BP' },
    { key: 'main2', label: 'MP2' },
    { key: 'end', label: 'EP' }
  ];
  return `
    <div class="phase-strip" role="navigation" aria-label="6 Giai đoạn lượt đấu">
      ${phases.map(ph => {
        const isCurrent = s.phase === ph.key;
        const clickable = s.active === 0 && s.winner === null && (
          (ph.key === 'battle' && s.phase === 'main1' && s.turn > 1) ||
          (ph.key === 'main2' && s.phase === 'battle') ||
          (ph.key === 'end' && ['main1', 'battle', 'main2'].includes(s.phase))
        );
        return `<button class="phase-node ${isCurrent ? 'current' : ''}" ${clickable ? `data-phase="${ph.key}"` : 'disabled'}>${ph.label}</button>`;
      }).join('')}
    </div>
  `;
}

function fxOverlayHTML() {
  if (!fx) return '';
  const lpPops = [0, 1].map(p => {
    const d = fx.lpDelta?.[p] || 0;
    if (!d) return '';
    return `<div class="fx-lp-pop ${p === 0 ? 'p0' : 'p1'} ${d > 0 ? 'heal' : 'dmg'}">${d > 0 ? `+${d}` : d} LP</div>`;
  }).join('');

  const directSlash = fx.target?.direct != null
    ? `<div class="fx-direct-slash ${fx.target.direct === 0 ? 'p0' : 'p1'}">${impactSvgs[fx?.attacker?.style] || slashSvg}</div>`
    : '';

  const cutin = fx.cutin
    ? `<div class="fx-cutin ${fx.cutin.kind} attr-${String(fx.cutin.attr).toLowerCase()}">
        <div class="cutin-rays"></div>
        <div class="cutin-card">${cardImage(fx.cutin.id)}</div>
        <div class="cutin-banner">
          <small>${fx.cutin.kind === 'spell' ? 'SPELL ACTIVATED' : '3D SUMMON'}</small>
          <b>${esc(fx.cutin.name)}</b>
          <span>${esc(fx.cutin.sub)}</span>
        </div>
      </div>`
    : '';

  return `<div class="fx-layer ${viewMode}" aria-hidden="true">${lpPops}${directSlash}${cutin}</div>`;
}

function sharedOverlays() {
  const s = game;
  const isPvp = Boolean(transport && transport.mode !== MATCH_MODES.BOT);
  const delta = matchEndedMeta?.eloDelta;
  const eloLine = matchEndedMeta && Number.isFinite(delta)
    ? `<div class="pvp-elo-result ${delta >= 0 ? 'up' : 'down'}">${delta >= 0 ? `+${delta}` : delta} ELO · Hiện tại: ${matchEndedMeta.newElo} ELO</div>`
    : '';
  return `
    ${fxOverlayHTML()}
    ${oppDisconnectInfo && s.winner === null ? `
      <div class="pvp-disconnect-banner" role="status">
        Đối thủ tạm mất kết nối · Server đang giữ phòng chờ tối đa ${oppDisconnectInfo.remainingSec || 75}s…
      </div>
    ` : ''}
    ${logOpen ? `
      <aside class="log-drawer">
        <div class="log-head">
          <span>NHẬT KÝ TRẬN ĐẤU</span>
          <button data-log-toggle aria-label="Đóng">×</button>
        </div>
        <div class="log-items">
          ${s.log.slice(-25).reverse().map(t => `<p>${esc(t)}</p>`).join('')}
        </div>
      </aside>
    ` : ''}

    ${s.winner !== null ? `
      <div class="modal">
        <section class="result ${s.winner === 0 ? 'win' : s.winner === 1 ? 'lose' : 'draw'}" role="dialog" aria-modal="true">
          <small>${isPvp ? `PVP ONLINE${activeRoomId ? ` · PHÒNG ${esc(activeRoomId)}` : ''}` : `DUEL RESULT · ${matchScore.player} - ${matchScore.cpu}`}</small>
          <h1>${s.winner === 'draw' ? 'HÒA' : s.winner === 0 ? 'CHIẾN THẮNG' : 'THẤT BẠI'}</h1>
          ${eloLine}
          <p>${s.log.at(-1) ? esc(s.log.at(-1)) : ''}</p>
          <div class="result-actions">
            ${isPvp
              ? `<button class="btn-battle" data-pvp-return>SẢNH PVP</button>`
              : `<button class="btn-battle" data-rematch>ĐẤU LẠI</button>`}
            <button class="btn-cyber" data-home>TRANG CHỦ</button>
          </div>
        </section>
      </div>
    ` : ''}
  `;
}

function renderH5() {
  const s = game, me = s.players[0], cpu = s.players[1];
  const meDeckCount = me.deckCount ?? me.deck?.length ?? 0;
  const meExtraCount = me.extraCount ?? me.extra?.length ?? 0;
  const oppDeckCount = cpu.deckCount ?? cpu.deck?.length ?? 0;
  const oppExtraCount = cpu.extraCount ?? cpu.extra?.length ?? 0;
  const oppLabel = cpu.meta?.label || 'CPU';
  const oppName = cpu.meta?.name || 'Shadow Duelist';
  const meLabel = me.meta?.label || 'DUELIST';
  const meName = me.meta?.name || 'Bạn';
  const isDiscard = s.active === 0 && s.phase === 'end' && me.hand.length > 6;
  const orb = orbControl();
  const canDirectBanner = s.active === 0 && s.phase === 'battle' && selection?.kind === 'field' && selection.p === 0 && !cpu.field.some(Boolean) && me.field[selection.index]?.position === 'attack' && !me.field[selection.index]?.attacked;
  const attackerAtk = canDirectBanner ? cards[me.field[selection.index].id].atk : 0;
  const cpuOrder = [4, 3, 2, 1, 0];
  const playerOrder = [0, 1, 2, 3, 4];

  app.innerHTML = `
    <div class="duel-screen ${selection ? 'has-inspector' : ''}">
      <div class="stars"></div>

      <div class="duel-top">
        <div class="top-left-cluster">${hudIconCluster()}</div>

        <div class="opponent-hand" aria-label="Bài trên tay đối thủ">
          ${cpu.hand.map(() => cardBack()).join('')}
          <span class="opp-hand-count">${cpu.handCount ?? cpu.hand.length}</span>
        </div>

        <div class="hud-banner opponent ${fx?.lpDelta?.[1] < 0 ? 'fx-shake' : ''}">
          <div class="banner-info">
            <div class="banner-name">
              <small>${esc(oppLabel)}</small>
              <strong>${esc(oppName)}</strong>
            </div>
            <div class="banner-lp">
              <span>LP:</span>
              <b>${cpu.lp.toLocaleString()}</b>
            </div>
            <div class="lp-track"><i style="width:${Math.min(100, cpu.lp / 80)}%"></i></div>
          </div>
          <div class="banner-avatar">${avatarRival}</div>
        </div>
      </div>

      ${notice ? `<div class="duel-toast" role="status">${esc(notice)}</div>` : ''}

      <main class="arena-stage">
        <div class="board-wrap">
          <button class="banish-out opp" data-banish="1" title="Khu vực Loại bỏ (Đối thủ)">
            ${icons.banish}
            <span>BANISH</span>
            <b>${cpu.banish.length}</b>
          </button>

          <div class="duel-board" aria-label="Bàn đấu chuẩn Master Rule">
            ${auxZone('main-deck', 1, oppDeckCount)}
            ${cpuOrder.map(i => stzSlot(cpu.stz[i], 1, i)).join('')}
            ${auxZone('extra-deck', 1, oppExtraCount)}

            ${auxZone('grave', 1, cpu.grave.length, cpu.grave.at(-1))}
            ${cpuOrder.map(i => mmzSlot(cpu.field[i], 1, i)).join('')}
            ${auxZone('field-spell', 1, 0, cpu.fieldSpell)}

            <div class="emz-spacer side-l"><span>OPP</span></div>
            <div class="emz-spacer"></div>
            <div class="zone emz" aria-label="Extra Monster Zone 1"><span class="zone-corner tl"></span><span class="zone-corner tr"></span><span class="zone-corner bl"></span><span class="zone-corner br"></span><span class="zone-tag">EMZ 1</span></div>
            <div class="center-core">
              ${canDirectBanner
                ? `<button class="direct-pill" data-direct>${icons.sword}<span>ĐÁNH THẲNG<br>-${attackerAtk} LP</span></button>`
                : `<span class="core-turn ${s.active === 0 ? 'mine' : 'foe'}">LƯỢT ${s.turn}</span><b>${s.active === 0 ? 'BẠN' : esc(oppLabel)}</b>${transport?.mode !== MATCH_MODES.BOT && pvpTurnTimer ? `<em class="pvp-timer-pill ${(pvpTurnTimer.remainingSec ?? 99) <= 10 ? 'low' : ''}" data-pvp-timer>⏱ ${Math.max(0, pvpTurnTimer.remainingSec ?? 0)}s</em>` : ''}`}
            </div>
            <div class="zone emz" aria-label="Extra Monster Zone 2"><span class="zone-corner tl"></span><span class="zone-corner tr"></span><span class="zone-corner bl"></span><span class="zone-corner br"></span><span class="zone-tag">EMZ 2</span></div>
            <div class="emz-spacer"></div>
            <div class="emz-spacer side-r"><span>YOU</span></div>

            ${auxZone('field-spell', 0, 0, me.fieldSpell)}
            ${playerOrder.map(i => mmzSlot(me.field[i], 0, i)).join('')}
            ${auxZone('grave', 0, me.grave.length, me.grave.at(-1))}

            ${auxZone('extra-deck', 0, meExtraCount)}
            ${playerOrder.map(i => stzSlot(me.stz[i], 0, i)).join('')}
            ${auxZone('main-deck', 0, meDeckCount)}
          </div>

          <button class="banish-out self" data-banish="0" title="Khu vực Loại bỏ (Bạn)">
            ${icons.banish}
            <span>BANISH</span>
            <b>${me.banish.length}</b>
          </button>
        </div>

        ${phaseStripHTML()}
      </main>

      ${detail()}

      <div class="duel-bottom">
        <div class="hud-banner player ${fx?.lpDelta?.[0] < 0 ? 'fx-shake' : ''}">
          <div class="banner-avatar">${avatarHero}</div>
          <div class="banner-info">
            <div class="banner-name">
              <small>${esc(meLabel)}</small>
              <strong>${esc(meName)}</strong>
            </div>
            <div class="banner-lp">
              <span>LP:</span>
              <b>${me.lp.toLocaleString()}</b>
            </div>
            <div class="lp-track"><i style="width:${Math.min(100, me.lp / 80)}%"></i></div>
          </div>
        </div>

        <div class="hand-dock">
          <div class="hand ${isDiscard ? 'discarding' : ''}">
            ${me.hand.map(u => handCardHTML(u, isDiscard)).join('')}
          </div>
        </div>

        <div class="corner-controls">
          <div class="orb-wrap">
            ${s.active === 0 && s.phase === 'main1' && s.turn > 1 && s.winner === null ? `<button class="sub-phase-btn" data-phase="end">HẾT LƯỢT</button>` : ''}
            ${s.active === 0 && s.phase === 'battle' && s.winner === null ? `<button class="sub-phase-btn" data-phase="main2">MAIN 2</button>` : ''}
            <button class="phase-orb ${orb.cls}" ${orb.action ? `data-phase="${orb.action}"` : ''} ${orb.disabled ? 'disabled' : ''}>
              <span>${orb.label}</span>
            </button>
          </div>
        </div>
      </div>

      ${sharedOverlays()}
    </div>
  `;
}

function renderWCS() {
  const s = game, me = s.players[0], cpu = s.players[1];
  const meDeckCount = me.deckCount ?? me.deck?.length ?? 0;
  const meExtraCount = me.extraCount ?? me.extra?.length ?? 0;
  const oppDeckCount = cpu.deckCount ?? cpu.deck?.length ?? 0;
  const oppExtraCount = cpu.extraCount ?? cpu.extra?.length ?? 0;
  const oppLabel = cpu.meta?.label || 'CPU';
  const oppName = cpu.meta?.name || 'Shadow Duelist';
  const oppSideTag = cpu.meta?.sideTag || 'RED SIDE · CPU';
  const oppDeckName = cpu.meta?.deckName || 'Classic Starter';
  const meName = me.meta?.name || 'Bạn';
  const meSideTag = me.meta?.sideTag || 'BLUE SIDE';
  const isDiscard = s.active === 0 && s.phase === 'end' && me.hand.length > 6;
  const orb = orbControl();
  const canDirectBanner = s.active === 0 && s.phase === 'battle' && selection?.kind === 'field' && selection.p === 0 && !cpu.field.some(Boolean) && me.field[selection.index]?.position === 'attack' && !me.field[selection.index]?.attacked;
  const attackerAtk = canDirectBanner ? cards[me.field[selection.index].id].atk : 0;
  const saved = deckChoice === 'saved' ? getSavedDeckInfo() : null;
  const playerDeckName = me.meta?.deckName || (saved?.valid ? saved.name : 'Classic Starter');
  const rows = [0, 1, 2, 3, 4];

  app.innerHTML = `
    <div class="wcs-screen">
      <header class="wcs-header">
        <div class="wcs-header-tools">${hudIconCluster()}</div>
        <div class="wcs-ribbon">
          <div class="wcs-ribbon-side">
            <small>MASTER RULE 2020</small>
            <b>WCS ARENA</b>
          </div>
          <div class="wcs-ribbon-logo">
            <span>YU-GI-OH!</span>
            <small>DUEL ARENA</small>
          </div>
          <div class="wcs-ribbon-side right">
            <small>${s.winner !== null ? 'FINISHED' : 'IN PROGRESS'}</small>
            <b>LƯỢT ${s.turn} · ${s.active === 0 ? 'BẠN' : esc(oppLabel)}</b>
          </div>
        </div>
        <div class="wcs-opp-hand" aria-label="Bài đối thủ (${cpu.handCount ?? cpu.hand.length})">
          <small>TAY ${esc(oppLabel)}</small>
          <div class="wcs-opp-backs">${cpu.hand.map(() => cardBack()).join('')}</div>
          <b>${cpu.handCount ?? cpu.hand.length}</b>
        </div>
      </header>

      ${notice ? `<div class="duel-toast" role="status">${esc(notice)}</div>` : ''}

      <main class="wcs-stage">
        <aside class="wcs-wing blue">
          <div class="wcs-scoreboard ${fx?.lpDelta?.[0] < 0 ? 'fx-shake' : ''}">
            <div class="wcs-score-top">
              <span class="wcs-phase-pill ${s.active === 0 ? 'on' : ''}">${s.active === 0 ? phaseLabels[s.phase] : 'Đang chờ'}</span>
              <strong class="wcs-lp">${me.lp.toLocaleString()}</strong>
            </div>
            <div class="wcs-cam-row">
              <div class="wcs-avatar">${avatarHero}</div>
              <div class="wcs-player-meta">
                <small>${esc(meSideTag)}</small>
                <b>${esc(meName)}</b>
                <span>Mộ ${me.grave.length} · Deck ${meDeckCount}</span>
              </div>
              <div class="wcs-match-box">${matchScore.player}</div>
            </div>
          </div>
          <div class="wcs-deck-banner">
            <b>${esc(playerDeckName)}</b>
            <small>Deck Type</small>
          </div>
          <div class="wcs-feature-box">
            ${wcsFeatureCard(0)}
          </div>
        </aside>

        <section class="wcs-table-wrap" aria-label="Bàn đấu WCS Blue vs Red">
          <button class="wcs-banish left" data-banish="0" title="Banish (Bạn)">
            ${icons.banish}
            <span>BANISH</span>
            <b>${me.banish.length}</b>
          </button>

          <div class="wcs-mat">
            ${auxZone('extra-deck', 0, meExtraCount)}
            ${auxZone('field-spell', 0, 0, me.fieldSpell)}
            <div class="wcs-center-brand"><small>WCS</small><b>DUEL</b></div>
            ${auxZone('grave', 1, cpu.grave.length, cpu.grave.at(-1))}
            ${auxZone('main-deck', 1, oppDeckCount)}

            ${rows.map(r => {
              const oppIdx = 4 - r;
              let centerCell = `<div class="wcs-lane-gap"></div>`;
              if (r === 1) {
                centerCell = `<div class="zone emz wcs-emz" aria-label="Extra Monster Zone 1"><span class="zone-corner tl"></span><span class="zone-corner tr"></span><span class="zone-corner bl"></span><span class="zone-corner br"></span><span class="zone-tag">EMZ 1</span></div>`;
              } else if (r === 2) {
                centerCell = `
                  <div class="wcs-vs-core">
                    <span>VS</span>
                    ${transport?.mode !== MATCH_MODES.BOT && pvpTurnTimer ? `<em class="pvp-timer-pill ${(pvpTurnTimer.remainingSec ?? 99) <= 10 ? 'low' : ''}" data-pvp-timer>⏱ ${Math.max(0, pvpTurnTimer.remainingSec ?? 0)}s</em>` : ''}
                    ${canDirectBanner ? `<button class="direct-pill" data-direct>${icons.sword}<span>-${attackerAtk}</span></button>` : ''}
                  </div>
                `;
              } else if (r === 3) {
                centerCell = `<div class="zone emz wcs-emz" aria-label="Extra Monster Zone 2"><span class="zone-corner tl"></span><span class="zone-corner tr"></span><span class="zone-corner bl"></span><span class="zone-corner br"></span><span class="zone-tag">EMZ 2</span></div>`;
              }
              return `
                ${stzSlot(me.stz[r], 0, r)}
                ${mmzSlot(me.field[r], 0, r)}
                ${centerCell}
                ${mmzSlot(cpu.field[oppIdx], 1, oppIdx)}
                ${stzSlot(cpu.stz[oppIdx], 1, oppIdx)}
              `;
            }).join('')}

            ${auxZone('main-deck', 0, meDeckCount)}
            ${auxZone('grave', 0, me.grave.length, me.grave.at(-1))}
            <div class="wcs-center-brand"><small>MASTER</small><b>RULE</b></div>
            ${auxZone('field-spell', 1, 0, cpu.fieldSpell)}
            ${auxZone('extra-deck', 1, oppExtraCount)}
          </div>

          <button class="wcs-banish right" data-banish="1" title="Banish (Đối thủ)">
            ${icons.banish}
            <span>BANISH</span>
            <b>${cpu.banish.length}</b>
          </button>
        </section>

        <aside class="wcs-wing red">
          <div class="wcs-scoreboard ${fx?.lpDelta?.[1] < 0 ? 'fx-shake' : ''}">
            <div class="wcs-score-top">
              <span class="wcs-phase-pill ${s.active === 1 ? 'on' : ''}">${s.active === 1 ? phaseLabels[s.phase] : 'Đang chờ'}</span>
              <strong class="wcs-lp">${cpu.lp.toLocaleString()}</strong>
            </div>
            <div class="wcs-cam-row">
              <div class="wcs-avatar">${avatarRival}</div>
              <div class="wcs-player-meta">
                <small>${esc(oppSideTag)}</small>
                <b>${esc(oppName)}</b>
                <span>Mộ ${cpu.grave.length} · Deck ${oppDeckCount}</span>
              </div>
              <div class="wcs-match-box">${matchScore.cpu}</div>
            </div>
          </div>
          <div class="wcs-deck-banner">
            <b>${esc(oppDeckName)}</b>
            <small>Deck Type</small>
          </div>
          <div class="wcs-feature-box">
            ${wcsFeatureCard(1)}
          </div>
        </aside>
      </main>

      <div class="wcs-mobile-inspector">${detail()}</div>

      <footer class="wcs-bottom">
        <div class="wcs-bottom-left">${phaseStripHTML()}</div>
        <div class="hand-dock">
          <div class="hand ${isDiscard ? 'discarding' : ''}">
            ${me.hand.map(u => handCardHTML(u, isDiscard)).join('')}
          </div>
        </div>
        <div class="corner-controls">
          <div class="orb-wrap">
            ${s.active === 0 && s.phase === 'main1' && s.turn > 1 && s.winner === null ? `<button class="sub-phase-btn" data-phase="end">HẾT LƯỢT</button>` : ''}
            ${s.active === 0 && s.phase === 'battle' && s.winner === null ? `<button class="sub-phase-btn" data-phase="main2">MAIN 2</button>` : ''}
            <button class="phase-orb ${orb.cls}" ${orb.action ? `data-phase="${orb.action}"` : ''} ${orb.disabled ? 'disabled' : ''}>
              <span>${orb.label}</span>
            </button>
          </div>
        </div>
      </footer>

      ${sharedOverlays()}
    </div>
  `;
}

function render() {
  if (screen !== 'duel') return;
  if (game.winner !== null && !scoredCurrentGame) {
    if (game.winner === 0) matchScore.player++;
    else if (game.winner === 1) matchScore.cpu++;
    scoredCurrentGame = true;
  }

  if (viewMode === 'wcs') renderWCS();
  else renderH5();

  bindDuelEvents();
  if (fx?.attacker && fx?.target) {
    requestAnimationFrame(runAttackFlight);
  }
  if (fx?.spellCast) {
    requestAnimationFrame(runSpellCastFX);
  }
}

function bindDuelEvents() {
  const s = game, me = s.players[0];
  bindCommon();

  app.querySelector('[data-toggle-view]')?.addEventListener('click', () => {
    setViewMode(viewMode === 'h5' ? 'wcs' : 'h5');
    render();
  });

  app.querySelectorAll('[data-log-toggle]').forEach(el => {
    el.onclick = () => { logOpen = !logOpen; render(); };
  });

  app.querySelector('[data-surrender]')?.addEventListener('click', () => {
    dialog(`
      <span class="eyebrow">XÁC NHẬN</span>
      <h2>Đầu hàng ván đấu?</h2>
      <p style="color:#b7cde6;margin-bottom:18px;">Theo luật thi đấu, bạn có quyền tuyên bố đầu hàng ở bất kỳ thời điểm nào.</p>
      <div class="result-actions">
        <button class="btn-attack" id="confirm-surrender">XÁC NHẬN ĐẦU HÀNG</button>
        <button class="btn-cyber" id="cancel-surrender">TIẾP TỤC ĐẤU</button>
      </div>
    `);
    document.querySelector('#confirm-surrender').onclick = () => {
      document.querySelector('.modal')?.remove();
      execute({ type: 'surrender' });
    };
    document.querySelector('#cancel-surrender').onclick = () => {
      document.querySelector('.modal')?.remove();
    };
  });

  app.querySelectorAll('[data-close-info]').forEach(el => {
    el.addEventListener('click', () => {
      selection = null;
      tributes = [];
      render();
    });
  });

  app.querySelector('[data-rematch]')?.addEventListener('click', launchSelectedMatch);
  app.querySelector('[data-pvp-return]')?.addEventListener('click', () => {
    home();
    openPvpFlow();
  });

  app.querySelectorAll('[data-hand]').forEach(b => {
    b.onclick = () => {
      const uid = Number(b.dataset.hand);
      if (s.phase === 'end' && s.active === 0) {
        execute({ type: 'discard', uid });
        return;
      }
      if (selection?.kind === 'hand' && selection.uid === uid) {
        selection = null;
        tributes = [];
      } else {
        selection = { kind: 'hand', uid };
        tributes = [];
        notice = '';
      }
      render();
    };
  });

  app.querySelectorAll('[data-zone]').forEach(b => {
    b.onclick = () => {
      const [p, i] = b.dataset.zone.split(',').map(Number);
      if (s.phase === 'battle' && s.active === 0 && selection?.kind === 'field' && selection.p === 0 && p === 1 && s.players[1].field[i]) {
        execute({ type: 'attack', from: selection.index, to: i });
        return;
      }
      if (p === 0 && s.players[0].field[i] && canSummonSelected()) {
        const handCard = s.players[0].hand.find(x => x.uid === selection.uid);
        const cost = cards[handCard.id].level >= 7 ? 2 : 1;
        if (tributes.includes(i)) {
          tributes = tributes.filter(j => j !== i);
        } else if (tributes.length >= cost) {
          tributes = [...tributes.slice(1), i];
        } else {
          tributes = [...tributes, i];
        }
        render();
        return;
      }
      if (!s.players[p].field[i]) {
        if (selection) { selection = null; tributes = []; render(); }
        return;
      }
      selection = { kind: 'field', p, index: i };
      tributes = [];
      render();
    };
  });

  app.querySelectorAll('[data-stz]').forEach(b => {
    b.onclick = () => {
      const [p, i] = b.dataset.stz.split(',').map(Number);
      if (!s.players[p].stz[i]) {
        if (selection) { selection = null; tributes = []; render(); }
        return;
      }
      selection = { kind: 'stz', p, index: i };
      tributes = [];
      render();
    };
  });

  app.querySelectorAll('[data-phase]').forEach(b => {
    b.onclick = () => execute({ type: 'phase', phase: b.dataset.phase });
  });
  app.querySelectorAll('[data-summon]').forEach(el => el.addEventListener('click', () => execute({ type: 'summon', uid: selection.uid, tributes })));
  app.querySelectorAll('[data-set]').forEach(el => el.addEventListener('click', () => execute({ type: 'summon', uid: selection.uid, tributes, set: true })));
  app.querySelectorAll('[data-spell]').forEach(el => el.addEventListener('click', () => execute({ type: 'spell', uid: selection.uid })));
  app.querySelectorAll('[data-set-spell]').forEach(el => el.addEventListener('click', () => execute({ type: 'set_spell', uid: selection.uid })));
  app.querySelectorAll('[data-spell-stz]').forEach(el => el.addEventListener('click', e => execute({ type: 'spell', stzSlot: Number(e.currentTarget.dataset.spellStz) })));
  app.querySelectorAll('[data-position]').forEach(el => el.addEventListener('click', () => execute({ type: 'position', slot: selection.index })));
  app.querySelectorAll('[data-direct]').forEach(el => el.addEventListener('click', () => execute({ type: 'attack', from: selection.index, to: null })));

  app.querySelectorAll('[data-grave]').forEach(b => {
    b.onclick = () => {
      const idx = Number(b.dataset.grave);
      const list = s.players[idx].grave;
      dialog(`
        <span class="eyebrow">${idx === 0 ? 'BẠN' : 'ĐỐI THỦ'}</span>
        <h2>Nghĩa địa / Mộ (${list.length})</h2>
        <div class="grave-grid">
          ${list.slice().reverse().map(u => `<div class="grave-item">${cardImage(u.id)}<small>${esc(cards[u.id].name)}</small></div>`).join('') || '<p class="grave-empty">Mộ bài trống.</p>'}
        </div>
      `);
    };
  });

  app.querySelectorAll('[data-banish]').forEach(b => {
    b.onclick = () => {
      const idx = Number(b.dataset.banish);
      const list = s.players[idx].banish;
      dialog(`
        <span class="eyebrow">${idx === 0 ? 'BẠN' : 'ĐỐI THỦ'}</span>
        <h2>Khu vực Loại bỏ (${list.length})</h2>
        <div class="grave-grid">
          ${list.map(u => `<div class="grave-item">${cardImage(u.id)}<small>${esc(cards[u.id]?.name || u.id)}</small></div>`).join('') || '<p class="grave-empty">Chưa có lá bài bị loại bỏ.</p>'}
        </div>
      `);
    };
  });

  app.querySelector('[data-extra]')?.addEventListener('click', () => {
    const list = me.extra;
    dialog(`
      <span class="eyebrow">BẠN</span>
      <h2>Extra Deck (${list.length})</h2>
      <div class="grave-grid">
        ${list.map(u => `<div class="grave-item">${cardImage(u.id)}<small>${esc(cards[u.id]?.name || u.id)}</small></div>`).join('') || '<p class="grave-empty">Extra Deck trống.</p>'}
      </div>
    `);
  });
}

function execute(action) {
  if (!transport) return;
  transport.dispatch(action);
}

window.addEventListener('yugioh-deck-updated', () => {
  if (screen === 'home') home();
});
window.addEventListener('yugioh-cloud-config-updated', async () => {
  await subscribeAuthChanges(() => refreshAuthState());
  await refreshAuthState();
});

async function attemptPvpReconnect() {
  let savedPvp = null;
  try { savedPvp = JSON.parse(sessionStorage.getItem(PVP_SESSION_KEY)); } catch {}
  if (!savedPvp?.roomId) return false;
  await loadRuntimeDefaults();
  const cfg = getCloudConfig();
  const token = authSession?.access_token || '';
  if (!token) return false;
  try {
    const adapter = cfg.pvpServerUrl
      ? new OnlineSocketAdapter({
          serverUrl: cfg.pvpServerUrl,
          token,
          profile: authProfile || { username: 'Duelist', elo: 1000 },
          deck: getActiveDeckForPvp(),
          mode: savedPvp.mode || MATCH_MODES.PRIVATE
        })
      : new SupabasePvpAdapter({
          apiUrl: '/api/pvp',
          token,
          profile: authProfile || { username: 'Duelist', elo: 1000 },
          deck: getActiveDeckForPvp(),
          mode: savedPvp.mode || MATCH_MODES.PRIVATE
        });
    await adapter.connect();
    const res = await adapter.reconnectRoom(savedPvp.roomId);
    if (res?.state) {
      startOnlineMatch({ adapter, state: res.state, roomId: res.roomId, mode: savedPvp.mode || MATCH_MODES.PRIVATE });
      notice = `Đã kết nối lại phòng đấu ${res.roomId}.`;
      render();
      return true;
    }
    adapter.destroy();
  } catch {
    sessionStorage.removeItem(PVP_SESSION_KEY);
  }
  return false;
}

app.innerHTML = `<div class="loading"><div class="magic-ring"></div><span>✦</span><h1>DUEL ARENA</h1></div>`;
try {
  const [catRes, preRes, manRes] = await Promise.all([
    fetch('/catalog-data.json'),
    fetch('/preset-decks.json').catch(() => null),
    fetch('/cards-manifest.json').catch(() => null),
    loadRuntimeDefaults()
  ]);
  if (!catRes.ok) throw Error('Không tải được dữ liệu bài.');
  const data = await catRes.json();
  cards = Object.fromEntries(data.map(c => [c.id, c]));
  if (preRes?.ok) presets = await preRes.json();
  if (manRes?.ok) localArtIds = new Set(await manRes.json());
  await refreshAuthState();
  await subscribeAuthChanges(() => refreshAuthState());
  const reconnected = await attemptPvpReconnect();
  if (!reconnected) home();
} catch (e) {
  app.innerHTML = `<div class="loading"><h1>Lỗi tải dữ liệu</h1><p>${esc(e.message)}</p><button class="btn-battle" onclick="location.reload()">Thử lại</button></div>`;
}
