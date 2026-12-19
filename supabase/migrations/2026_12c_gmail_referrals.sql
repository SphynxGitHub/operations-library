-- Referral detection on incoming email: stores what the AI found (lead, referrer) on the
-- email, and marks each email as checked exactly once.
-- RUN THIS BEFORE the matching code is deployed.

alter table public.gmail_messages add column if not exists referral jsonb;
alter table public.gmail_messages add column if not exists referral_checked_at timestamptz;

-- Everything already stored counts as checked, so only new mail is scanned.
update public.gmail_messages set referral_checked_at = now() where referral_checked_at is null;

create index if not exists gmail_messages_referral_pending_idx
  on public.gmail_messages (date desc)
  where referral_checked_at is null and not is_sent;
