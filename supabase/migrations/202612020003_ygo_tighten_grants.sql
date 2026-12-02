-- Tighten table privileges on isolated ygo_* tables to least-privilege grants.
-- No impact on existing ailatrieuphu tables.

revoke all on public.ygo_profiles, public.ygo_decks, public.ygo_matches, public.ygo_room_signals
  from public, anon, authenticated;

grant select on public.ygo_profiles, public.ygo_matches to anon, authenticated;
grant insert (id, username, avatar_url), update (username, avatar_url) on public.ygo_profiles to authenticated;
grant insert (room_code, player1_id, player2_id, mode, winner_id, player1_elo_delta, player2_elo_delta, turn_count) on public.ygo_matches to authenticated;
grant select, insert, update, delete on public.ygo_decks to authenticated;
grant select on public.ygo_room_signals to authenticated;
