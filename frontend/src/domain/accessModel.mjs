const MANAGEMENT_ROLES = new Set(["Admin", "Project Manager"]);
const REQUIREMENT_MANAGEMENT_ROLES = new Set(["Admin", "Project Manager", "Analyst"]);

export function generateInviteCode(random = Math.random) {
  return String(Math.floor(random() * 1_000_000)).padStart(6, "0").slice(0, 6);
}

export function normalizeInviteCode(value) {
  return String(value ?? "").replace(/\D/g, "").slice(0, 6);
}

export function canManageOrganization(role) {
  return MANAGEMENT_ROLES.has(role);
}

export function canDeleteOrganization(role) {
  return role === "Admin";
}

export function canManageUsers(role) {
  return role === "Admin";
}

export function canCreateProject(role) {
  return MANAGEMENT_ROLES.has(role);
}

export function canManageProject(role, project, userId) {
  return MANAGEMENT_ROLES.has(role);
}

export function canManageRequirements(role) {
  return ["Admin", "Project Manager", "Analyst", "Software User"].includes(role);
}

export function canEditRequirement(role, requirement, userId) {
  return REQUIREMENT_MANAGEMENT_ROLES.has(role) || (role === "Software User" && requirement?.created_by === userId);
}

export function canDeleteRequirement(role, requirement, userId) {
  return canEditRequirement(role, requirement, userId);
}

export function canViewRequirement(role, requirement, userId) {
  return ["Admin", "Project Manager", "Analyst", "Software User"].includes(role);
}
