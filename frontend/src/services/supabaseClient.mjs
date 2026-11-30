import { getAppConfig, hasSupabaseConfig } from "../config.mjs";
import { generateInviteCode } from "../domain/accessModel.mjs";

const SESSION_KEY = "smart-s2d.supabase.session.v2";
const LOCAL_DB_KEY = "smart-s2d.local.database";

let client;

export function getSupabaseClient() {
  const config = getAppConfig();

  if (!config.localMode && !hasSupabaseConfig(config)) {
    throw new Error("Supabase is not configured. Create frontend/src/env.local.js first.");
  }

  if (!client) {
    client = config.localMode ? createLocalClient() : createSupabaseRestClient(config);
  }

  return client;
}

function createLocalClient() {
  return {
    auth: {
      async getSession() {
        return { data: { session: readSession() }, error: null };
      },
      async signUp({ email, password, options }) {
        const db = readLocalDb();
        const normalizedEmail = email.trim().toLowerCase();
        if (db.users.some((user) => user.email === normalizedEmail)) {
          return { data: null, error: { message: "An account with this email already exists." } };
        }
        const user = {
          id: crypto.randomUUID(),
          email: normalizedEmail,
          password_hash: await hashPassword(password),
          user_metadata: options?.data ?? {},
          created_at: new Date().toISOString(),
        };
        db.users.push(user);
        writeLocalDb(db);
        const session = createLocalSession(user);
        writeSession(session);
        return { data: { user: publicUser(user), session }, error: null };
      },
      async signInWithPassword({ email, password }) {
        const normalizedEmail = email.trim().toLowerCase();
        const user = readLocalDb().users.find((candidate) => candidate.email === normalizedEmail);
        if (!user || user.password_hash !== await hashPassword(password)) {
          return { data: null, error: { message: "Invalid email or password." } };
        }
        const session = createLocalSession(user);
        writeSession(session);
        return { data: { user: publicUser(user), session }, error: null };
      },
      async updateDisplayName(fullName) {
        const session = readSession();
        if (!session?.user) return { data: null, error: { message: "Sign in again to change your display name." } };
        const user_metadata = { ...session.user.user_metadata, full_name: fullName };
        const db = readLocalDb();
        const user = db.users.find(({ id }) => id === session.user.id);
        if (user) {
          user.user_metadata = user_metadata;
          writeLocalDb(db);
        }
        const nextSession = { ...session, user: { ...session.user, user_metadata } };
        writeSession(nextSession);
        return { data: nextSession, error: null };
      },
      async signOut() {
        clearSession();
        return { error: null };
      },
      async getUser() {
        return { data: { user: readSession()?.user ?? null }, error: null };
      },
    },
    from(table) {
      return createLocalQueryBuilder(table);
    },
    rpc(name, payload) {
      return executeLocalRpc(name, payload);
    },
  };
}

function createLocalQueryBuilder(table) {
  return {
    table,
    method: "GET",
    selectValue: "",
    filters: [],
    orderValue: null,
    body: null,
    upsertMode: false,
    singleResult: false,
    select(value = "*") { this.selectValue = value; return this; },
    eq(column, value) { this.filters.push({ column, value }); return this; },
    order(column, options = {}) { this.orderValue = { column, ascending: options.ascending !== false }; return this; },
    insert(payload) { this.method = "POST"; this.body = payload; return this; },
    upsert(payload) { this.method = "POST"; this.body = payload; this.upsertMode = true; return this; },
    update(payload) { this.method = "PATCH"; this.body = payload; return this; },
    delete() { this.method = "DELETE"; return this; },
    single() { this.singleResult = true; return this; },
    then(resolve, reject) { return executeLocalQuery(this).then(resolve, reject); },
  };
}

async function executeLocalQuery(query) {
  const db = readLocalDb();
  if (!Array.isArray(db[query.table])) db[query.table] = [];
  const table = db[query.table];
  const matches = (row) => query.filters.every(({ column, value }) => String(row[column]) === String(value));
  let rows = table.filter(matches);

  if (query.method === "POST") {
    const inputs = Array.isArray(query.body) ? query.body : [query.body];
    rows = inputs.map((input) => {
      const existingIndex = query.upsertMode && input.id ? table.findIndex((row) => row.id === input.id) : -1;
      const record = {
        id: input.id ?? crypto.randomUUID(),
        created_at: input.created_at ?? new Date().toISOString(),
        updated_at: new Date().toISOString(),
        ...input,
      };
      if (query.table === "organizations" && existingIndex < 0 && !record.invite_code) {
        do {
          record.invite_code = generateInviteCode();
        } while (table.some((company) => company.invite_code === record.invite_code));
      }
      if (existingIndex >= 0) table[existingIndex] = { ...table[existingIndex], ...record };
      else table.push(record);
      return existingIndex >= 0 ? table[existingIndex] : record;
    });
  } else if (query.method === "PATCH") {
    rows = rows.map((row) => {
      Object.assign(row, query.body, { updated_at: new Date().toISOString() });
      return row;
    });
  } else if (query.method === "DELETE") {
    const ids = new Set(rows.map((row) => row.id));
    db[query.table] = table.filter((row) => !ids.has(row.id));
  }

  if (query.method !== "DELETE") {
    rows = decorateLocalRelations(query.table, rows, db);
    if (query.orderValue) {
      const { column, ascending } = query.orderValue;
      rows.sort((a, b) => String(a[column] ?? "").localeCompare(String(b[column] ?? "")) * (ascending ? 1 : -1));
    }
  }
  writeLocalDb(db);
  return { data: query.singleResult ? rows[0] ?? null : rows, error: null };
}

function decorateLocalRelations(table, rows, db) {
  if (table !== "organization_members") return rows.map((row) => ({ ...row }));
  return rows.map((row) => ({
    ...row,
    organizations: db.organizations.find((organization) => organization.id === row.organization_id) ?? null,
    profiles: db.profiles.find((profile) => profile.id === row.user_id) ?? null,
  }));
}

async function executeLocalRpc(name, payload) {
  const db = readLocalDb();
  const user = readSession()?.user;
  if (!user) return { data: null, error: { message: "You must be signed in to continue." } };
  const isAdmin = (id) => db.organization_members.some((member) =>
    member.organization_id === id && member.user_id === user.id && member.role === "Admin");

  if (name === "list_admin_organization_invite_codes") {
    return { data: db.organizations.filter(({ id }) => isAdmin(id)).map(({ id, invite_code }) => ({
      organization_id: id, invite_code,
    })), error: null };
  }

  if (name === "join_organization_by_code") {
    const organization = db.organizations.find((item) => item.invite_code === payload.join_code);
    if (!organization) return { data: null, error: { message: "Invite code not found." } };
    if (!db.organization_members.some((member) => member.organization_id === organization.id && member.user_id === user.id)) {
      db.organization_members.push(localRecord({ organization_id: organization.id, user_id: user.id, role: "Software User" }));
    }
    writeLocalDb(db);
    const { invite_code, ...company } = organization;
    const membership = db.organization_members.find((member) => member.organization_id === company.id && member.user_id === user.id);
    return { data: [{ ...company, role: membership.role }], error: null };
  }
  if (name === "regenerate_organization_invite_code") {
    if (!isAdmin(payload.org_id)) return { data: null, error: { message: "Only Admins can generate invite codes." } };
    const organization = db.organizations.find((item) => item.id === payload.org_id);
    if (!organization) return { data: null, error: { message: "Company not found." } };
    organization.invite_code = payload.next_code;
    writeLocalDb(db);
    return { data: organization.invite_code, error: null };
  }
  if (name === "list_organization_members") {
    const members = db.organization_members
      .filter((member) => member.organization_id === payload.org_id)
      .map((member) => {
        const profile = db.profiles.find((item) => item.id === member.user_id);
        return { ...member, full_name: profile?.full_name ?? "", email: profile?.email ?? "" };
      })
      .sort((left, right) => String(left.created_at).localeCompare(String(right.created_at)));
    return { data: members, error: null };
  }
  if (name === "add_organization_member_by_email") {
    const profile = db.profiles.find((item) => item.email.toLowerCase() === payload.member_email.toLowerCase());
    if (!profile) return { data: null, error: { message: "No local account uses that email." } };
    if (!db.organization_members.some((member) => member.organization_id === payload.org_id && member.user_id === profile.id)) {
      db.organization_members.push(localRecord({ organization_id: payload.org_id, user_id: profile.id, role: payload.member_role }));
    }
    writeLocalDb(db);
    return { data: true, error: null };
  }
  return { data: null, error: { message: `Unsupported local operation: ${name}` } };
}

function readLocalDb() {
  const empty = { users: [], profiles: [], organizations: [], organization_members: [], projects: [], requirements: [], reports: [], audit_logs: [] };
  try { return { ...empty, ...JSON.parse(localStorage.getItem(LOCAL_DB_KEY) || "{}") }; }
  catch { return empty; }
}

function writeLocalDb(db) { localStorage.setItem(LOCAL_DB_KEY, JSON.stringify(db)); }
function localRecord(payload) { return { id: crypto.randomUUID(), created_at: new Date().toISOString(), ...payload }; }
function publicUser(user) { const { password_hash, ...safeUser } = user; return safeUser; }
function createLocalSession(user) { return { access_token: `local-${crypto.randomUUID()}`, user: publicUser(user) }; }
async function hashPassword(password) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(password));
  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function createSupabaseRestClient(config) {
  const baseUrl = config.supabaseUrl.replace(/\/$/, "");

  return {
    auth: {
      async sendPasswordReset(email, redirectTo) {
        const params = new URLSearchParams({ redirect_to: redirectTo });
        const response = await fetch(`${baseUrl}/auth/v1/recover?${params}`, {
          method: "POST",
          headers: { ...authHeaders(config.supabaseAnonKey), "Content-Type": "application/json" },
          body: JSON.stringify({ email }),
        });
        if (response.ok) return { error: null };
        return { error: await readError(response) };
      },

      async verifyRecoveryToken(tokenValue, tokenField = "token_hash") {
        return authRequest(baseUrl, config.supabaseAnonKey, "/auth/v1/verify", {
          method: "POST",
          body: { [tokenField]: tokenValue, type: "recovery" },
        });
      },

      async getRecoveryUser(accessToken) {
        return authRequest(baseUrl, config.supabaseAnonKey, "/auth/v1/user", {
          method: "GET", accessToken,
        });
      },

      async resetPassword(accessToken, password) {
        const result = await authRequest(baseUrl, config.supabaseAnonKey, "/auth/v1/user", {
          method: "PUT", accessToken, body: { password },
        });
        if (!result.error) clearSession();
        return result;
      },

      async getSession() {
        return { data: { session: readSession() }, error: null };
      },

      async signInWithPassword({ email, password }) {
        return authRequest(baseUrl, config.supabaseAnonKey, "/auth/v1/token?grant_type=password", {
          method: "POST",
          body: { email, password },
          storeSession: true,
        });
      },

      async signUp({ email, password, options }) {
        return authRequest(baseUrl, config.supabaseAnonKey, "/auth/v1/signup", {
          method: "POST",
          body: {
            email,
            password,
            data: options?.data ?? {},
          },
          storeSession: true,
        });
      },

      async requestContactUpdate(attributes) {
        const session = readSession();
        if (!session?.access_token) return { data: null, error: { message: "Sign in again to update your account." } };
        return authRequest(baseUrl, config.supabaseAnonKey, "/auth/v1/user", {
          method: "PUT",
          body: attributes,
          accessToken: session.access_token,
        });
      },

      async updateDisplayName(fullName) {
        const session = readSession();
        if (!session?.user || !session.access_token) {
          return { data: null, error: { message: "Sign in again to change your display name." } };
        }
        const result = await authRequest(baseUrl, config.supabaseAnonKey, "/auth/v1/user", {
          method: "PUT",
          body: { data: { full_name: fullName } },
          accessToken: session.access_token,
        });
        if (result.error) return result;
        if (result.data?.id !== session.user.id) {
          return { data: null, error: { message: "Could not confirm the display name change. Sign in again and check your account." } };
        }
        const nextSession = { ...session, user: result.data };
        writeSession(nextSession);
        return { data: nextSession, error: null };
      },

      async verifyPhoneChange(phone, token) {
        const session = readSession();
        if (!session?.access_token) return { data: null, error: { message: "Sign in again to verify your phone." } };
        const result = await authRequest(baseUrl, config.supabaseAnonKey, "/auth/v1/verify", {
          method: "POST",
          body: { phone, token, type: "phone_change" },
          accessToken: session.access_token,
        });
        if (result.error) return result;
        if (result.data?.user?.id !== session.user?.id || !result.data.access_token) {
          return { data: null, error: { message: "Could not confirm this phone change. Sign in again and check your account." } };
        }
        const nextSession = {
          ...session,
          access_token: result.data.access_token,
          refresh_token: result.data.refresh_token,
          expires_at: result.data.expires_in ? Math.floor(Date.now() / 1000) + result.data.expires_in : undefined,
          user: result.data.user,
        };
        writeSession(nextSession);
        return { data: nextSession, error: null };
      },

      async signOut() {
        const session = readSession();
        const response = await fetch(`${baseUrl}/auth/v1/logout`, {
          method: "POST",
          headers: authHeaders(config.supabaseAnonKey, session?.access_token),
        });
        clearSession();
        if (!response.ok) return { error: await readError(response) };
        return { error: null };
      },

      async getUser() {
        const session = readSession();
        if (!session?.access_token) return { data: { user: null }, error: null };

        const response = await fetch(`${baseUrl}/auth/v1/user`, {
          headers: authHeaders(config.supabaseAnonKey, session.access_token),
        });
        const { data: user, error } = await readJsonResponse(response);
        return { data: { user }, error };
      },
    },

    from(table) {
      return createQueryBuilder(baseUrl, config.supabaseAnonKey, table);
    },

    rpc(name, payload) {
      return rpcRequest(baseUrl, config.supabaseAnonKey, name, payload);
    },
  };
}

function createQueryBuilder(baseUrl, anonKey, table) {
  const query = {
    table,
    method: "GET",
    selectValue: "",
    filters: [],
    orderValue: "",
    body: null,
    returnRepresentation: false,
    singleResult: false,

    select(value = "*") {
      this.selectValue = value;
      this.returnRepresentation = true;
      return this;
    },

    eq(column, value) {
      this.filters.push(`${encodeURIComponent(column)}=eq.${encodeURIComponent(value)}`);
      return this;
    },

    order(column, options = {}) {
      const direction = options.ascending === false ? "desc" : "asc";
      this.orderValue = `${encodeURIComponent(column)}.${direction}`;
      return this;
    },

    insert(payload) {
      this.method = "POST";
      this.body = payload;
      return this;
    },

    upsert(payload) {
      this.method = "POST";
      this.body = payload;
      this.upsertMode = true;
      return this;
    },

    update(payload) {
      this.method = "PATCH";
      this.body = payload;
      return this;
    },

    delete() {
      this.method = "DELETE";
      return this;
    },

    single() {
      this.singleResult = true;
      return this;
    },

    then(resolve, reject) {
      return executeQuery(baseUrl, anonKey, this).then(resolve, reject);
    },
  };

  return query;
}

async function executeQuery(baseUrl, anonKey, query) {
  const session = readSession();
  const params = [];

  if (query.selectValue) params.push(`select=${encodeURIComponent(query.selectValue)}`);
  if (query.filters.length) params.push(...query.filters);
  if (query.orderValue) params.push(`order=${query.orderValue}`);

  const url = `${baseUrl}/rest/v1/${query.table}${params.length ? `?${params.join("&")}` : ""}`;
  const headers = {
    ...authHeaders(anonKey, session?.access_token),
    "Content-Type": "application/json",
  };

  if (query.returnRepresentation) {
    headers.Prefer = query.upsertMode
      ? "resolution=merge-duplicates,return=representation"
      : "return=representation";
  }

  const response = await fetch(url, {
    method: query.method,
    headers,
    body: query.body ? JSON.stringify(query.body) : undefined,
  });

  if (!response.ok) return { data: null, error: await readError(response) };
  if (query.method !== "GET" && !query.returnRepresentation && !query.singleResult) {
    return { data: null, error: null };
  }

  const { data, error } = await readJsonResponse(response);
  if (error) return { data: null, error };
  return {
    data: query.singleResult ? data?.[0] ?? null : data,
    error: null,
  };
}

async function rpcRequest(baseUrl, anonKey, name, payload) {
  const session = readSession();
  const response = await fetch(`${baseUrl}/rest/v1/rpc/${name}`, {
    method: "POST",
    headers: {
      ...authHeaders(anonKey, session?.access_token),
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload ?? {}),
  });

  return readJsonResponse(response);
}

async function authRequest(baseUrl, anonKey, path, options) {
  const response = await fetch(`${baseUrl}${path}`, {
    method: options.method,
    headers: {
      ...authHeaders(anonKey, options.accessToken),
      "Content-Type": "application/json",
    },
    body: JSON.stringify(options.body),
  });

  const { data, error } = await readJsonResponse(response);
  if (error) return { data: null, error };
  if (options.storeSession && data.access_token) {
    const session = {
      access_token: data.access_token,
      refresh_token: data.refresh_token,
      token_type: data.token_type,
      expires_in: data.expires_in,
      expires_at: data.expires_in ? Math.floor(Date.now() / 1000) + data.expires_in : undefined,
      user: data.user,
    };
    writeSession(session);
    return { data: { ...data, session }, error: null };
  }

  return { data, error: null };
}

function authHeaders(anonKey, accessToken) {
  const headers = { apikey: anonKey };
  const bearerToken = isJwt(accessToken) ? accessToken : isJwt(anonKey) ? anonKey : "";
  if (bearerToken) headers.Authorization = `Bearer ${bearerToken}`;
  return headers;
}

function readSession() {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const session = JSON.parse(raw);
    if (!isJwt(session.access_token) && !String(session.access_token ?? "").startsWith("local-")) {
      clearSession();
      return null;
    }
    if (session.expires_at && session.expires_at <= Math.floor(Date.now() / 1000)) {
      clearSession();
      return null;
    }
    return session;
  } catch {
    clearSession();
    return null;
  }
}

function isJwt(value) {
  if (typeof value !== "string") return false;
  const parts = value.split(".");
  if (parts.length !== 3 || parts.some((part) => !part)) return false;
  try {
    const payload = JSON.parse(atob(parts[1].replace(/-/g, "+").replace(/_/g, "/")));
    return typeof payload.sub === "string" && payload.sub.length > 0;
  } catch {
    return false;
  }
}

function writeSession(session) {
  localStorage.setItem(SESSION_KEY, JSON.stringify(session));
}

function clearSession() {
  localStorage.removeItem(SESSION_KEY);
}

async function readJsonResponse(response) {
  if (!response.ok) return { data: null, error: await readError(response) };

  try {
    return { data: await response.json(), error: null };
  } catch {
    return {
      data: null,
      error: {
        message: `Supabase returned an incomplete or invalid response (HTTP ${response.status}). Refresh and check whether your changes were saved before trying again.`,
      },
    };
  }
}

async function readError(response) {
  try {
    const data = await response.json();
    return {
      code: data.code,
      message:
        data.msg ||
        data.message ||
        data.error_description ||
        data.error ||
        `Supabase request failed with ${response.status}.`,
    };
  } catch {
    return { message: `Supabase request failed with ${response.status}.` };
  }
}
