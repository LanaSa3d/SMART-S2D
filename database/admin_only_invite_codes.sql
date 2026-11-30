-- Apply after supabase_phase1.sql, alongside the frontend that uses explicit
-- organization columns and the Admin-only invite-code RPC.
begin;

revoke select, insert, update on table public.organizations from public, anon, authenticated;
revoke select (invite_code), insert (invite_code), update (invite_code)
  on public.organizations from public, anon, authenticated;
grant select (id, name, description, created_by, created_at, updated_at)
  on public.organizations to authenticated;
grant insert (name, description, created_by) on public.organizations to authenticated;
grant update (name, description) on public.organizations to authenticated;

create or replace function public.list_admin_organization_invite_codes()
returns table (organization_id uuid, invite_code text)
language sql
stable
security definer
set search_path = ''
as $$
  select company.id, company.invite_code
  from public.organizations company
  join public.organization_members membership on membership.organization_id = company.id
  where membership.user_id = auth.uid() and membership.role = 'Admin';
$$;

create or replace function public.join_organization_by_code(join_code text)
returns table (
  id uuid,
  name text,
  description text,
  invite_code text,
  created_by uuid,
  created_at timestamptz,
  updated_at timestamptz,
  role text
)
language plpgsql
security definer
set search_path = public
as $$
declare
  target_org public.organizations%rowtype;
begin
  select *
  into target_org
  from public.organizations organization
  where organization.invite_code = regexp_replace(join_code, '\D', '', 'g')
  limit 1;

  if target_org.id is null then
    raise exception 'No organization was found for that invite code.';
  end if;

  insert into public.organization_members (organization_id, user_id, role) values
    (target_org.id, auth.uid(), 'Software User')
  on conflict (organization_id, user_id) do nothing;

  return query
  select
    organization.id,
    organization.name,
    organization.description,
    null::text,
    organization.created_by,
    organization.created_at,
    organization.updated_at,
    member.role
  from public.organizations organization
  join public.organization_members member on member.organization_id = organization.id
  where organization.id = target_org.id
    and member.user_id = auth.uid();
end;
$$;

create or replace function public.regenerate_organization_invite_code(org_id uuid, next_code text)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  clean_code text := regexp_replace(next_code, '\D', '', 'g');
begin
  if public.current_org_role(org_id) is distinct from 'Admin' then
    raise exception 'Only Admins can generate invite codes.';
  end if;

  if clean_code is null or clean_code !~ '^[0-9]{6}$' then
    raise exception 'Invite code must be six digits.';
  end if;

  update public.organizations
  set invite_code = clean_code
  where id = org_id;

  return clean_code;
end;
$$;

revoke execute on function public.list_admin_organization_invite_codes() from public, anon;
revoke execute on function public.regenerate_organization_invite_code(uuid, text) from public, anon;
grant execute on function public.list_admin_organization_invite_codes() to authenticated;
grant execute on function public.regenerate_organization_invite_code(uuid, text) to authenticated;

-- Older company updates logged the entire row, including the invite code.
update public.audit_logs
set after_data = after_data - 'invite_code'
where entity_type = 'organization' and after_data ? 'invite_code';

commit;
