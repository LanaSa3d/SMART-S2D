import { getAppConfig, hasSupabaseConfig } from "./config.mjs";
import {
  canCreateProject,
  canDeleteOrganization,
  canDeleteRequirement,
  canEditRequirement,
  canManageRequirements,
  canManageOrganization,
  canManageProject,
  canManageUsers,
  canViewRequirement,
  normalizeInviteCode,
} from "./domain/accessModel.mjs";
import { buildDashboardSummary, filterRequirements } from "./domain/dashboardModel.mjs";
import { REQUIREMENT_PRIORITIES, REQUIREMENT_STATUSES, SOURCE_TYPES } from "./domain/entities.mjs";
import { buildDocxHtml, buildRequirementsXml } from "./domain/exportModel.mjs";
import { parseDocxRequirements, parsePastedRequirements, parseXmlRequirements } from "./domain/importModel.mjs";
import { answerAssistantQuestion, buildRequirementDraft, getAssistantQuestion, getMissingTemplateFields } from "./domain/assistantModel.mjs";
import { suggestSmartCategory, validateRequirementWriting } from "./domain/smartRules.mjs";
import { parsePasswordRecoveryUrl } from "./domain/passwordRecovery.mjs";
import {
  REQUIREMENT_TAXONOMIES,
  SOFTWARE_CATEGORY_TEMPLATES,
  buildHumanSummary,
  buildTemplateStatement,
  getDefaultTemplateValues,
} from "./domain/workflowModel.mjs";
import { downloadTextFile } from "./services/downloads.mjs";
import {
  addOrganizationMemberByEmail,
  createOrganization,
  createProject,
  createReport,
  createRequirement,
  deleteOrganization,
  deleteProject,
  deleteRequirement,
  ensureProfile,
  getSession,
  joinOrganizationByCode,
  listOrganizationMembers,
  listOrganizations,
  listProjects,
  listRequirements,
  regenerateOrganizationInviteCode,
  removeOrganizationMember,
  resetPassword,
  sendPasswordReset,
  validatePasswordReset,
  verifyPasswordRecoveryToken,
  signInWithEmail,
  requestContactUpdate,
  updateDisplayName,
  verifyPhoneChange,
  signOut,
  signUpWithEmail,
  updateOrganization,
  updateProject,
  updateRequirement,
} from "./services/repository.mjs";

const root = document.getElementById("root");
const WORKSPACE_TOUR_STORAGE_PREFIX = "smart-s2d.workspace-tour.completed";

const WORKSPACE_TOUR = [
  { title: "Set up your company", text: "Create a company or join one with a six-digit invite code.", target: ".workspace-companies" },
  { title: "Open a project", text: "In Projects, create a project or click Open on one you already have.", target: ".workspace-projects" },
  { title: "Find and write requirements", text: "With a project open, use Requirements to see the Status board or SMART Requirement Template to write a new requirement.", target: '[data-module="requirements"]' },
];

const MODULES = [
  ["dashboard", "Dashboard"],
  ["wizard", "Requirement Template"],
  ["requirements", "Requirements"],
  ["taxonomy", "Taxonomy"],
  ["search", "Search"],
  ["assistant", "AI Assistant"],
  ["reports", "Reports"],
  ["settings", "Settings"],
  ["contact", "Help"],
];

const SOURCE_LABELS = {
  Manual: "Form editor",
  Paste: "Text editor",
  XML: "Import XML",
  DOCX: "Import DOCX",
};

const SUBJECT_LABELS = {
  "Functional requirements": "Function requirements",
  "Data requirements": "Data requirements",
  "User interface requirements": "User Interface requirements",
  "Technical interface requirements": "Technical Interface requirements",
};

const STATUS_LABELS = {
  "Under Review": "Need Review",
};

const state = {
  initialized: false,
  loading: false,
  session: null,
  profile: null,
  organizations: [],
  selectedOrganization: null,
  organizationMembers: [],
  projects: [],
  selectedProject: null,
  requirements: [],
  activeModule: "dashboard",
  activeRole: "Analyst",
  selectedCategory: "Functional requirements",
  templateValues: getDefaultTemplateValues("Functional requirements"),
  importText: "",
  importSource: "Manual",
  importCandidates: [],
  importFileName: "",
  importFileType: "XML",
  activeImportCandidateId: "",
  filters: {
    keyword: "",
    subject: "",
    category: "",
    priority: "",
    status: "",
    sourceType: "",
    validationState: "",
  },
  selectedRequirementId: "",
  pendingPhone: "",
  editingRequirementId: "",
  reportFormat: "XML",
  reportScope: "Requirement",
  reportRequirementIds: [],
  authMode: "signIn",
  recoveryAccessToken: "",
  companyAction: "create",
  workspaceTourStep: null,
  assistantOpen: false,
  assistantInput: "",
  assistantMessages: [
    { role: "assistant", text: "Describe what the software should do. I will ask for any missing information, prepare a SMART/R2F requirement, and show it to you before anything is saved." },
  ],
  assistantInterview: null,
  assistantReadyDraft: null,
  assistantFormDraft: null,
  assistantLastRequirement: null,
  editingProjectId: "",
  notice: "",
  noticeModule: "",
  error: "",
};

init();

async function init() {
  if (!hasSupabaseConfig()) {
    state.initialized = true;
    render();
    return;
  }

  state.loading = true;
  state.error = "";
  render();

  try {
    if (await initializePasswordRecovery()) return;
    state.session = await getSession();
    if (state.session?.user) {
      state.profile = await ensureProfile(state.session.user);
      await loadWorkspace();
      startFirstVisitTour();
    }
  } catch (error) {
    const message = error.message ?? String(error);
    if (!resetInvalidSession(message)) state.error = message;
  } finally {
    state.initialized = true;
    state.loading = false;
    render();
  }
}

async function initializePasswordRecovery() {
  const recovery = parsePasswordRecoveryUrl(location.href);
  if (!recovery.isRecovery && !recovery.expired) return false;

  history.replaceState(history.state, "", recovery.cleanUrl);
  let token = recovery.accessToken;
  if (recovery.isRecovery && token && !recovery.expired) {
    try {
      await validatePasswordReset(token);
      state.recoveryAccessToken = token;
      state.authMode = "resetPassword";
      return true;
    } catch {
      // A rejected recovery token must not become a workspace session.
    }
  }
  if (recovery.isRecovery && recovery.tokenHash && !recovery.expired) {
    try {
      token = await verifyPasswordRecoveryToken(recovery.tokenHash, "token_hash");
      await validatePasswordReset(token);
      state.recoveryAccessToken = token;
      state.authMode = "resetPassword";
      return true;
    } catch {
      // A rejected recovery token must not become a workspace session.
    }
  }
  if (recovery.isRecovery && recovery.token && !recovery.expired) {
    try {
      token = await verifyPasswordRecoveryToken(recovery.token, "token");
      await validatePasswordReset(token);
      state.recoveryAccessToken = token;
      state.authMode = "resetPassword";
      return true;
    } catch {
      // Continue to the invalid-link message below.
    }
  }
  state.authMode = "forgotPassword";
  state.error = recovery.errorDescription || "This email link is invalid or expired. Request a new reset link.";
  return true;
}

function workspaceTourStorageKey() {
  return `${WORKSPACE_TOUR_STORAGE_PREFIX}.${state.session?.user?.id ?? "anonymous"}`;
}

function startFirstVisitTour() {
  if (!state.session?.user?.id || localStorage.getItem(workspaceTourStorageKey())) return;
  closeProject();
  state.workspaceTourStep = 0;
}

function completeWorkspaceTour() {
  if (state.session?.user?.id) localStorage.setItem(workspaceTourStorageKey(), "true");
  state.workspaceTourStep = null;
}

async function loadWorkspace() {
  state.organizations = await listOrganizations();
  const selected = state.organizations.find(({ id }) => id === state.selectedOrganization?.id);
  if (!selected) state.selectedProject = null;
  state.selectedOrganization = selected ?? state.organizations[0] ?? null;
  state.activeRole = state.selectedOrganization?.role ?? "Analyst";
  await loadProjects();
}

async function loadProjects() {
  if (!state.selectedOrganization) {
    state.projects = [];
    state.selectedProject = null;
    state.requirements = [];
    state.organizationMembers = [];
    return;
  }

  if (canManageUsers(state.selectedOrganization.role)) {
    try {
      state.organizationMembers = await listOrganizationMembers(state.selectedOrganization.id);
    } catch {
      state.organizationMembers = [];
    }
  } else {
    state.organizationMembers = [];
  }
  state.projects = await listProjects(state.selectedOrganization.id);
  if (!state.selectedProject && state.projects.length) {
    state.selectedProject = state.projects[0];
  }
  await loadRequirements();
}

async function loadRequirements() {
  if (!state.selectedProject) {
    state.requirements = [];
    return;
  }

  const requirements = await listRequirements(state.selectedProject.id);
  state.requirements = requirements.filter((requirement) =>
    canViewRequirement(state.selectedOrganization?.role, requirement, state.session?.user?.id));
}

function canAccessModule(module) {
  return Boolean(state.selectedOrganization?.role);
}

function render() {
  if (!state.initialized) {
    root.innerHTML = `<div class="loading-screen">Starting SMART-S2D...</div>`;
    return;
  }

  if (!hasSupabaseConfig()) {
    root.innerHTML = renderMissingConfig();
    return;
  }

  if (!state.session) {
    root.innerHTML = renderAuth();
    bindAuthEvents();
    globalThis.lucide?.createIcons?.({ attrs: { "stroke-width": 1.8 } });
    return;
  }

  root.innerHTML = `
    <div class="app-shell workspace-shell ${state.selectedProject ? "workspace-atlas project-atlas" : "workspace-atlas"}">
      ${renderWorkspaceHeader()}
      <main class="main-surface">
        ${renderTopbar()}
        ${renderFeedback()}
        ${state.selectedProject ? renderProjectModule() : renderWorkspaceDashboard()}
      </main>
      ${renderWorkspaceTour()}
      ${state.selectedProject && canManageRequirements(state.selectedOrganization?.role) ? renderAssistantDock() : ""}
    </div>
  `;
  bindEvents();
  globalThis.lucide?.createIcons?.({ attrs: { "stroke-width": 1.8 } });
}

function renderMissingConfig() {
  return `
    <main class="setup-screen">
      <section class="setup-panel">
        <div class="brand-lockup">
          <img class="brand-mark" src="./src/brand/mark.png" alt="" width="68" height="68" />
          <div>
            <p class="eyebrow">Setup required</p>
            <h1>Connect SMART-S2D to Supabase</h1>
          </div>
        </div>
        <p>Create <code>frontend/src/env.local.js</code> from <code>frontend/src/env.local.example.js</code>, then add your Supabase URL and anon key.</p>
        <pre>Copy-Item frontend/src/env.local.example.js frontend/src/env.local.js</pre>
      </section>
    </main>
  `;
}

function renderAuth() {
  const isSignUp = state.authMode === "signUp";
  const actionLabel = isSignUp ? "Create account" : "Sign in";
  return `
    <main class="auth-screen">
      <section class="auth-story" aria-label="About SMART-S2D">
        <p>Requirements,<br /><em>connected.</em></p>
      </section>
      <section class="auth-panel" aria-labelledby="auth-title">
        <div class="auth-card">
          <h1 id="auth-title" class="auth-brand"><img src="./src/brand/wordmark.png" alt="SMART-S2D" /></h1>
          ${["forgotPassword", "resetPassword"].includes(state.authMode) ? renderPasswordRecovery() : `
          <div class="auth-tabs" role="group" aria-label="Account access">
            <button data-auth-mode="signIn" aria-pressed="${!isSignUp}" type="button">Sign in</button>
            <button data-auth-mode="signUp" aria-pressed="${isSignUp}" type="button">Create account</button>
          </div>
          <form class="auth-form" data-form="auth" novalidate>
            ${isSignUp ? renderAuthField("fullName", "Full name", "text", "name") : ""}
            ${renderAuthField("email", "Email address", "email", "username", "name@example.com")}
            ${renderAuthField("password", "Password", "password", isSignUp ? "new-password" : "current-password")}
            ${isSignUp ? "" : '<button class="auth-text-button" type="button" data-forgot-password>Forgot password?</button>'}
            <p class="auth-feedback" role="alert">${escapeHtml(state.error)}</p>
            <p class="auth-status" role="status">${escapeHtml(state.notice)}</p>
            <button class="auth-submit" type="submit"><span>${actionLabel}</span><span class="auth-arrow" aria-hidden="true"></span></button>
          </form>`}
        </div>
      </section>
    </main>
  `;
}

function renderAuthField(name, label, type, autocomplete, placeholder = "") {
  return `
    <div class="auth-field">
      <label for="auth-${name}">${label}</label>
      <div class="auth-input">
        <input id="auth-${name}" name="${name}" type="${type}" autocomplete="${autocomplete}"
          ${placeholder ? `placeholder="${placeholder}"` : ""}
          aria-describedby="auth-${name}-error" required />
        ${type === "password" ? `<button class="auth-reveal" type="button" aria-controls="auth-${name}" aria-label="Show password" title="Show password"><i data-lucide="eye" aria-hidden="true"></i></button>` : ""}
      </div>
      <span class="auth-field-error" id="auth-${name}-error"></span>
    </div>
  `;
}

function renderPasswordRecovery() {
  const changing = state.authMode === "resetPassword";
  return `
    <h2 class="auth-recovery-title">${changing ? "Choose a new password" : "Reset your password"}</h2>
    <p class="auth-recovery-description">${changing ? "Enter and confirm your new password." : "Enter your email address and we’ll send you a reset link."}</p>
    <form class="auth-form" data-form="password-recovery">
      ${changing ? renderAuthField("password", "New password", "password", "new-password") +
        renderAuthField("confirmPassword", "Confirm new password", "password", "new-password")
        : renderAuthField("email", "Email address", "email", "email", "name@example.com")}
      <p class="auth-feedback" role="alert">${escapeHtml(state.error)}</p>
      <p class="auth-status" role="status">${escapeHtml(state.notice)}</p>
      <button class="auth-submit" type="submit"><span>${changing ? "Update password" : "Send reset link"}</span><span class="auth-arrow" aria-hidden="true"></span></button>
      <button class="auth-text-button" type="button" data-back-to-sign-in>Back to sign in</button>
    </form>`;
}

function bindPasswordVisibility(form) {
  for (const button of form.querySelectorAll(".auth-reveal")) {
    button.addEventListener("click", () => {
      const field = document.getElementById(button.getAttribute("aria-controls"));
      const show = field.type === "password";
      field.type = show ? "text" : "password";
      const label = show ? "Hide password" : "Show password";
      button.setAttribute("aria-label", label);
      button.title = label;
      button.innerHTML = `<i data-lucide="${show ? "eye-off" : "eye"}" aria-hidden="true"></i>`;
      globalThis.lucide?.createIcons?.({ attrs: { "stroke-width": 1.8 } });
    });
  }
}

function showAuthMode(mode, email = "", notice = "") {
  state.authMode = mode;
  state.error = "";
  state.notice = notice;
  render();
  const field = root.querySelector("#auth-email");
  if (field) {
    field.value = email;
    field.focus();
  }
}

function bindPasswordRecovery(form) {
  bindPasswordVisibility(form);
  form.querySelector("[data-back-to-sign-in]").addEventListener("click", () => {
    if (state.loading) return;
    state.recoveryAccessToken = "";
    showAuthMode("signIn", form.elements.email?.value ?? "");
  });

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (state.loading) return;
    const { email, password, confirmPassword } = form.elements;
    const feedback = form.querySelector(".auth-feedback");
    const status = form.querySelector(".auth-status");
    const submit = form.querySelector(".auth-submit");
    for (const field of [password, confirmPassword].filter(Boolean)) setAuthFieldError(field, "");
    feedback.textContent = "";
    status.textContent = "";
    if (password) {
      const invalid = password.value.length < 6 || password.value !== password.value.trim();
      const mismatch = password.value !== confirmPassword.value;
      if (invalid || mismatch) {
        const field = invalid ? password : confirmPassword;
        setAuthFieldError(field, invalid ? "Use at least 6 characters with no spaces at the beginning or end." : "The passwords don’t match.");
        field.focus();
        return;
      }
    }

    state.loading = true;
    submit.setAttribute("aria-disabled", "true");
    for (const field of [email, password, confirmPassword].filter(Boolean)) field.readOnly = true;
    status.textContent = password ? "Updating password…" : "Requesting reset link…";
    try {
      if (password) {
        await resetPassword(state.recoveryAccessToken, password.value);
        state.recoveryAccessToken = "";
        showAuthMode("signIn", "", "Password updated. Sign in with your new password.");
      } else {
        // Keep this identical to the production/local redirect allow-list entry.
        // Supabase adds the recovery credentials to the returned URL.
        const redirectUrl = new URL("/", getAppConfig().appUrl || location.origin);
        await sendPasswordReset(email.value.trim(), redirectUrl.href);
        status.textContent = "If an account exists for this email, you’ll receive a reset link shortly.";
      }
    } catch (error) {
      status.textContent = "";
      feedback.textContent = error.message || "Could not complete the password reset. Please try again.";
    } finally {
      state.loading = false;
      submit.removeAttribute("aria-disabled");
      for (const field of [email, password, confirmPassword].filter(Boolean)) field.readOnly = false;
    }
  });
}

function bindAuthEvents() {
  const recoveryForm = root.querySelector('[data-form="password-recovery"]');
  if (recoveryForm) {
    bindPasswordRecovery(recoveryForm);
    return;
  }
  const form = root.querySelector('[data-form="auth"]');
  const modes = root.querySelectorAll("[data-auth-mode]");
  const email = form.elements.email;
  const password = form.elements.password;
  bindPasswordVisibility(form);
  form.querySelector("[data-forgot-password]")?.addEventListener("click", () => {
    if (!state.loading) showAuthMode("forgotPassword", email.value);
  });

  for (const mode of modes) {
    mode.addEventListener("click", () => {
      if (state.loading || state.authMode === mode.dataset.authMode) return;
      const address = email.value;
      state.authMode = mode.dataset.authMode;
      state.error = "";
      state.notice = "";
      render();
      root.querySelector("#auth-email").value = address;
      root.querySelector('[data-auth-mode][aria-pressed="true"]').focus();
    });
  }

  form.addEventListener("input", (event) => {
    const field = event.target;
    if (field.hasAttribute("aria-invalid")) setAuthFieldError(field, "");
    form.querySelector(".auth-feedback").textContent = "";
  });

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (state.loading) return;

    const fullName = form.elements.fullName;
    const values = {
      fullName: fullName?.value.trim() ?? "",
      email: email.value.trim(),
      password: password.value.trim(),
    };
    const errors = [
      ...(fullName ? [[fullName, values.fullName ? "" : "Enter your full name."]] : []),
      [email, !values.email ? "Enter your email address." : email.validity.typeMismatch ? "Enter a valid email address." : ""],
      [password, values.password ? "" : "Enter your password."],
    ];
    for (const [field, message] of errors) setAuthFieldError(field, message);
    const firstError = errors.find(([, message]) => message);
    if (firstError) {
      firstError[0].focus();
      return;
    }

    const submit = form.querySelector(".auth-submit");
    const label = submit.firstElementChild;
    const idleLabel = label.textContent;
    const feedback = form.querySelector(".auth-feedback");
    const status = form.querySelector(".auth-status");
    state.loading = true;
    state.error = "";
    state.notice = "";
    feedback.textContent = "";
    status.textContent = "";
    submit.setAttribute("aria-disabled", "true");
    modes.forEach((mode) => { mode.disabled = true; });
    for (const [field] of errors) field.readOnly = true;
    label.textContent = fullName ? "Creating account…" : "Signing in…";
    status.textContent = label.textContent;

    try {
      await (fullName ? handleSignUp(values) : handleSignIn(values));
      password.value = "";
    } catch (error) {
      state.error = error.message ?? String(error);
    } finally {
      state.loading = false;
      if (state.session) {
        render();
      } else {
        submit.removeAttribute("aria-disabled");
        modes.forEach((mode) => { mode.disabled = false; });
        for (const [field] of errors) field.readOnly = false;
        label.textContent = idleLabel;
        feedback.textContent = state.error;
        status.textContent = state.notice;
      }
    }
  });
}

function setAuthFieldError(field, message) {
  document.getElementById(`${field.id}-error`).textContent = message;
  if (message) field.setAttribute("aria-invalid", "true");
  else field.removeAttribute("aria-invalid");
}

function renderWorkspaceHeader() {
  const projectOpen = Boolean(state.selectedProject);
  return `
    <header class="workspace-header">
      <button class="brand-row workspace-tour-trigger" type="button" data-action="start-workspace-tour" aria-label="SMART-S2D Workspace tour" aria-expanded="${state.workspaceTourStep !== null}" title="Start the Workspace tour">
        <img class="brand-mark" src="./src/brand/mark.png" alt="" width="36" height="36" />
        <span class="workspace-tour-brand-text">
          <strong>SMART-S2D</strong>
          <span>Support Software</span>
        </span>
      </button>

      <nav class="module-nav" aria-label="Workspace navigation">
        <button class="${!projectOpen ? "active" : ""}" data-action="go-workspace" ${projectOpen ? "" : 'aria-current="page"'}>Workspace</button>
        ${MODULES.filter(([id]) => canAccessModule(id)).map(
          ([id, label]) => `
            <button class="${state.activeModule === id && projectOpen ? "active" : ""}" data-action="set-module" data-module="${id}" ${projectOpen ? "" : "disabled"} ${projectOpen && state.activeModule === id ? 'aria-current="page"' : ""}>
              ${label}
            </button>
          `,
        ).join("")}
      </nav>

      ${renderWorkspaceActions()}
    </header>
  `;
}

function renderWorkspaceTour() {
  const step = state.workspaceTourStep;
  if (step === null) return "";
  const { title, text } = WORKSPACE_TOUR[step];
  const last = step === WORKSPACE_TOUR.length - 1;
  return `
    <aside class="workspace-tour" aria-labelledby="workspace-tour-title" tabindex="-1">
      <div class="pipeline-header">
        <p class="eyebrow">Workspace tour · ${step + 1} of ${WORKSPACE_TOUR.length}</p>
        <button class="ghost-button" type="button" data-action="end-workspace-tour" aria-label="Close Workspace tour">×</button>
      </div>
      <h2 id="workspace-tour-title">${title}</h2>
      <p>${text}</p>
      <div class="button-row">
        ${step ? '<button class="ghost-button" type="button" data-action="previous-tour-step">Back</button>' : ""}
        ${last && state.selectedProject ? '<button class="secondary-button" type="button" data-action="tour-open-requirements">Open Requirements</button>' : ""}
        <button class="primary-button" type="button" data-action="${last ? "end-workspace-tour" : "next-tour-step"}">${last ? "Done" : "Next"}</button>
      </div>
    </aside>`;
}

function focusWorkspaceTour() {
  const { target } = WORKSPACE_TOUR[state.workspaceTourStep];
  const element = root.querySelector(target);
  if (element && !element.closest(".workspace-header")) {
    element.scrollIntoView({ block: "start", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
  }
  root.querySelector(".workspace-tour")?.focus({ preventScroll: true });
}

function renderThemeToggle() {
  const next = document.documentElement.dataset.theme === "light" ? "Dark" : "Light";
  const icon = next === "Light" ? "sun" : "moon";
  return `<button class="icon-button topbar-icon theme-toggle" type="button" data-theme-toggle aria-label="Switch to ${next.toLowerCase()} mode" title="Switch to ${next.toLowerCase()} mode"><i data-lucide="${icon}"></i></button>`;
}

function renderWorkspaceActions() {
  return `
    <div class="topbar-actions" role="group" aria-label="Workspace actions">
      <span class="role-chip">${escapeHtml(state.activeRole)}</span>
      ${renderThemeToggle()}
      <button class="icon-button topbar-icon" data-action="refresh" type="button" aria-label="Refresh workspace" title="Refresh workspace"><i data-lucide="refresh-cw"></i></button>
      <button class="icon-button topbar-icon" data-action="sign-out" type="button" aria-label="Sign out" title="Sign out"><i data-lucide="log-out"></i></button>
    </div>
  `;
}

function renderTopbar() {
  const titles = {
    wizard: "New requirement",
    requirements: "Requirements",
    taxonomy: "Taxonomy",
    search: "Search",
    assistant: "AI Assistant",
    reports: "Reports",
    settings: "Settings",
    contact: "Help & Contact",
  };
  return `
    ${state.selectedProject ? `<div class="project-context"><span>${state.activeModule === "dashboard" ? "Project workspace" : escapeHtml(state.selectedProject.name)}</span><span>${escapeHtml(state.selectedOrganization?.name ?? "")}</span></div>` : ""}
    <header class="topbar"><h1>${escapeHtml(state.selectedProject ? (titles[state.activeModule] ?? state.selectedProject.name) : "Workspace")}</h1></header>
  `;
}

function renderFeedback() {
  return `
    ${state.loading ? `<div class="notice">Working...</div>` : ""}
    ${state.notice && (!state.noticeModule || state.noticeModule === state.activeModule) ? `<div class="notice">${escapeHtml(state.notice)}</div>` : ""}
    ${state.error ? `<div class="error-box">${escapeHtml(state.error)}</div>` : ""}
  `;
}

function renderWorkspaceDashboard() {
  const canManageOrg = canManageOrganization(state.selectedOrganization?.role);
  const compactCompany = state.selectedOrganization && !canManageUsers(state.selectedOrganization.role);
  const showCompanyBeforeProjects = compactCompany && canManageOrg;
  const canCreateProjects = canCreateProject(state.selectedOrganization?.role);
  const editingProject = state.projects.find((project) => project.id === state.editingProjectId);
  const companyPanel = state.selectedOrganization && canManageOrg ? `
    <article class="panel workspace-company-controls">
      <div class="section-heading">
        <div>
          <p class="eyebrow">Company Controls</p>
          <h2>${escapeHtml(state.selectedOrganization.name)}</h2>
        </div>
        <span class="count-pill">${escapeHtml(state.selectedOrganization.role ?? "Member")}</span>
      </div>
      ${renderOrganizationManagement()}
    </article>` : "";
  return `
    <p class="glass-map-intro">Set up a company, open a project, and start capturing requirements.</p>
    <ol class="glass-map" aria-label="Workspace setup progress">
      <li ${state.selectedOrganization ? 'class="glass-map-complete"' : 'aria-current="step"'}>
        <span class="glass-map-marker" aria-hidden="true">${state.selectedOrganization ? "✓" : "1"}</span><strong>Company</strong>
        ${state.selectedOrganization ? '<span class="auth-visually-hidden">completed</span>' : ""}
      </li>
      <li ${state.selectedOrganization ? 'aria-current="step"' : ''}>
        <span class="glass-map-marker" aria-hidden="true">2</span><strong>Project</strong>
      </li>
      <li><span class="glass-map-marker" aria-hidden="true">3</span><strong>Requirements</strong></li>
    </ol>
    <section class="workspace-grid${compactCompany ? " workspace-grid-compact-company" : ""}">
      <article class="panel workspace-companies">
        <div class="section-heading">
          <h2>Company setup</h2>
          <span class="count-pill">${state.organizations.length}</span>
        </div>
        ${renderCompanyActions()}
        <div class="list-stack">
          ${state.organizations.map(renderOrganizationCard).join("") || `<p class="muted">No companies yet.</p>`}
        </div>
      </article>

      ${showCompanyBeforeProjects ? companyPanel : ""}

      <article class="panel workspace-projects ${state.selectedOrganization ? "" : "workspace-projects-empty"}">
        <div class="section-heading">
          <h2>Projects</h2>
          <span class="count-pill">${state.projects.length}</span>
        </div>
        ${
          state.selectedOrganization && canCreateProjects
            ? `<form class="stack-form project-create">
                <label class="field"><span>Project name</span><input data-form-field="projectName" /></label>
                <label class="field"><span>Description (optional)</span><input data-form-field="projectDescription" /></label>
                <button class="primary-button" data-action="create-project" type="button">Create project</button>
              </form>`
            : state.selectedOrganization
              ? ""
            : `<div class="workspace-empty"><div><h3>No projects yet</h3><p>Select, create, or join a company to see its projects.</p></div></div>`
        }
        <div class="list-stack">
          ${state.projects.map(renderProjectCard).join("") || (state.selectedOrganization ? `<p class="muted">No projects yet.</p>` : "")}
        </div>
        ${editingProject && canManageProject(state.selectedOrganization?.role, editingProject, state.session?.user?.id)
          ? `<form class="stack-form edit-block project-editor" aria-labelledby="project-editor-title" data-project-id="${escapeHtml(editingProject.id)}">
              <h3 id="project-editor-title">Edit project</h3>
              <label class="field"><span>Project name</span><input data-form-field="projectUpdateName" value="${escapeHtml(editingProject.name)}" /></label>
              <label class="field"><span>Description</span><input data-form-field="projectUpdateDescription" value="${escapeHtml(editingProject.description || "")}" /></label>
              <label class="field"><span id="project-update-status-label">Status</span><select aria-labelledby="project-update-status-label" data-form-field="projectUpdateStatus">
                ${["Active", "Archived"].map((status) => `<option ${editingProject.status === status ? "selected" : ""}>${status}</option>`).join("")}
              </select></label>
              <div class="button-row">
                <button class="ghost-button" data-action="cancel-project-update" type="button">Cancel</button>
                <button class="primary-button" data-action="update-selected-project" type="button">Save project changes</button>
              </div>
            </form>`
          : ""}
      </article>

      ${showCompanyBeforeProjects ? "" : companyPanel}
    </section>
  `;
}

function renderCompanyActions() {
  return `
        <fieldset class="workspace-company-actions">
          <legend class="auth-visually-hidden">Company action</legend>
          <input class="auth-visually-hidden" type="radio" name="company-action" id="company-create" value="create" ${state.companyAction === "create" ? "checked" : ""} />
          <input class="auth-visually-hidden" type="radio" name="company-action" id="company-join" value="join" ${state.companyAction === "join" ? "checked" : ""} />
          <label for="company-create">Create</label>
          <label for="company-join">Join with code</label>
          <form class="stack-form workspace-create">
            <label class="field"><span>Company name</span><input data-form-field="organizationName" placeholder="e.g. Northstar Engineering" /></label>
            <label class="field"><span>Description (optional)</span><input data-form-field="organizationDescription" /></label>
            <button class="primary-button" data-action="create-organization" type="button">Create company</button>
          </form>
          <form class="stack-form workspace-join">
            <label class="field"><span>Company invite code</span><input data-form-field="inviteCode" inputmode="numeric" maxlength="6" placeholder="6 digits" /></label>
            <button class="secondary-button" data-action="join-organization" type="button">Join company</button>
          </form>
        </fieldset>
  `;
}

function renderOrganizationCard(organization) {
  return `
    <article class="record-card ${state.selectedOrganization?.id === organization.id ? "selected" : ""}">
      <strong>${escapeHtml(organization.name)}</strong>
      <span>${escapeHtml(organization.description || "No description")}</span>
      <small>${escapeHtml(organization.role ?? "Member")} ${canManageUsers(organization.role) && organization.invite_code ? `- Code ${escapeHtml(organization.invite_code)}` : ""}</small>
      <div class="button-row">
        <button class="tiny-button" data-action="select-organization" data-id="${organization.id}" type="button">Open</button>
        ${
          canManageOrganization(organization.role)
            ? `<button class="tiny-button" data-action="update-organization" data-id="${organization.id}" type="button">Update</button>`
            : ""
        }
        ${canDeleteOrganization(organization.role) ? `<button class="tiny-button danger" data-action="delete-organization" data-id="${organization.id}" type="button">Delete</button>` : ""}
      </div>
    </article>
  `;
}

function renderProjectCard(project) {
  const canManage = canManageProject(state.selectedOrganization?.role, project, state.session?.user?.id);
  return `
    <article class="record-card ${state.selectedProject?.id === project.id ? "selected" : ""}">
      <strong>${escapeHtml(project.name)}</strong>
      <span>${escapeHtml(project.description || "No description")}</span>
      <small>${escapeHtml(project.status)}</small>
      <div class="button-row">
        <button class="tiny-button" data-action="select-project" data-id="${project.id}" type="button">Open</button>
        ${
          canManage
            ? `<button class="tiny-button" data-action="update-project" data-id="${project.id}" type="button">Update</button>
               <button class="tiny-button danger" data-action="delete-project" data-id="${project.id}" type="button">Delete</button>`
            : ""
        }
      </div>
    </article>
  `;
}

function renderOrganizationManagement() {
  const canManageMembers = canManageUsers(state.selectedOrganization?.role);
  return `
    <div class="management-grid">
      <form class="stack-form">
        <input data-form-field="organizationUpdateName" value="${escapeHtml(state.selectedOrganization.name)}" placeholder="Company name" />
        <input data-form-field="organizationUpdateDescription" value="${escapeHtml(state.selectedOrganization.description || "")}" placeholder="Description" />
        <button class="secondary-button" data-action="update-selected-organization" type="button">Save company changes</button>
      </form>
      ${canManageMembers ? `<div class="invite-panel">
        <span>Invite code</span>
        <strong>${escapeHtml(state.selectedOrganization.invite_code ?? "------")}</strong>
        <button class="secondary-button" data-action="regenerate-invite-code" type="button">Generate new code</button>
      </div>` : ""}
      ${canManageMembers ? `<form class="stack-form">
        <label class="field"><span>Member email</span><input data-form-field="memberEmail" type="email" placeholder="name@example.com" /></label>
        <label class="field"><span>Role</span><select data-form-field="memberRole">
          ${["Analyst", "Software User", "Project Manager"].map((role) => `<option>${role}</option>`).join("")}
        </select></label>
        <p class="muted member-access-note">Analysts and Software Users manage their requirements. Only Project Managers receive project controls.</p>
        <button class="secondary-button" data-action="add-member" type="button">Add member</button>
      </form>
      <div class="member-list" aria-labelledby="company-members-title">
        <div class="member-list-heading"><h3 id="company-members-title">Company members</h3><span class="count-pill">${state.organizationMembers.length}</span></div>
        ${state.organizationMembers.map(renderOrganizationMember).join("") || `<p class="muted">No members loaded.</p>`}
      </div>` : ""}
    </div>
  `;
}

function renderOrganizationMember(member) {
  const currentUser = member.user_id === state.session?.user?.id;
  const name = member.full_name || member.email || "Company member";
  return `<div class="company-member-row">
    <div class="company-member-identity">
      <strong>${escapeHtml(name)}${currentUser ? ' <span class="member-you">You</span>' : ""}</strong>
      ${member.email && member.email !== name ? `<span>${escapeHtml(member.email)}</span>` : ""}
    </div>
    <span class="role-chip">${escapeHtml(member.role)}</span>
    ${currentUser ? "" : `<button class="icon-button danger" type="button" data-action="remove-member" data-id="${escapeHtml(member.id)}" aria-label="Remove ${escapeHtml(name)} from company" title="Remove member"><i data-lucide="user-minus"></i></button>`}
  </div>`;
}

function renderProjectModule() {
  if (state.activeModule === "wizard") return renderWizard();
  if (state.activeModule === "requirements") return renderRequirements();
  if (state.activeModule === "taxonomy") return renderTaxonomy();
  if (state.activeModule === "search") return renderSearch();
  if (state.activeModule === "assistant") return renderAssistantPage();
  if (state.activeModule === "reports") return renderReports();
  if (state.activeModule === "settings") return renderSettings();
  if (state.activeModule === "contact") return renderContact();
  return renderDashboard();
}

function renderDashboard() {
  const summary = buildDashboardSummary(mapRequirementsForDomain(state.requirements));
  const stages = REQUIREMENT_STATUSES.map((status) => ({ status, count: summary.byStatus[status] ?? 0 }));
  const subjects = Object.entries(summary.bySubject).sort(([, left], [, right]) => right - left);

  return `
    <section class="panel project-pipeline" aria-labelledby="pipeline-title">
      <div class="pipeline-header">
        <div>
          <p class="eyebrow">${escapeHtml(state.selectedOrganization?.name ?? "Project dashboard")}</p>
          <h2 id="pipeline-title">Requirements pipeline</h2>
        </div>
        ${canManageRequirements(state.selectedOrganization?.role) ? '<button class="primary-button" type="button" data-action="set-module" data-module="wizard">+ New requirement</button>' : ""}
      </div>

      <div class="pipeline-summary">
        <strong>${summary.totalRequirements}</strong>
        <span>Total requirements</span>
      </div>
      <div class="pipeline-track" aria-hidden="true">
        ${stages.filter(({ count }) => count > 0).map(({ status, count }) =>
          `<span class="pipeline-meter" data-status="${status}" style="flex-grow: ${count}"></span>`).join("")}
      </div>
      <div class="pipeline-stages" role="group" aria-label="Find requirements by status">
        ${stages.map(({ status, count }) => `
          <button class="pipeline-stage" type="button" data-action="view-project-status" data-status="${status}">
            <span>${escapeHtml(displayStatusName(status))}</span>
            <strong>${count}</strong>
          </button>
        `).join("")}
      </div>
    </section>

    <section class="panel project-subjects" aria-labelledby="project-subjects-title">
      <h2 id="project-subjects-title">Requirements by subject</h2>
      ${subjects.length ? `
        <ul class="project-subject-list">
          ${subjects.map(([subject, count]) => `
            <li>
              <div><span>${escapeHtml(displaySubjectName(subject))}</span><strong>${count}</strong></div>
              <meter min="0" max="${summary.totalRequirements}" value="${count}" aria-label="${escapeHtml(displaySubjectName(subject))}"></meter>
            </li>
          `).join("")}
        </ul>
      ` : `
        <div class="project-empty">
          <strong>No requirements yet</strong>
          <p class="muted">Add a requirement to see how your project is distributed by subject.</p>
        </div>
      `}
    </section>
  `;
}

function renderWizard() {
  const missing = getMissingTemplateFields(state.templateValues);
  const importMode = ["XML", "DOCX"].includes(state.importSource);
  const activeCandidate = getActiveImportCandidate();
  const candidateAlreadySaved = Boolean(activeCandidate?.savedRequirementId);
  return `
    <section class="panel requirement-studio studio-flow" aria-labelledby="studio-flow-title">
      <h2 id="studio-flow-title">Write &amp; Review</h2>
      <div class="studio-steps" role="group" aria-label="Requirement editor step">
        <button type="button" data-studio-step="write" aria-pressed="true" aria-controls="studio-write">Write</button>
        <button type="button" data-studio-step="review" aria-pressed="false" aria-controls="studio-review">Review</button>
      </div>
      <div id="studio-write" data-studio-panel="write">
        <div class="studio-sources" role="group" aria-label="Requirement source">
          <button type="button" aria-pressed="${state.importSource === "Manual"}" data-action="set-source" data-source="Manual">Form editor</button>
          <button type="button" aria-pressed="${state.importSource === "Paste"}" data-action="set-source" data-source="Paste">Text editor</button>
          <button type="button" aria-pressed="${importMode}" data-action="set-source" data-source="${state.importFileType}">Import requirements</button>
        </div>
        ${state.importSource === "Manual" ? "" : renderImportPanel()}
        <div class="studio-category">
          <label class="field" for="studio-category"><span>Software requirement type</span>
            <select id="studio-category" data-action="select-category">
              ${Object.keys(SOFTWARE_CATEGORY_TEMPLATES).map((category) => `<option value="${escapeHtml(category)}" ${state.selectedCategory === category ? "selected" : ""}>${escapeHtml(displaySubjectName(category))}</option>`).join("")}
            </select>
          </label>
          <p>${escapeHtml(SOFTWARE_CATEGORY_TEMPLATES[state.selectedCategory].intent)}</p>
        </div>
        ${renderTemplateForm()}
        ${state.importSource === "Manual" ? `<div class="button-row contextual-assistant-action"><button class="ghost-button" type="button" data-action="assistant-review-form"><i data-lucide="sparkles"></i> Review this form with the assistant</button></div>` : ""}
        <p class="studio-required-note" data-missing-fields role="status" ${missing.length ? "" : "hidden"}><strong>Complete before review:</strong> <span>${missing.map(escapeHtml).join(", ")}</span>.</p>
        ${candidateAlreadySaved ? `<p class="studio-saved-note" role="status">${escapeHtml(activeCandidate.savedCode)} was saved from this imported candidate. Choose another candidate to create a new requirement.</p>` : ""}
        <div class="studio-review-actions">
          <button class="primary-button" type="button" data-studio-step="review" data-completion-control ${missing.length || candidateAlreadySaved ? "disabled" : ""}>Review statement →</button>
        </div>
      </div>

      <div id="studio-review" data-studio-panel="review" hidden>
        <h3 id="studio-review-title" tabindex="-1">Generated statement</h3>
        <div data-studio-preview>${renderStudioPreview()}</div>
        <div class="studio-review-actions">
          <button class="ghost-button" type="button" data-studio-step="write">Back to writing</button>
          <button class="secondary-button" type="button" data-action="copy-statement">Copy statement</button>
          <button class="primary-button" type="button" data-action="save-requirement" data-completion-control ${missing.length || candidateAlreadySaved ? "disabled" : ""}>Save requirement</button>
        </div>
        <p class="studio-copy-status" data-studio-copy-status role="status"></p>
      </div>
    </section>
  `;
}

function getActiveImportCandidate() {
  return state.importCandidates.find((candidate) => candidate.tempId === state.activeImportCandidateId) ?? null;
}

function updateWizardCompletionState() {
  const missing = getMissingTemplateFields(state.templateValues);
  const alreadySaved = Boolean(getActiveImportCandidate()?.savedRequirementId);
  const note = root.querySelector("[data-missing-fields]");
  if (note) {
    note.hidden = missing.length === 0;
    const list = note.querySelector("span");
    if (list) list.textContent = missing.join(", ");
  }
  root.querySelectorAll("[data-completion-control]").forEach((button) => {
    button.disabled = missing.length > 0 || alreadySaved;
  });
}

function renderStudioPreview(showDetails = false) {
  const statement = buildTemplateStatement(state.selectedCategory, state.templateValues);
  const validation = validateRequirementWriting(statement);
  const suggestion = suggestSmartCategory(statement);

  return `
    <blockquote>${escapeHtml(statement)}</blockquote>
    <div class="studio-validation">
      <strong>${validation.warnings.length ? "Writing feedback" : "Meets writing guidance"}</strong>
      ${validation.warnings.length ? `<ul>${validation.warnings.map((warning) => `<li>${escapeHtml(warning)}</li>`).join("")}</ul>` : ""}
    </div>
    <details class="studio-details" ${showDetails ? "open" : ""}>
      <summary>Summary and classification</summary>
      <p>${escapeHtml(buildHumanSummary(state.templateValues))}</p>
      <p><strong>${escapeHtml(displaySubjectName(suggestion.subject))}</strong><br />
      ${escapeHtml(suggestion.category)} · ${Math.round(suggestion.confidence * 100)}% confidence<br />
      ${escapeHtml(suggestion.reason)}</p>
      <div class="taxonomy-strip">
        ${REQUIREMENT_TAXONOMIES.map((taxonomy) => `<span class="${taxonomy.enabled ? "active" : "locked"}">${escapeHtml(taxonomy.name)}</span>`).join("")}
      </div>
    </details>
  `;
}

function renderImportPanel() {
  if (state.importSource === "Paste") {
    return `
      <div class="import-panel text-editor-panel">
        <label class="field"><span>Write or paste a requirement</span>
          <textarea data-action="set-import-text" rows="6" placeholder="Example: The software shall display requirement status to analysts.">${escapeHtml(state.importText)}</textarea>
        </label>
        <div class="button-row">
          <button class="secondary-button" type="button" data-action="generalize-text">Fill form from text</button>
          <button class="ghost-button" type="button" data-action="assistant-from-text"><i data-lucide="sparkles"></i> Ask the assistant</button>
        </div>
      </div>`;
  }
  return `
    <div class="import-panel">
      <div class="import-type-switch" role="group" aria-label="Import file type">
        <button type="button" data-action="set-import-type" data-source="XML" aria-pressed="${state.importFileType === "XML"}">XML</button>
        <button type="button" data-action="set-import-type" data-source="DOCX" aria-pressed="${state.importFileType === "DOCX"}">DOCX</button>
      </div>
      <div class="file-import-row">
        <label class="file-drop">
          <i data-lucide="${state.importFileType === "XML" ? "file-code-2" : "file-text"}" aria-hidden="true"></i>
          <span><strong>${state.importFileName ? escapeHtml(state.importFileName) : `Choose a ${state.importFileType} file`}</strong><small>${state.importFileName ? "The file stays available until you remove it." : "The imported requirements remain editable before saving."}</small></span>
          <input type="file" data-import-file accept="${state.importFileType === "XML" ? ".xml,text/xml,application/xml" : ".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document"}" />
        </label>
        ${state.importFileName ? `<button class="icon-button danger remove-import-file" type="button" data-action="remove-import-file" title="Remove imported file" aria-label="Remove ${escapeHtml(state.importFileName)}"><i data-lucide="trash-2"></i></button>` : ""}
      </div>
      <div class="candidate-list">
        ${state.importCandidates.map((candidate, index) => `<article class="candidate-card ${candidate.savedRequirementId ? "is-saved" : ""}"><div class="candidate-heading"><strong>${escapeHtml(candidate.tempId)} ${escapeHtml(candidate.title)}</strong><div class="candidate-heading-actions">${candidate.savedRequirementId ? `<span class="status-badge">Saved as ${escapeHtml(candidate.savedCode)}</span>` : ""}<button type="button" class="icon-button danger candidate-remove" data-action="remove-import-candidate" data-index="${index}" title="Remove imported requirement" aria-label="Remove ${escapeHtml(candidate.tempId)}"><i data-lucide="trash-2"></i></button></div></div><span>${escapeHtml(candidate.rawText)}</span><div class="button-row"><button type="button" class="tiny-button" data-action="use-import-candidate" data-index="${index}" ${candidate.savedRequirementId ? "disabled" : ""}>Use in form</button><button type="button" class="tiny-button" data-action="assistant-import-candidate" data-index="${index}" ${candidate.savedRequirementId ? "disabled" : ""}><i data-lucide="sparkles"></i> Ask assistant</button></div></article>`).join("")}
      </div>
    </div>
  `;
}

function renderTemplateForm() {
  return `
    <form class="template-form">
      ${renderField("softwareName", "Software name")}
      ${renderSelect("obligation", "Obligation", ["shall", "should", "must"])}
      ${renderSelect("relationVerb", "Relation verb", ["ensure", "require", "adopt"])}
      ${renderField("genericSubject", "Generic subject")}
      ${renderField("specificSubjectName", "Specific subject name")}
      ${renderSelect("priority", "Priority", REQUIREMENT_PRIORITIES)}
      ${renderField("specificSubjectStatement", "Specific subject statement", true)}
      ${renderField("specificSubjectModel", "Specific subject model")}
      ${renderSelect("status", "Status", REQUIREMENT_STATUSES, STATUS_LABELS)}
      <label class="field"><span>Source type</span><input value="${escapeHtml(displaySourceName(state.importSource))}" readonly aria-readonly="true" /></label>
      ${renderField("notes", "Notes", true)}
    </form>
  `;
}

function renderRequirements() {
  const groups = Object.keys(SOFTWARE_CATEGORY_TEMPLATES).map((subject) => ({
    subject,
    requirements: state.requirements.filter((item) => item.final_subject === subject),
  }));
  return `
    <section class="panel requirement-library" aria-labelledby="requirement-library-title">
      <div class="pipeline-header">
        <div>
          <p class="eyebrow">${escapeHtml(state.selectedOrganization?.name ?? "Project workspace")}</p>
          <h2 id="requirement-library-title">Requirements repository</h2>
        </div>
        <div class="button-row">
          <span class="count-pill">${state.requirements.length} total</span>
          ${canManageRequirements(state.selectedOrganization?.role) ? '<button class="primary-button" type="button" data-action="set-module" data-module="wizard">+ New requirement</button>' : ""}
        </div>
      </div>
      ${state.requirements.length
        ? `<div class="requirement-category-list">${groups.map(({ subject, requirements }) => `
            <details class="requirement-category-group" ${requirements.some(({ id }) => id === state.selectedRequirementId) ? "open" : ""}>
              <summary><span>${escapeHtml(displaySubjectName(subject))}</span><span class="count-pill">${requirements.length}</span><i data-lucide="chevron-down" aria-hidden="true"></i></summary>
              ${requirements.length ? `<div class="table-wrap"><table class="requirement-table">
                <thead><tr><th>Code</th><th>Requirement</th><th>Category</th><th>Priority</th><th>Status</th><th class="action-heading">Actions</th></tr></thead>
                <tbody>${requirements.map(renderRepositoryRequirementRow).join("")}</tbody>
              </table></div>` : `<p class="project-empty muted">No requirements in this category.</p>`}
            </details>`).join("")}</div>`
        : `<div class="project-empty"><strong>No requirements yet</strong><p class="muted">Create a requirement to start building this repository.</p></div>`}
    </section>
  `;
}

function renderRepositoryRequirementRow(requirement) {
  const selected = state.selectedRequirementId === requirement.id;
  const canEdit = canEditRequirement(state.selectedOrganization?.role, requirement, state.session?.user?.id);
  const canDelete = canDeleteRequirement(state.selectedOrganization?.role, requirement, state.session?.user?.id);
  const id = escapeHtml(requirement.id);
  return `<tr class="${selected ? "is-selected" : ""}">
    <td><span class="requirement-code">${escapeHtml(requirement.requirement_code)}</span></td>
    <td><strong>${escapeHtml(requirement.title)}</strong>${selected ? renderSelectedRequirement() : ""}</td>
    <td>${escapeHtml(requirement.final_category || "Unclassified")}</td>
    <td>${escapeHtml(requirement.priority)}</td>
    <td><span class="status-badge" data-status="${escapeHtml(requirement.status)}">${escapeHtml(displayStatusName(requirement.status))}</span></td>
    <td><div class="requirement-icon-actions">
      <button type="button" class="icon-button" data-action="${selected ? "close-library-requirement" : "select-requirement"}" data-id="${id}" title="${selected ? "Close details" : "View requirement"}" aria-label="${selected ? "Close details" : "View requirement"}"><i data-lucide="${selected ? "x" : "eye"}"></i></button>
      ${canEdit ? `<button type="button" class="icon-button" data-action="edit-requirement" data-id="${id}" title="Edit requirement" aria-label="Edit requirement"><i data-lucide="pencil"></i></button>` : ""}
      ${canDelete ? `<button type="button" class="icon-button danger" data-action="delete-requirement" data-id="${id}" title="Delete requirement" aria-label="Delete requirement"><i data-lucide="trash-2"></i></button>` : ""}
    </div></td>
  </tr>`;
}

function renderRequirementBoardCard(requirement) {
  const selected = state.selectedRequirementId === requirement.id;
  return `<li class="requirement-board-item">
    <button class="requirement-board-card" type="button" aria-expanded="${selected}" data-action="select-requirement" data-id="${escapeHtml(requirement.id)}">
      <span class="requirement-code">${escapeHtml(requirement.requirement_code)}</span>
      <strong>${escapeHtml(requirement.title)}</strong>
      <span class="requirement-board-subject">${escapeHtml(displaySubjectName(requirement.final_subject) || "Unclassified")}</span>
      <span class="requirement-board-priority" data-priority="${escapeHtml(requirement.priority)}">${escapeHtml(requirement.priority || "No")} priority</span>
    </button>
  </li>`;
}

function renderSearch() {
  const results = getFilteredRequirements();
  const labels = {
    keyword: "Keyword", subject: "Subject", priority: "Priority", status: "Status",
    category: "Category", sourceType: "Source", validationState: "Validation",
  };
  const activeFilters = Object.entries(state.filters).filter(([, value]) => value);

  const filters = `<section class="search-filters" aria-labelledby="search-filters-title">
        <div class="search-filter-heading"><h3 id="search-filters-title">Filters</h3>${activeFilters.some(([key]) => key !== "keyword") ? `<span>${activeFilters.filter(([key]) => key !== "keyword").length} active</span>` : ""}</div>
        ${renderFilters()}
      </section>`;

  return `
    <section class="panel requirement-library search-atlas" aria-labelledby="search-atlas-title">
      <div class="pipeline-header">
        <div>
          <p class="eyebrow">${escapeHtml(state.selectedOrganization?.name ?? "Project workspace")}</p>
          <h2 id="search-atlas-title">Search requirements</h2>
        </div>
        <span class="count-pill">${results.length} of ${state.requirements.length} requirements</span>
      </div>

      <label class="field search-keyword">
        <span>Keyword</span>
        <input type="search" data-filter="keyword" placeholder="Search titles and statements" value="${escapeHtml(state.filters.keyword)}" />
      </label>

      <div class="search-layout">
        ${filters}
        <div class="search-results">
      ${activeFilters.length ? `
        <div class="search-chips" role="group" aria-label="Active filters">
          ${activeFilters.map(([key, value]) => {
            const display = key === "subject" ? displaySubjectName(value) : key === "status" ? displayStatusName(value) : key === "sourceType" ? displaySourceName(value) : value;
            return `<button type="button" class="tiny-button" data-action="remove-search-filter" data-filter-key="${key}" aria-label="Remove ${escapeHtml(labels[key])} filter">${escapeHtml(labels[key])}: ${escapeHtml(display)} <span aria-hidden="true">×</span></button>`;
          }).join("")}
          <button type="button" class="ghost-button" data-action="clear-search-filters">Clear all</button>
        </div>
      ` : ""}

          ${renderSearchResults(results)}
        </div>
      </div>
    </section>
  `;
}

function renderSearchResults(results) {
  if (!results.length) {
    return `<div class="project-empty"><strong>${state.requirements.length ? "No matching requirements" : "No requirements yet"}</strong>
      <p class="muted">${state.requirements.length ? "Try a different keyword or remove a filter." : "Saved requirements will appear here."}</p></div>`;
  }

  return `<ul class="requirement-library-list">${results.map(renderSearchResult).join("")}</ul>`;
}

function renderSearchResult(requirement) {
  const selected = state.selectedRequirementId === requirement.id;
  const canEdit = canEditRequirement(state.selectedOrganization?.role, requirement, state.session?.user?.id);
  const canDelete = canDeleteRequirement(state.selectedOrganization?.role, requirement, state.session?.user?.id);
  const id = escapeHtml(requirement.id);
  return `
    <li class="requirement-library-item ${selected ? "is-open" : ""}">
      <div class="requirement-library-row">
        <div class="requirement-identity">
          <span class="requirement-code">${escapeHtml(requirement.requirement_code)}</span>
          <h3>${escapeHtml(requirement.title)}</h3>
          <p>${escapeHtml(displaySubjectName(requirement.final_subject))} · ${escapeHtml(requirement.final_category)}</p>
        </div>
        <div class="requirement-tags" aria-label="Requirement status and priority">
          <span class="status-badge" data-status="${escapeHtml(requirement.status)}">${escapeHtml(displayStatusName(requirement.status))}</span>
          <span>${escapeHtml(requirement.priority)} priority</span>
          <span>Validation: ${escapeHtml(requirement.validation_state)}</span>
        </div>
        <div class="requirement-icon-actions requirement-actions">
          <button class="icon-button" type="button" aria-expanded="${selected}" data-action="${selected ? "close-library-requirement" : "select-requirement"}" data-id="${id}" aria-label="${selected ? "Close requirement" : "View requirement"}" title="${selected ? "Close requirement" : "View requirement"}"><i data-lucide="${selected ? "x" : "eye"}"></i></button>
          ${canEdit ? `<button class="icon-button" type="button" data-action="edit-requirement" data-id="${id}" aria-label="Edit requirement" title="Edit requirement"><i data-lucide="pencil"></i></button>` : ""}
          ${canDelete ? `<button class="icon-button danger" type="button" data-action="delete-requirement" data-id="${id}" aria-label="Delete requirement" title="Delete requirement"><i data-lucide="trash-2"></i></button>` : ""}
        </div>
      </div>
      ${selected ? renderSelectedRequirement() : ""}
    </li>
  `;
}

function renderSelectedRequirement() {
  const requirement = state.requirements.find((item) => item.id === state.selectedRequirementId);
  if (!requirement) return "";
  if (state.editingRequirementId === requirement.id) return renderRequirementEditForm(requirement);
  const canEdit = canEditRequirement(state.selectedOrganization?.role, requirement, state.session?.user?.id);

  return `
    <aside class="detail-panel">
      <p class="eyebrow">${escapeHtml(requirement.requirement_code)}</p>
      <h2>${escapeHtml(requirement.title)}</h2>
      <blockquote>${escapeHtml(requirement.formal_statement)}</blockquote>
      <div class="button-row">
        ${
          canEdit
            ? `<button class="secondary-button" data-action="edit-requirement" data-id="${requirement.id}" type="button">Edit requirement</button>`
            : ""
        }
        ${
          canEdit
            ? `<select data-edit-field="status" data-id="${requirement.id}">
                ${REQUIREMENT_STATUSES.map((status) => `<option value="${escapeHtml(status)}" ${requirement.status === status ? "selected" : ""}>${escapeHtml(displayStatusName(status))}</option>`).join("")}
              </select>
              <select data-edit-field="priority" data-id="${requirement.id}">
                ${REQUIREMENT_PRIORITIES.map((priority) => `<option ${requirement.priority === priority ? "selected" : ""}>${priority}</option>`).join("")}
              </select>`
            : ""
        }
      </div>
    </aside>
  `;
}

function renderRequirementEditForm(requirement) {
  return `
    <aside class="detail-panel">
      <p class="eyebrow">Edit ${escapeHtml(requirement.requirement_code)}</p>
      <h2>Requirement editor</h2>
      <form class="template-form">
        ${renderRequirementEditField("title", "Title", requirement.title)}
        ${renderRequirementEditField("software_name", "Software name", requirement.software_name)}
        ${renderRequirementEditSelect("obligation", "Obligation", requirement.obligation, ["shall", "should", "must"])}
        ${renderRequirementEditSelect("relation_verb", "Relation verb", requirement.relation_verb, ["ensure", "require", "adopt"])}
        ${renderRequirementEditField("generic_subject", "Generic subject", requirement.generic_subject)}
        ${renderRequirementEditField("specific_subject_name", "Specific subject name", requirement.specific_subject_name)}
        ${renderRequirementEditField("specific_subject_statement", "Specific subject statement", requirement.specific_subject_statement, true)}
        ${renderRequirementEditField("specific_subject_model", "Specific subject model", requirement.specific_subject_model)}
        ${renderRequirementEditSelect("final_subject", "SMART subject", requirement.final_subject, Object.keys(SOFTWARE_CATEGORY_TEMPLATES), SUBJECT_LABELS)}
        ${renderRequirementEditField("final_category", "Final category", requirement.final_category)}
        ${renderRequirementEditSelect("priority", "Priority", requirement.priority, REQUIREMENT_PRIORITIES)}
        ${renderRequirementEditSelect("status", "Status", requirement.status, REQUIREMENT_STATUSES, STATUS_LABELS)}
        ${renderRequirementEditSelect("source_type", "Source type", requirement.source_type, SOURCE_TYPES, SOURCE_LABELS)}
        ${renderRequirementEditField("notes", "Notes", requirement.notes, true)}
      </form>
      <div class="button-row">
        <button class="primary-button" data-action="save-requirement-edits" data-id="${requirement.id}" type="button">Ok</button>
        <button class="ghost-button" data-action="cancel-requirement-edit" type="button">Cancel</button>
      </div>
    </aside>
  `;
}

function renderRequirementEditField(name, label, value, textarea = false) {
  return `
    <label class="field ${textarea ? "full" : ""}">
      <span>${label}</span>
      ${textarea ? `<textarea data-requirement-field="${name}" rows="3">${escapeHtml(value ?? "")}</textarea>` : `<input data-requirement-field="${name}" value="${escapeHtml(value ?? "")}" />`}
    </label>
  `;
}

function renderRequirementEditSelect(name, label, value, options, labels = {}) {
  return `
    <label class="field">
      <span>${label}</span>
      <select data-requirement-field="${name}">
        ${options.map((option) => `<option value="${escapeHtml(option)}" ${value === option ? "selected" : ""}>${escapeHtml(labels[option] ?? option)}</option>`).join("")}
      </select>
    </label>
  `;
}

function renderFilters() {
  return `
    <div class="filters">
      ${renderFilterSelect("subject", "Subject", ["", ...Object.keys(SOFTWARE_CATEGORY_TEMPLATES)], SUBJECT_LABELS)}
      ${renderFilterSelect("priority", "Priority", ["", ...REQUIREMENT_PRIORITIES])}
      ${renderFilterSelect("status", "Status", ["", ...REQUIREMENT_STATUSES], STATUS_LABELS)}
      ${renderFilterSelect("sourceType", "Source", ["", ...SOURCE_TYPES], SOURCE_LABELS)}
      ${renderFilterSelect("validationState", "Validation", ["", "Valid", "Warnings", "Blocked"])}
    </div>
  `;
}

function renderTaxonomy() {
  const subjects = Object.entries(SOFTWARE_CATEGORY_TEMPLATES).map(([name, template]) => ({
    name,
    intent: template.intent,
    records: state.requirements.filter((record) => record.final_subject === name),
  }));
  const resultButton = (name, count) => `<button class="secondary-button" type="button" data-action="view-taxonomy-subject" data-subject="${escapeHtml(name)}">View requirements (${count}) →</button>`;

  return `
    <section class="panel taxonomy-concepts" aria-labelledby="taxonomy-concepts-title">
      <p class="eyebrow">Hybrid taxonomy</p>
      <h2 id="taxonomy-concepts-title">Endogenous requirements</h2>
        <div class="taxonomy-path" aria-label="Active taxonomy path">
          <span>Endogenous requirements</span><i data-lucide="chevron-right"></i><strong>Software requirements</strong><i data-lucide="chevron-right"></i><span>4 active subjects</span>
        </div>
        <div class="taxonomy-concept-heading"><h3>Software requirements</h3><span>${subjects.filter(({ records }) => records.length).length} of ${subjects.length} subjects represented</span></div>
        <div class="taxonomy-coverage-grid">
          ${subjects.map(({ name, intent, records }) => `
            <article class="taxonomy-concept-card">
              <header><h4>${escapeHtml(displaySubjectName(name))}</h4><span class="count-pill">${records.length}</span></header>
              <p>${escapeHtml(intent)}</p>
              <div class="pipeline-track" aria-hidden="true">${REQUIREMENT_STATUSES.map((status) => {
                const count = records.filter((record) => record.status === status).length;
                return count ? `<span class="pipeline-meter" data-status="${status}" style="flex-grow:${count}"></span>` : "";
              }).join("")}</div>
              <div class="taxonomy-status-key">${records.length ? REQUIREMENT_STATUSES.map((status) => {
                const count = records.filter((record) => record.status === status).length;
                return count ? `<span>${count} ${escapeHtml(displayStatusName(status))}</span>` : "";
              }).join("") : "No requirements yet"}</div>
              ${records.length ? `<p class="taxonomy-example-line">Example: ${escapeHtml(records[0].title)}</p>` : ""}
              ${resultButton(name, records.length)}
            </article>`).join("")}
        </div>
      <details class="studio-details taxonomy-future"><summary>Future branches</summary><ul><li>Operation requirements</li><li>Development requirements</li></ul></details>
    </section>
  `;
}

function renderAssistantPage() {
  return `
    <section class="panel assistant-page" aria-labelledby="assistant-page-title">
      <div class="pipeline-header">
        <div><p class="eyebrow">Guided requirement support</p><h2 id="assistant-page-title">SMART-S2D Assistant</h2></div>
        <span class="count-pill">Human review required</span>
      </div>
      <div class="assistant-page-layout">
        <section class="assistant-chat" aria-label="Assistant conversation">
          <h3>Requirement conversation</h3>
          ${renderAssistantMessages()}
          ${renderAssistantDraftActions()}
          <div class="assistant-prompt-row"><input data-assistant-question placeholder="Describe a requirement or answer the assistant" /><button class="secondary-button" type="button" data-action="assistant-ask" aria-label="Send message"><i data-lucide="send"></i></button></div>
          <p class="assistant-grounding">You can also ask questions about using SMART-S2D. Unverified questions are referred to Help &amp; Contact.</p>
        </section>
      </div>
    </section>`;
}

function renderAssistantDock() {
  return `
    <button class="assistant-fab" type="button" data-action="toggle-assistant" aria-expanded="${state.assistantOpen}" aria-controls="assistant-drawer" title="Open SMART-S2D Assistant"><i data-lucide="sparkles"></i><span>Assistant</span></button>
    ${state.assistantOpen ? `<aside id="assistant-drawer" class="assistant-drawer" aria-label="SMART-S2D Assistant">
      <div class="pipeline-header"><div><p class="eyebrow">SMART-S2D</p><h2>Assistant</h2></div><button class="icon-button" type="button" data-action="toggle-assistant" aria-label="Close assistant"><i data-lucide="x"></i></button></div>
      ${renderAssistantMessages()}
      ${renderAssistantDraftActions()}
      <label class="field"><span>Your response</span><textarea data-assistant-question rows="4" placeholder="Describe the requirement or answer the question above"></textarea></label>
      <div class="button-row"><button class="primary-button" type="button" data-action="assistant-ask">Send</button></div>
      <button class="ghost-button assistant-full-link" type="button" data-action="set-module" data-module="assistant">Open full assistant page</button>
    </aside>` : ""}`;
}

function renderAssistantMessages() {
  return `<div class="assistant-messages" aria-live="polite">${state.assistantMessages.slice(-10).map((message) => `<p class="assistant-message ${message.role}${message.requirement ? " requirement" : ""}"><span>${message.role === "assistant" ? (message.requirement ? "Generated requirement" : "Assistant") : "You"}</span>${escapeHtml(message.text)}</p>`).join("")}</div>`;
}

function renderAssistantDraftActions() {
  if (!state.assistantReadyDraft) return "";
  return `<div class="assistant-draft-actions" aria-label="Generated requirement actions">
    <button class="secondary-button" type="button" data-action="assistant-refine">Request a change</button>
    <button class="secondary-button" type="button" data-action="assistant-use-form">Use in form</button>
    <button class="primary-button" type="button" data-action="assistant-save-direct">Save requirement</button>
  </div>`;
}

function renderContact() {
  return `
    <section class="panel contact-page" aria-labelledby="contact-page-title">
      <div class="pipeline-header"><div><p class="eyebrow">Support centre</p><h2 id="contact-page-title">Help &amp; Contact</h2></div><button class="secondary-button" type="button" data-action="open-assistant">Ask the assistant</button></div>
      <div class="contact-layout">
        <section class="contact-faq"><h3>Frequently asked questions</h3>
          <details class="studio-details" open><summary>How do I join a company?</summary><p>Open Workspace, choose Join with code, and enter the six-digit code from your administrator.</p></details>
          <details class="studio-details"><summary>How do I create a requirement?</summary><p>Open the SMART Requirement Template, choose a source, complete the form, review the statement, and save it.</p></details>
          <details class="studio-details"><summary>How do imports work?</summary><p>Choose Import requirements, select XML or DOCX, upload a file, then choose a candidate to complete and review in the form.</p></details>
          <details class="studio-details"><summary>Why are some actions unavailable?</summary><p>Your company role controls available actions. Contact your company administrator for additional access.</p></details>
        </section>
        <aside class="contact-card"><i data-lucide="mail"></i><h3>Contact support</h3><p>For questions the assistant cannot verify, contact the SMART-S2D team.</p>
          <a href="mailto:202312109@yu.edu.sa">202312109@yu.edu.sa</a><a href="mailto:202312276@yu.edu.sa">202312276@yu.edu.sa</a><a href="mailto:202212576@yu.edu.sa">202212576@yu.edu.sa</a>
        </aside>
      </div>
    </section>`;
}

function getReportRequirements() {
  if (state.reportScope === "Filtered") return getFilteredRequirements();
  if (state.reportScope === "Requirement") {
    return state.requirements.filter(({ id }) => state.reportRequirementIds.includes(id));
  }
  return state.requirements;
}

function renderReports() {
  const requirements = getReportRequirements();
  const subjects = Object.keys(SOFTWARE_CATEGORY_TEMPLATES).map((subject) => ({
    subject,
    count: state.requirements.filter((item) => item.final_subject === subject).length,
  }));
  const statuses = REQUIREMENT_STATUSES.map((status) => ({
    status,
    count: state.requirements.filter((item) => item.status === status).length,
  }));
  const reviewItems = state.requirements.filter((item) => ["Under Review", "Rejected"].includes(item.status));
  const approved = statuses.find(({ status }) => status === "Approved").count;
  const controls = `<section class="report-concept-card report-export-settings" aria-label="Export settings">
    <h3>Export settings</h3>
    <div class="filters">
      ${renderReportSelect("reportFormat", "Format", ["XML", "DOCX"])}
      ${renderReportSelect("reportScope", "Scope", ["Requirement", "Project", "Filtered"], { Requirement: "Choose requirements", Project: "All project requirements", Filtered: "Search results" })}
    </div>
    ${state.reportScope === "Requirement" ? `<fieldset class="report-requirement-picker">
      <legend>Requirements to export</legend>
      ${state.requirements.length ? `<div class="report-picker-list">${state.requirements.map((item) => `<label>
        <input type="checkbox" data-export-id="${escapeHtml(item.id)}" ${state.reportRequirementIds.includes(item.id) ? "checked" : ""} />
        <span><small>${escapeHtml(item.requirement_code)}</small><strong>${escapeHtml(item.title)}</strong></span>
      </label>`).join("")}</div>` : '<p class="muted">No requirements in this project yet.</p>'}
    </fieldset>` : `<p class="muted">${state.reportScope === "Filtered" ? "Uses the active filters from Search." : "Includes all requirements in this project."}</p>`}
    <button type="button" class="primary-button" data-action="export-report" ${requirements.length ? "" : "disabled"}>Export ${requirements.length} ${requirements.length === 1 ? "requirement" : "requirements"}</button>
  </section>`;
  return `
    <section class="panel report-concepts" aria-labelledby="report-concepts-title">
      <div class="pipeline-header">
        <div>
          <p class="eyebrow">${escapeHtml(state.selectedOrganization?.name ?? "Project workspace")}</p>
          <h2 id="report-concepts-title">Project reports</h2>
        </div>
        <span class="count-pill">${requirements.length} included</span>
      </div>
      <div class="report-concept-layout">
        <div class="report-concept-content">

            <section class="report-concept-card">
              <h3>Project at a glance</h3>
              <div class="report-brief-metrics">
                <div><strong>${state.requirements.length}</strong><span>Total requirements</span></div>
                <div><strong>${approved}</strong><span>Approved</span></div>
                <div><strong>${reviewItems.length}</strong><span>Need review or rejected</span></div>
              </div>
              <div class="pipeline-track" aria-hidden="true">${statuses.filter(({ count }) => count).map(({ status, count }) => `<span class="pipeline-meter" data-status="${status}" style="flex-grow:${count}"></span>`).join("")}</div>
              <div class="report-status-key">${statuses.map(({ status, count }) => `<span>${escapeHtml(displayStatusName(status))} <strong>${count}</strong></span>`).join("")}</div>
            </section>
            <section class="report-concept-card"><h3>Subject coverage</h3>
              ${subjects.map(({ subject, count }) => `<div class="report-subject-line"><span>${escapeHtml(displaySubjectName(subject))}</span><meter min="0" max="${Math.max(1, state.requirements.length)}" value="${count}" aria-label="${escapeHtml(displaySubjectName(subject))}"></meter><strong>${count}</strong></div>`).join("")}
            </section>
        </div>
        ${controls}
      </div>
    </section>
  `;
}

function renderSettings() {
  const user = state.session.user;
  const demo = getAppConfig().localMode;
  const appearance = `<label class="field theme-setting">
          <span>Appearance</span>
          <select data-theme-choice>
            <option value="dark" ${document.documentElement.dataset.theme !== "light" ? "selected" : ""}>Dark</option>
            <option value="light" ${document.documentElement.dataset.theme === "light" ? "selected" : ""}>Light</option>
          </select>
        </label>`;
  const profile = `<details class="studio-details">
          <summary>Change display name</summary>
          <p>This name appears on your account and in company member lists.</p>
          <form class="stack-form account-form" data-display-name-form>
            <label class="field"><span>Display name</span><input name="displayName" autocomplete="name" maxlength="100"
              value="${escapeHtml(user.user_metadata?.full_name || state.profile?.full_name || "")}" required /></label>
            <button class="secondary-button" type="submit">Save display name</button>
          </form>
        </details>`;
  const email = `<details class="studio-details">
          <summary>Change sign-in email</summary>
          <p>Current email: ${escapeHtml(user.email || "Not set")}</p>
          <p>Follow the confirmation links sent by Supabase. Sign in again once the change is confirmed.</p>
          <form class="stack-form account-form" data-contact-form="email">
            <label class="field"><span>New email</span><input name="email" type="email" autocomplete="email" required /></label>
            <button class="secondary-button" type="submit" ${demo ? "disabled" : ""}>Request email change</button>
          </form>
        </details>`;
  const phone = `<details class="studio-details" ${state.pendingPhone ? "open" : ""}>
          <summary>Phone verification</summary>
          <p>${user.phone_confirmed_at && user.phone ? `Verified phone: ${escapeHtml(user.phone)}` : "No verified phone yet."}</p>
          <form class="stack-form account-form" data-contact-form="phone">
            <label class="field"><span>Phone number with country code</span><input name="phone" type="tel" autocomplete="tel" pattern="[+][1-9][0-9]{7,14}" placeholder="+15551234567" value="${escapeHtml(state.pendingPhone)}" required /></label>
            <button class="secondary-button" type="submit" ${demo ? "disabled" : ""}>Send verification code</button>
          </form>
          ${state.pendingPhone ? `<form class="stack-form account-form" data-contact-form="verify">
            <label class="field"><span>SMS code</span><input name="token" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" required /></label>
            <button class="primary-button" type="submit">Verify phone</button>
          </form>` : ""}
        </details>`;
  const workspace = `<div class="export-summary account-context">
          <h3>Workspace context</h3>
          <dl>
            <div><dt>Company</dt><dd>${escapeHtml(state.selectedOrganization?.name ?? "")}</dd></div>
            <div><dt>Project</dt><dd>${escapeHtml(state.selectedProject.name)}</dd></div>
            <div><dt>Role</dt><dd>${escapeHtml(state.activeRole)}</dd></div>
          </dl>
        </div>`;
  const name = user.user_metadata?.full_name || state.profile?.full_name || "Your account";
  const initials = name.split(/\s+/).slice(0, 2).map((part) => part[0]).join("").toUpperCase();
  const identity = `<section class="settings-preview-card settings-identity">
    <div class="settings-avatar" aria-hidden="true">${escapeHtml(initials)}</div>
    <div><h3>${escapeHtml(name)}</h3><p>${escapeHtml(user.email || "No sign-in email")}</p></div>
    <span class="count-pill">${escapeHtml(state.activeRole)}</span>
  </section>`;
  return `
    <section class="panel settings-preview" aria-labelledby="settings-title">
      <div class="pipeline-header">
        <h2 id="settings-title">Account settings</h2>
      </div>
      ${demo ? '<p class="muted settings-demo-note">Email and SMS delivery are disabled in this local demo.</p>' : ""}
        ${identity}
        <div class="settings-preview-columns">
          <div class="settings-preview-stack">
            <section class="settings-preview-card"><h3>Profile &amp; appearance</h3>${appearance}${profile}</section>
            <section class="settings-preview-card"><h3>Sign-in &amp; verification</h3>${email}${phone}</section>
          </div>
          <div class="settings-preview-stack">${workspace}<section class="settings-preview-card"><h3>Support</h3><p class="muted">FAQs and contact details now have a dedicated Help &amp; Contact page.</p><button class="secondary-button" type="button" data-action="set-module" data-module="contact">Open Help &amp; Contact</button></section></div>
        </div>
    </section>
  `;
}

function renderField(name, label, textarea = false) {
  const value = state.templateValues[name] ?? "";
  return `
    <label class="field ${textarea ? "full" : ""}">
      <span>${label}</span>
      ${textarea ? `<textarea data-template-field="${name}" rows="3">${escapeHtml(value)}</textarea>` : `<input data-template-field="${name}" value="${escapeHtml(value)}" />`}
    </label>
  `;
}

function renderSelect(name, label, options, labels = {}) {
  const value = state.templateValues[name] ?? "";
  return `
    <label class="field">
      <span>${label}</span>
      <select data-template-field="${name}">
        ${options.map((option) => `<option value="${escapeHtml(option)}" ${value === option ? "selected" : ""}>${escapeHtml(labels[option] ?? option)}</option>`).join("")}
      </select>
    </label>
  `;
}

function renderFilterSelect(name, label, options, labels = {}) {
  const value = state.filters[name] ?? "";
  return `
    <label class="field">
      <span>${label}</span>
      <select data-filter="${name}">
        ${options.map((option) => `<option value="${escapeHtml(option)}" ${value === option ? "selected" : ""}>${escapeHtml(option ? labels[option] ?? option : "All")}</option>`).join("")}
      </select>
    </label>
  `;
}

function renderReportSelect(name, label, options, labels = {}) {
  const value = state[name];
  return `
    <label class="field">
      <span>${label}</span>
      <select data-report-field="${name}">
        ${options.map((option) => `<option value="${escapeHtml(option)}" ${value === option ? "selected" : ""}>${escapeHtml(labels[option] ?? option)}</option>`).join("")}
      </select>
    </label>
  `;
}

function bindEvents() {
  const tourStep = WORKSPACE_TOUR[state.workspaceTourStep];
  if (tourStep) root.querySelector(tourStep.target)?.classList.add("workspace-tour-highlight");
  root.querySelector(".workspace-tour")?.addEventListener("keydown", (event) => {
    if (event.key === "Escape") root.querySelector('.workspace-tour [data-action="end-workspace-tour"]')?.click();
  });
  root.querySelector("[data-display-name-form]")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (state.loading) return;
    const fullName = new FormData(event.currentTarget).get("displayName").trim();
    await runWithUi(async () => {
      if (!fullName || fullName.length > 100) throw new Error("Enter a display name between 1 and 100 characters.");
      state.session = await updateDisplayName(fullName);
      state.profile = await ensureProfile(state.session.user);
      state.notice = "Display name updated.";
    });
  });

  root.querySelectorAll("[data-contact-form]").forEach((form) => {
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (state.loading || getAppConfig().localMode) return;
      const values = new FormData(form);
      await runWithUi(async () => {
        const action = form.dataset.contactForm;
        if (action === "email") {
          const email = values.get("email");
          if (email.toLowerCase() === state.session.user.email?.toLowerCase()) throw new Error("Enter a different email address.");
          await requestContactUpdate({ email });
          state.notice = "Email change requested. Check your inbox for confirmation instructions.";
        } else if (action === "phone") {
          const phone = values.get("phone");
          await requestContactUpdate({ phone });
          state.pendingPhone = phone;
          state.notice = "Verification code requested. Enter the code sent by SMS.";
        } else if (state.pendingPhone) {
          state.session = await verifyPhoneChange(state.pendingPhone, values.get("token"));
          state.pendingPhone = "";
          state.notice = "Phone number verified.";
        }
      });
    });
  });


  root.querySelector(".report-requirement-picker")?.addEventListener("change", (event) => {
    const { exportId } = event.target.dataset;
    if (!exportId) return;
    state.reportRequirementIds = event.target.checked
      ? [...state.reportRequirementIds, exportId]
      : state.reportRequirementIds.filter((id) => id !== exportId);
    render();
    root.querySelector(`[data-export-id="${CSS.escape(exportId)}"]`)?.focus({ preventScroll: true });
  });

  const studio = root.querySelector(".studio-flow");
  if (studio) {
    studio.addEventListener("click", (event) => {
      const trigger = event.target.closest("[data-studio-step]");
      if (!trigger) return;
      const step = trigger.dataset.studioStep;
      studio.querySelectorAll("[data-studio-panel]").forEach((panel) => {
        panel.hidden = panel.dataset.studioPanel !== step;
      });
      studio.querySelectorAll(".studio-steps button").forEach((button) => {
        button.setAttribute("aria-pressed", String(button.dataset.studioStep === step));
      });
      if (!trigger.closest(".studio-steps")) {
        studio.querySelector(step === "review" ? "#studio-review-title" : "#studio-category").focus();
      }
    });
  }


  root.querySelectorAll('[name="company-action"]').forEach((option) => {
    option.addEventListener("change", () => { state.companyAction = option.value; });
  });

  root.querySelectorAll("[data-action]").forEach((element) => {
    if (element.matches("input, textarea")) return;
    if (element.tagName === "SELECT") {
      element.addEventListener("change", handleAction);
    } else {
      element.addEventListener("click", handleAction);
    }
  });

  root.querySelectorAll("[data-template-field]").forEach((element) => {
    element.addEventListener("input", (event) => {
      state.templateValues = {
        ...state.templateValues,
        [event.target.dataset.templateField]: event.target.value,
      };
      const preview = root.querySelector("[data-studio-preview]");
      if (preview) {
        preview.innerHTML = renderStudioPreview(Boolean(preview.querySelector("details[open]")));
        root.querySelector("[data-studio-copy-status]").textContent = "";
      }
      updateWizardCompletionState();
    });
  });

  root.querySelectorAll("[data-filter]").forEach((element) => {
    element.addEventListener("input", (event) => {
      const { filter } = element.dataset;
      const cursor = filter === "keyword" ? [element.selectionStart, element.selectionEnd] : null;
      state.filters[filter] = event.target.value;
      render();
      const replacement = root.querySelector(`[data-filter="${filter}"]`);
      replacement?.focus({ preventScroll: true });
      if (cursor && replacement) replacement.setSelectionRange(...cursor);
    });
  });

  root.querySelectorAll("[data-report-field]").forEach((element) => {
    element.addEventListener("input", (event) => {
      state[event.target.dataset.reportField] = event.target.value;
      render();
    });
  });

  root.querySelectorAll("[data-edit-field]").forEach((element) => {
    element.addEventListener("change", handleRequirementEdit);
  });

  const importText = root.querySelector("[data-action='set-import-text']");
  if (importText) {
    importText.addEventListener("input", (event) => {
      state.importText = event.target.value;
    });
  }

  root.querySelector("[data-import-file]")?.addEventListener("change", async (event) => {
    const [file] = event.target.files;
    if (!file) return;
    await runWithUi(() => handleImportFile(file));
  });

  root.querySelectorAll("[data-assistant-draft]").forEach((element) => {
    element.addEventListener("input", (event) => { state.assistantInput = event.target.value; });
  });
}

async function handleAction(event) {
  const element = event.currentTarget;
  const action = element.dataset.action;

  if (action === "assistant-from-text") {
    if (!state.importText.trim()) {
      state.error = "Write or paste a requirement before asking the assistant.";
      render();
      return;
    }
    state.assistantOpen = true;
    handleAssistantMessage(state.importText, "Paste");
    render();
    root.querySelector(".assistant-drawer textarea")?.focus();
    return;
  }

  if (action === "assistant-import-candidate") {
    const candidate = state.importCandidates[Number(element.dataset.index)];
    if (!candidate) return;
    if (candidate.savedRequirementId) return;
    state.activeImportCandidateId = candidate.tempId;
    state.assistantOpen = true;
    handleAssistantMessage(candidate.rawText, state.importSource);
    render();
    root.querySelector(".assistant-drawer textarea")?.focus();
    return;
  }

  if (action === "assistant-review-form") {
    state.assistantOpen = true;
    state.assistantReadyDraft = null;
    state.assistantInterview = {
      category: state.selectedCategory,
      values: { ...state.templateValues, sourceType: "Manual" },
      pendingField: "",
    };
    state.assistantMessages.push(
      { role: "user", text: "Review the requirement currently written in the form." },
      { role: "assistant", text: "I am checking the current form against the SMART/R2F requirement structure." },
    );
    continueAssistantInterview();
    render();
    root.querySelector(".assistant-drawer textarea")?.focus();
    return;
  }

  if (["toggle-assistant", "open-assistant"].includes(action)) {
    state.assistantOpen = action === "open-assistant" ? true : !state.assistantOpen;
    render();
    if (state.assistantOpen) root.querySelector(".assistant-drawer textarea")?.focus();
    return;
  }

  if (action === "assistant-ask") {
    const prompt = root.querySelector("[data-assistant-question]")?.value.trim();
    if (!prompt) return;
    state.assistantInput = prompt;
    handleAssistantMessage(prompt);
    render();
    return;
  }

  if (action === "assistant-refine") {
    state.assistantReadyDraft = null;
    state.assistantInterview.pendingField = "specificSubjectStatement";
    state.assistantMessages.push({ role: "assistant", text: "Tell me what you want changed in the requirement. I will revise it and show the complete requirement again." });
    render();
    return;
  }

  if (["assistant-use-form", "assistant-save-direct"].includes(action) && state.assistantReadyDraft) {
    applyReadyAssistantDraft();
    if (action === "assistant-use-form") {
      state.assistantFormDraft = { ...state.assistantReadyDraft, values: { ...state.assistantReadyDraft.values } };
      state.assistantReadyDraft = null;
      state.assistantMessages.push({ role: "assistant", text: "This draft is now in the requirement form. The assistant will mark it as saved when you save it there." });
      state.activeModule = "wizard";
      state.assistantOpen = false;
      state.notice = "The approved assistant draft is ready for final review in the form.";
      state.noticeModule = "wizard";
      render();
    } else {
      await runWithUi(async () => {
        await handleSaveRequirement();
      });
    }
    return;
  }

  if (action === "generalize-text") {
    if (!state.importText.trim()) return;
    applyAssistantDraft(state.importText, "Paste");
    render();
    return;
  }

  if (action === "use-import-candidate") {
    const candidate = state.importCandidates[Number(element.dataset.index)];
    if (candidate) {
      if (candidate.savedRequirementId) return;
      state.activeImportCandidateId = candidate.tempId;
      applyAssistantDraft(candidate.rawText, state.importSource);
      state.notice = `${candidate.tempId} loaded into the editable form.`;
      state.noticeModule = "wizard";
      render();
    }
    return;
  }

  if (action === "remove-import-candidate") {
    const index = Number(element.dataset.index);
    const candidate = state.importCandidates[index];
    if (!candidate) return;
    state.importCandidates = state.importCandidates.filter((_, candidateIndex) => candidateIndex !== index);
    if (state.activeImportCandidateId === candidate.tempId) {
      state.activeImportCandidateId = "";
      state.assistantFormDraft = null;
      state.assistantReadyDraft = null;
      state.assistantInterview = null;
      state.templateValues = { ...getDefaultTemplateValues(state.selectedCategory), sourceType: state.importSource };
    }
    state.notice = `${candidate.tempId} removed from this import.`;
    state.noticeModule = "wizard";
    render();
    return;
  }

  if (["start-workspace-tour", "previous-tour-step", "next-tour-step", "end-workspace-tour", "tour-open-requirements"].includes(action)) {
    if (action === "end-workspace-tour" || action === "tour-open-requirements") {
      completeWorkspaceTour();
      if (action === "tour-open-requirements" && state.selectedProject) state.activeModule = "requirements";
      render();
      root.querySelector(action === "end-workspace-tour" ? ".workspace-tour-trigger" : '[data-module="requirements"]')?.focus();
      return;
    }
    if (action === "start-workspace-tour") {
      closeProject();
      state.workspaceTourStep = 0;
    } else {
      state.workspaceTourStep += action === "next-tour-step" ? 1 : -1;
      if (state.workspaceTourStep < 2 && state.selectedProject) closeProject();
    }
    render();
    focusWorkspaceTour();
    return;
  }

  if (["requirements", "search"].includes(state.activeModule) && ["select-requirement", "close-library-requirement", "edit-requirement"].includes(action)) {
    state.editingRequirementId = "";
    state.selectedRequirementId = action === "close-library-requirement" ? "" : element.dataset.id;
    if (action === "edit-requirement") handleEditRequirement(element.dataset.id);
    render();
    const row = root.querySelector(`:is(.requirement-library-item, .requirement-board-item) [data-id="${CSS.escape(element.dataset.id)}"]`)
      ?.closest(".requirement-library-item, .requirement-board-item");
    const reader = action !== "close-library-requirement" ? root.querySelector(".requirement-inspector") : null;
    (reader ?? row?.querySelector(".requirement-actions button, .requirement-board-card"))?.focus();
    return;
  }

  if (action === "copy-statement") {
    const feedback = root.querySelector("[data-studio-copy-status]");
    try {
      await navigator.clipboard.writeText(buildTemplateStatement(state.selectedCategory, state.templateValues));
      feedback.textContent = "Statement copied.";
    } catch {
      feedback.textContent = "Copy unavailable. Select the statement to copy it manually.";
    }
    return;
  }

  if (action === "select-category") {
    handleSelectCategory(element.value);
    render();
    root.querySelector("#studio-category")?.focus();
    return;
  }

  if (action === "remove-search-filter" || action === "clear-search-filters") {
    const keys = action === "clear-search-filters" ? Object.keys(state.filters) : [element.dataset.filterKey];
    for (const key of keys) state.filters[key] = "";
    render();
    root.querySelector('[data-filter="keyword"]')?.focus({ preventScroll: true });
    return;
  }

  if (action === "view-project-status" || action === "view-taxonomy-subject") {
    const filter = action === "view-project-status" ? "status" : "subject";
    state.filters = Object.fromEntries(Object.keys(state.filters).map((key) => [key, ""]));
    state.filters[filter] = element.dataset[filter];
    state.activeModule = "search";
    render();
    root.querySelector(`[data-filter="${filter}"]`)?.focus();
    return;
  }

  if (
    [
      "create-organization",
      "create-project",
      "join-organization",
      "update-selected-organization",
      "add-member",
      "update-selected-project",
    ].includes(action)
  ) {
    const formValues = {
      organizationName: getFieldValue("organizationName"),
      organizationDescription: getFieldValue("organizationDescription"),
      organizationUpdateName: getFieldValue("organizationUpdateName"),
      organizationUpdateDescription: getFieldValue("organizationUpdateDescription"),
      inviteCode: getFieldValue("inviteCode"),
      memberEmail: getFieldValue("memberEmail"),
      memberRole: getFieldValue("memberRole"),
      projectName: getFieldValue("projectName"),
      projectDescription: getFieldValue("projectDescription"),
      projectUpdateName: getFieldValue("projectUpdateName"),
      projectUpdateDescription: getFieldValue("projectUpdateDescription"),
      projectUpdateStatus: getFieldValue("projectUpdateStatus"),
    };
    await runWithUi(async () => {
      if (action === "create-organization") await handleCreateOrganization(formValues);
      if (action === "create-project") await handleCreateProject(formValues);
      if (action === "join-organization") await handleJoinOrganization(formValues);
      if (action === "update-selected-organization") await handleUpdateSelectedOrganization(formValues);
      if (action === "add-member") await handleAddMember(formValues);
      if (action === "update-selected-project") await handleUpdateSelectedProject(formValues);
    });
    return;
  }

  if (action === "delete-requirement") {
    const requirement = state.requirements.find((item) => item.id === element.dataset.id);
    if (!requirement || !globalThis.confirm(`This action will permanently delete ${requirement.requirement_code}: ${requirement.title}. Are you sure you want to continue?`)) return;
  }

  if (action === "remove-member") {
    const member = state.organizationMembers.find((item) => item.id === element.dataset.id);
    const name = member?.full_name || member?.email || "this member";
    if (!member || !globalThis.confirm(`Remove ${name} from ${state.selectedOrganization?.name}? They will lose access to its projects and requirements.`)) return;
  }

  await runWithUi(async () => {
    if (action === "sign-out") await handleSignOut();
    if (action === "refresh") await refreshAll();
    if (action === "go-workspace") closeProject();
    if (action === "set-module") {
      if (!canAccessModule(element.dataset.module)) throw new Error("Your role does not have access to this area.");
      state.activeModule = element.dataset.module;
      state.notice = "";
      state.noticeModule = "";
      state.selectedRequirementId = "";
      state.editingRequirementId = "";
      state.assistantOpen = false;
    }
    if (action === "select-organization") await handleSelectOrganization(element.dataset.id);
    if (action === "update-organization") await handleSelectOrganization(element.dataset.id);
    if (action === "delete-organization") await handleDeleteOrganization(element.dataset.id);
    if (action === "select-project") await handleSelectProject(element.dataset.id);
    if (action === "update-project") state.editingProjectId = element.dataset.id;
    if (action === "cancel-project-update") state.editingProjectId = "";
    if (action === "delete-project") await handleDeleteProject(element.dataset.id);
    if (action === "regenerate-invite-code") await handleRegenerateInviteCode();
    if (action === "remove-member") await handleRemoveMember(element.dataset.id);
    if (action === "set-source") {
      state.importSource = element.dataset.source;
      state.templateValues = { ...state.templateValues, sourceType: state.importSource };
      if (!["XML", "DOCX"].includes(state.importSource)) state.activeImportCandidateId = "";
    }
    if (action === "set-import-type") {
      if (state.importFileName) throw new Error("Remove the current imported file before changing its type.");
      state.importFileType = element.dataset.source;
      state.importSource = state.importFileType;
      state.templateValues = { ...state.templateValues, sourceType: state.importSource };
    }
    if (action === "remove-import-file") {
      state.importCandidates = [];
      state.importFileName = "";
      state.activeImportCandidateId = "";
      state.templateValues = { ...getDefaultTemplateValues(state.selectedCategory), sourceType: state.importSource };
      state.notice = "Imported file removed. You can choose another file.";
      state.noticeModule = "wizard";
    }
    if (action === "save-requirement") await handleSaveRequirement();
    if (action === "select-requirement") state.selectedRequirementId = element.dataset.id;
    if (action === "edit-requirement") handleEditRequirement(element.dataset.id);
    if (action === "save-requirement-edits") await handleSaveRequirementEdits(element.dataset.id);
    if (action === "cancel-requirement-edit") state.editingRequirementId = "";
    if (action === "delete-requirement") await handleDeleteRequirement(element.dataset.id);
    if (action === "export-report") await handleExportReport();
  });
}

async function handleRequirementEdit(event) {
  const requirement = state.requirements.find((item) => item.id === event.target.dataset.id);
  if (!requirement) return;
  if (!canEditRequirement(state.selectedOrganization?.role, requirement, state.session?.user?.id)) {
    state.error = "You do not have permission to edit this requirement.";
    render();
    return;
  }
  await runWithUi(async () => {
    await updateRequirement(requirement.id, {
      [event.target.dataset.editField]: event.target.value,
    });
    await loadRequirements();
    state.notice = `${requirement.requirement_code} updated.`;
  });
}

async function handleSignIn(values) {
  requireAuthFields(values, false);
  const result = await signInWithEmail(values.email, values.password);
  state.session = result.session;
  if (state.session?.user) {
    state.profile = await ensureProfile(state.session.user, values.fullName);
  }
  await loadWorkspace();
  startFirstVisitTour();
  state.notice = "Signed in.";
}

async function handleSignUp(values) {
  requireAuthFields(values, true);
  const result = await signUpWithEmail(values.email, values.password, values.fullName);
  state.session = result.session;
  if (state.session?.user) {
    state.profile = await ensureProfile(state.session.user, values.fullName);
    await loadWorkspace();
    startFirstVisitTour();
    state.notice = "Account created.";
  } else {
    state.notice = "Check your email for a confirmation link, then return here to sign in.";
  }
}

async function handleSignOut() {
  state.editingProjectId = "";
  await signOut();
  state.session = null;
  state.pendingPhone = "";
  state.profile = null;
  state.organizations = [];
  state.projects = [];
  state.requirements = [];
  state.selectedOrganization = null;
  state.selectedProject = null;
}

async function handleCreateOrganization(formValues) {
  const name = formValues.organizationName;
  if (!name) throw new Error("Company name is required.");
  state.selectedOrganization = await createOrganization(name, formValues.organizationDescription);
  state.activeRole = state.selectedOrganization.role ?? "Admin";
  await loadWorkspace();
  state.notice = `${name} company created.`;
}

async function handleJoinOrganization(formValues) {
  const inviteCode = normalizeInviteCode(formValues.inviteCode);
  if (inviteCode.length !== 6) throw new Error("Enter a valid 6 digit invite code.");
  state.selectedOrganization = await joinOrganizationByCode(inviteCode);
  if (!state.selectedOrganization) throw new Error("No company was joined.");
  state.activeRole = state.selectedOrganization.role ?? "Software User";
  state.selectedProject = null;
  await loadWorkspace();
  state.notice = `Joined ${state.selectedOrganization.name}.`;
}

async function handleSelectOrganization(id) {
  state.editingProjectId = "";
  state.selectedOrganization = state.organizations.find((organization) => organization.id === id) ?? null;
  state.activeRole = state.selectedOrganization?.role ?? state.activeRole;
  state.selectedProject = null;
  await loadProjects();
}

async function handleUpdateSelectedOrganization(formValues) {
  if (!state.selectedOrganization) throw new Error("Select a company first.");
  if (!canManageOrganization(state.selectedOrganization.role)) {
    throw new Error("Only company managers can update company details.");
  }
  const name = formValues.organizationUpdateName;
  if (!name) throw new Error("Company name is required.");
  const updated = await updateOrganization(state.selectedOrganization.id, {
    name,
    description: formValues.organizationUpdateDescription,
  });
  state.selectedOrganization = { ...state.selectedOrganization, ...updated };
  await loadWorkspace();
  state.notice = `${name} company updated.`;
}

async function handleDeleteOrganization(id) {
  const organization = state.organizations.find((item) => item.id === id);
  if (!organization) return;
  if (!canDeleteOrganization(organization.role)) {
    throw new Error("Only Admins can delete companies.");
  }
  await deleteOrganization(organization);
  state.selectedOrganization = null;
  state.selectedProject = null;
  state.projects = [];
  state.requirements = [];
  await loadWorkspace();
  state.notice = `${organization.name} company deleted.`;
}

async function handleRegenerateInviteCode() {
  if (!state.selectedOrganization) throw new Error("Select a company first.");
  if (!canManageUsers(state.selectedOrganization.role)) {
    throw new Error("Only Admins can generate invite codes.");
  }
  const inviteCode = await regenerateOrganizationInviteCode(state.selectedOrganization.id);
  state.selectedOrganization = { ...state.selectedOrganization, invite_code: inviteCode };
  await loadWorkspace();
  state.notice = `New invite code generated: ${inviteCode}.`;
}

async function handleAddMember(formValues) {
  if (!state.selectedOrganization) throw new Error("Select a company first.");
  if (!canManageUsers(state.selectedOrganization.role)) {
    throw new Error("Only company managers can add users.");
  }
  if (!formValues.memberEmail) throw new Error("Member email is required.");
  await addOrganizationMemberByEmail(
    state.selectedOrganization.id,
    formValues.memberEmail,
    formValues.memberRole || "Analyst",
  );
  await loadProjects();
  state.notice = `${formValues.memberEmail} added as ${formValues.memberRole || "Analyst"}.`;
}

async function handleRemoveMember(membershipId) {
  if (!state.selectedOrganization) throw new Error("Select a company first.");
  if (!canManageUsers(state.selectedOrganization.role)) throw new Error("Only company administrators can remove members.");
  const member = state.organizationMembers.find((item) => item.id === membershipId);
  if (!member) throw new Error("Company member not found.");
  if (member.user_id === state.session?.user?.id) throw new Error("You cannot remove your own administrator membership.");
  await removeOrganizationMember(state.selectedOrganization.id, membershipId);
  await loadProjects();
  state.notice = `${member.full_name || member.email || "Member"} removed from the company.`;
}

async function handleCreateProject(formValues) {
  if (!state.selectedOrganization) throw new Error("Select a company first.");
  if (!canCreateProject(state.selectedOrganization.role)) {
    throw new Error("Only company managers can create projects.");
  }
  const name = formValues.projectName;
  if (!name) throw new Error("Project name is required.");
  state.selectedProject = await createProject(
    state.selectedOrganization.id,
    name,
    formValues.projectDescription,
  );
  await loadProjects();
  state.activeModule = "dashboard";
  state.notice = `${name} project created.`;
}

async function handleUpdateSelectedProject(formValues) {
  const project = state.projects.find((item) => item.id === state.editingProjectId);
  if (!project) throw new Error("Select a project first.");
  if (!canManageProject(state.selectedOrganization?.role, project, state.session?.user?.id)) {
    throw new Error("You do not have permission to update this project.");
  }
  const name = formValues.projectUpdateName;
  if (!name) throw new Error("Project name is required.");
  const updated = await updateProject(project.id, {
    name,
    description: formValues.projectUpdateDescription,
    status: formValues.projectUpdateStatus || "Active",
  });
  state.projects = state.projects.map((item) => item.id === updated.id ? updated : item);
  state.editingProjectId = "";
  state.notice = `${name} project updated.`;
}

async function handleDeleteProject(id) {
  const project = state.projects.find((item) => item.id === id);
  if (!project) return;
  if (!canManageProject(state.selectedOrganization?.role, project, state.session?.user?.id)) {
    throw new Error("You do not have permission to delete this project.");
  }
  await deleteProject(project);
  if (state.selectedProject?.id === project.id) {
    state.selectedProject = null;
    state.requirements = [];
  }
  await loadProjects();
  state.notice = `${project.name} project deleted.`;
}

async function handleSelectProject(id) {
  state.editingProjectId = "";
  state.selectedProject = state.projects.find((project) => project.id === id) ?? null;
  state.activeModule = "dashboard";
  await loadRequirements();
}

function closeProject() {
  state.editingProjectId = "";
  state.selectedProject = null;
  state.requirements = [];
  state.activeModule = "dashboard";
  state.notice = "";
  state.noticeModule = "";
}

function handleSelectCategory(category) {
  state.selectedCategory = category;
  state.templateValues = { ...getDefaultTemplateValues(category), sourceType: state.importSource };
}

function handleAssistantMessage(prompt, sourceType = "Paste") {
  state.assistantMessages.push({ role: "user", text: prompt });

  const revisionSource = state.assistantReadyDraft ?? state.assistantFormDraft ?? state.assistantLastRequirement;
  if (!state.assistantInterview?.pendingField && revisionSource && /\b(change|revise|modify|update|fix)\b/i.test(prompt)) {
    state.assistantInterview = {
      category: revisionSource.category,
      values: { ...revisionSource.values },
      requirementId: revisionSource.requirementId ?? "",
      pendingField: "",
    };
    state.assistantReadyDraft = null;
    state.assistantFormDraft = null;
    const priority = prompt.match(/\b(high|medium|low)\b/i)?.[1];
    const revisedStatement = prompt.match(/(?:statement|sentence|requirement)\s+to\s+(.+)$/i)?.[1];
    if (priority) {
      state.assistantInterview.values.priority = priority[0].toUpperCase() + priority.slice(1).toLowerCase();
      continueAssistantInterview();
    } else if (revisedStatement) {
      state.assistantInterview.values.specificSubjectStatement = revisedStatement.replace(/[.]+$/, "");
      continueAssistantInterview();
    } else {
      state.assistantInterview.pendingField = "specificSubjectStatement";
      state.assistantMessages.push({ role: "assistant", text: "What should the revised software behavior say? Describe the change, and I will show the complete updated requirement before saving it." });
    }
    return;
  }

  if (state.assistantInterview?.pendingField) {
    if (/\b(what (?:is|does)|what do you mean|explain|why do you need)\b/i.test(prompt)) {
      const response = answerAssistantQuestion(prompt);
      const fallback = state.assistantInterview.pendingField === "softwareName"
        ? "The software name is the name of the system this requirement belongs to, such as SMART-S2D or Student Portal. I need it to write the formal requirement correctly."
        : "This information helps me write a complete and testable requirement. Please describe it in your own words.";
      state.assistantMessages.push(
        { role: "assistant", text: response.grounded ? response.answer : fallback },
        { role: "assistant", text: getAssistantQuestion(state.assistantInterview.values)?.question ?? "Please provide the missing information." },
      );
      return;
    }
    const { pendingField, values } = state.assistantInterview;
    values[pendingField] = prompt.replace(/[.]+$/, "").trim();
    state.assistantInterview.pendingField = "";
    continueAssistantInterview();
    return;
  }

  const helpResponse = answerAssistantQuestion(prompt);
  const looksLikeQuestion = /^(how|where|what|can i|why)\b/i.test(prompt);
  if (looksLikeQuestion && helpResponse.grounded) {
    state.assistantMessages.push({ role: "assistant", text: helpResponse.answer });
    return;
  }

  const draft = buildRequirementDraft(prompt, sourceType);
  state.assistantReadyDraft = null;
  state.assistantInterview = { category: draft.category, values: draft.values, pendingField: "" };
  state.assistantMessages.push({
    role: "assistant",
    text: `I classified this as ${displaySubjectName(draft.category)}. I need a few project-specific details before I can prepare the formal requirement.`,
  });
  continueAssistantInterview();
}

function continueAssistantInterview() {
  const interview = state.assistantInterview;
  const nextQuestion = getAssistantQuestion(interview.values);
  if (nextQuestion) {
    interview.pendingField = nextQuestion.field;
    state.assistantMessages.push({ role: "assistant", text: nextQuestion.question });
    return;
  }

  const formalStatement = buildTemplateStatement(interview.category, interview.values);
  state.assistantReadyDraft = {
    category: interview.category,
    values: { ...interview.values },
    formalStatement,
    requirementId: interview.requirementId ?? "",
  };
  state.assistantMessages.push(
    { role: "assistant", text: "I prepared the requirement according to the SMART/R2F form. Review it before choosing what to do.", requirement: false },
    { role: "assistant", text: formalStatement, requirement: true },
  );
}

function applyReadyAssistantDraft() {
  const draft = state.assistantReadyDraft;
  state.selectedCategory = draft.category;
  state.importSource = draft.values.sourceType || "Paste";
  state.templateValues = { ...draft.values };
}

function applyAssistantDraft(text, sourceType) {
  const draft = buildRequirementDraft(text, sourceType);
  state.selectedCategory = draft.category;
  state.importSource = sourceType;
  state.templateValues = draft.values;
}

async function handleImportFile(file) {
  state.importFileName = file.name;
  state.importSource = state.importFileType;
  state.activeImportCandidateId = "";
  let result;
  if (state.importFileType === "XML") {
    result = parseXmlRequirements(await file.text(), file.name);
  } else {
    if (!globalThis.JSZip) throw new Error("The DOCX reader is still loading. Try selecting the file again in a moment.");
    const archive = await globalThis.JSZip.loadAsync(await file.arrayBuffer());
    const documentXml = await archive.file("word/document.xml")?.async("text");
    if (!documentXml) throw new Error("This DOCX file does not contain a readable Word document.");
    const text = documentXml
      .replace(/<w:tab\/?[^>]*>/g, "\t")
      .replace(/<\/w:p>/g, "\n")
      .replace(/<[^>]+>/g, "")
      .replaceAll("&amp;", "&").replaceAll("&lt;", "<").replaceAll("&gt;", ">");
    result = parseDocxRequirements(text, file.name);
  }
  state.importCandidates = result.candidates;
  state.notice = result.warnings[0] ?? `${result.candidates.length} requirement candidate(s) ready. Choose one to fill the form.`;
  state.noticeModule = "wizard";
}

async function handleSaveRequirement() {
  if (!state.selectedOrganization || !state.selectedProject) {
    throw new Error("Select a company and project before saving requirements.");
  }
  if (!canManageRequirements(state.selectedOrganization.role)) {
    throw new Error("Your role can view requirements but cannot create or update them.");
  }

  const missing = getMissingTemplateFields(state.templateValues);
  if (missing.length) throw new Error(`Complete these fields before saving: ${missing.join(", ")}.`);
  const importCandidate = getActiveImportCandidate();
  if (importCandidate?.savedRequirementId) {
    throw new Error(`${importCandidate.tempId} was already saved as ${importCandidate.savedCode}. Choose another imported requirement.`);
  }

  const formalStatement = buildTemplateStatement(state.selectedCategory, state.templateValues);
  const validation = validateRequirementWriting(formalStatement);
  const suggestion = suggestSmartCategory(formalStatement);
  const assistantDraft = state.assistantFormDraft ?? state.assistantReadyDraft;
  const existingRequirement = assistantDraft?.requirementId
    ? state.requirements.find(({ id }) => id === assistantDraft.requirementId)
    : null;
  if (existingRequirement && !canEditRequirement(state.selectedOrganization.role, existingRequirement, state.session?.user?.id)) {
    throw new Error("You can update only requirements that you created.");
  }
  const nextNumber = state.requirements.reduce((maximum, requirement) => {
    const number = Number(String(requirement.requirement_code ?? "").match(/^REQ-(\d+)$/i)?.[1] ?? 0);
    return Math.max(maximum, number);
  }, 0) + 1;
  const nextCode = existingRequirement?.requirement_code ?? `REQ-${String(nextNumber).padStart(3, "0")}`;
  const payload = {
    organization_id: state.selectedOrganization.id,
    project_id: state.selectedProject.id,
    requirement_code: nextCode,
    title: state.templateValues.specificSubjectName,
    human_summary: buildHumanSummary(state.templateValues),
    formal_statement: formalStatement,
    software_name: state.templateValues.softwareName,
    obligation: state.templateValues.obligation,
    relation_verb: state.templateValues.relationVerb,
    generic_subject: state.templateValues.genericSubject,
    specific_subject_name: state.templateValues.specificSubjectName,
    specific_subject_statement: state.templateValues.specificSubjectStatement,
    specific_subject_model: state.templateValues.specificSubjectModel,
    suggested_subject: suggestion.subject,
    suggested_category: suggestion.category,
    final_subject: state.selectedCategory,
    final_category: suggestion.category,
    priority: state.templateValues.priority,
    status: validation.isValid ? state.templateValues.status : "Under Review",
    source_type: state.templateValues.sourceType,
    validation_state: validation.warnings.length ? "Warnings" : "Valid",
    validation_warnings: validation.warnings,
    notes: state.templateValues.notes,
  };

  const saved = existingRequirement
    ? await updateRequirement(existingRequirement.id, payload)
    : await createRequirement(payload);
  await loadRequirements();
  state.selectedRequirementId = "";
  state.notice = `${saved.requirement_code} ${existingRequirement ? "updated" : "saved"} in ${state.selectedProject.name}.`;
  state.noticeModule = "wizard";
  if (importCandidate && !existingRequirement) {
    state.importCandidates = state.importCandidates.map((candidate) => candidate.tempId === importCandidate.tempId
      ? { ...candidate, savedRequirementId: saved.id, savedCode: saved.requirement_code }
      : candidate);
  }
  if (assistantDraft) {
    state.assistantLastRequirement = {
      category: state.selectedCategory,
      values: { ...state.templateValues },
      formalStatement,
      requirementId: saved.id,
      requirementCode: saved.requirement_code,
    };
    state.assistantFormDraft = null;
    state.assistantReadyDraft = null;
    state.assistantInterview = null;
    state.assistantMessages.push({
      role: "assistant",
      text: `${saved.requirement_code} was ${existingRequirement ? "updated" : "saved"}. The previous Save choice has been closed, so it cannot be saved twice. You can ask me to revise it later.`,
    });
  }
}

function handleEditRequirement(id) {
  const requirement = state.requirements.find((item) => item.id === id);
  if (!requirement) return;
  if (!canEditRequirement(state.selectedOrganization?.role, requirement, state.session?.user?.id)) {
    throw new Error("You do not have permission to edit this requirement.");
  }
  state.selectedRequirementId = id;
  state.editingRequirementId = id;
}

async function handleSaveRequirementEdits(id) {
  const requirement = state.requirements.find((item) => item.id === id);
  if (!requirement) return;
  if (!canEditRequirement(state.selectedOrganization?.role, requirement, state.session?.user?.id)) {
    throw new Error("You do not have permission to edit this requirement.");
  }

  const values = getRequirementEditValues();
  const templateValues = {
    softwareName: values.software_name,
    obligation: values.obligation,
    relationVerb: values.relation_verb,
    genericSubject: values.generic_subject,
    specificSubjectName: values.specific_subject_name,
    specificSubjectStatement: values.specific_subject_statement,
    specificSubjectModel: values.specific_subject_model,
  };
  const formalStatement = buildTemplateStatement(values.final_subject, templateValues);
  const validation = validateRequirementWriting(formalStatement);
  const suggestion = suggestSmartCategory(formalStatement);

  await updateRequirement(requirement.id, {
    title: values.title,
    human_summary: buildHumanSummary(templateValues),
    formal_statement: formalStatement,
    software_name: values.software_name,
    obligation: values.obligation,
    relation_verb: values.relation_verb,
    generic_subject: values.generic_subject,
    specific_subject_name: values.specific_subject_name,
    specific_subject_statement: values.specific_subject_statement,
    specific_subject_model: values.specific_subject_model,
    suggested_subject: suggestion.subject,
    suggested_category: suggestion.category,
    final_subject: values.final_subject,
    final_category: values.final_category,
    priority: values.priority,
    status: validation.isValid ? values.status : "Under Review",
    source_type: values.source_type,
    validation_state: validation.warnings.length ? "Warnings" : "Valid",
    validation_warnings: validation.warnings,
    notes: values.notes,
  });
  await loadRequirements();
  state.selectedRequirementId = id;
  state.editingRequirementId = "";
  state.notice = `${requirement.requirement_code} updated.`;
}

async function handleDeleteRequirement(id) {
  const requirement = state.requirements.find((item) => item.id === id);
  if (!requirement) return;
  if (!canDeleteRequirement(state.selectedOrganization?.role, requirement, state.session?.user?.id)) {
    throw new Error("You do not have permission to delete this requirement.");
  }
  await deleteRequirement(requirement);
  await loadRequirements();
  state.selectedRequirementId = "";
  state.notice = `${requirement.requirement_code} deleted.`;
}

async function handleExportReport() {
  const requirements = getReportRequirements();
  if (!requirements.length) return;
  const payload = {
    organization: state.selectedOrganization,
    project: state.selectedProject,
    requirements,
  };
  const baseName = `${slugify(state.selectedProject.name)}-requirements`;

  if (state.reportFormat === "XML") {
    downloadTextFile(`${baseName}.xml`, buildRequirementsXml(payload), "application/xml;charset=utf-8");
  }
  if (state.reportFormat === "DOCX") {
    downloadTextFile(`${baseName}.doc`, buildDocxHtml(payload), "application/msword;charset=utf-8");
  }

  await createReport({
    organization_id: state.selectedOrganization.id,
    project_id: state.selectedProject.id,
    name: `${state.reportScope} ${state.reportFormat} export`,
    report_type: state.reportScope,
    export_format: state.reportFormat,
    filters: state.reportScope === "Requirement" ? { requirementIds: requirements.map(({ id }) => id) } : state.filters,
  });
  state.notice = `${state.reportFormat} report generated.`;
}

async function refreshAll() {
  if (state.session) {
    const wasOnWorkspace = !state.selectedProject;
    await loadWorkspace();
    if (wasOnWorkspace) closeProject();
    state.notice = "Workspace refreshed.";
  }
}

function getFilteredRequirements() {
  const domainRequirements = mapRequirementsForDomain(state.requirements);
  const filteredDomain = filterRequirements(domainRequirements, {
    keyword: state.filters.keyword,
    project: state.selectedProject?.name ?? "",
    subject: state.filters.subject,
    priority: state.filters.priority,
    status: state.filters.status,
  });
  const ids = new Set(filteredDomain.map((requirement) => requirement.id));
  return state.requirements.filter((requirement) => {
    const categoryMatch = !state.filters.category || requirement.final_category === state.filters.category;
    const sourceMatch = !state.filters.sourceType || requirement.source_type === state.filters.sourceType;
    const validationMatch =
      !state.filters.validationState || requirement.validation_state === state.filters.validationState;
    return ids.has(requirement.id) && categoryMatch && sourceMatch && validationMatch;
  });
}

function mapRequirementsForDomain(requirements) {
  return requirements.map((requirement) => ({
    id: requirement.id,
    title: requirement.title,
    description: requirement.formal_statement,
    project: state.selectedProject?.name ?? "",
    subject: requirement.final_subject,
    category: requirement.final_category,
    priority: requirement.priority,
    status: requirement.status,
  }));
}

async function runWithUi(operation) {
  state.loading = true;
  state.error = "";
  render();
  try {
    await operation();
  } catch (error) {
    const message = error.message ?? String(error);
    if (!resetInvalidSession(message)) state.error = message;
  } finally {
    state.loading = false;
    render();
  }
}

function resetInvalidSession(message) {
  if (!/jwt|token is malformed|invalid number of segments/i.test(message)) return false;
  localStorage.removeItem("smart-s2d.supabase.session");
  localStorage.removeItem("smart-s2d.supabase.session.v2");
  state.session = null;
  state.profile = null;
  state.organizations = [];
  state.projects = [];
  state.requirements = [];
  state.selectedOrganization = null;
  state.selectedProject = null;
  state.notice = "Your previous session was invalid. Please sign in again.";
  state.error = "";
  return true;
}

function requireAuthFields(values, fullNameRequired) {
  if (fullNameRequired && !values.fullName) throw new Error("Full name is required.");
  if (!values.email) throw new Error("Email is required.");
  if (!values.password) throw new Error("Password is required.");
}

function getFieldValue(name) {
  return root.querySelector(`[data-form-field="${name}"]`)?.value.trim() ?? "";
}

function getRequirementEditValues() {
  const values = {};
  root.querySelectorAll("[data-requirement-field]").forEach((field) => {
    values[field.dataset.requirementField] = field.value.trim();
  });
  return values;
}

function displaySubjectName(subject) {
  return SUBJECT_LABELS[subject] ?? subject;
}

function displaySourceName(source) {
  return SOURCE_LABELS[source] ?? source;
}

function displayStatusName(status) {
  return STATUS_LABELS[status] ?? status;
}

function slugify(value) {
  return String(value ?? "smart-s2d")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}
