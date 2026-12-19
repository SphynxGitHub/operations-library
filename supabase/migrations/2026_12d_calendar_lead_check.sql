-- Intro-call lead projects: each calendar event is checked once for "an introductory call was booked by someone
-- who has no project yet". RUN THIS BEFORE the matching code is deployed.

alter table public.calendar_events add column if not exists lead_checked_at timestamptz;

-- Everything already on the calendar counts as checked, so only newly booked calls create projects.
update public.calendar_events set lead_checked_at = now() where lead_checked_at is null;

create index if not exists calendar_events_lead_pending_idx
  on public.calendar_events (start desc)
  where lead_checked_at is null and linked_client_id is null;
