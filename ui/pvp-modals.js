import {
  clearCloudOverrides,
  getCloudConfig,
  saveCloudConfig
} from '../services/config.js';
import {
  activateCloudDeck,
  deleteCloudDeck,
  fetchLeaderboard,
  fetchMatchHistory,
  fetchMyProfile,
  listMyCloudDecks,
  signInAccount,
  signOutAccount,
  signUpAccount,
  updateMyUsername
} from '../services/supabase-client.js';
import { MATCH_MODES } from '../shared/contracts.js';
import { OnlineSocketAdapter } from '../transports/online-socket-adapter.js';

const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function createOverlay(label) {
  document.querySelectorAll('.cloud-overlay').forEach(el => el.remove());
  const root = document.createElement('div');
  root.className = 'modal cloud-overlay';
  root.innerHTML = `<section class="modal-body cloud-modal" role="dialog" aria-modal="true" aria-label="${esc(label)}"></section>`;
  document.body.append(root);
  return { root, body: root.querySelector('.cloud-modal') };
}

export function openCloudSettingsModal({ onSaved } = {}) {
  const { root, body } = createOverlay('Cấu hình Supabase & Server PvP');
  const cfg = getCloudConfig();
  body.innerHTML = `
    <button class="close" aria-label="Đóng">×</button>
    <span class="eyebrow">CẤU HÌNH KẾT NỐI</span>
    <h2>Supabase &amp; PvP Server</h2>
    <p class="cloud-sub">Nhập thông số Project Supabase (Auth + DB) và URL Server Node.js Socket.IO. Lưu trong trình duyệt hoặc qua <code>runtime-config.json</code>.</p>
    <form class="cloud-form" id="cfg-form">
      <label>Supabase Project URL
        <input id="cfg-url" type="url" placeholder="https://xxxxx.supabase.co" value="${esc(cfg.supabaseUrl)}">
      </label>
      <label>Supabase Publishable / Anon Key
        <input id="cfg-key" type="text" placeholder="sb_publishable_... hoặc eyJ..." value="${esc(cfg.supabaseKey)}">
      </label>
      <label>Server PvP URL (Node.js + Socket.IO)
        <input id="cfg-pvp" type="url" placeholder="http://localhost:3001 hoặc https://your-pvp.onrender.com" value="${esc(cfg.pvpServerUrl)}">
      </label>
      <div class="cloud-status" id="cfg-status"></div>
      <div class="cloud-actions">
        <button type="submit" class="btn-battle">LƯU CẤU HÌNH</button>
        <button type="button" class="btn-cyber" id="cfg-ping">KIỂM TRA SERVER</button>
        <button type="button" class="btn-cyber" id="cfg-reset">MẶC ĐỊNH</button>
      </div>
    </form>
  `;
  const close = () => root.remove();
  body.querySelector('.close').onclick = close;
  root.onclick = e => { if (e.target === root) close(); };

  const status = msg => { body.querySelector('#cfg-status').textContent = msg; };

  body.querySelector('#cfg-ping').onclick = async () => {
    const pvpUrl = body.querySelector('#cfg-pvp').value.trim().replace(/\/+$/, '');
    if (!pvpUrl) { status('Chưa nhập URL Server PvP.'); return; }
    status('Đang kiểm tra /health...');
    try {
      const r = await fetch(`${pvpUrl}/health`, { signal: AbortSignal.timeout(5000) });
      const data = await r.json();
      status(r.ok && data.ok
        ? `Server OK · Phòng: ${data.rooms ?? 0} · Hàng đợi: ${data.queued ?? 0} · Supabase Auth: ${data.supabaseAuthConfigured ? 'Đã bật' : 'Chế độ Dev/Chưa cấu hình'}`
        : 'Server phản hồi lỗi.');
    } catch {
      status('Không kết nối được Server PvP. Kiểm tra đã chạy npm run server hoặc URL deploy chưa.');
    }
  };

  body.querySelector('#cfg-reset').onclick = () => {
    const next = clearCloudOverrides();
    body.querySelector('#cfg-url').value = next.supabaseUrl;
    body.querySelector('#cfg-key').value = next.supabaseKey;
    body.querySelector('#cfg-pvp').value = next.pvpServerUrl;
    status('Đã đặt lại cấu hình mặc định.');
    onSaved?.(next);
  };

  body.querySelector('#cfg-form').onsubmit = e => {
    e.preventDefault();
    const next = saveCloudConfig({
      supabaseUrl: body.querySelector('#cfg-url').value,
      supabaseKey: body.querySelector('#cfg-key').value,
      pvpServerUrl: body.querySelector('#cfg-pvp').value
    });
    window.dispatchEvent(new CustomEvent('yugioh-cloud-config-updated'));
    status('Đã lưu cấu hình.');
    onSaved?.(next);
    setTimeout(close, 300);
  };
}

export async function openAuthModal({
  session,
  profile,
  onAuthUpdated,
  onOpenDeckEditor,
  onSyncDeckToLocal
} = {}) {
  const { root, body } = createOverlay('Tài khoản Duelist');
  const close = () => root.remove();

  async function renderSignedOut(mode = 'login', errMsg = '') {
    const cfg = getCloudConfig();
    const configured = Boolean(cfg.supabaseUrl && cfg.supabaseKey);
    body.innerHTML = `
      <button class="close" aria-label="Đóng">×</button>
      <span class="eyebrow">DUELIST ACCOUNT · SUPABASE AUTH</span>
      <h2>${mode === 'register' ? 'Đăng ký Duelist' : 'Đăng nhập Duelist'}</h2>
      <div class="cloud-tabs">
        <button type="button" class="${mode === 'login' ? 'active' : ''}" data-auth-tab="login">Đăng nhập</button>
        <button type="button" class="${mode === 'register' ? 'active' : ''}" data-auth-tab="register">Đăng ký</button>
        <button type="button" data-open-settings>⚙ Cấu hình</button>
      </div>
      ${!configured ? `
        <div class="cloud-warn">
          Chưa cấu hình Supabase URL &amp; Key. Bấm <b>⚙ Cấu hình</b> để kết nối Project Supabase của bạn (hoặc xem file <code>supabase/README.md</code>).
        </div>
      ` : ''}
      <form class="cloud-form" id="auth-form">
        ${mode === 'register' ? `
          <label>Tên Duelist (hiển thị trong trận &amp; BXH)
            <input id="auth-username" required minlength="2" maxlength="24" placeholder="VD: YugiMuto99">
          </label>
        ` : ''}
        <label>Email
          <input id="auth-email" type="email" required placeholder="duelist@example.com">
        </label>
        <label>Mật khẩu (tối thiểu 6 ký tự)
          <input id="auth-password" type="password" required minlength="6" placeholder="••••••••">
        </label>
        <div class="cloud-status error" id="auth-msg">${esc(errMsg)}</div>
        <div class="cloud-actions">
          <button type="submit" class="btn-battle" ${!configured ? 'disabled' : ''}>${mode === 'register' ? 'TẠO TÀI KHOẢN' : 'ĐĂNG NHẬP'}</button>
        </div>
      </form>
    `;
    body.querySelector('.close').onclick = close;
    root.onclick = e => { if (e.target === root) close(); };
    body.querySelectorAll('[data-auth-tab]').forEach(b => {
      b.onclick = () => renderSignedOut(b.dataset.authTab);
    });
    body.querySelector('[data-open-settings]').onclick = () => {
      openCloudSettingsModal({ onSaved: () => renderSignedOut(mode) });
    };
    body.querySelector('#auth-form').onsubmit = async e => {
      e.preventDefault();
      const msgEl = body.querySelector('#auth-msg');
      msgEl.className = 'cloud-status';
      msgEl.textContent = mode === 'register' ? 'Đang tạo tài khoản...' : 'Đang đăng nhập...';
      try {
        const email = body.querySelector('#auth-email').value;
        const password = body.querySelector('#auth-password').value;
        if (mode === 'register') {
          const username = body.querySelector('#auth-username').value;
          const data = await signUpAccount({ email, password, username });
          if (!data.session) {
            msgEl.textContent = 'Đăng ký thành công! Vui lòng xác nhận Email rồi đăng nhập (hoặc tắt Confirm Email trong Supabase Auth).';
            return;
          }
        } else {
          await signInAccount({ email, password });
        }
        await onAuthUpdated?.();
        close();
      } catch (err) {
        msgEl.className = 'cloud-status error';
        msgEl.textContent = err.message;
      }
    };
  }

  async function renderSignedIn(tab = 'profile') {
    const activeProfile = profile || await fetchMyProfile(session.user).catch(() => null) || {
      id: session.user.id,
      username: session.user.email?.split('@')[0] || 'Duelist',
      elo: 1000,
      wins: 0,
      losses: 0
    };
    const [cloudDecks, leaderboard, matches] = await Promise.all([
      listMyCloudDecks(session.user.id).catch(() => []),
      tab === 'rank' ? fetchLeaderboard(10) : Promise.resolve([]),
      tab === 'history' ? fetchMatchHistory(session.user.id, 10) : Promise.resolve([])
    ]);
    const total = (activeProfile.wins || 0) + (activeProfile.losses || 0);
    const winrate = total ? Math.round(((activeProfile.wins || 0) / total) * 100) : 0;

    body.innerHTML = `
      <button class="close" aria-label="Đóng">×</button>
      <span class="eyebrow">HỒ SƠ DUELIST · SUPABASE</span>
      <div class="profile-summary">
        <div>
          <h2>${esc(activeProfile.username)}</h2>
          <small>${esc(session.user.email || '')}</small>
        </div>
        <div class="elo-badge">
          <b>${activeProfile.elo ?? 1000} ELO</b>
          <span>${activeProfile.wins ?? 0}W - ${activeProfile.losses ?? 0}L (${winrate}%)</span>
        </div>
      </div>

      <div class="cloud-tabs">
        <button type="button" class="${tab === 'profile' ? 'active' : ''}" data-acc-tab="profile">Bộ bài Cloud (${cloudDecks.length})</button>
        <button type="button" class="${tab === 'rank' ? 'active' : ''}" data-acc-tab="rank">Bảng xếp hạng</button>
        <button type="button" class="${tab === 'history' ? 'active' : ''}" data-acc-tab="history">Lịch sử đấu</button>
        <button type="button" data-open-settings>⚙ Server</button>
      </div>

      ${tab === 'profile' ? `
        <form class="inline-rename" id="rename-form">
          <input id="rename-input" minlength="2" maxlength="24" value="${esc(activeProfile.username)}" aria-label="Đổi tên Duelist">
          <button type="submit" class="btn-cyber">Đổi tên</button>
          <button type="button" class="btn-cyber" id="acc-open-studio">Mở Deck Studio</button>
        </form>
        <div class="cloud-list">
          ${cloudDecks.map(d => `
            <div class="cloud-row ${d.is_active ? 'active' : ''}">
              <div>
                <b>${esc(d.deck_name)} ${d.is_active ? '★' : ''}</b>
                <small>Main ${(d.cards_json?.main || []).length} · Extra ${(d.cards_json?.extra || []).length} · Side ${(d.cards_json?.side || []).length}</small>
              </div>
              <div class="cloud-row-btns">
                ${!d.is_active ? `<button type="button" class="btn-cyber" data-use-deck="${esc(d.id)}">Chọn</button>` : '<span class="tag-ok">Đang dùng</span>'}
                <button type="button" class="btn-attack" data-del-deck="${esc(d.id)}">Xóa</button>
              </div>
            </div>
          `).join('') || '<p class="cloud-empty">Chưa có bộ bài nào trên Cloud. Mở Deck Studio và bấm Lưu bộ bài để đồng bộ lên tài khoản!</p>'}
        </div>
      ` : tab === 'rank' ? `
        <div class="cloud-list">
          ${leaderboard.map((row, idx) => `
            <div class="cloud-row ${row.id === session.user.id ? 'active' : ''}">
              <div><b>#${idx + 1} · ${esc(row.username)}</b><small>${row.wins}W - ${row.losses}L</small></div>
              <strong class="elo-num">${row.elo} ELO</strong>
            </div>
          `).join('') || '<p class="cloud-empty">Chưa có dữ liệu bảng xếp hạng.</p>'}
        </div>
      ` : `
        <div class="cloud-list">
          ${matches.map(m => {
            const won = m.winner_id === session.user.id;
            const delta = m.player1_id === session.user.id ? m.player1_elo_delta : m.player2_elo_delta;
            const sign = delta > 0 ? `+${delta}` : `${delta}`;
            return `
              <div class="cloud-row">
                <div>
                  <b>${won ? 'THẮNG' : 'THUA'} · ${esc(m.mode.toUpperCase())}${m.room_code ? ` (${esc(m.room_code)})` : ''}</b>
                  <small>${m.turn_count} lượt · ${new Date(m.created_at).toLocaleString('vi-VN')}</small>
                </div>
                <strong class="${delta >= 0 ? 'tag-ok' : 'tag-lose'}">${sign} ELO</strong>
              </div>
            `;
          }).join('') || '<p class="cloud-empty">Bạn chưa hoàn thành trận đấu online nào.</p>'}
        </div>
      `}

      <div class="cloud-status" id="acc-msg"></div>
      <div class="cloud-actions">
        <button type="button" class="btn-attack" id="acc-logout">ĐĂNG XUẤT</button>
      </div>
    `;

    body.querySelector('.close').onclick = close;
    root.onclick = e => { if (e.target === root) close(); };
    body.querySelectorAll('[data-acc-tab]').forEach(b => {
      b.onclick = () => renderSignedIn(b.dataset.accTab);
    });
    body.querySelector('[data-open-settings]').onclick = () => {
      openCloudSettingsModal({ onSaved: () => renderSignedIn(tab) });
    };
    body.querySelector('#acc-logout').onclick = async () => {
      await signOutAccount();
      await onAuthUpdated?.();
      close();
    };
    body.querySelector('#acc-open-studio')?.addEventListener('click', () => {
      close();
      onOpenDeckEditor?.();
    });
    body.querySelector('#rename-form')?.addEventListener('submit', async e => {
      e.preventDefault();
      const msg = body.querySelector('#acc-msg');
      try {
        profile = await updateMyUsername(session.user.id, body.querySelector('#rename-input').value);
        await onAuthUpdated?.();
        msg.textContent = 'Đã cập nhật tên Duelist.';
        renderSignedIn('profile');
      } catch (err) {
        msg.textContent = err.message;
      }
    });
    body.querySelectorAll('[data-use-deck]').forEach(b => {
      b.onclick = async () => {
        const picked = cloudDecks.find(d => d.id === b.dataset.useDeck);
        await activateCloudDeck(session.user.id, b.dataset.useDeck);
        if (picked) onSyncDeckToLocal?.(picked);
        await onAuthUpdated?.();
        renderSignedIn('profile');
      };
    });
    body.querySelectorAll('[data-del-deck]').forEach(b => {
      b.onclick = async () => {
        await deleteCloudDeck(session.user.id, b.dataset.delDeck);
        renderSignedIn('profile');
      };
    });
  }

  if (session?.user) await renderSignedIn('profile');
  else await renderSignedOut('login');
}

export async function openPvpLobbyModal({
  session,
  profile,
  getActiveDeck,
  onStartPvpDuel,
  onStartBotMatch,
  onOpenAuth
} = {}) {
  const { root, body } = createOverlay('Sảnh Đấu PvP Online');
  const cfg = getCloudConfig();
  const isLocalHost = ['localhost', '127.0.0.1'].includes(window.location.hostname);

  let tab = 'private'; // 'private' | 'ranked'
  let adapter = null;
  let unbindLobby = null;
  let room = null;
  let searching = false;
  let searchSeconds = 0;
  let searchTimer = null;
  let statusMsg = '';
  let handedOff = false;

  const myUserId = () => profile?.id || session?.user?.id || null;
  let devGuestId = sessionStorage.getItem('yugioh-dev-guest-id') || `guest_${Math.random().toString(36).slice(2, 8)}`;

  function stopSearchTimer() {
    clearInterval(searchTimer);
    searchTimer = null;
  }

  function closeLobby() {
    stopSearchTimer();
    if (!handedOff && adapter) {
      if (searching) adapter.cancelMatch().catch(() => {});
      if (room) adapter.leaveRoom().catch(() => {});
      adapter.destroy();
      adapter = null;
    }
    unbindLobby?.();
    unbindLobby = null;
    root.remove();
  }

  async function ensureConnected({ useDevGuest = false } = {}) {
    if (adapter?.connected) return adapter;
    const latestCfg = getCloudConfig();
    if (!latestCfg.pvpServerUrl) {
      throw new Error('Chưa cấu hình URL Server PvP (Node.js + Socket.IO).');
    }
    let token = session?.access_token || '';
    let userMeta = {
      username: profile?.username || session?.user?.email?.split('@')[0] || 'Duelist',
      elo: profile?.elo ?? 1000
    };
    if (!token && useDevGuest && isLocalHost) {
      sessionStorage.setItem('yugioh-dev-guest-id', devGuestId);
      const guestName = `Duelist_${devGuestId.slice(-4)}`;
      token = `dev:${devGuestId}:${guestName}`;
      userMeta = { username: guestName, elo: 1000 };
    }
    if (!token) {
      throw new Error('Vui lòng đăng nhập tài khoản để đấu PvP.');
    }

    const deck = getActiveDeck();
    adapter = new OnlineSocketAdapter({
      serverUrl: latestCfg.pvpServerUrl,
      token,
      profile: userMeta,
      deck,
      mode: tab === 'ranked' ? MATCH_MODES.RANKED : MATCH_MODES.PRIVATE
    });
    unbindLobby = adapter.onLobbyEvent(({ type, payload }) => {
      if (type === 'room_updated') {
        room = payload;
        statusMsg = '';
        renderLobby();
      } else if (type === 'match_found') {
        searching = false;
        stopSearchTimer();
        room = payload;
        statusMsg = `Đã tìm thấy đối thủ! Phòng ${payload.roomId}...`;
        renderLobby();
      } else if (type === 'match_started') {
        handedOff = true;
        stopSearchTimer();
        unbindLobby?.();
        unbindLobby = null;
        root.remove();
        onStartPvpDuel?.({ adapter, ...payload });
      } else if (type === 'error') {
        statusMsg = payload.message;
        renderLobby();
      }
    });
    await adapter.connect();
    return adapter;
  }

  function renderLobby() {
    const deck = getActiveDeck();
    const myId = myUserId() || devGuestId;
    const mySeat = room?.players?.find(p => p.userId === myId || (adapter?.connected && room.players.length === 1)) || null;
    const isHost = Boolean(room && mySeat && room.players[0]?.userId === mySeat.userId);
    const bothReady = Boolean(room && room.players.length === 2 && room.players.every(p => p.ready));
    const eloRangeText = searchSeconds > 25 ? 'Toàn Server (Không giới hạn ELO)' : searchSeconds > 10 ? '±250 ELO' : '±100 ELO';

    body.innerHTML = `
      <button class="close" aria-label="Đóng">×</button>
      <span class="eyebrow">PVP REALTIME · SOCKET.IO SERVER</span>
      <div class="profile-summary">
        <div>
          <h2>Sảnh Đấu Online</h2>
          <small>Bộ bài đang dùng: <b>${esc(deck.name)}</b> (${deck.main.length} + ${deck.extra.length})</small>
        </div>
        <div class="elo-badge">
          <b>${profile ? `${profile.elo} ELO` : (session ? '1000 ELO' : 'Chưa đăng nhập')}</b>
          <span>${esc(profile?.username || session?.user?.email || (isLocalHost ? 'Khách Localhost' : 'Guest'))}</span>
        </div>
      </div>

      ${!session && !adapter?.connected ? `
        <div class="cloud-warn">
          <p>Đăng nhập Supabase để lưu ELO, lịch sử trận và đồng bộ bộ bài khi đấu PvP.</p>
          <div class="cloud-actions" style="margin-top:8px;">
            <button type="button" class="btn-battle" id="pvp-login">ĐĂNG NHẬP NGAY</button>
            ${isLocalHost ? `<button type="button" class="btn-cyber" id="pvp-dev-guest">TEST CỤC BỘ (DEV GUEST)</button>` : ''}
            <button type="button" class="btn-cyber" id="pvp-cfg">⚙ SERVER PVP</button>
          </div>
        </div>
      ` : ''}

      <div class="cloud-tabs">
        <button type="button" class="${tab === 'private' ? 'active' : ''}" data-pvp-tab="private" ${searching ? 'disabled' : ''}>Đấu Mã Phòng</button>
        <button type="button" class="${tab === 'ranked' ? 'active' : ''}" data-pvp-tab="ranked" ${room ? 'disabled' : ''}>Đấu Ngẫu Nhiên (ELO)</button>
        <button type="button" id="pvp-cfg-tab">⚙ Server</button>
      </div>

      ${tab === 'private' ? (
        room ? `
          <div class="room-box">
            <div class="room-code-bar">
              <div><small>MÃ PHÒNG</small><strong class="room-code">${esc(room.roomId)}</strong></div>
              <button type="button" class="btn-cyber" id="room-copy">Sao chép mã</button>
            </div>
            <div class="room-seats">
              ${[0, 1].map(idx => {
                const seat = room.players[idx];
                if (!seat) return `<div class="seat-card empty"><small>VỊ TRÍ ${idx + 1}</small><b>Đang chờ đối thủ nhập mã…</b></div>`;
                return `
                  <div class="seat-card ${seat.ready ? 'ready' : ''}">
                    <small>${idx === 0 ? 'CHỦ PHÒNG' : 'ĐỐI THỦ'} · ${seat.elo} ELO</small>
                    <b>${esc(seat.username)}</b>
                    <span>${esc(seat.deckName)} (${seat.deckCount}+${seat.extraCount})</span>
                    <em class="${seat.ready ? 'tag-ok' : ''}">${seat.ready ? '✓ ĐÃ SẴN SÀNG' : 'Đang chuẩn bị'}</em>
                  </div>
                `;
              }).join('')}
            </div>
            <div class="cloud-actions">
              <button type="button" class="btn-cyber" id="room-ready">${mySeat?.ready ? 'HỦY SẴN SÀNG' : 'SẴN SÀNG'}</button>
              ${isHost ? `<button type="button" class="btn-battle" id="room-start" ${bothReady ? '' : 'disabled'}>BẮT ĐẦU TRẬN</button>` : ''}
              <button type="button" class="btn-attack" id="room-leave">RỜI PHÒNG</button>
            </div>
          </div>
        ` : `
          <div class="pvp-split">
            <div class="pvp-card">
              <h3>Tạo phòng riêng</h3>
              <p>Hệ thống sinh mã 6 ký tự (loại bỏ ký tự dễ nhầm 0/O/1/I/L) để gửi cho bạn bè.</p>
              <button type="button" class="btn-battle" id="room-create">TẠO PHÒNG MỚI</button>
            </div>
            <form class="pvp-card" id="room-join-form">
              <h3>Vào phòng bằng mã</h3>
              <input id="room-code-input" maxlength="6" placeholder="VD: K7P9M2" required style="text-transform:uppercase;letter-spacing:.15em;font-weight:700;">
              <button type="submit" class="btn-cyber">VÀO PHÒNG</button>
            </form>
          </div>
        `
      ) : `
        <div class="room-box">
          ${searching ? `
            <div class="queue-status">
              <small>ĐANG TÌM ĐỐI THỦ XẾP HẠNG</small>
              <strong class="queue-timer">${String(Math.floor(searchSeconds / 60)).padStart(2, '0')}:${String(searchSeconds % 60).padStart(2, '0')}</strong>
              <p>Biên độ ghép cặp: <b>${eloRangeText}</b></p>
              <div class="cloud-actions">
                <button type="button" class="btn-attack" id="queue-cancel">HỦY TÌM TRẬN</button>
                ${searchSeconds >= 30 ? `<button type="button" class="btn-battle" id="queue-bot">ĐẤU NGAY VỚI BOT YGOMASTER</button>` : ''}
              </div>
            </div>
          ` : `
            <p class="cloud-sub">Hàng đợi ghép trận tự động theo ELO: 0–10s (±100 ELO), 11–25s (±250 ELO), trên 25s mở rộng toàn server.</p>
            <div class="cloud-actions">
              <button type="button" class="btn-battle" id="queue-find">TÌM TRẬN NGẪU NHIÊN</button>
            </div>
          `}
        </div>
      `}

      <div class="cloud-status ${statusMsg ? 'error' : ''}" id="pvp-msg">${esc(statusMsg)}</div>
      <small class="cloud-foot">Server PvP hiện tại: <code>${esc(cfg.pvpServerUrl || 'Chưa thiết lập')}</code></small>
    `;

    body.querySelector('.close').onclick = closeLobby;
    root.onclick = e => { if (e.target === root) closeLobby(); };
    body.querySelector('#pvp-login')?.addEventListener('click', () => { closeLobby(); onOpenAuth?.(); });
    body.querySelector('#pvp-cfg')?.addEventListener('click', () => openCloudSettingsModal({ onSaved: renderLobby }));
    body.querySelector('#pvp-cfg-tab')?.addEventListener('click', () => openCloudSettingsModal({ onSaved: renderLobby }));
    body.querySelector('#pvp-dev-guest')?.addEventListener('click', async () => {
      try {
        await ensureConnected({ useDevGuest: true });
        statusMsg = 'Đã kết nối PvP cục bộ (Dev Guest).';
        renderLobby();
      } catch (err) {
        statusMsg = err.message;
        renderLobby();
      }
    });

    body.querySelectorAll('[data-pvp-tab]').forEach(b => {
      b.onclick = () => { tab = b.dataset.pvpTab; statusMsg = ''; renderLobby(); };
    });

    body.querySelector('#room-create')?.addEventListener('click', async () => {
      try {
        const sock = await ensureConnected({ useDevGuest: !session && isLocalHost });
        room = await sock.createRoom(getActiveDeck());
        statusMsg = '';
        renderLobby();
      } catch (err) {
        statusMsg = err.message;
        renderLobby();
      }
    });

    body.querySelector('#room-join-form')?.addEventListener('submit', async e => {
      e.preventDefault();
      try {
        const code = body.querySelector('#room-code-input').value.trim().toUpperCase();
        const sock = await ensureConnected({ useDevGuest: !session && isLocalHost });
        room = await sock.joinRoom(code, getActiveDeck());
        statusMsg = '';
        renderLobby();
      } catch (err) {
        statusMsg = err.message;
        renderLobby();
      }
    });

    body.querySelector('#room-copy')?.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(room.roomId);
        statusMsg = `Đã sao chép mã phòng ${room.roomId}!`;
      } catch {
        statusMsg = `Mã phòng của bạn: ${room.roomId}`;
      }
      renderLobby();
    });

    body.querySelector('#room-ready')?.addEventListener('click', async () => {
      try {
        room = await adapter.setReady(!mySeat?.ready, getActiveDeck());
        renderLobby();
      } catch (err) {
        statusMsg = err.message;
        renderLobby();
      }
    });

    body.querySelector('#room-start')?.addEventListener('click', async () => {
      try {
        await adapter.startMatch(room.roomId);
      } catch (err) {
        statusMsg = err.message;
        renderLobby();
      }
    });

    body.querySelector('#room-leave')?.addEventListener('click', async () => {
      try {
        await adapter.leaveRoom();
        room = null;
        renderLobby();
      } catch (err) {
        statusMsg = err.message;
        renderLobby();
      }
    });

    body.querySelector('#queue-find')?.addEventListener('click', async () => {
      try {
        const sock = await ensureConnected({ useDevGuest: !session && isLocalHost });
        await sock.findMatch(getActiveDeck());
        searching = true;
        searchSeconds = 0;
        statusMsg = '';
        stopSearchTimer();
        searchTimer = setInterval(() => {
          searchSeconds += 1;
          if (root.isConnected && tab === 'ranked' && searching) renderLobby();
        }, 1000);
        renderLobby();
      } catch (err) {
        statusMsg = err.message;
        renderLobby();
      }
    });

    body.querySelector('#queue-cancel')?.addEventListener('click', async () => {
      try {
        await adapter?.cancelMatch();
      } finally {
        searching = false;
        stopSearchTimer();
        renderLobby();
      }
    });

    body.querySelector('#queue-bot')?.addEventListener('click', async () => {
      try { await adapter?.cancelMatch(); } catch {}
      closeLobby();
      onStartBotMatch?.();
    });
  }

  renderLobby();
}
