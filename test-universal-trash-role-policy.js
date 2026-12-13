"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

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
const { requireCentralSecurity } = require("./auth-middleware");

const routeDefinitions = [
  ["GET", "/universal-trash"],
  ["POST", "/universal-trash/:id/restore"],
  ["DELETE", "/universal-trash/:id/permanent"],
  ["DELETE", "/universal-trash"],
  ["POST", "/universal-trash/calculator-history"],
  ["POST", "/universal-trash/calculator-history/:id/restore"]
];

const router = {
  stack: routeDefinitions.map(([method, path]) => ({
    route: {
      path,
      methods: { [method.toLowerCase()]: true }
    }
  }))
};

const overrides = [
  {
    method: "GET",
    path: "/api/universal-trash",
    permissions: [{ role: "owner", action: "view" }]
  },
  {
    method: "POST",
    path: "/api/universal-trash/:id/restore",
    permissions: [{ role: "owner", action: "create" }]
  },
  {
    method: "DELETE",
    path: "/api/universal-trash/:id/permanent",
    permissions: [{ role: "owner", action: "delete" }]
  },
  {
    method: "DELETE",
    path: "/api/universal-trash",
    permissions: [{ role: "owner", action: "delete" }]
  },
  {
    method: "POST",
    path: "/api/universal-trash/calculator-history",
    permissions: [{ role: "owner", action: "create" }]
  },
  {
    method: "POST",
    path: "/api/universal-trash/calculator-history/:id/restore",
    permissions: [{ role: "owner", action: "create" }]
  }
];

security.registerExpressRouter(
  "universal-trash-role-policy-test",
  router,
  "/api",
  overrides
);

const requests = [
  ["GET", "/api/universal-trash"],
  ["POST", "/api/universal-trash/trash-1/restore"],
  ["DELETE", "/api/universal-trash/trash-1/permanent"],
  ["DELETE", "/api/universal-trash"],
  ["POST", "/api/universal-trash/calculator-history"],
  ["POST", "/api/universal-trash/calculator-history/history-1/restore"]
];

async function request(method, path, token) {
  const req = {
    method,
    originalUrl: path,
    headers: { authorization: `Bearer ${token}` }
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

test("Owner is authorized for all Universal Trash routes", async () => {
  for (const [method, path] of requests) {
    const result = await request(method, path, "owner");
    assert.equal(
      result.nextCalled,
      true,
      `Owner denied: ${method} ${path}`
    );
  }
});

for (const role of ["manager", "employee", "customer"]) {
  test(`${role} is denied on all Universal Trash routes`, async () => {
    for (const [method, path] of requests) {
      const result = await request(method, path, role);
      assert.equal(
        result.statusCode,
        403,
        `${role} status mismatch: ${method} ${path}`
      );
      assert.equal(
        result.body.error,
        "SECURITY_POLICY_NOT_REGISTERED",
        `${role} policy mismatch: ${method} ${path}`
      );
      assert.equal(
        result.nextCalled,
        false,
        `${role} unexpectedly passed: ${method} ${path}`
      );
    }
  });
}
