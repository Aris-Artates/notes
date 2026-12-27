-- A daily limit per person for the transcribe function, so one person cannot use up the whole site's allowance.

-- One row per person, holding only the last day they used it.
create table public.whisper_usage (
  user_id uuid primary key references auth.users (id) on delete cascade,
  day date not null,
  used int not null
);
alter table public.whisper_usage enable row level security;
revoke all on public.whisper_usage from public, anon, authenticated;

-- Counts one request for the caller, or returns false when today's (UTC) are used up. Change the limit here.
create function public.use_whisper() returns boolean language plpgsql security definer
set search_path = '' as $$
declare
  v_limit constant int := 20;
  v_today date := (now() at time zone 'utc')::date;
begin
  insert into public.whisper_usage as u (user_id, day, used) values (public.require_user(), v_today, 1)
  on conflict (user_id) do update
    set day = v_today, used = case when u.day = v_today then u.used + 1 else 1 end
    where u.day <> v_today or u.used < v_limit;
  return found;
end $$;
revoke execute on function public.use_whisper() from public, anon;
grant execute on function public.use_whisper() to authenticated;
