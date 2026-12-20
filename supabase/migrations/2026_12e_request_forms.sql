-- Request forms: a private page where a client fills in everything Sphynx is waiting on for a request, in one place.
-- The page (request-form.html) reads and saves through the client-request-form function; clients never touch these tables.
-- Needs public.ol_is_staff(). Run this in the Supabase SQL editor BEFORE deploying the code that uses it.

create table if not exists public.client_request_forms (
  token         text primary key check (char_length(token) between 32 and 64),
  client_id     text not null,
  client_name   text,
  request_id    text,
  title         text not null default 'What we need from you',
  intro         text,
  contact_email text,
  items         jsonb not null default '[]'::jsonb,   -- [{ id, label, hint, group }]
  revoked       boolean not null default false,
  created_by    text,
  created_at    timestamptz not null default now()
);
create index if not exists client_request_forms_client_idx on public.client_request_forms (client_id);

create table if not exists public.client_request_form_answers (
  token        text not null references public.client_request_forms(token) on delete cascade,
  item_id      text not null,
  value        text not null,
  answered_at  timestamptz not null default now(),
  ingested_at  timestamptz,                 -- set by the app once the slot has been filled
  primary key (token, item_id)
);

alter table public.client_request_forms enable row level security;
alter table public.client_request_form_answers enable row level security;

drop policy if exists "request forms staff all" on public.client_request_forms;
create policy "request forms staff all" on public.client_request_forms
  for all to authenticated using (public.ol_is_staff()) with check (public.ol_is_staff());

drop policy if exists "request form answers staff all" on public.client_request_form_answers;
create policy "request form answers staff all" on public.client_request_form_answers
  for all to authenticated using (public.ol_is_staff()) with check (public.ol_is_staff());
