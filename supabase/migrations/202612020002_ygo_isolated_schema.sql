-- Isolated Yu-Gi-Oh! Duel Arena Schema (ygo_* prefix) safe to co-exist in shared Supabase projects.
-- Uses private schema for authoritative PvP state & secret verification, plus RLS + cached auth.uid().

create schema if not exists private;
revoke all on schema private from public, anon, authenticated;

-- 1. Exposed Tables (Prefixed ygo_* so zero collision with existing apps)
create table if not exists public.ygo_profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  username text not null unique check (char_length(trim(username)) between 2 and 24),
  avatar_url text,
  elo integer not null default 1000 check (elo >= 0),
  wins integer not null default 0 check (wins >= 0),
  losses integer not null default 0 check (losses >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists ygo_profiles_elo_idx on public.ygo_profiles (elo desc, wins desc);

create table if not exists public.ygo_decks (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.ygo_profiles(id) on delete cascade,
  deck_name text not null check (char_length(trim(deck_name)) between 1 and 45),
  cards_json jsonb not null,
  is_active boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint ygo_decks_cards_json_object check (jsonb_typeof(cards_json) = 'object')
);

create index if not exists ygo_decks_user_id_idx on public.ygo_decks (user_id, updated_at desc);
create unique index if not exists ygo_decks_one_active_per_user_idx
  on public.ygo_decks (user_id)
  where (is_active = true);

create table if not exists public.ygo_matches (
  id uuid primary key default gen_random_uuid(),
  room_code text,
  player1_id uuid not null references public.ygo_profiles(id) on delete cascade,
  player2_id uuid references public.ygo_profiles(id) on delete set null,
  mode text not null check (mode in ('private', 'ranked', 'bot')),
  winner_id uuid references public.ygo_profiles(id) on delete set null,
  player1_elo_delta integer not null default 0,
  player2_elo_delta integer not null default 0,
  turn_count integer not null default 0 check (turn_count >= 0),
  created_at timestamptz not null default now()
);

create index if not exists ygo_matches_player1_id_idx on public.ygo_matches (player1_id, created_at desc);
create index if not exists ygo_matches_player2_id_idx on public.ygo_matches (player2_id, created_at desc);
create index if not exists ygo_matches_winner_id_idx on public.ygo_matches (winner_id);
create index if not exists ygo_matches_created_at_idx on public.ygo_matches (created_at desc);

create table if not exists public.ygo_room_signals (
  room_code text primary key,
  seq bigint not null default 1,
  status text not null default 'waiting',
  updated_at timestamptz not null default now()
);

-- 2. Private Authoritative Tables (Zero PostgREST Data API access)
create table if not exists private.ygo_config (
  id integer primary key check (id = 1),
  api_secret text not null,
  updated_at timestamptz not null default now()
);

create table if not exists private.ygo_rooms (
  code text primary key,
  mode text not null check (mode in ('private', 'ranked')),
  status text not null check (status in ('waiting', 'active', 'ended')),
  player1_id uuid not null references public.ygo_profiles(id) on delete cascade,
  player2_id uuid references public.ygo_profiles(id) on delete set null,
  players_json jsonb not null default '[]'::jsonb,
  game_json jsonb,
  meta_json jsonb,
  view1_json jsonb,
  view2_json jsonb,
  turn_deadline timestamptz,
  result_json jsonb,
  version bigint not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists ygo_rooms_p1_idx on private.ygo_rooms (player1_id, status);
create index if not exists ygo_rooms_p2_idx on private.ygo_rooms (player2_id, status);
create index if not exists ygo_rooms_status_updated_idx on private.ygo_rooms (status, updated_at);

create table if not exists private.ygo_queue (
  user_id uuid primary key references public.ygo_profiles(id) on delete cascade,
  username text not null,
  elo integer not null default 1000,
  wins integer not null default 0,
  losses integer not null default 0,
  deck_json jsonb not null,
  joined_at timestamptz not null default now(),
  heartbeat_at timestamptz not null default now(),
  active boolean not null default true
);

create index if not exists ygo_queue_elo_idx on private.ygo_queue (active, elo, joined_at);

-- 3. Trigger Helpers
create or replace function private.ygo_set_updated_at()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists ygo_set_profiles_updated_at on public.ygo_profiles;
create trigger ygo_set_profiles_updated_at
  before update on public.ygo_profiles
  for each row execute function private.ygo_set_updated_at();

drop trigger if exists ygo_set_decks_updated_at on public.ygo_decks;
create trigger ygo_set_decks_updated_at
  before update on public.ygo_decks
  for each row execute function private.ygo_set_updated_at();

create or replace function private.ygo_guard_profile_stats()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if current_setting('ygo.server_rpc', true) is distinct from '1'
     and current_setting('request.jwt.claim.role', true) is distinct from 'service_role'
     and current_user not in ('postgres', 'supabase_admin') then
    if new.elo is distinct from old.elo
       or new.wins is distinct from old.wins
       or new.losses is distinct from old.losses then
      raise exception 'ELO, wins, and losses are managed authoritatively by the PvP server.';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists ygo_guard_profile_stats_before_update on public.ygo_profiles;
create trigger ygo_guard_profile_stats_before_update
  before update on public.ygo_profiles
  for each row execute function private.ygo_guard_profile_stats();

create or replace function private.ygo_sync_active_deck()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if new.is_active = true then
    update public.ygo_decks
      set is_active = false, updated_at = now()
      where user_id = new.user_id
        and id is distinct from new.id
        and is_active = true;
  end if;
  return new;
end;
$$;

drop trigger if exists ygo_sync_active_deck_before_write on public.ygo_decks;
create trigger ygo_sync_active_deck_before_write
  before insert or update on public.ygo_decks
  for each row execute function private.ygo_sync_active_deck();

-- Lazy profile creator (avoids adding triggers to shared auth.users table)
create or replace function private.ygo_ensure_profile(p_uid uuid)
returns public.ygo_profiles
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_prof public.ygo_profiles;
  v_email text;
  v_meta jsonb;
  v_base text;
  v_candidate text;
begin
  select * into v_prof from public.ygo_profiles where id = p_uid;
  if found then
    return v_prof;
  end if;

  select email, raw_user_meta_data into v_email, v_meta from auth.users where id = p_uid;
  v_base := regexp_replace(
    coalesce(nullif(trim(v_meta ->> 'username'), ''), split_part(coalesce(v_email, 'duelist'), '@', 1)),
    '[^a-zA-Z0-9_\-. ]+',
    '',
    'g'
  );
  v_base := left(trim(v_base), 18);
  if char_length(v_base) < 2 then
    v_base := 'Duelist';
  end if;

  v_candidate := v_base;
  if exists (select 1 from public.ygo_profiles where username = v_candidate) then
    v_candidate := left(v_base, 17) || '_' || substr(replace(p_uid::text, '-', ''), 1, 5);
  end if;

  insert into public.ygo_profiles (id, username)
  values (p_uid, v_candidate)
  on conflict (id) do nothing;

  select * into v_prof from public.ygo_profiles where id = p_uid;
  return v_prof;
end;
$$;

create or replace function private.ygo_assert_server_caller(p_secret text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid;
  v_expected text;
begin
  v_uid := auth.uid();
  if v_uid is null then
    raise exception 'Chưa đăng nhập hoặc JWT hết hạn.';
  end if;
  select api_secret into v_expected from private.ygo_config where id = 1;
  if v_expected is null or coalesce(p_secret, '') <> v_expected then
    raise exception 'Không có quyền truy cập PvP server.';
  end if;
  return v_uid;
end;
$$;

-- 4. Server-Authenticated RPCs
create or replace function public.ygo_rpc_room_read(p_secret text, p_room_code text default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid;
  v_prof public.ygo_profiles;
  v_deck record;
  v_room private.ygo_rooms;
begin
  v_uid := private.ygo_assert_server_caller(p_secret);
  v_prof := private.ygo_ensure_profile(v_uid);

  update private.ygo_rooms set status = 'ended', updated_at = now()
    where status = 'waiting' and updated_at < now() - interval '5 minutes';

  select id, deck_name, cards_json, is_active
    into v_deck
    from public.ygo_decks
    where user_id = v_uid
    order by is_active desc, updated_at desc
    limit 1;

  if p_room_code is not null and length(trim(p_room_code)) > 0 then
    select * into v_room
      from private.ygo_rooms
      where code = upper(trim(p_room_code));
  else
    select * into v_room
      from private.ygo_rooms
      where (player1_id = v_uid or player2_id = v_uid)
        and status in ('waiting', 'active')
      order by updated_at desc
      limit 1;
  end if;

  return jsonb_build_object(
    'callerId', v_uid,
    'profile', to_jsonb(v_prof),
    'activeDeck', case when v_deck.id is not null then to_jsonb(v_deck) else null end,
    'room', case when v_room.code is not null then to_jsonb(v_room) else null end
  );
end;
$$;

create or replace function public.ygo_rpc_room_write(
  p_secret text,
  p_room_code text,
  p_expected_version bigint,
  p_op text,
  p_room jsonb default null,
  p_finalize jsonb default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid;
  v_code text := upper(trim(p_room_code));
  v_room private.ygo_rooms;
  v_p1 uuid;
  v_p2 uuid;
  v_winner uuid;
  v_p1_delta int;
  v_p2_delta int;
begin
  v_uid := private.ygo_assert_server_caller(p_secret);

  if p_op = 'delete' then
    update private.ygo_rooms set status = 'ended', updated_at = now()
      where code = v_code and (player1_id = v_uid or player2_id = v_uid);
    update public.ygo_room_signals set seq = seq + 1, status = 'ended', updated_at = now()
      where room_code = v_code;
    return jsonb_build_object('deleted', true, 'code', v_code);
  end if;

  if p_op = 'create' then
    insert into private.ygo_rooms (
      code, mode, status, player1_id, player2_id,
      players_json, game_json, meta_json, view1_json, view2_json,
      turn_deadline, result_json, version
    )
    values (
      v_code,
      p_room ->> 'mode',
      p_room ->> 'status',
      (p_room ->> 'player1_id')::uuid,
      nullif(p_room ->> 'player2_id', '')::uuid,
      coalesce(p_room -> 'players_json', '[]'::jsonb),
      p_room -> 'game_json',
      p_room -> 'meta_json',
      p_room -> 'view1_json',
      p_room -> 'view2_json',
      nullif(p_room ->> 'turn_deadline', '')::timestamptz,
      p_room -> 'result_json',
      1
    )
    returning * into v_room;

    insert into public.ygo_room_signals (room_code, seq, status, updated_at)
    values (v_code, 1, v_room.status, now())
    on conflict (room_code) do update
      set seq = public.ygo_room_signals.seq + 1,
          status = excluded.status,
          updated_at = now();

    return to_jsonb(v_room);
  end if;

  if p_op = 'update' then
    update private.ygo_rooms
      set mode = coalesce(p_room ->> 'mode', mode),
          status = coalesce(p_room ->> 'status', status),
          player1_id = coalesce(nullif(p_room ->> 'player1_id', '')::uuid, player1_id),
          player2_id = case when p_room ? 'player2_id' then nullif(p_room ->> 'player2_id', '')::uuid else player2_id end,
          players_json = coalesce(p_room -> 'players_json', players_json),
          game_json = case when p_room ? 'game_json' then p_room -> 'game_json' else game_json end,
          meta_json = case when p_room ? 'meta_json' then p_room -> 'meta_json' else meta_json end,
          view1_json = case when p_room ? 'view1_json' then p_room -> 'view1_json' else view1_json end,
          view2_json = case when p_room ? 'view2_json' then p_room -> 'view2_json' else view2_json end,
          turn_deadline = case when p_room ? 'turn_deadline' then nullif(p_room ->> 'turn_deadline', '')::timestamptz else turn_deadline end,
          result_json = case when p_room ? 'result_json' then p_room -> 'result_json' else result_json end,
          version = version + 1,
          updated_at = now()
      where code = v_code
        and version = p_expected_version
      returning * into v_room;

    if not found then
      raise exception 'VERSION_CONFLICT';
    end if;

    insert into public.ygo_room_signals (room_code, seq, status, updated_at)
    values (v_code, 1, v_room.status, now())
    on conflict (room_code) do update
      set seq = public.ygo_room_signals.seq + 1,
          status = excluded.status,
          updated_at = now();

    if p_finalize is not null then
      perform set_config('ygo.server_rpc', '1', true);
      v_p1 := (p_finalize ->> 'player1_id')::uuid;
      v_p2 := (p_finalize ->> 'player2_id')::uuid;
      v_winner := nullif(p_finalize ->> 'winner_id', '')::uuid;
      v_p1_delta := coalesce((p_finalize ->> 'p1_delta')::int, 0);
      v_p2_delta := coalesce((p_finalize ->> 'p2_delta')::int, 0);

      insert into public.ygo_matches (
        room_code, player1_id, player2_id, mode, winner_id,
        player1_elo_delta, player2_elo_delta, turn_count
      )
      values (
        v_code, v_p1, v_p2, v_room.mode, v_winner,
        v_p1_delta, v_p2_delta, coalesce((p_finalize ->> 'turn_count')::int, 1)
      );

      update public.ygo_profiles
        set elo = (p_finalize ->> 'p1_new_elo')::int,
            wins = wins + case when v_winner = v_p1 then 1 else 0 end,
            losses = losses + case when v_winner = v_p2 then 1 else 0 end
        where id = v_p1;

      update public.ygo_profiles
        set elo = (p_finalize ->> 'p2_new_elo')::int,
            wins = wins + case when v_winner = v_p2 then 1 else 0 end,
            losses = losses + case when v_winner = v_p1 then 1 else 0 end
        where id = v_p2;
    end if;

    return to_jsonb(v_room);
  end if;

  raise exception 'Unsupported op %', p_op;
end;
$$;

create or replace function public.ygo_rpc_queue_sync(
  p_secret text,
  p_op text,
  p_deck jsonb default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid;
  v_prof public.ygo_profiles;
  v_room private.ygo_rooms;
  v_self private.ygo_queue;
  v_opp private.ygo_queue;
  v_wait_sec numeric;
  v_self_gap int;
  v_qsize int;
begin
  v_uid := private.ygo_assert_server_caller(p_secret);
  v_prof := private.ygo_ensure_profile(v_uid);

  update private.ygo_queue set active = false
    where active = true and heartbeat_at < now() - interval '25 seconds';

  if p_op = 'cancel' then
    update private.ygo_queue set active = false where user_id = v_uid;
    return jsonb_build_object('cancelled', true);
  end if;

  -- Check if already matched by another caller
  select * into v_room
    from private.ygo_rooms
    where (player1_id = v_uid or player2_id = v_uid)
      and mode = 'ranked'
      and status in ('waiting', 'active')
      and created_at > now() - interval '3 minutes'
    order by created_at desc
    limit 1;

  if v_room.code is not null then
    update private.ygo_queue set active = false where user_id = v_uid;
    return jsonb_build_object('matched', true, 'room', to_jsonb(v_room));
  end if;

  if p_op = 'find' then
    insert into private.ygo_queue (user_id, username, elo, wins, losses, deck_json, joined_at, heartbeat_at, active)
    values (v_uid, v_prof.username, v_prof.elo, v_prof.wins, v_prof.losses, coalesce(p_deck, '{}'::jsonb), now(), now(), true)
    on conflict (user_id) do update
      set username = excluded.username,
          elo = excluded.elo,
          wins = excluded.wins,
          losses = excluded.losses,
          deck_json = case when p_deck is not null then excluded.deck_json else private.ygo_queue.deck_json end,
          joined_at = case when private.ygo_queue.active then private.ygo_queue.joined_at else now() end,
          heartbeat_at = now(),
          active = true;

    select * into v_self from private.ygo_queue where user_id = v_uid;
    v_wait_sec := extract(epoch from (now() - v_self.joined_at));
    v_self_gap := case when v_wait_sec > 25 then 999999 when v_wait_sec > 10 then 250 else 100 end;

    select * into v_opp
      from private.ygo_queue q
      where q.active = true
        and q.user_id <> v_uid
        and q.heartbeat_at >= now() - interval '25 seconds'
        and abs(q.elo - v_self.elo) <= greatest(
          v_self_gap,
          case
            when extract(epoch from (now() - q.joined_at)) > 25 then 999999
            when extract(epoch from (now() - q.joined_at)) > 10 then 250
            else 100
          end
        )
      order by abs(q.elo - v_self.elo) asc, q.joined_at asc
      for update skip locked
      limit 1;

    if v_opp.user_id is not null then
      update private.ygo_queue set active = false where user_id in (v_uid, v_opp.user_id);
      return jsonb_build_object(
        'matched', true,
        'pair', jsonb_build_object('player1', to_jsonb(v_self), 'player2', to_jsonb(v_opp))
      );
    end if;

    select count(*) into v_qsize from private.ygo_queue where active = true;
    return jsonb_build_object(
      'matched', false,
      'waitSec', floor(v_wait_sec)::int,
      'queueSize', v_qsize
    );
  end if;

  raise exception 'Unsupported queue op %', p_op;
end;
$$;

revoke execute on function private.ygo_set_updated_at() from public, anon, authenticated;
revoke execute on function private.ygo_guard_profile_stats() from public, anon, authenticated;
revoke execute on function private.ygo_sync_active_deck() from public, anon, authenticated;
revoke execute on function private.ygo_ensure_profile(uuid) from public, anon, authenticated;
revoke execute on function private.ygo_assert_server_caller(text) from public, anon, authenticated;
revoke execute on function public.ygo_rpc_room_read(text, text) from public, anon;
revoke execute on function public.ygo_rpc_room_write(text, text, bigint, text, jsonb, jsonb) from public, anon;
revoke execute on function public.ygo_rpc_queue_sync(text, text, jsonb) from public, anon;
grant execute on function public.ygo_rpc_room_read(text, text) to authenticated;
grant execute on function public.ygo_rpc_room_write(text, text, bigint, text, jsonb, jsonb) to authenticated;
grant execute on function public.ygo_rpc_queue_sync(text, text, jsonb) to authenticated;

-- 5. Explicit Grants & RLS Policies
grant usage on schema public to anon, authenticated;
grant select on public.ygo_profiles, public.ygo_matches to anon, authenticated;
grant insert, update on public.ygo_profiles to authenticated;
grant insert on public.ygo_matches to authenticated;
grant select, insert, update, delete on public.ygo_decks to authenticated;
grant select on public.ygo_room_signals to authenticated;

alter table public.ygo_profiles enable row level security;
alter table public.ygo_decks enable row level security;
alter table public.ygo_matches enable row level security;
alter table public.ygo_room_signals enable row level security;

drop policy if exists "YGO public profiles viewable" on public.ygo_profiles;
create policy "YGO public profiles viewable"
  on public.ygo_profiles for select
  to anon, authenticated
  using (true);

drop policy if exists "YGO users insert own profile" on public.ygo_profiles;
create policy "YGO users insert own profile"
  on public.ygo_profiles for insert
  to authenticated
  with check ((select auth.uid()) = id and elo = 1000 and wins = 0 and losses = 0);

drop policy if exists "YGO users update own profile" on public.ygo_profiles;
create policy "YGO users update own profile"
  on public.ygo_profiles for update
  to authenticated
  using ((select auth.uid()) = id)
  with check ((select auth.uid()) = id);

drop policy if exists "YGO users select own decks" on public.ygo_decks;
create policy "YGO users select own decks"
  on public.ygo_decks for select
  to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists "YGO users insert own decks" on public.ygo_decks;
create policy "YGO users insert own decks"
  on public.ygo_decks for insert
  to authenticated
  with check ((select auth.uid()) = user_id);

drop policy if exists "YGO users update own decks" on public.ygo_decks;
create policy "YGO users update own decks"
  on public.ygo_decks for update
  to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

drop policy if exists "YGO users delete own decks" on public.ygo_decks;
create policy "YGO users delete own decks"
  on public.ygo_decks for delete
  to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists "YGO matches viewable" on public.ygo_matches;
create policy "YGO matches viewable"
  on public.ygo_matches for select
  to anon, authenticated
  using (true);

drop policy if exists "YGO users insert bot matches" on public.ygo_matches;
create policy "YGO users insert bot matches"
  on public.ygo_matches for insert
  to authenticated
  with check (
    mode = 'bot'
    and (select auth.uid()) is not null
    and (select auth.uid()) = player1_id
    and player2_id is null
  );

drop policy if exists "YGO room signals readable by authenticated" on public.ygo_room_signals;
create policy "YGO room signals readable by authenticated"
  on public.ygo_room_signals for select
  to authenticated
  using (true);

do $$
begin
  alter publication supabase_realtime add table public.ygo_room_signals;
exception
  when others then null;
end;
$$;
