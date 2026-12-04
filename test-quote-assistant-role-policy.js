"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

process.env.YAM_OWNER_UID = "test-owner";

const tokens = {
  owner: { uid: "test-owner" },
  manager: { uid: "test-manager", role: "manager" },
  employee: { uid: "test-employee", role: "employee" },
  customer: { uid: "test-customer", role: "customer" },
  guest: {
    uid: "test-guest",
    firebase: { sign_in_provider: "anonymous" }
  }
};

// Mock Firebase; no real credentials or database access.
const firebasePath = require.resolve("./firebase");

require.cache[firebasePath] = {
  id: firebasePath,
  filename: firebasePath,
  loaded: true,
  exports: {
    db: {},
    adminAuth: {
      async verifyIdToken(token, checkRevoked) {
        assert.equal(checkRevoked, true);
        if (!tokens[token]) throw new Error("INVALID_TEST_TOKEN");
        return tokens[token];
      }
    }
  }
};

// Use the real Quote Assistant router.
const quoteRouter = require("./quote-assistant-routes");
const security = require("./security-engine");
const { createCentralSecurityMiddleware } = require("./auth-middleware");

const requireCentralSecurity = createCentralSecurityMiddleware({
  permissionService: {
    async hasEmployeePermission({ employeeUid, module, action }) {
      return employeeUid === "test-employee" &&
        module === "quote-assistant-role-policy-test" &&
        ["create", "view", "edit"].includes(action);
    }
  }
});

const quotePolicyOverrides = [
  {
    method: "POST",
    path: "/api/quote-assistant/generate",
    permissions: ["owner", "manager", "employee", "customer"]
      .map(role => ({ role, action: "create" }))
  },
  {
    method: "GET",
    path: "/api/quote-assistant/quotes",
    permissions: ["owner", "manager", "employee", "customer"]
      .map(role => ({ role, action: "view" }))
  },
  ...["favorite", "used"].map(action => ({
    method: "PATCH",
    path: `/api/quote-assistant/quotes/:id/${action}`,
    permissions: ["owner", "manager", "employee", "customer"]
      .map(role => ({ role, action: "edit" }))
  }))
];

security.registerExpressRouter(
  "quote-assistant-role-policy-test",
  quoteRouter,
  "/api",
  quotePolicyOverrides
);

const routes = [
  ["POST", "/api/quote-assistant/generate"],
  ["GET", "/api/quote-assistant/quotes"],
  ["PATCH", "/api/quote-assistant/quotes/test-id/favorite"],
  ["PATCH", "/api/quote-assistant/quotes/test-id/used"],
  ["PATCH", "/api/quote-assistant/quotes/test-id/trash"],
  ["PATCH", "/api/quote-assistant/quotes/test-id/restore"],
  ["DELETE", "/api/quote-assistant/quotes/test-id"]
];

async function request(method, path, token) {
  const req = {
    method,
    originalUrl: path,
    headers: token
      ? { authorization: `Bearer ${token}` }
      : {}
  };

  let statusCode = 200;
  let body = null;
  let nextCalled = false;

  const res = {
    status(code) {
      statusCode = code;
      return this;
    },
    json(value) {
      body = value;
      return this;
    }
  };

  await requireCentralSecurity(req, res, () => {
    nextCalled = true;
  });

  return { statusCode, body, nextCalled };
}

test("Owner can access all registered Quote Assistant routes", async () => {
  for (const [method, path] of routes) {
    const result = await request(method, path, "owner");
    assert.equal(result.nextCalled, true, `${method} ${path}`);
  }
});

const standardRoutes = routes.slice(0, 4);
const ownerOnlyRoutes = routes.slice(4);

for (const role of ["manager", "employee", "customer"]) {
  test(`${role} can use Generate, View, Favorite and Used`, async () => {
    for (const [method, path] of standardRoutes) {
      const result = await request(method, path, role);
      assert.equal(result.nextCalled, true, `${method} ${path}`);
    }
  });

  test(`${role} is denied Trash, Restore and permanent Delete`, async () => {
    for (const [method, path] of ownerOnlyRoutes) {
      const result = await request(method, path, role);
      assert.equal(result.statusCode, 403, `${method} ${path}`);
      assert.equal(result.nextCalled, false, `${method} ${path}`);
      assert.equal(result.body.error, "SECURITY_POLICY_NOT_REGISTERED");
    }
  });
}

test("Anonymous Firebase identity is denied all Quote Assistant routes", async () => {
  for (const [method, path] of [
    ...standardRoutes,
    ...ownerOnlyRoutes
  ]) {
    const result = await request(method, path, "guest");
    assert.equal(result.statusCode, 403, `${method} ${path}`);
    assert.equal(result.body.error, "ROLE_NOT_ASSIGNED", `${method} ${path}`);
    assert.equal(result.nextCalled, false, `${method} ${path}`);
  }
});

test("Anonymous Firebase identity is denied other authenticated API routes", async () => {
  const result = await request("GET", "/api/orders", "guest");
  assert.equal(result.statusCode, 403);
  assert.equal(result.body.error, "ROLE_NOT_ASSIGNED");
  assert.equal(result.nextCalled, false);
});

test("Unauthenticated Quote Assistant request is rejected", async () => {
  const result = await request(
    "GET",
    "/api/quote-assistant/quotes",
    null
  );

  assert.equal(result.statusCode, 401);
  assert.equal(result.nextCalled, false);
});

test("Unregistered Quote Assistant path is rejected", async () => {
  const result = await request(
    "GET",
    "/api/quote-assistant/unknown",
    "owner"
  );

  assert.equal(result.statusCode, 403);
  assert.equal(result.nextCalled, false);
});
