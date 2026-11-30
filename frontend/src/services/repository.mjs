import { getSupabaseClient } from "./supabaseClient.mjs";
import { canManageUsers, generateInviteCode, normalizeInviteCode } from "../domain/accessModel.mjs";

const ORGANIZATION_FIELDS = "id,name,description,created_by,created_at,updated_at";

function withoutInviteCode(organization) {
  const { invite_code, ...company } = organization;
  return company;
}

export async function sendPasswordReset(email, redirectTo) {
  if (!getSupabaseClient().auth.sendPasswordReset) throw new Error("Email delivery is unavailable in local mode.");
  const { error } = await getSupabaseClient().auth.sendPasswordReset(email, redirectTo);
  throwIfError(error);
}

export async function validatePasswordReset(accessToken) {
  const { data, error } = await getSupabaseClient().auth.getRecoveryUser(accessToken);
  throwIfError(error);
  if (!data?.id) throw new Error("Invalid recovery session.");
}

export async function verifyPasswordRecoveryToken(tokenValue, tokenField = "token_hash") {
  const client = getSupabaseClient();
  if (!client.auth.verifyRecoveryToken) throw new Error("This recovery link is not supported.");
  const { data, error } = await client.auth.verifyRecoveryToken(tokenValue, tokenField);
  throwIfError(error);
  const accessToken = data?.access_token;
  if (!accessToken) throw new Error("Invalid recovery session.");
  return accessToken;
}

export async function resetPassword(accessToken, password) {
  const { error } = await getSupabaseClient().auth.resetPassword(accessToken, password);
  throwIfError(error);
}

export async function getSession() {
  const client = getSupabaseClient();
  const { data, error } = await client.auth.getSession();
  throwIfError(error);
  return data.session;
}

export async function signInWithEmail(email, password) {
  const client = getSupabaseClient();
  const { data, error } = await client.auth.signInWithPassword({ email, password });
  throwIfError(error);
  return data;
}

export async function signUpWithEmail(email, password, fullName) {
  const client = getSupabaseClient();
  const { data, error } = await client.auth.signUp({
    email,
    password,
    options: { data: { full_name: fullName } },
  });
  throwIfError(error);
  if (data.user && data.session) {
    await ensureProfile(data.user, fullName);
  }
  return data;
}

export async function updateDisplayName(fullName) {
  const result = await getSupabaseClient().auth.updateDisplayName(fullName);
  throwIfError(result.error);
  return result.data;
}

export async function requestContactUpdate(attributes) {
  const result = await getSupabaseClient().auth.requestContactUpdate(attributes);
  throwIfError(result.error);
}

export async function verifyPhoneChange(phone, token) {
  const result = await getSupabaseClient().auth.verifyPhoneChange(phone, token);
  throwIfError(result.error);
  return result.data;
}

export async function signOut() {
  const client = getSupabaseClient();
  const { error } = await client.auth.signOut();
  throwIfError(error);
}

export async function ensureProfile(user, fullName = "") {
  const client = getSupabaseClient();
  const profile = {
    id: user.id,
    full_name: fullName || user.user_metadata?.full_name || user.email?.split("@")[0] || "",
    email: user.email ?? "",
  };
  const { data, error } = await client.from("profiles").upsert(profile).select().single();
  throwIfError(error);
  return data;
}

export async function listOrganizations() {
  const session = await getSession();
  if (!session?.user?.id) return [];

  const client = getSupabaseClient();
  const { data, error } = await client
    .from("organization_members")
    .select(`role, organizations(${ORGANIZATION_FIELDS})`)
    .eq("user_id", session.user.id)
    .order("created_at", { ascending: true });
  throwIfError(error);

  const memberships = (data ?? [])
    .filter((row) => row.organizations)
    .map((row) => ({
      ...withoutInviteCode(row.organizations),
      role: row.role,
    }));

  if (!memberships.some(({ role }) => canManageUsers(role))) return memberships;
  let { data: inviteCodes, error: inviteError } = await client.rpc("list_admin_organization_invite_codes");
  if (inviteError?.code === "PGRST202") {
    // The frontend can go live before the database migration, which restricts direct column reads.
    inviteCodes = await Promise.all(memberships.filter(({ role }) => canManageUsers(role)).map(async ({ id }) => {
      const { data, error } = await client.from("organizations").select("invite_code").eq("id", id).single();
      throwIfError(error);
      return { organization_id: id, invite_code: data?.invite_code };
    }));
  } else {
    throwIfError(inviteError);
  }
  const codesByOrganization = new Map((inviteCodes ?? []).map(({ organization_id, invite_code }) => [organization_id, invite_code]));
  return memberships.map((company) => canManageUsers(company.role)
    ? { ...company, invite_code: codesByOrganization.get(company.id) }
    : company);
}

export async function createOrganization(name, description = "") {
  const client = getSupabaseClient();
  const user = await getCurrentUser();
  await ensureProfile(user);

  let organization;
  let organizationError;
  for (let attempt = 0; attempt < 3 && !organization; attempt += 1) {
    const result = await client
      .from("organizations")
      .insert({ name, description, created_by: user.id })
      .select(ORGANIZATION_FIELDS)
      .single();
    organization = result.data;
    organizationError = result.error;
    if (organizationError && !/invite_code|duplicate/i.test(organizationError.message ?? "")) break;
  }
  throwIfError(organizationError);

  const { error: memberError } = await client.from("organization_members").insert({
    organization_id: organization.id,
    user_id: user.id,
    role: "Admin",
  });
  if (memberError) {
    await client.from("organizations").delete().eq("id", organization.id);
    throwIfError(memberError);
  }

  return { ...withoutInviteCode(organization), role: "Admin" };
}

export async function updateOrganization(id, payload) {
  const client = getSupabaseClient();
  const { data, error } = await client
    .from("organizations")
    .update(payload)
    .eq("id", id)
    .select(ORGANIZATION_FIELDS)
    .single();
  throwIfError(error);
  const organization = withoutInviteCode(data);
  await writeAuditLog({
    organization_id: data.id,
    action: "update",
    entity_type: "organization",
    entity_id: data.id,
    after_data: organization,
  });
  return organization;
}

export async function deleteOrganization(organization) {
  const client = getSupabaseClient();
  const { error } = await client.from("organizations").delete().eq("id", organization.id);
  throwIfError(error);
}

export async function joinOrganizationByCode(inviteCode) {
  const client = getSupabaseClient();
  const { data, error } = await client
    .rpc("join_organization_by_code", { join_code: normalizeInviteCode(inviteCode) });
  throwIfError(error);
  return data?.[0] ? withoutInviteCode(data[0]) : null;
}

export async function regenerateOrganizationInviteCode(organizationId) {
  const client = getSupabaseClient();
  const { data, error } = await client.rpc("regenerate_organization_invite_code", {
    org_id: organizationId,
    next_code: generateInviteCode(),
  });
  throwIfError(error);
  return data;
}

export async function listOrganizationMembers(organizationId) {
  const client = getSupabaseClient();
  const directory = await client.rpc("list_organization_members", { org_id: organizationId });
  if (!directory.error) return (directory.data ?? []).map(mapOrganizationMember);

  const fallback = await client
    .from("organization_members")
    .select("id, user_id, role, profiles(full_name,email)")
    .eq("organization_id", organizationId)
    .order("created_at", { ascending: true });
  throwIfError(fallback.error);
  return (fallback.data ?? []).map(mapOrganizationMember);
}

function mapOrganizationMember(member) {
  return {
    id: member.id,
    user_id: member.user_id,
    role: member.role,
    full_name: member.full_name ?? member.profiles?.full_name ?? "",
    email: member.email ?? member.profiles?.email ?? "",
  };
}

export async function addOrganizationMemberByEmail(organizationId, email, role) {
  const client = getSupabaseClient();
  const { data, error } = await client.rpc("add_organization_member_by_email", {
    org_id: organizationId,
    member_email: email,
    member_role: role,
  });
  throwIfError(error);
  return data;
}

export async function removeOrganizationMember(organizationId, membershipId) {
  const client = getSupabaseClient();
  const { error } = await client
    .from("organization_members")
    .delete()
    .eq("organization_id", organizationId)
    .eq("id", membershipId);
  throwIfError(error);
}

export async function listProjects(organizationId) {
  const client = getSupabaseClient();
  const { data, error } = await client
    .from("projects")
    .select("*")
    .eq("organization_id", organizationId)
    .order("updated_at", { ascending: false });
  throwIfError(error);
  return data ?? [];
}

export async function createProject(organizationId, name, description = "") {
  const client = getSupabaseClient();
  const user = await getCurrentUser();
  const { data, error } = await client
    .from("projects")
    .insert({ organization_id: organizationId, name, description, created_by: user.id })
    .select()
    .single();
  throwIfError(error);
  await writeAuditLog({
    organization_id: organizationId,
    project_id: data.id,
    action: "create",
    entity_type: "project",
    entity_id: data.id,
    after_data: data,
  });
  return data;
}

export async function updateProject(id, payload) {
  const client = getSupabaseClient();
  const { data, error } = await client.from("projects").update(payload).eq("id", id).select().single();
  throwIfError(error);
  await writeAuditLog({
    organization_id: data.organization_id,
    project_id: data.id,
    action: "update",
    entity_type: "project",
    entity_id: data.id,
    after_data: data,
  });
  return data;
}

export async function deleteProject(project) {
  const client = getSupabaseClient();
  const { error } = await client.from("projects").delete().eq("id", project.id);
  throwIfError(error);
  await writeAuditLog({
    organization_id: project.organization_id,
    project_id: project.id,
    action: "delete",
    entity_type: "project",
    entity_id: project.id,
    after_data: project,
  });
}

export async function listRequirements(projectId) {
  const client = getSupabaseClient();
  const { data, error } = await client
    .from("requirements")
    .select("*")
    .eq("project_id", projectId)
    .order("created_at", { ascending: false });
  throwIfError(error);
  return data ?? [];
}

export async function createRequirement(payload) {
  const client = getSupabaseClient();
  const user = await getCurrentUser();
  const { data, error } = await client
    .from("requirements")
    .insert({ ...payload, created_by: user.id })
    .select()
    .single();
  throwIfError(error);
  await writeAuditLog({
    organization_id: data.organization_id,
    project_id: data.project_id,
    action: "create",
    entity_type: "requirement",
    entity_id: data.id,
    after_data: data,
  });
  return data;
}

export async function updateRequirement(id, payload) {
  const client = getSupabaseClient();
  const { data, error } = await client
    .from("requirements")
    .update(payload)
    .eq("id", id)
    .select()
    .single();
  throwIfError(error);
  await writeAuditLog({
    organization_id: data.organization_id,
    project_id: data.project_id,
    action: "update",
    entity_type: "requirement",
    entity_id: data.id,
    after_data: data,
  });
  return data;
}

export async function deleteRequirement(requirement) {
  const client = getSupabaseClient();
  const { error } = await client.from("requirements").delete().eq("id", requirement.id);
  throwIfError(error);
  await writeAuditLog({
    organization_id: requirement.organization_id,
    project_id: requirement.project_id,
    action: "delete",
    entity_type: "requirement",
    entity_id: requirement.id,
    after_data: requirement,
  });
}

export async function createReport(payload) {
  const client = getSupabaseClient();
  const user = await getCurrentUser();
  const { data, error } = await client
    .from("reports")
    .insert({ ...payload, generated_by: user.id })
    .select()
    .single();
  throwIfError(error);
  return data;
}

export async function writeAuditLog(payload) {
  const client = getSupabaseClient();
  const user = await getCurrentUser();
  const { error } = await client.from("audit_logs").insert({
    ...payload,
    actor_id: user.id,
  });
  throwIfError(error);
}

async function getCurrentUser() {
  const client = getSupabaseClient();
  const { data, error } = await client.auth.getUser();
  throwIfError(error);
  if (!data.user) {
    throw new Error("You must be signed in to continue.");
  }
  return data.user;
}

function throwIfError(error) {
  if (error) {
    throw new Error(error.message ?? "Supabase request failed.");
  }
}
