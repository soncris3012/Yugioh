import { STARTER, cardRarity, isExtraMonster } from './duel-core.js';
import { getCurrentSession, listMyCloudDecks, saveCloudDeck, activateCloudDeck } from './services/supabase-client.js';

const KEY = 'yugioh-deck-v1';
const escapeHTML = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
const extra = isExtraMonster;
const races = { 1: 'Warrior', 2: 'Spellcaster', 4: 'Fairy', 8: 'Fiend', 16: 'Zombie', 32: 'Machine', 64: 'Aqua', 128: 'Pyro', 256: 'Rock', 512: 'Winged Beast', 1024: 'Plant', 2048: 'Insect', 4096: 'Thunder', 8192: 'Dragon', 16384: 'Beast', 32768: 'Beast-Warrior', 65536: 'Dinosaur', 131072: 'Fish', 262144: 'Sea Serpent', 524288: 'Reptile', 1048576: 'Psychic', 2097152: 'Divine-Beast', 4194304: 'Creator God', 8388608: 'Wyrm', 16777216: 'Cyberse', 33554432: 'Illusion' };
const banLabel = b => b === 0 ? ' · CẤM (0)' : b === 1 ? ' · GIỚI HẠN (1)' : b === 2 ? ' · BÁN GIỚI HẠN (2)' : '';
const spellEffects = {
  84257639: 'Hồi 1000 LP cho bạn.',
  19523799: 'Gây 800 sát thương cho đối thủ.',
  66788016: 'Phá hủy quái thú ngửa có ATK thấp nhất của đối thủ.',
  53129443: 'Phá hủy toàn bộ quái thú trên sân.',
  12580477: 'Phá hủy toàn bộ quái thú đối thủ.',
  83764718: 'Hồi sinh quái thú mạnh nhất từ Mộ lên sân.',
  55144522: 'Rút thêm 2 lá bài.',
  18144506: 'Phá hủy toàn bộ Phép & Bẫy của đối thủ.'
};
const loadDeck = () => { try { return JSON.parse(localStorage.getItem(KEY)); } catch { return null; } };

export async function openDeckEditor() {
  const root = document.createElement('div');
  root.className = 'deck-overlay';
  root.innerHTML = `
    <section class="deck-editor" role="dialog" aria-modal="true" aria-label="Deck Studio">
      <header class="deck-top">
        <div>
          <small>DUEL ARENA · YGOMASTER MASTER RULE</small>
          <h2>DECK STUDIO</h2>
        </div>
        <div class="deck-actions">
          <select id="deck-preset" aria-label="Bộ bài mẫu YgoMaster"><option value="">Nạp bộ YgoMaster…</option></select>
          <button id="deck-starter">Khởi đầu (40)</button>
          <button id="deck-export">Xuất YDK</button>
          <button id="deck-save">Lưu bộ bài</button>
          <button id="deck-close" aria-label="Đóng">×</button>
        </div>
      </header>
      <div class="deck-toolbar">
        <label>Tên bộ bài <input id="deck-name" maxlength="45" value="Bộ bài của tôi"></label>
        <select id="deck-cloud" hidden aria-label="Bộ bài Cloud của bạn"></select>
        <div class="target-toggle" role="group" aria-label="Vùng thêm bài">
          <button type="button" class="active" data-target="auto">Main / Extra</button>
          <button type="button" data-target="side">Side Deck</button>
        </div>
        <span id="deck-message" role="status">Đang tải kho bài YgoMaster…</span>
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
          <div class="browser-head"><strong>KHO BÀI YGOMASTER</strong><span id="card-count">Đang tải…</span></div>
          <input id="deck-search" type="search" placeholder="Tìm tên, tộc bài (Archetype) hoặc mã...">
          <div class="deck-filters">
            <select id="deck-type">
              <option value="">Tất cả loại</option>
              <option value="Monster">Quái thú</option>
              <option value="Extra">Extra Deck</option>
              <option value="Spell">Phép</option>
              <option value="Trap">Bẫy</option>
            </select>
            <select id="deck-attr">
              <option value="">Thuộc tính</option>
              <option>DARK</option><option>LIGHT</option><option>EARTH</option>
              <option>WATER</option><option>FIRE</option><option>WIND</option><option>DIVINE</option>
            </select>
            <select id="deck-rarity">
              <option value="">Độ hiếm</option>
              <option>UR</option><option>SR</option><option>R</option><option>N</option>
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
    cloudId: saved?.cloudId || null,
    name: saved?.name || 'Bộ bài của tôi',
    main: Array.isArray(saved?.main) ? saved.main : [...STARTER],
    extra: Array.isArray(saved?.extra) ? saved.extra : [],
    side: Array.isArray(saved?.side) ? saved.side : []
  };
  let cloudDecks = [];
  let authUser = null;
  q('#deck-name').value = deck.name;
  let cards = [], byId = new Map(), presets = [], localArt = new Set(), addTarget = 'auto';
  const artUrl = id => localArt.has(id) ? `/cards/${id}.jpg` : `https://images.ygoprodeck.com/images/cards_small/${id}.jpg`;
  const message = t => q('#deck-message').textContent = t;
  const close = () => root.remove();
  root.addEventListener('error', e => {
    if (e.target.tagName === 'IMG' && !e.target.dataset.fb) {
      e.target.dataset.fb = '1';
      e.target.src = '/card-back.webp';
    }
  }, true);

  function renderDeck() {
    const limits = { main: '40–60', extra: '0–15', side: '0–15' };
    for (const zone of ['main', 'extra', 'side']) {
      q(`#${zone}-count`).textContent = `${deck[zone].length} / ${limits[zone]}`;
      q(`#${zone}-list`).innerHTML = deck[zone].map((id, i) => {
        const c = byId.get(id);
        const r = cardRarity(c).toLowerCase();
        return `<button class="deck-tile rarity-${r} ${c?.type?.includes('Spell') ? 'spell' : c?.type?.includes('Trap') ? 'trap' : ''}" data-zone="${zone}" data-index="${i}" title="${escapeHTML(c?.name || id)}"><img loading="lazy" src="${artUrl(id)}" alt="${escapeHTML(c?.name || id)}" onerror="if(!this.dataset.fb){this.dataset.fb=1;this.src='/card-back.webp';}"><span>${escapeHTML(c?.name || id)}</span><small>${c?.atk != null ? 'ATK ' + c.atk : '●'}</small></button>`;
      }).join('') || '<p class="deck-empty">Chưa có lá bài</p>';
    }
  }

  function show(c) {
    const r = cardRarity(c);
    q('#preview-name').textContent = c.name;
    q('#preview-id').innerHTML = `<span class="rarity-pill ${r.toLowerCase()}">${r}</span> #${c.id}${banLabel(c.ban)}${c.craft === 0 ? ' · Non-Craft Promo' : ''}`;
    q('#preview-meta').textContent = [c.type, c.archetype, c.attribute, races[c.race] || c.race, c.level ? '★ ' + c.level : '', c.atk != null ? `ATK ${c.atk} / DEF ${c.def ?? '—'}` : ''].filter(Boolean).join(' · ');
    q('#preview-text').textContent = (spellEffects[c.id] ? `${spellEffects[c.id]}\n\n` : '') + (c.desc || '');
    q('.preview-art').innerHTML = `<img src="${artUrl(c.id)}" alt="${escapeHTML(c.name)}" onerror="if(!this.dataset.fb){this.dataset.fb=1;this.src='/card-back.webp';}">`;
    q('.preview-art').className = 'preview-art ' + (c.type.includes('Spell') ? 'spell' : c.type.includes('Trap') ? 'trap' : 'monster');
  }

  function renderBrowser() {
    const term = q('#deck-search').value.trim().toLowerCase();
    const type = q('#deck-type').value;
    const attr = q('#deck-attr').value;
    const rar = q('#deck-rarity').value;
    const matches = cards.filter(c => {
      if (term && String(c.id) !== term && !c.name.toLowerCase().includes(term) && !(c.archetype || '').toLowerCase().includes(term) && !(c.race || '').toLowerCase().includes(term)) return false;
      if (type === 'Extra') { if (!extra(c)) return false; }
      else if (type && !c.type.includes(type)) return false;
      if (attr && c.attribute !== attr) return false;
      if (rar && cardRarity(c) !== rar) return false;
      return true;
    });
    const shown = matches.slice(0, 120);
    q('#card-count').textContent = matches.length > 120 ? `120 / ${matches.length.toLocaleString('vi-VN')} lá` : `${matches.length.toLocaleString('vi-VN')} lá`;
    q('#card-list').innerHTML = shown.map(c => {
      const r = cardRarity(c);
      return `<button class="browser-card" data-id="${c.id}"><span class="browser-symbol ${c.type.includes('Spell') ? 'spell' : c.type.includes('Trap') ? 'trap' : 'monster'}"><img loading="lazy" src="${artUrl(c.id)}" alt="${escapeHTML(c.name)}" onerror="if(!this.dataset.fb){this.dataset.fb=1;this.src='/card-back.webp';}"></span><span><strong>${escapeHTML(c.name)}</strong><small><em class="rarity-pill ${r.toLowerCase()}">${r}</em> #${c.id} · ${escapeHTML(c.type)}${c.atk != null ? ' · ' + c.atk + '/' + (c.def ?? '—') : ''}${banLabel(c.ban)}</small></span><b>＋</b></button>`;
    }).join('') || '<p class="deck-empty">Không tìm thấy lá bài.</p>';
  }

  q('#deck-close').onclick = close;
  root.onclick = e => { if (e.target === root) close(); };
  q('#deck-search').oninput = renderBrowser;
  q('#deck-type').onchange = renderBrowser;
  q('#deck-attr').onchange = renderBrowser;
  q('#deck-rarity').onchange = renderBrowser;
  q('#deck-preset').onchange = e => {
    const p = presets.find(x => x.id === e.target.value);
    if (!p) return;
    deck.cloudId = null;
    deck.main = p.main.filter(id => byId.has(id));
    deck.extra = p.extra.filter(id => byId.has(id));
    deck.side = [];
    deck.name = p.name;
    q('#deck-name').value = p.name;
    if (p.focusId && byId.has(p.focusId)) show(byId.get(p.focusId));
    renderDeck();
    message(`Đã nạp “${p.name}” (Main ${deck.main.length} · Extra ${deck.extra.length}). Hãy nhấn Lưu bộ bài để dùng đấu!`);
  };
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
    deck.cloudId = null;
    deck.main = [...STARTER];
    deck.extra = [];
    deck.side = [];
    q('#deck-name').value = 'Classic Starter';
    renderDeck();
    message('Đã nạp bộ khởi đầu (40 lá).');
  };

  function syncCloudSelect() {
    const sel = q('#deck-cloud');
    if (!authUser || !cloudDecks.length) {
      sel.hidden = true;
      return;
    }
    sel.hidden = false;
    sel.innerHTML = `<option value="">Cloud Decks (${cloudDecks.length})</option>` + cloudDecks.map(d => (
      `<option value="${escapeHTML(d.id)}" ${d.id === deck.cloudId ? 'selected' : ''}>${escapeHTML(d.deck_name)}${d.is_active ? ' ★' : ''}</option>`
    )).join('');
  }

  q('#deck-cloud').onchange = async e => {
    const row = cloudDecks.find(d => d.id === e.target.value);
    if (!row) return;
    deck.cloudId = row.id;
    deck.name = row.deck_name;
    deck.main = (row.cards_json?.main || []).filter(id => byId.has(id));
    deck.extra = (row.cards_json?.extra || []).filter(id => byId.has(id));
    deck.side = (row.cards_json?.side || []).filter(id => byId.has(id));
    q('#deck-name').value = deck.name;
    localStorage.setItem(KEY, JSON.stringify(deck));
    renderDeck();
    try {
      await activateCloudDeck(authUser.id, row.id);
      cloudDecks = await listMyCloudDecks(authUser.id);
      syncCloudSelect();
    } catch {}
    window.dispatchEvent(new CustomEvent('yugioh-deck-updated'));
    message(`Đã nạp & kích hoạt Cloud Deck “${deck.name}”.`);
  };

  q('#deck-save').onclick = async () => {
    deck.name = q('#deck-name').value.trim() || 'Bộ bài của tôi';
    localStorage.setItem(KEY, JSON.stringify(deck));
    window.dispatchEvent(new CustomEvent('yugioh-deck-updated'));
    if (authUser) {
      try {
        const savedRow = await saveCloudDeck({
          id: deck.cloudId,
          userId: authUser.id,
          name: deck.name,
          main: deck.main,
          extra: deck.extra,
          side: deck.side,
          isActive: true
        });
        if (savedRow?.id) {
          deck.cloudId = savedRow.id;
          localStorage.setItem(KEY, JSON.stringify(deck));
        }
        cloudDecks = await listMyCloudDecks(authUser.id);
        syncCloudSelect();
        message(`Đã lưu Cloud & cục bộ: “${deck.name}” (Main ${deck.main.length} · Extra ${deck.extra.length}).`);
        return;
      } catch (err) {
        message(`Đã lưu cục bộ (lỗi đồng bộ Cloud: ${err.message}).`);
        return;
      }
    }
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
    const [catRes, preRes, manRes] = await Promise.all([
      fetch('/catalog-data.json'),
      fetch('/preset-decks.json').catch(() => null),
      fetch('/cards-manifest.json').catch(() => null)
    ]);
    if (!catRes.ok) throw Error(catRes.status);
    cards = (await catRes.json()).filter(c => c.id && c.name && c.type);
    byId = new Map(cards.map(c => [c.id, c]));
    if (preRes?.ok) {
      presets = await preRes.json();
      const sds = presets.filter(p => p.source === 'StructureDeck' || p.id.startsWith('sd-'));
      const solos = presets.filter(p => !sds.includes(p));
      const opt = p => `<option value="${escapeHTML(p.id)}">${escapeHTML(p.name)} (${p.main.length}+${p.extra.length})</option>`;
      q('#deck-preset').innerHTML = `<option value="">Nạp bộ YgoMaster (${presets.length})</option>`
        + (sds.length ? `<optgroup label="Structure Decks (${sds.length})">${sds.map(opt).join('')}</optgroup>` : '')
        + (solos.length ? `<optgroup label="Solo Gate Decks (${solos.length})">${solos.map(opt).join('')}</optgroup>` : '');
    }
    if (manRes?.ok) localArt = new Set(await manRes.json());
    q('#deck-name').value = deck.name;
    try {
      const session = await getCurrentSession();
      authUser = session?.user || null;
      if (authUser) {
        cloudDecks = await listMyCloudDecks(authUser.id);
        syncCloudSelect();
      }
    } catch {}
    renderDeck();
    renderBrowser();
    message(`${cards.length.toLocaleString('vi-VN')} lá YgoMaster · Main 40–60 · Extra 0–15 · Side 0–15`);
  } catch {
    message('Không thể tải dữ liệu bài.');
  }
}
