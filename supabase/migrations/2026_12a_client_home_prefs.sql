-- Migration: each person's own project dashboard layout
-- The client project dashboard (home page) lets every person choose which sections they see, their order, whether the
-- sections are square tiles that open below or always open, stacked or side by side, and which tile starts open.
-- One row per person per project, keyed by their login, so the layout follows them to any device. A person can only
-- read and change their own row.
--
-- Run this in the Supabase SQL editor BEFORE the matching app update is deployed. Safe to run more than once.
-- Until it is run the dashboard still works with the default layout, but a person's choices cannot be saved and the
-- Customize panel says so.

create table if not exists public.client_home_prefs (
  user_id    uuid        not null default auth.uid(),
  client_id  text        not null,
  prefs      jsonb       not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  primary key (user_id, client_id)
);

-- keep updated_at current (function created by 2026_11e)
drop trigger if exists ol_client_home_prefs_touch on public.client_home_prefs;
create trigger ol_client_home_prefs_touch
  before insert or update on public.client_home_prefs
  for each row execute function public.ol_touch_updated_at();

alter table public.client_home_prefs enable row level security;

drop policy if exists client_home_prefs_select_own on public.client_home_prefs;
create policy client_home_prefs_select_own on public.client_home_prefs
  for select to authenticated using (user_id = auth.uid());

drop policy if exists client_home_prefs_insert_own on public.client_home_prefs;
create policy client_home_prefs_insert_own on public.client_home_prefs
  for insert to authenticated with check (user_id = auth.uid());

drop policy if exists client_home_prefs_update_own on public.client_home_prefs;
create policy client_home_prefs_update_own on public.client_home_prefs
  for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());

drop policy if exists client_home_prefs_delete_own on public.client_home_prefs;
create policy client_home_prefs_delete_own on public.client_home_prefs
  for delete to authenticated using (user_id = auth.uid());
