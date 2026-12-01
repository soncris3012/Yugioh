import { createDuel, act, cpuStep, STARTER, SPELLS, validateDeck } from './duel-core.js';
import { openDeckEditor } from './deck.js';
import { openCatalog } from './catalog.js';

const app = document.querySelector('#app');
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

let cards = {};
let game = null;
let selection = null;
let tributes = [];
let timer = null;
let notice = '';
let screen = 'home';
let logOpen = false;
let deckChoice = 'starter';

const art = id => `/cards/${id}.jpg`;
const cardImage = (id, cls = '') => `<img class="${cls}" src="${art(id)}" alt="${esc(cards[id]?.name)}" draggable="false">`;
const cardBack = (cls = '') => `<img class="card-back ${cls}" src="/card-back.svg" alt="Mặt sau lá bài" draggable="false">`;
const phaseNames = { main1: 'MAIN 1', battle: 'BATTLE', main2: 'MAIN 2', end: 'END' };
const spellShort = {
  84257639: 'Hồi 1000 LP cho bản thân.',
  19523799: 'Gây 800 sát thương LP cho đối thủ.',
  66788016: 'Phá hủy quái thú ngửa có ATK thấp nhất của đối thủ.',
  53129443: 'Phá hủy toàn bộ quái thú trên sân.'
};

const icons = {
  home: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 10.5L12 3l9 7.5"/><path d="M5 9.5V20h5v-5h4v5h5V9.5"/></svg>`,
  reset: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/></svg>`,
  deck: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="4" y="5" width="11" height="15" rx="1.5"/><path d="M9 3h10a1 1 0 0 1 1 1v14"/></svg>`,
  catalog: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 5h6a3 3 0 0 1 3 3v12a2 2 0 0 0-2-2H4z"/><path d="M20 5h-6a3 3 0 0 0-3 3v12a2 2 0 0 1 2-2h7z"/></svg>`,
  log: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01"/></svg>`,
  help: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"/><path d="M9.5 9a2.5 2.5 0 1 1 3.5 2.3c-.9.4-1 .9-1 1.7"/><circle cx="12" cy="17" r=".6" fill="currentColor"/></svg>`,
  grave: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M7 20v-9a5 5 0 0 1 10 0v9"/><path d="M4 20h16"/><path d="M12 8v5M9.5 10.5h5"/></svg>`,
  sword: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14.5 4.5L19.5 4.5 19.5 9.5 9 20 4 15z"/><path d="M6.5 17.5L3 21"/><path d="M11 9l4 4"/></svg>`
};

const avatarHero = `
<svg viewBox="0 0 80 80" class="duelist-svg" aria-hidden="true">
  <defs>
    <linearGradient id="hbg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#0f3e78"/><stop offset="1" stop-color="#061834"/></linearGradient>
    <linearGradient id="hgold" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#ffe494"/><stop offset="1" stop-color="#c48a28"/></linearGradient>
  </defs>
  <rect width="80" height="80" fill="url(#hbg)"/>
  <circle cx="40" cy="38" r="30" fill="#1d65ba" opacity=".28"/>
  <path d="M16 80c3-18 14-24 24-24s21 6 24 24z" fill="#10294d" stroke="#5cb8ff" stroke-width="1.5"/>
  <path d="M31 58l9 14 9-14" fill="none" stroke="url(#hgold)" stroke-width="2.5"/>
  <polygon points="40,61 36,68 44,68" fill="url(#hgold)"/>
  <path d="M24 38c0 12 7 19 16 19s16-7 16-19c0-10-7-17-16-17s-16 7-16 17z" fill="#f3d2b6"/>
  <path d="M18 39l-5-14 11 4 4-15 11 10 8-12 5 14 12-5-5 16c-4-9-11-14-19-14s-16 5-22 16z" fill="#161b2d"/>
  <path d="M24 26l5 6 4-8 6 7 7-8 4 8 6-6" fill="none" stroke="#ffd86b" stroke-width="2.4" stroke-linejoin="round"/>
  <path d="M30 37h6M44 37h6" stroke="#182235" stroke-width="2.2" stroke-linecap="round"/>
  <circle cx="33" cy="39" r="1.6" fill="#2c7be5"/>
  <circle cx="47" cy="39" r="1.6" fill="#2c7be5"/>
</svg>`;

const avatarRival = `
<svg viewBox="0 0 80 80" class="duelist-svg" aria-hidden="true">
  <defs>
    <linearGradient id="rbg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#691222"/><stop offset="1" stop-color="#1e070e"/></linearGradient>
  </defs>
  <rect width="80" height="80" fill="url(#rbg)"/>
  <circle cx="40" cy="38" r="30" fill="#d9384a" opacity=".22"/>
  <path d="M14 80c4-19 15-24 26-24s22 5 26 24z" fill="#1a1f30" stroke="#ff6b7a" stroke-width="1.5"/>
  <path d="M28 56l12 18 12-18" fill="#591220" stroke="#e4b363" stroke-width="1.6"/>
  <path d="M25 38c0 12 7 19 15 19s15-7 15-19c0-10-6-16-15-16s-15 6-15 16z" fill="#eed0ba"/>
  <path d="M20 42c-2-15 6-27 20-27 15 0 23 11 20 27-3-8-9-13-16-14l-5 7-4-7c-7 1-12 6-15 14z" fill="#4f3528"/>
  <path d="M29 36l8 2M51 36l-8 2" stroke="#1e1518" stroke-width="2.2" stroke-linecap="round"/>
  <circle cx="33" cy="39" r="1.6" fill="#0d8299"/>
  <circle cx="47" cy="39" r="1.6" fill="#0d8299"/>
</svg>`;

function getSavedDeckInfo() {
  try {
    const saved = JSON.parse(localStorage.getItem('yugioh-deck-v1'));
    if (!saved?.main) return null;
    const errors = validateDeck(saved.main, cards);
    return { name: saved.name || 'Bộ bài đã lưu', main: saved.main, valid: errors.length === 0, error: errors[0] || '' };
  } catch {
    return null;
  }
}

function home() {
  screen = 'home';
  clearTimeout(timer);
  const saved = getSavedDeckInfo();
  if (deckChoice === 'saved' && (!saved || !saved.valid)) deckChoice = 'starter';

  app.innerHTML = `
    <div class="cosmic-bg">
      <div class="stars"></div>
      <div class="magic-ring"></div>
      <header class="home-top">
        <a class="brand" href="#" data-home>
          <span class="brand-gem">✦</span>
          <div>
            <b>DUEL ARENA</b>
            <small>YU-GI-OH! CLASSIC</small>
          </div>
        </a>
        <nav class="home-nav">
          <button class="nav-pill" data-deck>${icons.deck}<span>Deck Studio</span></button>
          <button class="nav-pill" data-catalog>${icons.catalog}<span>Kho bài</span></button>
          <button class="nav-pill icon-only" data-guide aria-label="Luật chơi">${icons.help}</button>
        </nav>
      </header>

      <main class="home-stage">
        <section class="home-panel">
          <div class="title-badge">DUEL MONSTERS · H5 ARENA</div>
          <h1 class="game-title">DUEL<span>ARENA</span></h1>

          <div class="deck-switch" role="group" aria-label="Chọn bộ bài">
            <button class="switch-chip ${deckChoice === 'starter' ? 'active' : ''}" data-pick-deck="starter">
              <b>Bộ bài khởi đầu</b>
              <small>40 lá · Blue-Eyes / Dark Magician</small>
            </button>
            <button class="switch-chip ${deckChoice === 'saved' ? 'active' : ''}" data-pick-deck="saved">
              <b>${saved ? esc(saved.name) : 'Deck cá nhân'}</b>
              <small>${saved ? (saved.valid ? `${saved.main.length} lá · Sẵn sàng` : `${saved.main.length} lá · Cần đủ 40–60`) : 'Chưa lưu · Mở Deck Studio'}</small>
            </button>
          </div>

          <div class="home-cta-group">
            <button class="btn-battle" data-start>
              ${icons.sword}
              <span>VÀO TRẬN ĐẤU</span>
            </button>
            <div class="home-sub-actions">
              <button class="btn-cyber" data-deck>${icons.deck}<span>DECK STUDIO</span></button>
              <button class="btn-cyber" data-catalog>${icons.catalog}<span>KHO BÀI (${Object.keys(cards).length})</span></button>
            </div>
          </div>

          <div class="arena-pills">
            <span>LP 8000</span>
            <span>5 Ô QUÁI THÚ</span>
            <span>VS CPU</span>
          </div>
          ${notice ? `<p class="home-notice">${esc(notice)}</p>` : ''}
        </section>

        <section class="home-showcase" aria-label="Lá bài tiêu biểu">
          <div class="summon-halo"></div>
          <button class="hero-card card-l" data-inspect="46986414">
            <span class="rarity-tag">UR</span>
            ${cardImage(46986414)}
          </button>
          <button class="hero-card card-c" data-inspect="89631139">
            <span class="rarity-tag">UR</span>
            ${cardImage(89631139)}
          </button>
          <button class="hero-card card-r" data-inspect="70781052">
            <span class="rarity-tag">SR</span>
            ${cardImage(70781052)}
          </button>
        </section>
      </main>
    </div>
  `;

  bindCommon();
  app.querySelectorAll('[data-pick-deck]').forEach(btn => {
    btn.onclick = () => {
      const mode = btn.dataset.pickDeck;
      if (mode === 'saved') {
        const info = getSavedDeckInfo();
        if (!info) { openDeckEditor(); return; }
        if (!info.valid) { notice = info.error; openDeckEditor(); return; }
      }
      deckChoice = mode;
      notice = '';
      home();
    };
  });

  app.querySelector('[data-start]').onclick = () => {
    if (deckChoice === 'saved') {
      const info = getSavedDeckInfo();
      if (!info || !info.valid) {
        notice = info?.error || 'Bạn chưa lưu bộ bài hợp lệ.';
        home();
        return;
      }
      start(info.main);
    } else {
      start(STARTER);
    }
  };

  app.querySelectorAll('[data-inspect]').forEach(b => {
    b.onclick = () => inspect(Number(b.dataset.inspect));
  });
}

function start(deck = STARTER) {
  clearTimeout(timer);
  game = createDuel(cards, [deck, STARTER]);
  selection = null;
  tributes = [];
  logOpen = false;
  notice = '';
  screen = 'duel';
  render();
}

function bindCommon() {
  app.querySelectorAll('[data-home]').forEach(el => el.onclick = e => { e.preventDefault(); notice = ''; home(); });
  app.querySelectorAll('[data-catalog]').forEach(el => el.onclick = openCatalog);
  app.querySelectorAll('[data-deck]').forEach(el => el.onclick = openDeckEditor);
  app.querySelectorAll('[data-guide]').forEach(el => el.onclick = guide);
  app.querySelectorAll('[data-new]').forEach(el => el.onclick = () => start(deckChoice === 'saved' ? (getSavedDeckInfo()?.main || STARTER) : STARTER));
}

function guide() {
  dialog(`
    <span class="eyebrow">LUẬT ĐẤU CƠ BẢN</span>
    <h2>Tóm tắt nhanh</h2>
    <ul class="rules-list">
      <li><b>Triệu hồi thường:</b> 1 lần mỗi lượt ở Main Phase. Cấp 1–4 trực tiếp, cấp 5–6 hiến tế 1 quái, cấp 7+ hiến tế 2 quái.</li>
      <li><b>Tư thế:</b> Tấn công đứng dọc (so ATK); phòng thủ nằm ngang hoặc đặt úp (so DEF). Đánh thắng DEF không mất LP.</li>
      <li><b>Lượt đầu:</b> Người đi trước không rút thêm bài và không vào Battle Phase ở lượt 1.</li>
      <li><b>Cuối lượt:</b> Tối đa 6 lá trên tay; thừa phải bỏ xuống mộ.</li>
    </ul>
  `);
}

function dialog(html) {
  const d = document.createElement('div');
  d.className = 'modal';
  d.innerHTML = `<section class="modal-body"><button class="close" aria-label="Đóng">×</button>${html}</section>`;
  document.body.append(d);
  d.querySelector('.close').onclick = () => d.remove();
  d.onclick = e => { if (e.target === d) d.remove(); };
}

function inspect(id) {
  const c = cards[id];
  if (!c) return;
  dialog(`
    <div class="inspect">
      ${cardImage(id)}
      <div>
        <small>#${id} · ${esc(c.type)}${c.level ? ` · ★ ${c.level}` : ''}</small>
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
  return c?.type === 'Normal Monster' && !game.players[0].normalUsed && c.level >= 5;
}

function zone(u, p, i) {
  const s = game;
  const hidden = u?.position === 'set';
  const selected = selection?.kind === 'field' && selection.p === p && selection.index === i;
  const isTribute = tributes.includes(i) && p === 0;
  const isTargetable = s.active === 0 && s.phase === 'battle' && selection?.kind === 'field' && selection.p === 0 && p === 1 && u;
  const isReadyAttacker = s.active === 0 && s.phase === 'battle' && p === 0 && u && u.position === 'attack' && !u.attacked;
  const c = u ? cards[u.id] : null;
  const highLevel = u && !hidden && c?.level >= 7;

  let inner = `<span class="zone-corner tl"></span><span class="zone-corner tr"></span><span class="zone-corner bl"></span><span class="zone-corner br"></span>`;
  if (u) {
    const posCls = u.position === 'defense' ? 'defense' : '';
    inner += `
      <div class="zone-card ${highLevel ? 'aura-high' : ''}">
        ${hidden ? cardBack('defense-back') : cardImage(u.id, posCls)}
      </div>
      ${hidden
        ? `<span class="zone-badge set">ÚP</span>`
        : `<div class="zone-plate ${u.position}">
            <span class="stars">★${c.level}</span>
            <span class="vals"><b class="atk">${c.atk}</b><em>/</em><b class="def">${c.def}</b></span>
          </div>`
      }
      ${u.attacked ? '<span class="spent-tag">ĐÃ ĐÁNH</span>' : ''}
      ${isTribute ? '<span class="tribute-tag">HIẾN TẾ</span>' : ''}
    `;
  } else {
    inner += `<span class="zone-id">0${i + 1}</span>`;
  }

  const cls = [
    'zone',
    u ? 'filled' : 'empty',
    selected ? 'selected' : '',
    isTribute ? 'tribute' : '',
    isTargetable ? 'targetable' : '',
    isReadyAttacker ? 'ready-atk' : ''
  ].filter(Boolean).join(' ');

  return `<button class="${cls}" data-zone="${p},${i}" aria-label="${hidden ? 'Quái thú úp' : u ? esc(c.name) : `Ô ${i + 1}`}">${inner}</button>`;
}

function handCardHTML(u, isDiscard) {
  const c = cards[u.id];
  const isSpell = c.type !== 'Normal Monster';
  const isSelected = selection?.kind === 'hand' && selection.uid === u.uid;
  const canPlay = game.active === 0 && ['main1', 'main2'].includes(game.phase) && (isSpell || !game.players[0].normalUsed);
  const rarity = isSpell ? 'SPELL' : c.level >= 7 ? 'UR' : c.level >= 5 ? 'SR' : 'R';

  return `
    <button data-hand="${u.uid}" class="hand-card ${isSpell ? 'is-spell' : 'is-monster'} ${isSelected ? 'selected' : ''} ${canPlay ? 'playable' : ''} ${isDiscard ? 'discard-pick' : ''}" aria-label="${esc(c.name)}">
      <span class="hc-badge ${rarity.toLowerCase()}">${isSpell ? 'PHÉP' : `★${c.level}`}</span>
      ${cardImage(u.id)}
      <div class="hc-foot">
        ${isSpell ? `<b>PHÉP</b>` : `<b>${c.atk}</b><span>/${c.def}</span>`}
      </div>
      ${isDiscard ? '<span class="discard-tag">BỎ</span>' : ''}
    </button>
  `;
}

function detail() {
  if (!selection) return '';
  const u = selection.kind === 'hand'
    ? game.players[0].hand.find(x => x.uid === selection.uid)
    : game.players[selection.p].field[selection.index];
  if (!u) return '';

  const isEnemySet = selection.kind === 'field' && selection.p === 1 && u.position === 'set';
  if (isEnemySet) {
    return `
      <aside class="card-inspector">
        <button class="inspector-close" data-close-info aria-label="Đóng">×</button>
        <div class="inspector-art">${cardBack()}</div>
        <div class="inspector-meta">
          <small class="card-type">QUÁI THÚ ÚP · ĐỐI THỦ</small>
          <h2>Lá bài đang úp</h2>
          <p class="effect-text">Đang ở tư thế phòng thủ úp.</p>
        </div>
      </aside>
    `;
  }

  const c = cards[u.id];
  const main = ['main1', 'main2'].includes(game.phase);
  const myTurn = game.active === 0;
  const isSpell = c.type !== 'Normal Monster';
  const isMySet = selection.kind === 'field' && selection.p === 0 && u.position === 'set';

  let actions = '';
  if (selection.kind === 'hand' && myTurn && main) {
    if (!isSpell) {
      const cost = c.level >= 7 ? 2 : c.level >= 5 ? 1 : 0;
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
      actions = `<button class="btn-activate" data-spell>KÍCH HOẠT PHÉP</button>`;
    }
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

  return `
    <aside class="card-inspector">
      <button class="inspector-close" data-close-info aria-label="Đóng">×</button>
      <div class="inspector-art">${cardImage(u.id)}</div>
      <div class="inspector-meta">
        <small class="card-type">${isMySet ? 'ĐANG ÚP · ' : ''}${isSpell ? 'PHÉP THUẬT' : `QUÁI THÚ · ★${c.level}`}</small>
        <h2>${esc(c.name)}</h2>
        ${c.atk != null ? `<div class="inspector-stats"><span class="atk">ATK <b>${c.atk}</b></span><span class="def">DEF <b>${c.def}</b></span></div>` : ''}
        <p class="effect-text">${esc(spellShort[c.id] || c.desc)}</p>
        ${actions ? `<div class="inspector-actions">${actions}</div>` : ''}
      </div>
    </aside>
  `;
}

function orbControl() {
  const s = game;
  const me = s.players[0];
  if (s.winner !== null) return { label: 'KẾT THÚC', action: null, disabled: true, cls: 'done' };
  if (s.active === 1) return { label: 'CPU', action: null, disabled: true, cls: 'cpu' };
  if (s.phase === 'end') return { label: `BỎ ${Math.max(0, me.hand.length - 6)}`, action: null, disabled: true, cls: 'warn' };
  if (s.phase === 'main1' && s.turn > 1) return { label: 'BATTLE', action: 'battle', disabled: false, cls: 'battle' };
  return { label: 'HẾT LƯỢT', action: 'end', disabled: false, cls: 'end' };
}

function render() {
  if (screen !== 'duel') return;
  const s = game, me = s.players[0], cpu = s.players[1];
  const isDiscard = s.active === 0 && s.phase === 'end' && me.hand.length > 6;
  const orb = orbControl();
  const canDirectBanner = s.active === 0 && s.phase === 'battle' && selection?.kind === 'field' && selection.p === 0 && !cpu.field.some(Boolean) && me.field[selection.index]?.position === 'attack' && !me.field[selection.index]?.attacked;
  const attackerAtk = canDirectBanner ? cards[me.field[selection.index].id].atk : 0;

  app.innerHTML = `
    <div class="duel-screen ${selection ? 'has-inspector' : ''}">
      <div class="stars"></div>

      <div class="duel-top">
        <div class="top-left-cluster">
          <div class="hud-icons">
            <button class="hud-icon" data-home title="Trang chủ" aria-label="Trang chủ">${icons.home}</button>
            <button class="hud-icon" data-new title="Trận mới" aria-label="Trận mới">${icons.reset}</button>
            <button class="hud-icon" data-deck title="Deck Studio" aria-label="Deck Studio">${icons.deck}</button>
            <button class="hud-icon" data-catalog title="Kho bài" aria-label="Kho bài">${icons.catalog}</button>
            <button class="hud-icon ${logOpen ? 'active' : ''}" data-log-toggle title="Nhật ký trận" aria-label="Nhật ký trận">${icons.log}</button>
            <button class="hud-icon" data-guide title="Luật cơ bản" aria-label="Luật cơ bản">${icons.help}</button>
          </div>
          <div class="cpu-piles">
            <div class="pile-mini deck" title="Bộ bài đối thủ">
              ${cardBack()}
              <b>${cpu.deck.length}</b>
            </div>
            <button class="pile-mini grave" data-grave="1" title="Mộ đối thủ">
              ${icons.grave}
              <b>${cpu.grave.length}</b>
            </button>
          </div>
        </div>

        <div class="opponent-hand" aria-label="Bài trên tay đối thủ">
          ${cpu.hand.map(() => cardBack()).join('')}
          <span class="opp-hand-count">${cpu.hand.length}</span>
        </div>

        <div class="hud-banner opponent">
          <div class="banner-info">
            <div class="banner-name">
              <small>CPU</small>
              <strong>Shadow Duelist</strong>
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
        <div class="duel-board">
          <div class="zone-row cpu-row">
            ${cpu.field.map((u, i) => zone(u, 1, i)).join('')}
            ${canDirectBanner ? `<button class="direct-overlay" data-direct>${icons.sword}<span>TẤN CÔNG TRỰC TIẾP · -${attackerAtk} LP</span></button>` : ''}
          </div>

          <div class="phase-bar">
            <span class="turn-chip ${s.active === 0 ? 'mine' : 'foe'}">LƯỢT ${s.turn} · ${s.active === 0 ? 'BẠN' : 'CPU'}</span>
            <div class="phase-pills">
              ${Object.entries(phaseNames).map(([key, label]) => {
                const disabled = s.active !== 0 || key === 'main1' || s.winner !== null || (key === 'battle' && (s.turn === 1 || s.phase !== 'main1')) || (key === 'main2' && s.phase !== 'battle') || (key === 'end' && s.phase === 'end');
                return `<button data-phase="${key}" class="${s.phase === key ? 'current' : ''}" ${disabled ? 'disabled' : ''}>${label}</button>`;
              }).join('')}
            </div>
          </div>

          <div class="zone-row player-row">
            ${me.field.map((u, i) => zone(u, 0, i)).join('')}
          </div>
        </div>
      </main>

      ${detail()}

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

      <div class="duel-bottom">
        <div class="hud-banner player">
          <div class="banner-avatar">${avatarHero}</div>
          <div class="banner-info">
            <div class="banner-name">
              <small>DUELIST</small>
              <strong>Bạn</strong>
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
          <div class="player-piles">
            <button class="grave-circle" data-grave="0" title="Mộ của bạn">
              ${icons.grave}
              <span>${me.grave.length}</span>
            </button>
            <div class="deck-stack" title="Bộ bài của bạn">
              ${cardBack()}
              <span>${me.deck.length}</span>
            </div>
          </div>
        </div>
      </div>

      ${s.winner !== null ? `
        <div class="modal">
          <section class="result ${s.winner === 0 ? 'win' : s.winner === 1 ? 'lose' : 'draw'}">
            <small>DUEL RESULT</small>
            <h1>${s.winner === 'draw' ? 'HÒA' : s.winner === 0 ? 'CHIẾN THẮNG' : 'THẤT BẠI'}</h1>
            <p>${s.log.at(-1) ? esc(s.log.at(-1)) : ''}</p>
            <div class="result-actions">
              <button class="btn-battle" data-rematch>ĐẤU LẠI</button>
              <button class="btn-cyber" data-home>TRANG CHỦ</button>
            </div>
          </section>
        </div>
      ` : ''}
    </div>
  `;

  bindCommon();

  app.querySelectorAll('[data-log-toggle]').forEach(el => {
    el.onclick = () => { logOpen = !logOpen; render(); };
  });

  app.querySelector('[data-close-info]')?.addEventListener('click', () => {
    selection = null;
    tributes = [];
    render();
  });

  app.querySelector('[data-rematch]')?.addEventListener('click', () => {
    start(deckChoice === 'saved' ? (getSavedDeckInfo()?.main || STARTER) : STARTER);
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

  app.querySelectorAll('[data-phase]').forEach(b => {
    b.onclick = () => execute({ type: 'phase', phase: b.dataset.phase });
  });
  app.querySelector('[data-summon]')?.addEventListener('click', () => execute({ type: 'summon', uid: selection.uid, tributes }));
  app.querySelector('[data-set]')?.addEventListener('click', () => execute({ type: 'summon', uid: selection.uid, tributes, set: true }));
  app.querySelector('[data-spell]')?.addEventListener('click', () => execute({ type: 'spell', uid: selection.uid }));
  app.querySelector('[data-position]')?.addEventListener('click', () => execute({ type: 'position', slot: selection.index }));
  app.querySelectorAll('[data-direct]').forEach(el => {
    el.addEventListener('click', () => execute({ type: 'attack', from: selection.index, to: null }));
  });

  app.querySelectorAll('[data-grave]').forEach(b => {
    b.onclick = () => {
      const idx = Number(b.dataset.grave);
      const list = s.players[idx].grave;
      dialog(`
        <span class="eyebrow">${idx === 0 ? 'BẠN' : 'ĐỐI THỦ'}</span>
        <h2>Mộ bài (${list.length})</h2>
        <div class="grave-grid">
          ${list.map(u => `<div class="grave-item">${cardImage(u.id)}<small>${esc(cards[u.id].name)}</small></div>`).join('') || '<p class="grave-empty">Mộ bài trống.</p>'}
        </div>
      `);
    };
  });
}

function execute(action) {
  try {
    act(game, 0, action);
    notice = game.phase === 'end' && game.active === 0 ? `Chọn ${game.players[0].hand.length - 6} lá để bỏ xuống mộ.` : '';
    selection = null;
    tributes = [];
  } catch (e) {
    notice = e.message;
  }
  render();
  scheduleCPU();
}

function scheduleCPU() {
  clearTimeout(timer);
  if (game?.active !== 1 || game.winner !== null || screen !== 'duel') return;
  timer = setTimeout(() => {
    try {
      cpuStep(game);
      notice = game.active === 1 ? (game.log.at(-1) || '') : '';
    } catch (e) {
      notice = e.message;
      render();
      return;
    }
    render();
    scheduleCPU();
  }, 600);
}

window.addEventListener('yugioh-deck-updated', () => {
  if (screen === 'home') home();
});

app.innerHTML = `<div class="loading"><div class="magic-ring"></div><span>✦</span><h1>DUEL ARENA</h1></div>`;
try {
  const r = await fetch('/cards-data.json');
  if (!r.ok) throw Error('Không tải được dữ liệu bài.');
  const data = await r.json();
  cards = Object.fromEntries(data.map(c => [c.id, c]));
  home();
} catch (e) {
  app.innerHTML = `<div class="loading"><h1>Lỗi tải dữ liệu</h1><p>${esc(e.message)}</p><button class="btn-battle" onclick="location.reload()">Thử lại</button></div>`;
}
