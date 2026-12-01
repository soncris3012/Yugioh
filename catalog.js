const escapeHTML = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const races = {1:'Warrior',2:'Spellcaster',4:'Fairy',8:'Fiend',16:'Zombie',32:'Machine',64:'Aqua',128:'Pyro',256:'Rock',512:'Winged Beast',1024:'Plant',2048:'Insect',4096:'Thunder',8192:'Dragon',16384:'Beast',32768:'Beast-Warrior',65536:'Dinosaur',131072:'Fish',262144:'Sea Serpent',524288:'Reptile',1048576:'Psychic',2097152:'Divine-Beast',8388608:'Wyrm',16777216:'Cyberse',33554432:'Illusion'};
const effects = {84257639:'Hồi 1000 LP cho bạn.',19523799:'Gây 800 sát thương cho đối thủ.',66788016:'Phá hủy quái thú ngửa có ATK thấp nhất của đối thủ.',53129443:'Phá hủy tất cả quái thú trên sân.'};
function guidance(c, playable) {
  if (effects[c.id]) return `Trong chế độ Classic: ${effects[c.id]} Kích hoạt từ tay ở Main Phase, sau đó lá bài vào mộ.`;
  if (c.type.includes('Normal') && c.type.includes('Monster')) return `Quái thú thường không có hiệu ứng. Cấp ${c.level || '?'}: ${c.level >= 7 ? 'cần 2 vật hiến tế' : c.level >= 5 ? 'cần 1 vật hiến tế' : 'có thể triệu hồi thường không cần hiến tế'}. Tấn công dùng ATK; phòng thủ dùng DEF. Có thể đặt úp ở tư thế phòng thủ.`;
  if (c.type.includes('Monster')) return 'Đọc điều kiện triệu hồi và từng hiệu ứng trong nguyên văn bên dưới. Hiệu ứng, chain và kiểu triệu hồi của lá này chưa được engine Classic xử lý.';
  if (c.type.includes('Spell')) return 'Lá phép: đọc điều kiện kích hoạt và hiệu ứng trong nguyên văn bên dưới. Lá này chưa được engine Classic xử lý.';
  if (c.type.includes('Trap')) return 'Lá bẫy: thường phải đặt úp trước khi kích hoạt theo điều kiện trên lá. Chế độ Classic chưa xử lý bẫy và chain.';
  return 'Tham khảo văn bản gốc bên dưới. Lá này chưa dùng được trong chế độ Classic.';
}
export async function openCatalog() {
  const root = document.createElement('div'); root.className = 'catalog-overlay';
  root.innerHTML = `<section class="catalog-panel" role="dialog" aria-modal="true" aria-label="Kho lá bài"><header><div><small>DUEL ARENA / THƯ VIỆN</small><h2>Kho lá bài</h2></div><button id="catalog-close">Đóng ×</button></header><div class="catalog-tools"><input id="catalog-search" type="search" placeholder="Tìm tên hoặc mã bài" aria-label="Tìm lá bài"><select id="catalog-kind" aria-label="Loại bài"><option value="">Tất cả</option><option>Monster</option><option>Spell</option><option>Trap</option></select><span id="catalog-total">Đang tải…</span></div><div class="catalog-body"><div><div id="catalog-list" class="catalog-list"></div><div class="catalog-pages"><button id="catalog-prev">← Trước</button><span id="catalog-page"></span><button id="catalog-next">Tiếp →</button></div></div><aside id="catalog-detail"><p>Chọn một lá để xem hình, thông số, mô tả và hướng dẫn.</p></aside></div><footer>Kho dữ liệu Project Ignis · Ảnh tham khảo từ YGOPRODeck · Nhãn “Chơi được” chỉ áp dụng cho chế độ Classic hiện tại.</footer></section>`;
  document.body.append(root);
  const q = s => root.querySelector(s), close = () => root.remove();
  q('#catalog-close').onclick = close; root.onclick = e => { if (e.target === root) close() };
  root.addEventListener('error', e => { if (e.target.tagName === 'IMG' && !e.target.dataset.fallback) { e.target.dataset.fallback='1'; e.target.src='/card-back.svg' } }, true);
  let all = [], playable = new Set(), matches = [], page = 0;
  const image = c => playable.has(c.id) ? `/cards/${c.id}.jpg` : `https://images.ygoprodeck.com/images/cards_small/${c.id}.jpg`;
  function show(c) {
    const active = playable.has(c.id), kind = c.type.includes('Trap') ? 'Bẫy' : c.type.includes('Spell') ? 'Phép' : 'Quái thú';
    q('#catalog-detail').innerHTML = `<img src="${image(c)}" alt="${escapeHTML(c.name)}"><small>#${c.id} · ${kind} · ${active ? 'CHƠI ĐƯỢC TRONG CLASSIC' : 'CHỈ TRA CỨU'}</small><h3>${escapeHTML(c.name)}</h3><div class="catalog-stats">${escapeHTML(c.type)}${c.attribute ? ` · ${escapeHTML(c.attribute)}` : ''}${c.race && c.type.includes('Monster') ? ` · ${escapeHTML(races[c.race] || c.race)}` : ''}${c.level ? ` · ★ ${c.level}` : ''}${c.atk != null ? ` · ATK ${c.atk} / DEF ${c.def ?? '—'}` : ''}</div><h4>Cách dùng</h4><p>${escapeHTML(guidance(c, active))}</p><h4>Văn bản lá bài</h4><p class="original-text">${escapeHTML(c.desc || 'Không có mô tả trong cơ sở dữ liệu.')}</p>${active ? '<p class="catalog-playable">Có thể thêm vào Deck Studio để chơi Classic.</p>' : '<p class="catalog-unavailable">Lá này có trong thư viện tra cứu; engine hiện chưa xử lý hiệu ứng hoặc kiểu triệu hồi của nó.</p>'}`;
  }
  function render() {
    const start = page * 60, visible = matches.slice(start, start + 60);
    q('#catalog-total').textContent = `${matches.length.toLocaleString('vi-VN')} / ${all.length.toLocaleString('vi-VN')} lá`;
    q('#catalog-list').innerHTML = visible.map(c => `<button data-id="${c.id}" class="catalog-row"><img loading="lazy" src="${image(c)}" alt=""><span><b>${escapeHTML(c.name)}</b><small>#${c.id} · ${escapeHTML(c.type)}</small></span><em>${playable.has(c.id) ? 'Chơi được' : 'Tra cứu'}</em></button>`).join('') || '<p>Không tìm thấy lá bài.</p>';
    q('#catalog-page').textContent = `${page + 1} / ${Math.max(1, Math.ceil(matches.length / 60))}`;
    q('#catalog-prev').disabled = page === 0; q('#catalog-next').disabled = start + 60 >= matches.length;
  }
  function filter() { const term=q('#catalog-search').value.trim().toLocaleLowerCase(), kind=q('#catalog-kind').value; matches=all.filter(c=>(!term || String(c.id)===term || c.name.toLocaleLowerCase().includes(term)) && (!kind || c.type.includes(kind))); page=0; render() }
  q('#catalog-search').oninput=filter; q('#catalog-kind').onchange=filter;
  q('#catalog-prev').onclick=()=>{ page--;render() }; q('#catalog-next').onclick=()=>{ page++;render() };
  q('#catalog-list').onclick=e=>{const b=e.target.closest('[data-id]');if(b)show(all.find(c=>c.id===Number(b.dataset.id)))};
  try {
    const [catalog, classic] = await Promise.all([fetch('/catalog-data.json'),fetch('/cards-data.json')]);
    if(!catalog.ok || !classic.ok) throw Error('Không tải được dữ liệu lá bài.');
    all=await catalog.json(); playable=new Set((await classic.json()).map(c=>c.id)); filter();
  } catch(e) { q('#catalog-total').textContent=e.message; }
}
