-- Sotto cloud schema.
--
-- Clients never write tables directly: every change goes through a function below that checks the caller first.
-- Row-level security still guards reads, because Realtime and the REST API can select from these tables.
-- Client clocks and note timestamps are milliseconds since 1970 (bigint).

create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  email text not null,
  name text not null,
  avatar text
);

create table public.spaces (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(name) between 1 and 80),
  kind text not null check (kind in ('personal', 'group')),
  created_by uuid not null references auth.users (id) on delete cascade,
  -- Goes up by one for every accepted note write. Clients pull "everything after the rev I last saw".
  head_rev bigint not null default 0,
  updated_at timestamptz not null default now()
);
create unique index one_personal_space on public.spaces (created_by) where kind = 'personal';

create table public.memberships (
  space_id uuid not null references public.spaces (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  role text not null check (role in ('owner', 'editor', 'viewer')),
  joined_at timestamptz not null default now(),
  primary key (space_id, user_id)
);
create index memberships_user on public.memberships (user_id);

create table public.access_rules (
  id uuid primary key default gen_random_uuid(),
  space_id uuid not null references public.spaces (id) on delete cascade,
  scope text not null check (scope in ('folder', 'note')),
  target text not null check (length(target) between 1 and 1000),
  user_id uuid references public.profiles (id) on delete cascade,
  role text not null check (role in ('editor', 'viewer')),
  unique nulls not distinct (space_id, scope, target, user_id)
);

create table public.notes (
  id uuid primary key,
  space_id uuid not null references public.spaces (id) on delete cascade,
  path text not null check (length(path) between 4 and 1000 and path like '%.md'),
  content text not null check (length(content) <= 2000000),
  created_at bigint not null,
  updated_at bigint not null,
  deleted boolean not null default false,
  rev bigint not null,
  device_id text not null,
  user_id uuid references auth.users (id) on delete set null
);
create index notes_pull on public.notes (space_id, rev);

create table public.note_revisions (
  id uuid primary key default gen_random_uuid(),
  note_id uuid not null references public.notes (id) on delete cascade,
  path text not null,
  content text not null,
  updated_at bigint not null,
  reason text not null check (reason in ('edit', 'conflict', 'delete')),
  device_id text not null,
  saved_at timestamptz not null default now()
);
create index note_revisions_note on public.note_revisions (note_id, saved_at desc);

create table public.devices (
  id text not null,
  user_id uuid not null references auth.users (id) on delete cascade,
  name text not null,
  platform text not null,
  last_seen_at timestamptz not null default now(),
  revoked_at timestamptz,
  primary key (user_id, id)
);

create table public.invites (
  id uuid primary key default gen_random_uuid(),
  space_id uuid not null references public.spaces (id) on delete cascade,
  email text not null,
  role text not null check (role in ('editor', 'viewer')),
  -- Only a hash is stored, so a database leak does not leak working join links.
  token_hash text not null unique,
  invited_by uuid not null references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '14 days',
  accepted_at timestamptz
);
create index invites_space on public.invites (space_id);

-- Helpers ------------------------------------------------------------------------------------------------------

create function public.ms(t timestamptz) returns bigint language sql stable
set search_path = '' as $$ select (extract(epoch from t) * 1000)::bigint $$;

create function public.my_role(p_space uuid) returns text language sql stable security definer
set search_path = '' as $$
  select role from public.memberships where space_id = p_space and user_id = auth.uid()
$$;

create function public.require_user() returns uuid language plpgsql stable
set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'Sign in first' using errcode = '28000'; end if;
  return auth.uid();
end $$;

create function public.require_group_owner(p_space uuid) returns void language plpgsql stable security definer
set search_path = '' as $$
begin
  if not exists (
    select 1 from public.memberships m join public.spaces s on s.id = m.space_id
    where m.space_id = p_space and m.user_id = auth.uid() and m.role = 'owner' and s.kind = 'group'
  ) then raise exception 'Only the group owner can do that' using errcode = '42501'; end if;
end $$;

-- Mirrors effectiveRole() in src/core/permissions.ts. The closest rule wins.
create function public.effective_role(p_space uuid, p_user uuid, p_path text, p_note uuid) returns text
language sql stable security definer set search_path = '' as $$
  select case when m.role = 'owner' then 'owner' else coalesce((
    select r.role from public.access_rules r
    where r.space_id = p_space
      and (r.user_id is null or r.user_id = p_user)
      and case r.scope
        when 'note' then r.target = p_note::text
        else starts_with(regexp_replace(p_path, '[^/]*$', ''), r.target || '/')
      end
    order by (r.scope = 'note') desc, length(r.target) desc, (r.user_id is not null) desc
    limit 1
  ), m.role) end
  from public.memberships m where m.space_id = p_space and m.user_id = p_user
$$;

create function public.note_json(n public.notes) returns jsonb language sql stable
set search_path = '' as $$
  select jsonb_build_object('id', n.id, 'spaceId', n.space_id, 'path', n.path, 'content', n.content,
    'createdAt', n.created_at, 'updatedAt', n.updated_at, 'deleted', n.deleted, 'rev', n.rev, 'deviceId', n.device_id)
$$;

-- Session ------------------------------------------------------------------------------------------------------

-- Called at the start of every sync: registers the device and returns everything except note contents.
create function public.hello(p_device text, p_name text, p_platform text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := public.require_user();
  v_revoked boolean;
begin
  insert into public.profiles (id, email, name, avatar)
  select u.id, lower(u.email),
    coalesce(nullif(u.raw_user_meta_data ->> 'full_name', ''), split_part(u.email, '@', 1)),
    u.raw_user_meta_data ->> 'avatar_url'
  from auth.users u where u.id = me
  on conflict (id) do update set email = excluded.email, name = excluded.name, avatar = excluded.avatar;

  insert into public.spaces (name, kind, created_by) values ('Personal', 'personal', me)
  on conflict (created_by) where kind = 'personal' do nothing;
  insert into public.memberships (space_id, user_id, role)
  select id, me, 'owner' from public.spaces where created_by = me and kind = 'personal'
  on conflict do nothing;

  insert into public.devices as d (id, user_id, name, platform)
  values (p_device, me, left(p_name, 80), left(p_platform, 80))
  on conflict (user_id, id) do update
    set name = excluded.name, platform = excluded.platform,
        last_seen_at = case when d.revoked_at is null then now() else d.last_seen_at end
  returning d.revoked_at is not null into v_revoked;

  if v_revoked then return jsonb_build_object('revoked', true); end if;

  return jsonb_build_object(
    'revoked', false,
    'spaces', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'id', s.id, 'name', s.name, 'kind', s.kind, 'role', mine.role, 'headRev', s.head_rev,
        'members', (
          select jsonb_agg(jsonb_build_object('userId', p.id, 'email', p.email, 'name', p.name,
            'avatar', p.avatar, 'role', m.role) order by m.joined_at, p.email)
          from public.memberships m join public.profiles p on p.id = m.user_id where m.space_id = s.id),
        'rules', (
          select coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'scope', r.scope, 'target', r.target,
            'userId', r.user_id, 'role', r.role) order by r.target, r.id), '[]')
          from public.access_rules r where r.space_id = s.id),
        'invites', case when mine.role = 'owner' then (
          select coalesce(jsonb_agg(jsonb_build_object('id', i.id, 'email', i.email, 'role', i.role,
            'createdAt', public.ms(i.created_at), 'expiresAt', public.ms(i.expires_at)) order by i.created_at), '[]')
          from public.invites i where i.space_id = s.id and i.accepted_at is null and i.expires_at > now())
          else '[]'::jsonb end
      ) order by s.kind desc, s.name, s.id), '[]')
      from public.memberships mine join public.spaces s on s.id = mine.space_id where mine.user_id = me),
    'devices', (
      select coalesce(jsonb_agg(jsonb_build_object('id', d.id, 'name', d.name, 'platform', d.platform,
        'lastSeenAt', public.ms(d.last_seen_at)) order by d.last_seen_at desc, d.id), '[]')
      from public.devices d where d.user_id = me and d.revoked_at is null),
    'contacts', (
      select coalesce(jsonb_agg(jsonb_build_object('email', c.email, 'name', c.name, 'avatar', c.avatar) order by c.name), '[]')
      from (
        select distinct on (email) email, name, avatar from (
          select p.email, p.name, p.avatar, 0 as guess
          from public.memberships a
          join public.memberships b on b.space_id = a.space_id and b.user_id <> me
          join public.profiles p on p.id = b.user_id
          where a.user_id = me
          union all
          select i.email, split_part(i.email, '@', 1), null, 1 from public.invites i where i.invited_by = me
        ) known order by email, guess
      ) c)
  );
end $$;

create function public.revoke_device(p_device text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  update public.devices set revoked_at = now() where user_id = public.require_user() and id = p_device;
end $$;

-- Notes --------------------------------------------------------------------------------------------------------

create function public.pull_notes(p_space uuid, p_since bigint, p_limit int) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if public.my_role(p_space) is null then raise exception 'Not a member' using errcode = '42501'; end if;
  return (select coalesce(jsonb_agg(public.note_json(n::public.notes) order by n.rev), '[]') from (
    select * from public.notes where space_id = p_space and rev > p_since order by rev limit least(p_limit, 500)
  ) n);
end $$;

-- Last write wins. Whatever loses, on either side, is kept in note_revisions.
--   ok      the write is now the current version
--   stale   a newer version exists and is returned
--   denied  the caller may not edit this note; the current version is returned if they can see it
create function public.push_note(
  p_space uuid, p_id uuid, p_path text, p_content text, p_created_at bigint, p_updated_at bigint,
  p_deleted boolean, p_base_rev bigint, p_device text
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  me uuid := public.require_user();
  cur public.notes;
  v_rev bigint;
  -- A device with a fast clock must not be able to win every future conflict.
  v_at bigint := least(p_updated_at, public.ms(clock_timestamp()) + 60000);
begin
  if public.my_role(p_space) is null then return jsonb_build_object('status', 'denied', 'note', null); end if;

  -- This row lock serialises writes to a space, so revs become visible in order and a pull cannot skip one.
  perform 1 from public.spaces where id = p_space for update;
  select * into cur from public.notes where id = p_id;

  if cur.id is not null and cur.space_id <> p_space then
    return jsonb_build_object('status', 'denied', 'note', null);
  end if;
  if public.effective_role(p_space, me, p_path, p_id) = 'viewer'
    or (cur.id is not null and public.effective_role(p_space, me, cur.path, p_id) = 'viewer') then
    return jsonb_build_object('status', 'denied', 'note', case when cur.id is null then null else public.note_json(cur) end);
  end if;

  if cur.id is not null then
    -- A retry of a write whose answer was lost, or two devices that made the same change.
    if cur.path = p_path and cur.content = p_content and cur.deleted = p_deleted then
      return jsonb_build_object('status', 'ok', 'note', public.note_json(cur));
    end if;
    if cur.rev <> p_base_rev and (cur.updated_at, cur.device_id) > (v_at, p_device) then
      insert into public.note_revisions (note_id, path, content, updated_at, reason, device_id)
      values (p_id, p_path, p_content, v_at, 'conflict', p_device);
      return jsonb_build_object('status', 'stale', 'note', public.note_json(cur));
    end if;
    if cur.rev <> p_base_rev or p_deleted or v_at - cur.updated_at > 600000 then
      insert into public.note_revisions (note_id, path, content, updated_at, reason, device_id)
      values (p_id, cur.path, cur.content, cur.updated_at,
        case when cur.rev <> p_base_rev then 'conflict' when p_deleted then 'delete' else 'edit' end, cur.device_id);
    end if;
  end if;

  update public.spaces set head_rev = head_rev + 1, updated_at = now() where id = p_space returning head_rev into v_rev;
  insert into public.notes (id, space_id, path, content, created_at, updated_at, deleted, rev, device_id, user_id)
  values (p_id, p_space, p_path, p_content, p_created_at, v_at, p_deleted, v_rev, p_device, me)
  on conflict (id) do update set path = excluded.path, content = excluded.content, updated_at = excluded.updated_at,
    deleted = excluded.deleted, rev = excluded.rev, device_id = excluded.device_id, user_id = excluded.user_id
  returning * into cur;
  return jsonb_build_object('status', 'ok', 'note', public.note_json(cur));
end $$;

create function public.list_revisions(p_note uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.notes n where n.id = p_note and public.my_role(n.space_id) is not null) then
    return '[]'::jsonb;
  end if;
  return (select coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'noteId', r.note_id, 'path', r.path,
      'content', r.content, 'updatedAt', r.updated_at, 'savedAt', public.ms(r.saved_at), 'reason', r.reason,
      'deviceName', d.name) order by r.saved_at desc), '[]')
    from (select * from public.note_revisions where note_id = p_note order by saved_at desc limit 100) r
    left join public.devices d on d.id = r.device_id and d.user_id = auth.uid());
end $$;

-- Groups -------------------------------------------------------------------------------------------------------

create function public.create_group(p_name text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare me uuid := public.require_user(); v_id uuid;
begin
  insert into public.spaces (name, kind, created_by) values (trim(p_name), 'group', me) returning id into v_id;
  insert into public.memberships (space_id, user_id, role) values (v_id, me, 'owner');
  return v_id;
end $$;

create function public.rename_group(p_space uuid, p_name text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform public.require_group_owner(p_space);
  update public.spaces set name = trim(p_name), updated_at = now() where id = p_space;
end $$;

create function public.delete_group(p_space uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform public.require_group_owner(p_space);
  delete from public.spaces where id = p_space;
end $$;

create function public.set_member_role(p_space uuid, p_user uuid, p_role text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform public.require_group_owner(p_space);
  if p_role not in ('editor', 'viewer') then raise exception 'Unknown role'; end if;
  update public.memberships set role = p_role where space_id = p_space and user_id = p_user and role <> 'owner';
  update public.spaces set updated_at = now() where id = p_space;
end $$;

-- Owners remove others; anyone but the owner can remove themselves.
create function public.remove_member(p_space uuid, p_user uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if p_user <> public.require_user() then perform public.require_group_owner(p_space); end if;
  delete from public.memberships where space_id = p_space and user_id = p_user and role <> 'owner';
  if found then
    delete from public.access_rules where space_id = p_space and user_id = p_user;
    update public.spaces set updated_at = now() where id = p_space;
  end if;
end $$;

-- A null role clears the rule.
create function public.set_rule(p_space uuid, p_scope text, p_target text, p_user uuid, p_role text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform public.require_group_owner(p_space);
  if p_user is not null and not exists (select 1 from public.memberships where space_id = p_space and user_id = p_user) then
    raise exception 'That person is not in this group';
  end if;
  delete from public.access_rules
  where space_id = p_space and scope = p_scope and target = p_target and user_id is not distinct from p_user;
  if p_role is not null then
    insert into public.access_rules (space_id, scope, target, user_id, role) values (p_space, p_scope, p_target, p_user, p_role);
  end if;
  update public.spaces set updated_at = now() where id = p_space;
end $$;

-- Invites ------------------------------------------------------------------------------------------------------

-- Returns the join token once. Only the owner can call it, and the send-invite function emails it.
create function public.create_invite(p_space uuid, p_email text, p_role text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := public.require_user();
  v_email text := lower(trim(p_email));
  v_token text := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
begin
  perform public.require_group_owner(p_space);
  if v_email !~ '^[^\s@<>",;]+@[^\s@<>",;]+\.[^\s@<>",;]+$' then raise exception 'That is not an email address'; end if;
  if exists (select 1 from public.memberships m join public.profiles p on p.id = m.user_id
             where m.space_id = p_space and p.email = v_email) then
    raise exception 'That person is already in this group';
  end if;
  if (select count(*) from public.invites where invited_by = me and created_at > now() - interval '1 day') >= 50 then
    raise exception 'You have sent 50 invitations today. Try again tomorrow.';
  end if;
  -- Inviting again replaces the earlier link.
  update public.invites set expires_at = now() where space_id = p_space and email = v_email and accepted_at is null;
  insert into public.invites (space_id, email, role, token_hash, invited_by)
  values (p_space, v_email, p_role, encode(sha256(convert_to(v_token, 'UTF8')), 'hex'), me);
  update public.spaces set updated_at = now() where id = p_space;
  return jsonb_build_object('token', v_token, 'email', v_email,
    'groupName', (select name from public.spaces where id = p_space),
    'inviterName', (select name from public.profiles where id = me),
    'inviterEmail', (select email from public.profiles where id = me));
end $$;

create function public.revoke_invite(p_invite uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_space uuid;
begin
  select space_id into v_space from public.invites where id = p_invite;
  perform public.require_group_owner(v_space);
  update public.invites set expires_at = now() where id = p_invite and accepted_at is null;
  update public.spaces set updated_at = now() where id = v_space;
end $$;

-- What the join page shows before sign-in. Needs the secret token, so it reveals nothing to a guesser.
create function public.peek_invite(p_token text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('groupName', s.name, 'inviterName', p.name, 'email', i.email, 'role', i.role,
    'status', case when i.accepted_at is not null then 'used' when i.expires_at <= now() then 'expired' else 'open' end)
  from public.invites i join public.spaces s on s.id = i.space_id join public.profiles p on p.id = i.invited_by
  where i.token_hash = encode(sha256(convert_to(p_token, 'UTF8')), 'hex')
$$;

create function public.accept_invite(p_token text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := public.require_user();
  inv public.invites;
  v_email text;
begin
  select lower(email) into v_email from auth.users where id = me and email_confirmed_at is not null;
  select * into inv from public.invites
  where token_hash = encode(sha256(convert_to(p_token, 'UTF8')), 'hex') for update;
  if inv.id is null then raise exception 'This invitation link is not valid'; end if;
  if v_email is null or inv.email <> v_email then
    raise exception 'This invitation was sent to %. Sign in with that Google account to join.', inv.email;
  end if;
  if exists (select 1 from public.memberships where space_id = inv.space_id and user_id = me) then return inv.space_id; end if;
  if inv.accepted_at is not null then raise exception 'This invitation has already been used'; end if;
  if inv.expires_at <= now() then raise exception 'This invitation has expired. Ask for a new one.'; end if;
  insert into public.memberships (space_id, user_id, role) values (inv.space_id, me, inv.role);
  update public.invites set accepted_at = now() where id = inv.id;
  update public.spaces set updated_at = now() where id = inv.space_id;
  return inv.space_id;
end $$;

-- Access -------------------------------------------------------------------------------------------------------

alter table public.profiles enable row level security;
alter table public.spaces enable row level security;
alter table public.memberships enable row level security;
alter table public.access_rules enable row level security;
alter table public.notes enable row level security;
alter table public.note_revisions enable row level security;
alter table public.devices enable row level security;
alter table public.invites enable row level security;

-- Only these two are ever read directly, by Realtime. The rest have no policy, so they are closed.
create policy "members see their spaces" on public.spaces
  for select to authenticated using (public.my_role(id) is not null);
create policy "people see their own memberships" on public.memberships
  for select to authenticated using (user_id = (select auth.uid()));

revoke all on all tables in schema public from anon, authenticated;
grant select on public.spaces, public.memberships to authenticated;

revoke execute on all functions in schema public from public, anon, authenticated;
grant execute on function
  public.my_role(uuid), public.hello(text, text, text), public.revoke_device(text),
  public.pull_notes(uuid, bigint, int),
  public.push_note(uuid, uuid, text, text, bigint, bigint, boolean, bigint, text),
  public.list_revisions(uuid), public.create_group(text), public.rename_group(uuid, text), public.delete_group(uuid),
  public.set_member_role(uuid, uuid, text), public.remove_member(uuid, uuid),
  public.set_rule(uuid, text, text, uuid, text), public.create_invite(uuid, text, text),
  public.revoke_invite(uuid), public.accept_invite(text)
to authenticated;
grant execute on function public.peek_invite(text) to anon, authenticated;

alter publication supabase_realtime add table public.spaces, public.memberships;
