-- Yu-Gi-Oh! Duel Arena: Auth Profiles, Cloud Decks, and PvP Matches Schema
-- Follows Supabase Postgres Best Practices (private schema helpers, cached auth.uid(), strict RLS, FK indexes).

create schema if not exists private;
revoke all on schema private from public, anon, authenticated;

-- 1. Tables
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  username text not null unique check (char_length(trim(username)) between 2 and 24),
  avatar_url text,
  elo integer not null default 1000 check (elo >= 0),
  wins integer not null default 0 check (wins >= 0),
  losses integer not null default 0 check (losses >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists profiles_elo_idx on public.profiles (elo desc, wins desc);

create table if not exists public.decks (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  deck_name text not null check (char_length(trim(deck_name)) between 1 and 45),
  cards_json jsonb not null,
  is_active boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint decks_cards_json_object check (jsonb_typeof(cards_json) = 'object')
);

create index if not exists decks_user_id_idx on public.decks (user_id, updated_at desc);
create unique index if not exists decks_one_active_per_user_idx
  on public.decks (user_id)
  where (is_active = true);

create table if not exists public.matches (
  id uuid primary key default gen_random_uuid(),
  room_code text,
  player1_id uuid not null references public.profiles(id) on delete cascade,
  player2_id uuid references public.profiles(id) on delete set null,
  mode text not null check (mode in ('private', 'ranked', 'bot')),
  winner_id uuid references public.profiles(id) on delete set null,
  player1_elo_delta integer not null default 0,
  player2_elo_delta integer not null default 0,
  turn_count integer not null default 0 check (turn_count >= 0),
  created_at timestamptz not null default now()
);

create index if not exists matches_player1_id_idx on public.matches (player1_id, created_at desc);
create index if not exists matches_player2_id_idx on public.matches (player2_id, created_at desc);
create index if not exists matches_winner_id_idx on public.matches (winner_id);
create index if not exists matches_created_at_idx on public.matches (created_at desc);

-- 2. Private Trigger Helpers (search_path locked, not callable via Data API)
create or replace function private.set_updated_at()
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

drop trigger if exists set_profiles_updated_at on public.profiles;
create trigger set_profiles_updated_at
  before update on public.profiles
  for each row execute function private.set_updated_at();

drop trigger if exists set_decks_updated_at on public.decks;
create trigger set_decks_updated_at
  before update on public.decks
  for each row execute function private.set_updated_at();

create or replace function private.guard_profile_stats()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if current_setting('request.jwt.claim.role', true) is distinct from 'service_role'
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

drop trigger if exists guard_profile_stats_before_update on public.profiles;
create trigger guard_profile_stats_before_update
  before update on public.profiles
  for each row execute function private.guard_profile_stats();

create or replace function private.sync_active_deck()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if new.is_active = true then
    update public.decks
      set is_active = false, updated_at = now()
      where user_id = new.user_id
        and id is distinct from new.id
        and is_active = true;
  end if;
  return new;
end;
$$;

drop trigger if exists sync_active_deck_before_write on public.decks;
create trigger sync_active_deck_before_write
  before insert or update on public.decks
  for each row execute function private.sync_active_deck();

create or replace function private.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  base_name text;
  candidate text;
begin
  base_name := regexp_replace(
    coalesce(nullif(trim(new.raw_user_meta_data ->> 'username'), ''), split_part(coalesce(new.email, 'duelist'), '@', 1)),
    '[^a-zA-Z0-9_\-. ]+',
    '',
    'g'
  );
  base_name := left(trim(base_name), 18);
  if char_length(base_name) < 2 then
    base_name := 'Duelist';
  end if;

  candidate := base_name;
  if exists (select 1 from public.profiles where username = candidate) then
    candidate := left(base_name, 17) || '_' || substr(replace(new.id::text, '-', ''), 1, 5);
  end if;

  insert into public.profiles (id, username, avatar_url)
  values (
    new.id,
    candidate,
    nullif(trim(coalesce(new.raw_user_meta_data ->> 'avatar_url', '')), '')
  )
  on conflict (id) do nothing;

  return new;
end;
$$;

revoke execute on function private.handle_new_user() from public, anon, authenticated;
revoke execute on function private.set_updated_at() from public, anon, authenticated;
revoke execute on function private.guard_profile_stats() from public, anon, authenticated;
revoke execute on function private.sync_active_deck() from public, anon, authenticated;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function private.handle_new_user();

-- 3. Explicit Grants & Row-Level Security
grant usage on schema public to anon, authenticated;
grant select on public.profiles, public.matches to anon, authenticated;
grant insert, update on public.profiles to authenticated;
grant insert on public.matches to authenticated;
grant select, insert, update, delete on public.decks to authenticated;

alter table public.profiles enable row level security;
alter table public.decks enable row level security;
alter table public.matches enable row level security;

drop policy if exists "Public profiles viewable" on public.profiles;
create policy "Public profiles viewable"
  on public.profiles for select
  to anon, authenticated
  using (true);

drop policy if exists "Users can insert own profile fallback" on public.profiles;
create policy "Users can insert own profile fallback"
  on public.profiles for insert
  to authenticated
  with check ((select auth.uid()) = id);

drop policy if exists "Users can update own profile metadata" on public.profiles;
create policy "Users can update own profile metadata"
  on public.profiles for update
  to authenticated
  using ((select auth.uid()) = id)
  with check ((select auth.uid()) = id);

drop policy if exists "Users view own decks" on public.decks;
create policy "Users view own decks"
  on public.decks for select
  to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists "Users insert own decks" on public.decks;
create policy "Users insert own decks"
  on public.decks for insert
  to authenticated
  with check ((select auth.uid()) = user_id);

drop policy if exists "Users update own decks" on public.decks;
create policy "Users update own decks"
  on public.decks for update
  to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

drop policy if exists "Users delete own decks" on public.decks;
create policy "Users delete own decks"
  on public.decks for delete
  to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists "Match history viewable" on public.matches;
create policy "Match history viewable"
  on public.matches for select
  to anon, authenticated
  using (true);

drop policy if exists "Authenticated users log bot matches only" on public.matches;
create policy "Authenticated users log bot matches only"
  on public.matches for insert
  to authenticated
  with check (
    mode = 'bot'
    and (select auth.uid()) is not null
    and (select auth.uid()) = player1_id
    and player2_id is null
  );
