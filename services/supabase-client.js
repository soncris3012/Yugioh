import { getCloudConfig, loadRuntimeDefaults } from './config.js';

let client = null;
let clientSig = '';
let authSubscription = null;

async function loadSdk() {
  return typeof window === 'undefined'
    ? await import('@supabase/supabase-js')
    : await import('/vendor/supabase-js.js');
}

export async function getSupabaseClient() {
  await loadRuntimeDefaults();
  const cfg = getCloudConfig();
  if (!cfg.supabaseUrl || !cfg.supabaseKey) {
    client = null;
    clientSig = '';
    return null;
  }
  const sig = `${cfg.supabaseUrl}|${cfg.supabaseKey}`;
  if (client && clientSig === sig) return client;
  const { createClient } = await loadSdk();
  client = createClient(cfg.supabaseUrl, cfg.supabaseKey, {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: true
    }
  });
  clientSig = sig;
  return client;
}

export async function isSupabaseReady() {
  const sb = await getSupabaseClient();
  return Boolean(sb);
}

export async function getCurrentSession() {
  const sb = await getSupabaseClient();
  if (!sb) return null;
  const { data, error } = await sb.auth.getSession();
  if (error) return null;
  return data.session || null;
}

export async function subscribeAuthChanges(callback) {
  const sb = await getSupabaseClient();
  if (authSubscription) {
    authSubscription.unsubscribe();
    authSubscription = null;
  }
  if (!sb) return () => {};
  const { data } = sb.auth.onAuthStateChange((event, session) => {
    callback(event, session);
  });
  authSubscription = data.subscription;
  return () => {
    authSubscription?.unsubscribe();
    authSubscription = null;
  };
}

export async function signUpAccount({ email, password, username }) {
  const sb = await getSupabaseClient();
  if (!sb) throw new Error('Hệ thống tài khoản chưa sẵn sàng. Vui lòng thử lại sau.');
  const cleanName = String(username || '').trim().slice(0, 24);
  if (cleanName.length < 2) throw new Error('Tên Duelist phải dài từ 2–24 ký tự.');
  const redirectOrigin = typeof window !== 'undefined' ? window.location?.origin : undefined;
  const { data, error } = await sb.auth.signUp({
    email: String(email || '').trim(),
    password,
    options: {
      data: { username: cleanName },
      ...(redirectOrigin ? { emailRedirectTo: redirectOrigin } : {})
    }
  });
  if (error) throw new Error(translateAuthError(error.message));
  return data;
}

export async function signInAccount({ email, password }) {
  const sb = await getSupabaseClient();
  if (!sb) throw new Error('Hệ thống tài khoản chưa sẵn sàng. Vui lòng thử lại sau.');
  const { data, error } = await sb.auth.signInWithPassword({
    email: String(email || '').trim(),
    password
  });
  if (error) throw new Error(translateAuthError(error.message));
  return data;
}

export async function signOutAccount() {
  const sb = await getSupabaseClient();
  if (!sb) return;
  await sb.auth.signOut();
}

export function translateAuthError(msg = '') {
  if (/Invalid login credentials/i.test(msg)) return 'Email hoặc mật khẩu chưa đúng.';
  if (/Email not confirmed/i.test(msg)) return 'Email chưa được xác nhận. Vui lòng kiểm tra hộp thư (hoặc tắt Confirm email trong Supabase Dashboard).';
  if (/User already registered/i.test(msg)) return 'Email này đã được đăng ký.';
  if (/Password should be at least/i.test(msg)) return 'Mật khẩu cần tối thiểu 6 ký tự.';
  if (/rate limit|too many requests|only request this after/i.test(msg)) return 'Gửi email xác nhận quá nhanh. Vui lòng đợi ít phút hoặc tắt Confirm email trong Supabase.';
  if (/Error sending confirmation email/i.test(msg)) return 'Máy chủ chưa gửi được email xác nhận. Hãy tắt Confirm email trong Supabase Authentication -> Email để đăng ký vào chơi ngay.';
  if (/Unable to validate email address|invalid format/i.test(msg)) return 'Địa chỉ email không hợp lệ.';
  return msg || 'Không thể xác thực tài khoản.';
}

/** Load or lazily create the player's ygo_profiles row with unique username collision retry. */
export async function ensureUserProfileRecord(sb, user) {
  if (!sb || !user?.id) return null;
  const cols = 'id, username, avatar_url, elo, wins, losses, created_at';
  const { data, error } = await sb
    .from('ygo_profiles')
    .select(cols)
    .eq('id', user.id)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (data) return data;

  const rawBase = String(user.user_metadata?.username || user.email?.split('@')[0] || 'Duelist').trim().slice(0, 24);
  const baseName = rawBase.length >= 2 ? rawBase : 'Duelist';
  const attempt = await sb
    .from('ygo_profiles')
    .upsert({ id: user.id, username: baseName }, { onConflict: 'id' })
    .select(cols)
    .single();
  if (!attempt.error) return attempt.data;

  if (attempt.error.code === '23505' || /duplicate|unique/i.test(attempt.error.message)) {
    const uniqueName = `${baseName.slice(0, 18)}_${String(user.id).replace(/-/g, '').slice(0, 5)}`;
    const retry = await sb
      .from('ygo_profiles')
      .upsert({ id: user.id, username: uniqueName }, { onConflict: 'id' })
      .select(cols)
      .single();
    if (!retry.error) return retry.data;
    throw new Error(retry.error.message);
  }
  throw new Error(attempt.error.message);
}

export async function fetchMyProfile(user) {
  const sb = await getSupabaseClient();
  return ensureUserProfileRecord(sb, user);
}

export async function updateMyUsername(userId, username) {
  const sb = await getSupabaseClient();
  if (!sb || !userId) throw new Error('Chưa đăng nhập.');
  const clean = String(username || '').trim().slice(0, 24);
  if (clean.length < 2) throw new Error('Tên Duelist tối thiểu 2 ký tự.');
  const { data, error } = await sb
    .from('ygo_profiles')
    .update({ username: clean })
    .eq('id', userId)
    .select('id, username, avatar_url, elo, wins, losses')
    .single();
  if (error) throw new Error(/unique/i.test(error.message) ? 'Tên Duelist này đã có người dùng.' : error.message);
  return data;
}

export async function listMyCloudDecks(userId) {
  const sb = await getSupabaseClient();
  if (!sb || !userId) return [];
  const { data, error } = await sb
    .from('ygo_decks')
    .select('id, user_id, deck_name, cards_json, is_active, updated_at')
    .eq('user_id', userId)
    .order('is_active', { ascending: false })
    .order('updated_at', { ascending: false });
  if (error) throw new Error(error.message);
  return data || [];
}

export async function saveCloudDeck({ id = null, userId, name, main, extra = [], side = [], isActive = true }) {
  const sb = await getSupabaseClient();
  if (!sb || !userId) return null;
  const payload = {
    user_id: userId,
    deck_name: String(name || 'Bộ bài của tôi').trim().slice(0, 45) || 'Bộ bài của tôi',
    cards_json: { main, extra, side },
    is_active: Boolean(isActive)
  };
  const query = id
    ? sb.from('ygo_decks').update(payload).eq('id', id).eq('user_id', userId)
    : sb.from('ygo_decks').insert(payload);
  const { data, error } = await query.select('id, deck_name, cards_json, is_active, updated_at').single();
  if (error) throw new Error(error.message);
  return data;
}

export async function activateCloudDeck(userId, deckId) {
  const sb = await getSupabaseClient();
  if (!sb || !userId || !deckId) return null;
  const { data, error } = await sb
    .from('ygo_decks')
    .update({ is_active: true })
    .eq('id', deckId)
    .eq('user_id', userId)
    .select('id, deck_name, cards_json, is_active, updated_at')
    .single();
  if (error) throw new Error(error.message);
  return data;
}

export async function deleteCloudDeck(userId, deckId) {
  const sb = await getSupabaseClient();
  if (!sb || !userId || !deckId) return;
  const { error } = await sb
    .from('ygo_decks')
    .delete()
    .eq('id', deckId)
    .eq('user_id', userId);
  if (error) throw new Error(error.message);
}

export async function fetchLeaderboard(limit = 10) {
  const sb = await getSupabaseClient();
  if (!sb) return [];
  const { data, error } = await sb
    .from('ygo_profiles')
    .select('id, username, elo, wins, losses')
    .order('elo', { ascending: false })
    .order('wins', { ascending: false })
    .limit(limit);
  if (error) return [];
  return data || [];
}

export async function fetchMatchHistory(userId, limit = 12) {
  const sb = await getSupabaseClient();
  if (!sb || !userId) return [];
  const { data, error } = await sb
    .from('ygo_matches')
    .select('id, room_code, player1_id, player2_id, mode, winner_id, player1_elo_delta, player2_elo_delta, turn_count, created_at')
    .or(`player1_id.eq.${userId},player2_id.eq.${userId}`)
    .order('created_at', { ascending: false })
    .limit(limit);
  if (error) return [];
  return data || [];
}
