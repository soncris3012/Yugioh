import { createClient } from '@supabase/supabase-js';
import { STARTER, validateFullDeck } from '../duel-core.js';

/**
 * Verifies Supabase JWT tokens and syncs profiles, decks, and match records authoritatively.
 * Supports explicit opt-in guest tokens ONLY when allowDevGuestAuth === true (tests/local dev).
 */
export function createSupabaseBackend({
  supabaseUrl = process.env.SUPABASE_URL || '',
  serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY || '',
  publishableKey = process.env.SUPABASE_PUBLISHABLE_KEY || process.env.SUPABASE_ANON_KEY || '',
  allowDevGuestAuth = process.env.ALLOW_DEV_GUEST_AUTH === '1',
  cards
} = {}) {
  const adminKey = serviceRoleKey || publishableKey;
  const admin = supabaseUrl && adminKey
    ? createClient(supabaseUrl, adminKey, { auth: { persistSession: false, autoRefreshToken: false } })
    : null;
  const devProfiles = new Map();

  function sanitizeDeck(deckPayload) {
    const fallback = { name: 'Khởi đầu', main: [...STARTER], extra: [], side: [] };
    if (!deckPayload || !Array.isArray(deckPayload.main)) return fallback;
    const candidate = {
      name: String(deckPayload.name || deckPayload.deck_name || 'Bộ bài').trim().slice(0, 45) || 'Bộ bài',
      main: deckPayload.main.map(Number).filter(Boolean),
      extra: Array.isArray(deckPayload.extra) ? deckPayload.extra.map(Number).filter(Boolean) : [],
      side: Array.isArray(deckPayload.side) ? deckPayload.side.map(Number).filter(Boolean) : []
    };
    if (!cards) return candidate.main.length >= 40 ? candidate : fallback;
    return validateFullDeck(candidate, cards).length === 0 ? candidate : fallback;
  }

  async function resolveUser(token, handshakePayload = {}) {
    const cleanToken = String(token || '').trim();
    if (allowDevGuestAuth && cleanToken.startsWith('dev:')) {
      const [, rawId = '', rawName = ''] = cleanToken.split(':');
      const id = rawId.trim() || `guest_${Math.random().toString(36).slice(2, 10)}`;
      if (!devProfiles.has(id)) {
        devProfiles.set(id, {
          userId: id,
          username: (rawName || handshakePayload.username || id).trim().slice(0, 24) || 'Duelist',
          avatarUrl: null,
          elo: Number(handshakePayload.elo) || 1000,
          wins: 0,
          losses: 0,
          isGuest: true
        });
      }
      const profile = devProfiles.get(id);
      return {
        ...profile,
        deck: sanitizeDeck(handshakePayload.deck)
      };
    }

    if (!admin) {
      throw new Error('Server chưa cấu hình SUPABASE_URL / key để xác thực JWT.');
    }
    if (!cleanToken) {
      throw new Error('Thiếu JWT access_token. Vui lòng đăng nhập lại.');
    }

    const { data: userData, error: authErr } = await admin.auth.getUser(cleanToken);
    if (authErr || !userData?.user) {
      throw new Error('Phiên đăng nhập không hợp lệ hoặc đã hết hạn.');
    }
    const uid = userData.user.id;

    let { data: profile } = await admin
      .from('ygo_profiles')
      .select('id, username, avatar_url, elo, wins, losses')
      .eq('id', uid)
      .maybeSingle();

    if (!profile) {
      const fallbackName = String(
        userData.user.user_metadata?.username
        || userData.user.email?.split('@')[0]
        || `Duelist_${uid.slice(0, 5)}`
      ).trim().slice(0, 24);
      const { data: inserted } = await admin
        .from('ygo_profiles')
        .upsert({ id: uid, username: fallbackName }, { onConflict: 'id' })
        .select('id, username, avatar_url, elo, wins, losses')
        .maybeSingle();
      profile = inserted || { id: uid, username: fallbackName, avatar_url: null, elo: 1000, wins: 0, losses: 0 };
    }

    let deck = null;
    if (handshakePayload.deck) {
      deck = sanitizeDeck(handshakePayload.deck);
    } else {
      const { data: cloudDeck } = await admin
        .from('ygo_decks')
        .select('deck_name, cards_json, is_active')
        .eq('user_id', uid)
        .order('is_active', { ascending: false })
        .order('updated_at', { ascending: false })
        .limit(1)
        .maybeSingle();

      if (cloudDeck?.cards_json) {
        deck = sanitizeDeck({ name: cloudDeck.deck_name, ...cloudDeck.cards_json });
      }
    }

    return {
      userId: uid,
      username: profile.username,
      avatarUrl: profile.avatar_url || null,
      elo: profile.elo ?? 1000,
      wins: profile.wins ?? 0,
      losses: profile.losses ?? 0,
      isGuest: false,
      deck: deck || sanitizeDeck(null)
    };
  }

  async function recordMatchResult({
    roomCode,
    mode,
    player1,
    player2,
    winnerIdx,
    eloUpdate,
    turnCount
  }) {
    if (player1.isGuest || player2.isGuest) {
      if (devProfiles.has(player1.userId)) {
        const p1 = devProfiles.get(player1.userId);
        p1.elo = eloUpdate.p1New;
        if (winnerIdx === 0) p1.wins += 1;
        else if (winnerIdx === 1) p1.losses += 1;
      }
      if (devProfiles.has(player2.userId)) {
        const p2 = devProfiles.get(player2.userId);
        p2.elo = eloUpdate.p2New;
        if (winnerIdx === 1) p2.wins += 1;
        else if (winnerIdx === 0) p2.losses += 1;
      }
      return { stored: false };
    }

    if (!admin || !serviceRoleKey) return { stored: false };

    const winnerId = winnerIdx === 0 ? player1.userId : (winnerIdx === 1 ? player2.userId : null);
    await Promise.all([
      admin.from('ygo_matches').insert({
        room_code: roomCode,
        player1_id: player1.userId,
        player2_id: player2.userId,
        mode,
        winner_id: winnerId,
        player1_elo_delta: eloUpdate.p1Delta,
        player2_elo_delta: eloUpdate.p2Delta,
        turn_count: turnCount
      }),
      admin.from('ygo_profiles').update({
        elo: eloUpdate.p1New,
        wins: (player1.wins ?? 0) + (winnerIdx === 0 ? 1 : 0),
        losses: (player1.losses ?? 0) + (winnerIdx === 1 ? 1 : 0)
      }).eq('id', player1.userId),
      admin.from('ygo_profiles').update({
        elo: eloUpdate.p2New,
        wins: (player2.wins ?? 0) + (winnerIdx === 1 ? 1 : 0),
        losses: (player2.losses ?? 0) + (winnerIdx === 0 ? 1 : 0)
      }).eq('id', player2.userId)
    ]);

    return { stored: true };
  }

  return {
    hasServiceRole: Boolean(supabaseUrl && serviceRoleKey),
    hasSupabaseAuth: Boolean(supabaseUrl && adminKey),
    sanitizeDeck,
    resolveUser,
    recordMatchResult
  };
}
