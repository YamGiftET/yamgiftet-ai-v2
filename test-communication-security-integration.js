"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const tokens = {
  owner: { uid: "test-owner", role: "owner" },
  manager: { uid: "test-manager", role: "manager" },
  employee: { uid: "test-employee", role: "employee" },
  customer: { uid: "test-customer", role: "customer" }
};

// Mock Firebase authentication only; use the real Security Engine
// and the real Central Security middleware.
const firebasePath = require.resolve("./firebase");

require.cache[firebasePath] = {
  id: firebasePath,
  filename: firebasePath,
  loaded: true,
  exports: {
    adminAuth: {
      async verifyIdToken(token, checkRevoked) {
        assert.equal(checkRevoked, true);
        if (!tokens[token]) {
          throw new Error("INVALID_TEST_TOKEN");
        }
        return tokens[token];
      }
    }
  }
};

const security = require("./security-engine");

const routeDefinitions = [
  ["GET", "/communication/session"],
  ["GET", "/communication/rooms"],
  ["POST", "/communication/rooms"],
  ["GET", "/communication/rooms/:roomId/messages"],
  ["POST", "/communication/rooms/:roomId/messages"]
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
    path: "/api/communication/rooms",
    permissions: [
      { role: "owner", action: "view" },
      { role: "manager", action: "view" }
    ]
  },
  {
    method: "GET",
    path: "/api/communication/session",
    permissions: [
      { role: "owner", action: "view" },
      { role: "manager", action: "view" }
    ]
  },
  {
    method: "POST",
    path: "/api/communication/rooms",
    permissions: [
      { role: "owner", action: "create" }
    ]
  },
  {
    method: "GET",
    path: "/api/communication/rooms/:roomId/messages",
    permissions: [
      { role: "owner", action: "view" },
      { role: "manager", action: "view" }
    ]
  },
  {
    method: "POST",
    path: "/api/communication/rooms/:roomId/messages",
    permissions: [
      { role: "owner", action: "create" },
      { role: "manager", action: "create" }
    ]
  }
];

security.registerExpressRouter(
  "communication-integration-test",
  router,
  "/api",
  overrides
);

const { requireCentralSecurity } = require("./auth-middleware");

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

test("Owner can view and send messages", async () => {
  assert.equal(
    (await request("GET", "/api/communication/rooms/sales/messages", "owner")).nextCalled,
    true
  );
  assert.equal(
    (await request("POST", "/api/communication/rooms/sales/messages", "owner")).nextCalled,
    true
  );
});

test("Manager can view and send messages", async () => {
  assert.equal(
    (await request("GET", "/api/communication/rooms/sales/messages", "manager")).nextCalled,
    true
  );
  assert.equal(
    (await request("POST", "/api/communication/rooms/sales/messages", "manager")).nextCalled,
    true
  );
});

test("Manager cannot create shared rooms", async () => {
  const result = await request("POST", "/api/communication/rooms", "manager");
  assert.equal(result.statusCode, 403);
  assert.equal(result.body.error, "SECURITY_POLICY_NOT_REGISTERED");
});

test("Owner can create shared rooms", async () => {
  assert.equal(
    (await request("POST", "/api/communication/rooms", "owner")).nextCalled,
    true
  );
});

for (const role of ["employee", "customer"]) {
  test(`${role} cannot access Communication`, async () => {
    for (const [method, path] of [
      ["GET", "/api/communication/session"],
      ["GET", "/api/communication/rooms"],
      ["POST", "/api/communication/rooms"],
      ["GET", "/api/communication/rooms/sales/messages"],
      ["POST", "/api/communication/rooms/sales/messages"]
    ]) {
      const result = await request(method, path, role);
      assert.equal(result.statusCode, 403);
      assert.equal(result.nextCalled, false);
    }
  });
}

test("Unauthenticated requests are rejected", async () => {
  const result = await request("GET", "/api/communication/rooms", null);
  assert.equal(result.statusCode, 401);
  assert.equal(result.body.error, "AUTHENTICATION_REQUIRED");
});

test("Invalid Firebase token is rejected", async () => {
  const result = await request("GET", "/api/communication/rooms", "invalid");
  assert.equal(result.statusCode, 401);
});

test("Unregistered route is rejected", async () => {
  const result = await request(
    "GET",
    "/api/communication/unknown",
    "owner"
  );
  assert.equal(result.statusCode, 403);
});

test("Wrong HTTP method is rejected", async () => {
  const result = await request(
    "PUT",
    "/api/communication/rooms/sales/messages",
    "owner"
  );
  assert.equal(result.statusCode, 403);
});

test("Dynamic roomId route matches valid room paths", async () => {
  const result = await request(
    "GET",
    "/api/communication/rooms/custom_abc123/messages",
    "manager"
  );
  assert.equal(result.nextCalled, true);
});

test("HEAD uses GET view permission", async () => {
  const result = await request(
    "HEAD",
    "/api/communication/rooms",
    "manager"
  );
  assert.equal(result.nextCalled, true);
});
