"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const http = require("node:http");
const Module = require("node:module");

const routesPath = require.resolve("./security-user-routes");
const originalLoad = Module._load;

const state = {
  users: new Map(),
  audits: [],
  calls: [],
  fail: {},
  nextUid: 1
};

function resetState() {
  state.users.clear();
  state.audits = [];
  state.calls = [];
  state.fail = {};
  state.nextUid = 1;

  state.users.set("manager-1", {
    uid: "manager-1",
    email: "manager@example.com",
    displayName: "Test Manager",
    customClaims: { role: "manager" },
    disabled: false,
    emailVerified: false,
    metadata: {}
  });

  state.users.set("owner-1", {
    uid: "owner-1",
    email: "owner@example.com",
    customClaims: { role: "owner" },
    disabled: false,
    metadata: {}
  });
}

const adminAuth = {
  async createUser(data) {
    state.calls.push("createUser");
    if (state.fail.createUser) throw state.fail.createUser;

    const uid = `test-user-${state.nextUid++}`;
    const user = {
      uid,
      email: data.email,
      displayName: data.displayName || "",
      disabled: data.disabled,
      emailVerified: data.emailVerified,
      customClaims: {},
      metadata: {}
    };

    state.users.set(uid, user);
    return user;
  },

  async setCustomUserClaims(uid, claims) {
    state.calls.push("setCustomUserClaims");
    if (state.fail.setCustomUserClaims) {
      throw state.fail.setCustomUserClaims;
    }

    const user = state.users.get(uid);
    if (!user) throw Object.assign(new Error("Not found"), {
      code: "auth/user-not-found"
    });

    user.customClaims = { ...claims };
  },

  async deleteUser(uid) {
    state.calls.push("deleteUser");
    if (state.fail.deleteUser) throw state.fail.deleteUser;
    state.users.delete(uid);
  },

  async listUsers(maxResults, pageToken) {
    state.calls.push("listUsers");
    if (state.fail.listUsers) throw state.fail.listUsers;

    return {
      users: [...state.users.values()].slice(0, maxResults),
      pageToken: null
    };
  },

  async getUser(uid) {
    state.calls.push("getUser");
    if (state.fail.getUser) throw state.fail.getUser;

    const user = state.users.get(uid);
    if (!user) throw Object.assign(new Error("Not found"), {
      code: "auth/user-not-found"
    });

    return user;
  },

  async updateUser(uid, changes) {
    state.calls.push("updateUser");
    if (state.fail.updateUser) throw state.fail.updateUser;

    const user = state.users.get(uid);
    if (!user) throw Object.assign(new Error("Not found"), {
      code: "auth/user-not-found"
    });

    Object.assign(user, changes);
    return user;
  },

  async revokeRefreshTokens(uid) {
    state.calls.push("revokeRefreshTokens");
    if (state.fail.revokeRefreshTokens) {
      throw state.fail.revokeRefreshTokens;
    }
  }
};

const db = {
  collection(name) {
    assert.equal(name, "securityAuditLogs");

    return {
      doc() {
        return {
          id: `audit-${state.audits.length + 1}`,

          async create(data) {
            state.calls.push("auditCreate");
            if (state.fail.auditCreate) throw state.fail.auditCreate;
            state.audits.push(data);
          }
        };
      },

      orderBy(field, direction) {
        assert.equal(field, "createdAt");
        assert.equal(direction, "desc");

        return {
          limit(value) {
            return {
              async get() {
                state.calls.push("auditRead");
                if (state.fail.auditRead) throw state.fail.auditRead;

                return {
                  docs: state.audits.slice(0, value).map((data, index) => ({
                    id: `audit-${index + 1}`,
                    data: () => data
                  }))
                };
              }
            };
          }
        };
      }
    };
  }
};

const mockFieldValue = {
  serverTimestamp: () => ({ mockTimestamp: true })
};

Module._load = function(request, parent, isMain) {
  if (parent && parent.filename === routesPath) {
    if (request === "./firebase") return { db, adminAuth };
    if (request === "firebase-admin/firestore") {
      return { FieldValue: mockFieldValue };
    }
  }

  return originalLoad.call(this, request, parent, isMain);
};

let router;

try {
  delete require.cache[routesPath];
  router = require("./security-user-routes");
} finally {
  Module._load = originalLoad;
  delete require.cache[routesPath];
}

async function requestApi({
  role = "owner",
  omitUser = false,
  method = "GET",
  path,
  body
}) {
  const app = express();
  app.use(express.json());

  app.use((req, res, next) => {
    if (!omitUser && role !== undefined) {
      req.user = { uid: "actor-1", role };
    }
    next();
  });

  app.use("/api", router);

  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));

  try {
    const address = server.address();

    const response = await fetch(
      `http://127.0.0.1:${address.port}/api${path}`,
      {
        method,
        headers: { "content-type": "application/json" },
        ...(body !== undefined
          ? { body: JSON.stringify(body) }
          : {})
      }
    );

    return {
      status: response.status,
      body: await response.json()
    };
  } finally {
    await new Promise((resolve, reject) =>
      server.close(error => error ? reject(error) : resolve())
    );
  }
}

test.beforeEach(() => {
  resetState();
});

test("Owner can list security users", async () => {
  const result = await requestApi({ path: "/security/users" });

  assert.equal(result.status, 200);
  assert.equal(result.body.success, true);
  assert.equal(result.body.count, 2);
});

for (const role of ["manager", "employee", "customer", "unassigned"]) {
  test(`${role} cannot access security user administration`, async () => {
    const result = await requestApi({
      role,
      path: "/security/users"
    });

    assert.equal(result.status, 403);
    assert.equal(result.body.error, "OWNER_ACCESS_REQUIRED");
    assert.deepEqual(state.calls, []);
  });
}

test("Missing user identity is denied", async () => {
  const result = await requestApi({
    omitUser: true,
    role: undefined,
    path: "/security/users"
  });

  assert.equal(result.status, 403);
  assert.equal(result.body.error, "OWNER_ACCESS_REQUIRED");
});

test("Create user rejects unexpected input fields", async () => {
  const result = await requestApi({
    method: "POST",
    path: "/security/users",
    body: {
      email: "new@example.com",
      password: "StrongPassword123",
      role: "employee",
      disabled: false
    }
  });

  assert.equal(result.status, 400);
  assert.equal(result.body.error, "UNEXPECTED_INPUT_FIELD");
  assert.deepEqual(state.calls, []);
});

test("Create user rejects invalid email", async () => {
  const result = await requestApi({
    method: "POST",
    path: "/security/users",
    body: {
      email: "not-an-email",
      password: "StrongPassword123",
      role: "employee"
    }
  });

  assert.equal(result.status, 400);
  assert.equal(result.body.error, "INVALID_EMAIL");
  assert.deepEqual(state.calls, []);
});

test("Create user rejects short password", async () => {
  const result = await requestApi({
    method: "POST",
    path: "/security/users",
    body: {
      email: "new@example.com",
      password: "short",
      role: "employee"
    }
  });

  assert.equal(result.status, 400);
  assert.equal(
    result.body.error,
    "PASSWORD_LENGTH_MUST_BE_12_TO_128"
  );
  assert.deepEqual(state.calls, []);
});

test("Create user rejects Owner and Customer role assignment", async () => {
  for (const role of ["owner", "admin", "customer", "unknown"]) {
    const result = await requestApi({
      method: "POST",
      path: "/security/users",
      body: {
        email: "new@example.com",
        password: "StrongPassword123",
        role
      }
    });

    assert.equal(result.status, 400);
    assert.equal(result.body.error, "ROLE_NOT_ALLOWED");
  }

  assert.deepEqual(state.calls, []);
});

test("Create employee succeeds and does not store password in audit", async () => {
  const password = "StrongPassword123";

  const result = await requestApi({
    method: "POST",
    path: "/security/users",
    body: {
      email: "new@example.com",
      password,
      displayName: "New Employee",
      role: "employee"
    }
  });

  assert.equal(result.status, 201);
  assert.equal(result.body.success, true);
  assert.equal(result.body.user.role, "employee");
  assert.equal(result.body.user.email, "new@example.com");
  assert.equal(result.body.auditId, "audit-1");

  assert.equal(state.users.size, 3);
  assert.equal(state.users.get("test-user-1").customClaims.role, "employee");
  assert.equal(state.audits.length, 1);

  assert.equal(
    JSON.stringify(state.audits).includes(password),
    false
  );
});


test("Create user rejects displayName longer than 100 characters", async () => {
  const result = await requestApi({
    method: "POST",
    path: "/security/users",
    body: {
      email: "new@example.com",
      password: "StrongPassword123",
      displayName: "A".repeat(101),
      role: "employee"
    }
  });

  assert.equal(result.status, 400);
  assert.equal(result.body.error, "DISPLAY_NAME_TOO_LONG");
  assert.deepEqual(state.calls, []);
});

test("Create user reports existing email without rollback", async () => {
  state.fail.createUser = Object.assign(
    new Error("Email already exists"),
    { code: "auth/email-already-exists" }
  );

  const result = await requestApi({
    method: "POST",
    path: "/security/users",
    body: {
      email: "existing@example.com",
      password: "StrongPassword123",
      role: "employee"
    }
  });

  assert.equal(result.status, 409);
  assert.equal(result.body.error, "EMAIL_ALREADY_EXISTS");
  assert.deepEqual(state.calls, ["createUser"]);
  assert.equal(state.users.size, 2);
});

test("Create user rolls back account when custom claims fail", async () => {
  state.fail.setCustomUserClaims = Object.assign(
    new Error("Claims failure"),
    { code: "auth/internal-error" }
  );

  const result = await requestApi({
    method: "POST",
    path: "/security/users",
    body: {
      email: "new@example.com",
      password: "StrongPassword123",
      role: "employee"
    }
  });

  assert.equal(result.status, 500);
  assert.equal(result.body.error, "USER_CREATION_FAILED");
  assert.deepEqual(state.calls, [
    "createUser",
    "setCustomUserClaims",
    "deleteUser"
  ]);
  assert.equal(state.users.size, 2);
  assert.equal(state.audits.length, 0);
});

test("Create user rolls back account when audit creation fails", async () => {
  state.fail.auditCreate = Object.assign(
    new Error("Audit failure"),
    { code: "firestore/unavailable" }
  );

  const result = await requestApi({
    method: "POST",
    path: "/security/users",
    body: {
      email: "new@example.com",
      password: "StrongPassword123",
      role: "employee"
    }
  });

  assert.equal(result.status, 500);
  assert.equal(result.body.error, "USER_CREATION_FAILED");
  assert.deepEqual(state.calls, [
    "createUser",
    "setCustomUserClaims",
    "auditCreate",
    "deleteUser"
  ]);
  assert.equal(state.users.size, 2);
  assert.equal(state.audits.length, 0);
});


test("User list rejects pageToken longer than 4096 characters", async () => {
  const result = await requestApi({
    path: "/security/users?pageToken=" + "a".repeat(4100)
  });

  assert.equal(result.status, 400);
  assert.equal(result.body.error, "INVALID_PAGE_TOKEN");
  assert.deepEqual(state.calls, []);
});

test("User list reports Firebase failure safely", async () => {
  state.fail.listUsers = Object.assign(
    new Error("List failure"),
    { code: "auth/internal-error" }
  );

  const result = await requestApi({
    path: "/security/users"
  });

  assert.equal(result.status, 500);
  assert.equal(result.body.error, "USER_LIST_FAILED");
  assert.deepEqual(state.calls, ["listUsers"]);
});

test("Security audit rejects invalid limits", async () => {
  for (const limit of ["0", "101", "1.5", "abc"]) {
    const result = await requestApi({
      path: "/security/audit?limit=" + encodeURIComponent(limit)
    });

    assert.equal(result.status, 400);
    assert.equal(result.body.error, "INVALID_AUDIT_LIMIT");
  }

  assert.deepEqual(state.calls, []);
});

test("Security audit returns mapped events and ISO timestamps", async () => {
  state.audits.push({
    eventType: "USER_CREATED",
    actorUid: "actor-1",
    targetUid: "employee-1",
    targetEmail: "employee@example.com",
    role: "employee",
    previousRole: null,
    disabled: false,
    result: "success",
    createdAt: {
      toDate: () => new Date("2026-11-26T10:00:00.000Z")
    }
  });

  const result = await requestApi({
    path: "/security/audit?limit=10"
  });

  assert.equal(result.status, 200);
  assert.equal(result.body.success, true);
  assert.equal(result.body.count, 1);
  assert.equal(result.body.events[0].eventType, "USER_CREATED");
  assert.equal(result.body.events[0].actorUid, "actor-1");
  assert.equal(result.body.events[0].targetUid, "employee-1");
  assert.equal(result.body.events[0].targetEmail, "employee@example.com");
  assert.equal(result.body.events[0].role, "employee");
  assert.equal(result.body.events[0].disabled, false);
  assert.equal(result.body.events[0].result, "success");
  assert.equal(
    result.body.events[0].createdAt,
    "2026-11-26T10:00:00.000Z"
  );
  assert.deepEqual(state.calls, ["auditRead"]);
});

test("Security audit reports Firestore read failure safely", async () => {
  state.fail.auditRead = Object.assign(
    new Error("Audit read failure"),
    { code: "firestore/unavailable" }
  );

  const result = await requestApi({
    path: "/security/audit"
  });

  assert.equal(result.status, 500);
  assert.equal(result.body.error, "SECURITY_AUDIT_READ_FAILED");
  assert.deepEqual(state.calls, ["auditRead"]);
});

test("Role change rejects invalid UID before Firebase access", async () => {
  const result = await requestApi({
    method: "PATCH",
    path: "/security/users/invalid%20uid/role",
    body: { role: "manager" }
  });

  assert.equal(result.status, 400);
  assert.equal(result.body.error, "INVALID_UID");
  assert.deepEqual(state.calls, []);
});

test("Role change rejects roles outside manager and employee", async () => {
  const result = await requestApi({
    method: "PATCH",
    path: "/security/users/manager-1/role",
    body: { role: "owner" }
  });

  assert.equal(result.status, 400);
  assert.equal(result.body.error, "ROLE_NOT_ALLOWED");
  assert.deepEqual(state.calls, []);
});

test("Protected Owner account cannot be changed", async () => {
  const result = await requestApi({
    method: "PATCH",
    path: "/security/users/owner-1/role",
    body: { role: "employee" }
  });

  assert.equal(result.status, 403);
  assert.equal(result.body.error, "OWNER_ACCOUNT_PROTECTED");
  assert.deepEqual(state.calls, ["getUser"]);
});

test("Role change rejects unexpected input fields", async () => {
  const result = await requestApi({
    method: "PATCH",
    path: "/security/users/manager-1/role",
    body: { role: "employee", disabled: true }
  });

  assert.equal(result.status, 400);
  assert.equal(result.body.error, "INVALID_ROLE_INPUT");
  assert.deepEqual(state.calls, []);
});

test("Role change returns unchanged without modifying account", async () => {
  const result = await requestApi({
    method: "PATCH",
    path: "/security/users/manager-1/role",
    body: { role: "manager" }
  });

  assert.equal(result.status, 200);
  assert.equal(result.body.unchanged, true);
  assert.deepEqual(state.calls, ["getUser"]);
  assert.equal(state.users.get("manager-1").customClaims.role, "manager");
});

test("Role change preserves existing custom claims and revokes sessions", async () => {
  state.users.get("manager-1").customClaims = {
    role: "manager",
    department: "sales",
    featureAccess: true
  };

  const result = await requestApi({
    method: "PATCH",
    path: "/security/users/manager-1/role",
    body: { role: "employee" }
  });

  assert.equal(result.status, 200);
  assert.equal(result.body.success, true);
  assert.equal(result.body.previousRole, "manager");
  assert.equal(result.body.role, "employee");
  assert.equal(result.body.sessionsRevoked, true);

  assert.deepEqual(state.users.get("manager-1").customClaims, {
    role: "employee",
    department: "sales",
    featureAccess: true
  });

  assert.deepEqual(state.calls, [
    "getUser",
    "setCustomUserClaims",
    "revokeRefreshTokens",
    "auditCreate"
  ]);

  assert.equal(state.audits.length, 1);
  assert.equal(state.audits[0].eventType, "USER_ROLE_CHANGED");
  assert.equal(state.audits[0].previousRole, "manager");
  assert.equal(state.audits[0].role, "employee");
  assert.equal(state.audits[0].result, "success");
});

test("Role change reports missing user safely", async () => {
  const result = await requestApi({
    method: "PATCH",
    path: "/security/users/missing-user/role",
    body: { role: "employee" }
  });

  assert.equal(result.status, 404);
  assert.equal(result.body.error, "USER_NOT_FOUND");
  assert.deepEqual(state.calls, ["getUser"]);
});

test("Role change disables account when session revocation fails", async () => {
  state.fail.revokeRefreshTokens = Object.assign(
    new Error("Revocation failure"),
    { code: "auth/internal-error" }
  );

  const result = await requestApi({
    method: "PATCH",
    path: "/security/users/manager-1/role",
    body: { role: "employee" }
  });

  assert.equal(result.status, 500);
  assert.equal(
    result.body.error,
    "ROLE_UPDATED_SESSION_REVOCATION_FAILED"
  );
  assert.equal(result.body.accountDisabled, true);
  assert.equal(state.users.get("manager-1").disabled, true);
  assert.equal(
    state.users.get("manager-1").customClaims.role,
    "employee"
  );

  assert.deepEqual(state.calls, [
    "getUser",
    "setCustomUserClaims",
    "revokeRefreshTokens",
    "updateUser",
    "auditCreate"
  ]);

  assert.equal(state.audits.length, 1);
  assert.equal(
    state.audits[0].result,
    "role-updated-revoke-failed-account-disabled"
  );
});

test("Role change reports audit failure after role and sessions change", async () => {
  state.fail.auditCreate = Object.assign(
    new Error("Audit unavailable"),
    { code: "firestore/unavailable" }
  );

  const result = await requestApi({
    method: "PATCH",
    path: "/security/users/manager-1/role",
    body: { role: "employee" }
  });

  assert.equal(result.status, 500);
  assert.equal(result.body.error, "ROLE_CHANGED_AUDIT_FAILED");
  assert.equal(result.body.sessionsRevoked, true);
  assert.equal(
    state.users.get("manager-1").customClaims.role,
    "employee"
  );

  assert.deepEqual(state.calls, [
    "getUser",
    "setCustomUserClaims",
    "revokeRefreshTokens",
    "auditCreate"
  ]);
  assert.equal(state.audits.length, 0);
});

test("Status change rejects missing and unexpected fields", async () => {
  for (const body of [{}, { disabled: true, role: "employee" }]) {
    const result = await requestApi({
      method: "PATCH",
      path: "/security/users/manager-1/status",
      body
    });

    assert.equal(result.status, 400);
    assert.equal(result.body.error, "DISABLED_MUST_BE_BOOLEAN");
  }

  assert.deepEqual(state.calls, []);
});

test("Status change returns unchanged without Firebase mutation", async () => {
  const result = await requestApi({
    method: "PATCH",
    path: "/security/users/manager-1/status",
    body: { disabled: false }
  });

  assert.equal(result.status, 200);
  assert.equal(result.body.unchanged, true);
  assert.equal(result.body.disabled, false);
  assert.deepEqual(state.calls, ["getUser"]);
});

test("Status change disables account and records audit", async () => {
  const result = await requestApi({
    method: "PATCH",
    path: "/security/users/manager-1/status",
    body: { disabled: true }
  });

  assert.equal(result.status, 200);
  assert.equal(result.body.success, true);
  assert.equal(result.body.disabled, true);
  assert.equal(result.body.sessionsRevoked, true);
  assert.equal(state.users.get("manager-1").disabled, true);

  assert.deepEqual(state.calls, [
    "getUser",
    "updateUser",
    "revokeRefreshTokens",
    "auditCreate"
  ]);

  assert.equal(state.audits[0].eventType, "USER_STATUS_CHANGED");
  assert.equal(state.audits[0].disabled, true);
  assert.equal(state.audits[0].result, "success");
});

test("Status change enables account and records audit", async () => {
  state.users.get("manager-1").disabled = true;

  const result = await requestApi({
    method: "PATCH",
    path: "/security/users/manager-1/status",
    body: { disabled: false }
  });

  assert.equal(result.status, 200);
  assert.equal(result.body.disabled, false);
  assert.equal(result.body.sessionsRevoked, true);
  assert.equal(state.users.get("manager-1").disabled, false);

  assert.deepEqual(state.calls, [
    "getUser",
    "updateUser",
    "revokeRefreshTokens",
    "auditCreate"
  ]);

  assert.equal(state.audits[0].disabled, false);
});

test("Disable status remains disabled when session revocation fails", async () => {
  state.fail.revokeRefreshTokens = Object.assign(
    new Error("Revocation failure"),
    { code: "auth/internal-error" }
  );

  const result = await requestApi({
    method: "PATCH",
    path: "/security/users/manager-1/status",
    body: { disabled: true }
  });

  assert.equal(result.status, 500);
  assert.equal(
    result.body.error,
    "STATUS_UPDATED_SESSION_REVOCATION_FAILED"
  );
  assert.equal(result.body.disabled, true);
  assert.equal(state.users.get("manager-1").disabled, true);

  assert.deepEqual(state.calls, [
    "getUser",
    "updateUser",
    "revokeRefreshTokens",
    "auditCreate"
  ]);

  assert.equal(
    state.audits[0].result,
    "status-updated-revoke-failed-account-disabled"
  );
});

test("Failed session revocation after enabling re-disables the account", async () => {
  state.users.get("manager-1").disabled = true;
  state.fail.revokeRefreshTokens = Object.assign(
    new Error("Revocation failure"),
    { code: "auth/internal-error" }
  );

  const result = await requestApi({
    method: "PATCH",
    path: "/security/users/manager-1/status",
    body: { disabled: false }
  });

  assert.equal(result.status, 500);
  assert.equal(
    result.body.error,
    "STATUS_UPDATED_SESSION_REVOCATION_FAILED"
  );
  assert.equal(result.body.disabled, true);
  assert.equal(state.users.get("manager-1").disabled, true);

  assert.deepEqual(state.calls, [
    "getUser",
    "updateUser",
    "revokeRefreshTokens",
    "updateUser",
    "auditCreate"
  ]);

  assert.equal(
    state.audits[0].result,
    "status-updated-revoke-failed-account-disabled"
  );
});

test("Status change reports audit failure after status and sessions change", async () => {
  state.fail.auditCreate = Object.assign(
    new Error("Audit unavailable"),
    { code: "firestore/unavailable" }
  );

  const result = await requestApi({
    method: "PATCH",
    path: "/security/users/manager-1/status",
    body: { disabled: true }
  });

  assert.equal(result.status, 500);
  assert.equal(result.body.error, "STATUS_CHANGED_AUDIT_FAILED");
  assert.equal(result.body.disabled, true);
  assert.equal(result.body.sessionsRevoked, true);
  assert.equal(state.users.get("manager-1").disabled, true);

  assert.deepEqual(state.calls, [
    "getUser",
    "updateUser",
    "revokeRefreshTokens",
    "auditCreate"
  ]);
});

test("Status change reports missing user safely", async () => {
  const result = await requestApi({
    method: "PATCH",
    path: "/security/users/missing-user/status",
    body: { disabled: true }
  });

  assert.equal(result.status, 404);
  assert.equal(result.body.error, "USER_NOT_FOUND");
  assert.deepEqual(state.calls, ["getUser"]);
});

test("Session revocation rejects non-empty request body", async () => {
  const result = await requestApi({
    method: "POST",
    path: "/security/users/manager-1/revoke-sessions",
    body: { force: true }
  });

  assert.equal(result.status, 400);
  assert.equal(result.body.error, "REQUEST_BODY_MUST_BE_EMPTY");
  assert.deepEqual(state.calls, []);
});

test("Protected Owner sessions cannot be revoked", async () => {
  const result = await requestApi({
    method: "POST",
    path: "/security/users/owner-1/revoke-sessions",
    body: {}
  });

  assert.equal(result.status, 403);
  assert.equal(result.body.error, "OWNER_ACCOUNT_PROTECTED");
  assert.deepEqual(state.calls, ["getUser"]);
});

test("Session revocation succeeds and records audit", async () => {
  const result = await requestApi({
    method: "POST",
    path: "/security/users/manager-1/revoke-sessions",
    body: {}
  });

  assert.equal(result.status, 200);
  assert.equal(result.body.success, true);
  assert.equal(result.body.sessionsRevoked, true);

  assert.deepEqual(state.calls, [
    "getUser",
    "revokeRefreshTokens",
    "auditCreate"
  ]);

  assert.equal(state.audits.length, 1);
  assert.equal(state.audits[0].eventType, "USER_SESSIONS_REVOKED");
  assert.equal(state.audits[0].result, "success");
});

test("Session revocation reports Firebase failure safely", async () => {
  state.fail.revokeRefreshTokens = Object.assign(
    new Error("Revocation failure"),
    { code: "auth/internal-error" }
  );

  const result = await requestApi({
    method: "POST",
    path: "/security/users/manager-1/revoke-sessions",
    body: {}
  });

  assert.equal(result.status, 500);
  assert.equal(result.body.error, "SESSION_REVOCATION_FAILED");
  assert.deepEqual(state.calls, [
    "getUser",
    "revokeRefreshTokens"
  ]);
  assert.equal(state.audits.length, 0);
});

test("Session revocation reports audit failure after revocation", async () => {
  state.fail.auditCreate = Object.assign(
    new Error("Audit unavailable"),
    { code: "firestore/unavailable" }
  );

  const result = await requestApi({
    method: "POST",
    path: "/security/users/manager-1/revoke-sessions",
    body: {}
  });

  assert.equal(result.status, 500);
  assert.equal(result.body.error, "SESSIONS_REVOKED_AUDIT_FAILED");
  assert.equal(result.body.sessionsRevoked, true);
  assert.deepEqual(state.calls, [
    "getUser",
    "revokeRefreshTokens",
    "auditCreate"
  ]);
});

test("Session revocation reports missing user safely", async () => {
  const result = await requestApi({
    method: "POST",
    path: "/security/users/missing-user/revoke-sessions",
    body: {}
  });

  assert.equal(result.status, 404);
  assert.equal(result.body.error, "USER_NOT_FOUND");
  assert.deepEqual(state.calls, ["getUser"]);
});
