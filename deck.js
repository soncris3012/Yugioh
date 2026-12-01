import { STARTER, cardRarity } from './duel-core.js';

const DB = '/cards-data.json';
const KEY = 'yugioh-deck-v1';
const escapeHTML = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
const extra = c => /Fusion|Synchro|XYZ|Link/.test(c.type);
const races = { 1: 'Warrior', 2: 'Spellcaster', 4: 'Fairy', 8: 'Fiend', 16: 'Zombie', 32: 'Machine', 64: 'Aqua', 128: 'Pyro', 256: 'Rock', 512: 'Winged Beast', 1024: 'Plant', 2048: 'Insect', 4096: 'Thunder', 8192: 'Dragon', 16384: 'Beast', 32768: 'Beast-Warrior', 65536: 'Dinosaur', 131072: 'Fish', 262144: 'Sea Serpent', 524288: 'Reptile', 1048576: 'Psychic', 2097152: 'Divine-Beast', 4194304: 'Creator God', 8388608: 'Wyrm', 16777216: 'Cyberse', 33554432: 'Illusion' };
const spellEffects = {
  84257639: 'Hồi 1000 LP cho bạn.',
  19523799: 'Gây 800 sát thương cho đối thủ.',
  66788016: 'Phá hủy quái thú ngửa có ATK thấp nhất của đối thủ.',
  53129443: 'Phá hủy toàn bộ quái thú trên sân.'
};
const loadDeck = () => { try { return JSON.parse(localStorage.getItem(KEY)); } catch { return null; } };

export async function openDeckEditor() {
  const root = document.createElement('div');
  root.className = 'deck-overlay';
  root.innerHTML = `
    <section class="deck-editor" role="dialog" aria-modal="true" aria-label="Deck Studio">
      <header class="deck-top">
        <div>
          <small>DUEL ARENA · CHUẨN MASTER RULE</small>
          <h2>DECK STUDIO</h2>
        </div>
        <div class="deck-actions">
          <button id="deck-starter">Nạp bộ khởi đầu (40)</button>
          <button id="deck-export">Xuất YDK</button>
          <button id="deck-save">Lưu bộ bài</button>
          <button id="deck-close" aria-label="Đóng">×</button>
        </div>
      </header>
      <div class="deck-toolbar">
        <label>Tên bộ bài <input id="deck-name" maxlength="45" value="Bộ bài của tôi"></label>
        <div class="target-toggle" role="group" aria-label="Vùng thêm bài">
          <button type="button" class="active" data-target="auto">Main / Extra</button>
          <button type="button" data-target="side">Side Deck</button>
        </div>
        <span id="deck-message" role="status">Main 40–60 · Extra 0–15 · Side 0–15 · Tối đa 3 bản</span>
      </div>
      <div class="deck-columns">
        <aside class="deck-preview">
          <div class="preview-art">✦</div>
          <small id="preview-id">CHI TIẾT LÁ BÀI</small>
          <h3 id="preview-name">Chọn một lá bài</h3>
          <div id="preview-meta"></div>
          <p id="preview-text"></p>
        </aside>
        <main class="deck-workspace">
          <div class="deck-section-title">MAIN DECK <b id="main-count">0 / 40–60</b></div>
          <div id="main-list" class="deck-grid"></div>
          <div class="deck-section-title">EXTRA DECK <b id="extra-count">0 / 0–15</b></div>
          <div id="extra-list" class="deck-grid"></div>
          <div class="deck-section-title">SIDE DECK <b id="side-count">0 / 0–15</b></div>
          <div id="side-list" class="deck-grid"></div>
        </main>
        <aside class="deck-browser">
          <div class="browser-head"><strong>KHO BÀI</strong><span id="card-count">Đang tải…</span></div>
          <input id="deck-search" type="search" placeholder="Tìm tên hoặc mã bài...">
          <div class="deck-filters">
            <select id="deck-type">
              <option value="">Tất cả loại</option>
              <option value="Monster">Quái thú</option>
              <option value="Spell">Phép</option>
              <option value="Trap">Bẫy</option>
            </select>
            <select id="deck-attr">
              <option value="">Thuộc tính</option>
              <option>DARK</option><option>LIGHT</option><option>EARTH</option>
              <option>WATER</option><option>FIRE</option><option>WIND</option><option>DIVINE</option>
            </select>
          </div>
          <div id="card-list" class="card-browser-list"></div>
        </aside>
      </div>
    </section>
  `;
  document.body.append(root);

  const q = s => root.querySelector(s);
  const saved = loadDeck();
  const deck = {
    name: saved?.name || 'Bộ bài của tôi',
    main: Array.isArray(saved?.main) ? saved.main : [],
    extra: Array.isArray(saved?.extra) ? saved.extra : [],
    side: Array.isArray(saved?.side) ? saved.side : []
  };
  q('#deck-name').value = deck.name;
  let cards = [], byId = new Map(), addTarget = 'auto';
  const message = t => q('#deck-message').textContent = t;
  const close = () => root.remove();

  function renderDeck() {
    const limits = { main: '40–60', extra: '0–15', side: '0–15' };
    for (const zone of ['main', 'extra', 'side']) {
      q(`#${zone}-count`).textContent = `${deck[zone].length} / ${limits[zone]}`;
      q(`#${zone}-list`).innerHTML = deck[zone].map((id, i) => {
        const c = byId.get(id);
        const r = cardRarity(c).toLowerCase();
        return `<button class="deck-tile rarity-${r} ${c?.type?.includes('Spell') ? 'spell' : c?.type?.includes('Trap') ? 'trap' : ''}" data-zone="${zone}" data-index="${i}" title="${escapeHTML(c?.name || id)}"><img src="/cards/${id}.jpg" alt="${escapeHTML(c?.name || id)}"><span>${escapeHTML(c?.name || id)}</span><small>${c?.atk != null ? 'ATK ' + c.atk : '●'}</small></button>`;
      }).join('') || '<p class="deck-empty">Chưa có lá bài</p>';
    }
  }

  function show(c) {
    const r = cardRarity(c);
    q('#preview-name').textContent = c.name;
    q('#preview-id').innerHTML = `<span class="rarity-pill ${r.toLowerCase()}">${r}</span> #${c.id}`;
    q('#preview-meta').textContent = [c.type, c.attribute, races[c.race] || c.race, c.level ? '★ ' + c.level : '', c.atk != null ? `ATK ${c.atk} / DEF ${c.def}` : ''].filter(Boolean).join(' · ');
    q('#preview-text').textContent = (spellEffects[c.id] ? `${spellEffects[c.id]}\n\n` : '') + (c.desc || '');
    q('.preview-art').innerHTML = `<img src="/cards/${c.id}.jpg" alt="${escapeHTML(c.name)}">`;
    q('.preview-art').className = 'preview-art ' + (c.type.includes('Spell') ? 'spell' : c.type.includes('Trap') ? 'trap' : 'monster');
  }

  function renderBrowser() {
    const term = q('#deck-search').value.trim().toLowerCase();
    const type = q('#deck-type').value;
    const attr = q('#deck-attr').value;
    const matches = cards.filter(c => (!term || String(c.id) === term || c.name.toLowerCase().includes(term)) && (!type || c.type.includes(type)) && (!attr || c.attribute === attr));
    q('#card-count').textContent = `${matches.length.toLocaleString('vi-VN')} lá`;
    q('#card-list').innerHTML = matches.map(c => {
      const r = cardRarity(c);
      return `<button class="browser-card" data-id="${c.id}"><span class="browser-symbol ${c.type.includes('Spell') ? 'spell' : c.type.includes('Trap') ? 'trap' : 'monster'}"><img loading="lazy" src="/cards/${c.id}.jpg" alt="${escapeHTML(c.name)}"></span><span><strong>${escapeHTML(c.name)}</strong><small><em class="rarity-pill ${r.toLowerCase()}">${r}</em> #${c.id} · ${escapeHTML(c.type)}${c.atk != null ? ' · ' + c.atk + '/' + c.def : ''}</small></span><b>＋</b></button>`;
    }).join('') || '<p class="deck-empty">Không tìm thấy lá bài.</p>';
  }

  q('#deck-close').onclick = close;
  root.onclick = e => { if (e.target === root) close(); };
  q('#deck-search').oninput = renderBrowser;
  q('#deck-type').onchange = renderBrowser;
  q('#deck-attr').onchange = renderBrowser;
  root.querySelectorAll('[data-target]').forEach(btn => {
    btn.onclick = () => {
      addTarget = btn.dataset.target;
      root.querySelectorAll('[data-target]').forEach(b => b.classList.toggle('active', b === btn));
    };
  });

  q('#card-list').onclick = e => {
    const el = e.target.closest('[data-id]');
    if (!el) return;
    const c = byId.get(Number(el.dataset.id));
    show(c);
    const zone = addTarget === 'side' ? 'side' : (extra(c) ? 'extra' : 'main');
    const max = zone === 'main' ? 60 : 15;
    if (deck[zone].length >= max) { message(`${zone.toUpperCase()} Deck đã đầy (${max}).`); return; }
    if ([...deck.main, ...deck.extra, ...deck.side].filter(id => id === c.id).length >= 3) { message('Tối đa 3 bản cho mỗi lá (Main + Extra + Side).'); return; }
    deck[zone].push(c.id);
    message(`+ ${c.name} → ${zone.toUpperCase()}`);
    renderDeck();
  };

  q('.deck-workspace').onclick = e => {
    const el = e.target.closest('[data-zone]');
    if (!el) return;
    const zone = el.dataset.zone;
    const id = deck[zone][Number(el.dataset.index)];
    const c = byId.get(id);
    if (c) show(c);
    deck[zone].splice(Number(el.dataset.index), 1);
    renderDeck();
    message(c ? `- ${c.name}` : 'Đã bỏ lá bài.');
  };

  q('#deck-starter').onclick = () => {
    deck.main = [...STARTER];
    deck.extra = [];
    deck.side = [];
    q('#deck-name').value = 'Classic Starter';
    renderDeck();
    message('Đã nạp bộ khởi đầu (40 lá).');
  };

  q('#deck-save').onclick = () => {
    deck.name = q('#deck-name').value.trim() || 'Bộ bài của tôi';
    localStorage.setItem(KEY, JSON.stringify(deck));
    window.dispatchEvent(new CustomEvent('yugioh-deck-updated'));
    message(`Đã lưu “${deck.name}” (Main ${deck.main.length} · Extra ${deck.extra.length} · Side ${deck.side.length}).`);
  };

  q('#deck-export').onclick = () => {
    const ydk = `#created by Duel Arena\n#main\n${deck.main.join('\n')}\n#extra\n${deck.extra.join('\n')}\n!side\n${deck.side.join('\n')}\n`;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([ydk], { type: 'text/plain' }));
    a.download = (q('#deck-name').value.trim().replace(/[^\w -]/g, '') || 'deck') + '.ydk';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    message('Đã xuất file .ydk');
  };

  try {
    const response = await fetch(DB);
    if (!response.ok) throw Error(response.status);
    cards = (await response.json()).filter(c => c.id && c.name && c.type);
    byId = new Map(cards.map(c => [c.id, c]));
    renderDeck();
    renderBrowser();
    message(`${cards.length.toLocaleString('vi-VN')} lá · Main 40–60 · Extra 0–15 · Side 0–15`);
  } catch {
    message('Không thể tải dữ liệu bài.');
  }
}
