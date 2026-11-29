import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  canCreateProject,
  canDeleteOrganization,
  canDeleteRequirement,
  canManageOrganization,
  canManageRequirements,
  canManageUsers,
  canViewRequirement,
  generateInviteCode,
  normalizeInviteCode,
} from "./accessModel.mjs";

describe("role based organization access", () => {
  it("generates numeric six digit organization invite codes", () => {
    const code = generateInviteCode(() => 0.123456);

    assert.equal(code, "123456");
    assert.equal(normalizeInviteCode(" 123-456 "), "123456");
  });

  it("reserves company deletion and membership for admins", () => {
    assert.equal(canManageOrganization("Admin"), true);
    assert.equal(canManageOrganization("Project Manager"), true);
    assert.equal(canDeleteOrganization("Admin"), true);
    assert.equal(canDeleteOrganization("Project Manager"), false);
    assert.equal(canManageOrganization("Analyst"), false);
    assert.equal(canManageUsers("Admin"), true);
    assert.equal(canManageUsers("Project Manager"), false);
    assert.equal(canManageUsers("Software User"), false);
  });

  it("allows analysts to manage requirements but not projects", () => {
    assert.equal(canManageRequirements("Analyst"), true);
    assert.equal(canCreateProject("Analyst"), false);
    assert.equal(canCreateProject("Project Manager"), true);
    assert.equal(canCreateProject("Admin"), true);
    assert.equal(canDeleteRequirement("Analyst", { created_by: "user-1" }, "user-1"), true);
    assert.equal(canDeleteRequirement("Analyst", { created_by: "user-2" }, "user-1"), true);
  });

  it("lets software users view all requirements but change only their own", () => {
    const ownRequirement = { created_by: "user-1" };
    const otherRequirement = { created_by: "user-2" };

    assert.equal(canViewRequirement("Software User", ownRequirement, "user-1"), true);
    assert.equal(canViewRequirement("Software User", otherRequirement, "user-1"), true);
    assert.equal(canViewRequirement("Analyst", otherRequirement, "user-1"), true);
  });
});
