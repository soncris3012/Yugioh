import { cardRarity, isMainMonster, isSpellOrTrap, isExtraMonster } from './duel-core.js';

const escapeHTML = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const races = { 1: 'Warrior', 2: 'Spellcaster', 4: 'Fairy', 8: 'Fiend', 16: 'Zombie', 32: 'Machine', 64: 'Aqua', 128: 'Pyro', 256: 'Rock', 512: 'Winged Beast', 1024: 'Plant', 2048: 'Insect', 4096: 'Thunder', 8192: 'Dragon', 16384: 'Beast', 32768: 'Beast-Warrior', 65536: 'Dinosaur', 131072: 'Fish', 262144: 'Sea Serpent', 524288: 'Reptile', 1048576: 'Psychic', 2097152: 'Divine-Beast', 8388608: 'Wyrm', 16777216: 'Cyberse', 33554432: 'Illusion' };
const banText = b => b === 0 ? ' · CẤM (0)' : b === 1 ? ' · GIỚI HẠN (1)' : b === 2 ? ' · BÁN GIỚI HẠN (2)' : '';
const craftText = c => c.craft === 0 ? ' · Non-Craft Promo' : '';
const effects = {
  84257639: 'Hồi 1000 LP cho bạn.',
  19523799: 'Gây 800 sát thương cho đối thủ.',
  66788016: 'Phá hủy quái thú ngửa có ATK thấp nhất của đối thủ.',
  53129443: 'Phá hủy tất cả quái thú trên sân.',
  12580477: 'Phá hủy toàn bộ quái thú đối thủ.',
  83764718: 'Hồi sinh quái thú từ Mộ.',
  55144522: 'Rút thêm 2 lá bài.',
  18144506: 'Phá hủy toàn bộ Phép & Bẫy của đối thủ.'
};

export async function openCatalog() {
  const root = document.createElement('div');
  root.className = 'catalog-overlay';
  root.innerHTML = `
    <section class="catalog-panel" role="dialog" aria-modal="true" aria-label="Kho lá bài">
      <header>
        <div>
          <small>DUEL ARENA · YGOMASTER</small>
          <h2>KHO LÁ BÀI</h2>
        </div>
        <button id="catalog-close" aria-label="Đóng">×</button>
      </header>
      <div class="catalog-tools">
        <input id="catalog-search" type="search" placeholder="Tìm tên, tộc bài hoặc mã bài..." aria-label="Tìm lá bài">
        <select id="catalog-kind" aria-label="Loại bài">
          <option value="">Tất cả loại</option>
          <option>Monster</option>
          <option>Fusion</option>
          <option>Synchro</option>
          <option>Xyz</option>
          <option>Link</option>
          <option>Ritual</option>
          <option>Spell</option>
          <option>Trap</option>
        </select>
        <select id="catalog-rarity" aria-label="Độ hiếm">
          <option value="">Độ hiếm</option>
          <option>UR</option>
          <option>SR</option>
          <option>R</option>
          <option>N</option>
        </select>
        <span id="catalog-total">Đang tải…</span>
      </div>
      <div class="catalog-body">
        <div>
          <div id="catalog-list" class="catalog-list"></div>
          <div class="catalog-pages">
            <button id="catalog-prev">← Trước</button>
            <span id="catalog-page"></span>
            <button id="catalog-next">Tiếp →</button>
          </div>
        </div>
        <aside id="catalog-detail">
          <p class="catalog-empty">Chọn một lá bài để xem thông số.</p>
        </aside>
      </div>
    </section>
  `;
  document.body.append(root);

  const q = s => root.querySelector(s), close = () => root.remove();
  q('#catalog-close').onclick = close;
  root.onclick = e => { if (e.target === root) close(); };
  root.addEventListener('error', e => { if (e.target.tagName === 'IMG' && !e.target.dataset.fallback) { e.target.dataset.fallback = '1'; e.target.src = '/card-back.webp'; } }, true);

  let all = [], localArt = new Set(), matches = [], page = 0;
  const isPlayable = c => isMainMonster(c) || isSpellOrTrap(c) || isExtraMonster(c);
  const image = c => localArt.has(c.id) ? `/cards/${c.id}.jpg` : `https://images.ygoprodeck.com/images/cards_small/${c.id}.jpg`;

  function show(c) {
    const active = isPlayable(c);
    const r = cardRarity(c);
    const kind = c.type.includes('Trap') ? 'Bẫy' : c.type.includes('Spell') ? 'Phép' : (isExtraMonster(c) ? 'Extra Deck' : 'Quái thú');
    const effectNote = effects[c.id] ? `<div class="catalog-effect">${escapeHTML(effects[c.id])}</div>` : '';
    q('#catalog-detail').innerHTML = `
      <img src="${image(c)}" alt="${escapeHTML(c.name)}" onerror="if(!this.dataset.fb){this.dataset.fb=1;this.src='/card-back.webp';}">
      <div class="catalog-badge-row">
        <small><span class="rarity-pill ${r.toLowerCase()}">${r}</span> #${c.id} · ${kind}${banText(c.ban)}${craftText(c)}</small>
        <span class="${active ? 'catalog-playable' : 'catalog-unavailable'}">${active ? 'Dùng trong Deck' : 'Tra cứu'}</span>
      </div>
      <h3>${escapeHTML(c.name)}</h3>
      <div class="catalog-stats">${escapeHTML(c.type)}${c.archetype ? ` · ${escapeHTML(c.archetype)}` : ''}${c.attribute ? ` · ${escapeHTML(c.attribute)}` : ''}${c.race && c.type.includes('Monster') ? ` · ${escapeHTML(races[c.race] || c.race)}` : ''}${c.level ? ` · ★ ${c.level}` : ''}${c.atk != null ? ` · ATK ${c.atk} / DEF ${c.def ?? '—'}` : ''}</div>
      ${effectNote}
      <p class="original-text">${escapeHTML(c.desc || 'Không có mô tả.')}</p>
    `;
  }

  function render() {
    const start = page * 60, visible = matches.slice(start, start + 60);
    q('#catalog-total').textContent = `${matches.length.toLocaleString('vi-VN')} / ${all.length.toLocaleString('vi-VN')} lá`;
    q('#catalog-list').innerHTML = visible.map(c => {
      const r = cardRarity(c);
      const active = isPlayable(c);
      return `<button data-id="${c.id}" class="catalog-row"><img loading="lazy" src="${image(c)}" alt="" onerror="if(!this.dataset.fb){this.dataset.fb=1;this.src='/card-back.webp';}"><span><b>${escapeHTML(c.name)}</b><small><em class="rarity-pill ${r.toLowerCase()}">${r}</em> #${c.id} · ${escapeHTML(c.type)}${banText(c.ban)}</small></span><em class="${active ? 'ok' : ''}">${active ? 'Có thể dùng' : 'Tra cứu'}</em></button>`;
    }).join('') || '<p class="catalog-empty">Không tìm thấy lá bài.</p>';
    q('#catalog-page').textContent = `${page + 1} / ${Math.max(1, Math.ceil(matches.length / 60))}`;
    q('#catalog-prev').disabled = page === 0;
    q('#catalog-next').disabled = start + 60 >= matches.length;
  }

  function filter() {
    const term = q('#catalog-search').value.trim().toLocaleLowerCase();
    const kind = q('#catalog-kind').value;
    const rar = q('#catalog-rarity').value;
    matches = all.filter(c =>
      (!term || String(c.id) === term || c.name.toLocaleLowerCase().includes(term) || (c.archetype || '').toLocaleLowerCase().includes(term) || (c.race || '').toLocaleLowerCase().includes(term))
      && (!kind || (kind === 'Xyz' ? /Xyz/i.test(c.type) : c.type.includes(kind)))
      && (!rar || cardRarity(c) === rar)
    );
    page = 0;
    render();
  }

  q('#catalog-search').oninput = filter;
  q('#catalog-kind').onchange = filter;
  q('#catalog-rarity').onchange = filter;
  q('#catalog-prev').onclick = () => { page--; render(); };
  q('#catalog-next').onclick = () => { page++; render(); };
  q('#catalog-list').onclick = e => { const b = e.target.closest('[data-id]'); if (b) show(all.find(c => c.id === Number(b.dataset.id))); };

  try {
    const [catalog, manifest] = await Promise.all([fetch('/catalog-data.json'), fetch('/cards-manifest.json').catch(() => null)]);
    if (!catalog.ok) throw Error('Không tải được dữ liệu lá bài.');
    all = await catalog.json();
    if (manifest?.ok) localArt = new Set(await manifest.json());
    filter();
  } catch (e) {
    q('#catalog-total').textContent = e.message;
  }
}
