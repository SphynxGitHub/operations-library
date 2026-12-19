-- Sent-email automations: lets an automation rule fire once when an email
-- YOU sent (Gmail label SENT) is imported and linked to a project.
--
-- RUN THIS BEFORE the matching code is deployed: the sync function writes
-- is_sent on every import and fails if the column does not exist yet.

alter table public.gmail_messages add column if not exists is_sent boolean not null default false;
alter table public.gmail_messages add column if not exists automations_run_at timestamptz;

-- Every email already stored counts as handled, so turning this on never
-- replays old mail through new rules.
update public.gmail_messages set automations_run_at = now() where automations_run_at is null;

create index if not exists gmail_messages_sent_pending_idx
  on public.gmail_messages (date desc)
  where is_sent and automations_run_at is null;
