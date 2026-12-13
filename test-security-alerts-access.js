"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");

const tokens = {
  owner: { uid: "test-owner", role: "owner" },
  manager: { uid: "test-manager", role: "manager" },
  employee: { uid: "test-employee", role: "employee" },
  customer: { uid: "test-customer", role: "customer" }
};

const firebasePath = require.resolve("./firebase");
require.cache[firebasePath] = {
  id: firebasePath,
  filename: firebasePath,
  loaded: true,
  exports: {
    adminAuth: {
      async verifyIdToken(token, checkRevoked) {
        assert.equal(checkRevoked, true);
        if (!tokens[token]) throw new Error("INVALID_TEST_TOKEN");
        return tokens[token];
      }
    }
  }
};

const security = require("./security-engine");
const { initializePublicAccessPolicy } =
  require("./central-security-public-policy");
initializePublicAccessPolicy();

const source = fs.readFileSync("server.js", "utf8");

test("Production server registers Security Alerts as Owner-only", () => {
  assert.match(
    source,
    /method:\s*"GET",\s*path:\s*"\/api\/security\/alerts",\s*permissions:\s*\[\{\s*role:\s*"owner",\s*action:\s*"view"\s*\}\]/
  );
});

security.registerModule("security-alerts-access-test", [{
  method: "GET",
  path: "/api/security/alerts",
  permissions: [{ role: "owner", action: "view" }]
}]);

security.registerModule("security-alerts-delete-access-test", [{
  method: "DELETE",
  path: "/api/security/alerts/:id",
  permissions: [{ role: "owner", action: "delete" }]
}]);

const { requireCentralSecurity } = require("./auth-middleware");

async function request(token, method = "GET", originalUrl = "/api/security/alerts") {
  const req = {
    method,
    originalUrl,
    headers: token ? { authorization: `Bearer ${token}` } : {}
  };
  const result = { statusCode: 200, body: null, nextCalled: false };
  const res = {
    status(code) { result.statusCode = code; return this; },
    json(body) { result.body = body; return this; }
  };
  await requireCentralSecurity(req, res, () => {
    result.nextCalled = true;
  });
  return result;
}

test("Owner can access Security Alerts", async () => {
  const result = await request("owner");
  assert.equal(result.statusCode, 200);
  assert.equal(result.nextCalled, true);
});

for (const role of ["manager", "employee", "customer"]) {
  test(`${role} cannot access Security Alerts`, async () => {
    const result = await request(role);
    assert.equal(result.statusCode, 403);
    assert.equal(result.body.error, "SECURITY_POLICY_NOT_REGISTERED");
    assert.equal(result.nextCalled, false);
  });
}

test("Unauthenticated request is rejected", async () => {
  const result = await request(null);
  assert.equal(result.statusCode, 401);
  assert.equal(result.body.error, "AUTHENTICATION_REQUIRED");
  assert.equal(result.nextCalled, false);
});


test("Production server registers Security Alert DELETE as Owner-only", () => {
  assert.ok(
    source.includes('path: "/api/security/alerts/:id"') &&
    source.includes('method: "DELETE"') &&
    source.includes('role: "owner", action: "delete"')
  );
});

test("Owner can move a Security Alert to Trash", async () => {
  const result = await request(
    "owner", "DELETE", "/api/security/alerts/test-alert-id"
  );
  assert.equal(result.statusCode, 200);
  assert.equal(result.nextCalled, true);
});

for (const role of ["manager", "employee", "customer"]) {
  test(`${role} cannot move a Security Alert to Trash`, async () => {
    const result = await request(
      role, "DELETE", "/api/security/alerts/test-alert-id"
    );
    assert.equal(result.statusCode, 403);
    assert.equal(result.body.error, "SECURITY_POLICY_NOT_REGISTERED");
    assert.equal(result.nextCalled, false);
  });
}

test("Unauthenticated DELETE request is rejected", async () => {
  const result = await request(
    null, "DELETE", "/api/security/alerts/test-alert-id"
  );
  assert.equal(result.statusCode, 401);
  assert.equal(result.body.error, "AUTHENTICATION_REQUIRED");
  assert.equal(result.nextCalled, false);
});
