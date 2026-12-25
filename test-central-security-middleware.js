"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const firebasePath = require.resolve("./firebase");

require.cache[firebasePath] = {
  id: firebasePath,
  filename: firebasePath,
  loaded: true,
  exports: {
    adminAuth: {
      async verifyIdToken(token) {
        const users = {
          "test-manager-token": { uid: "test-manager-uid", role: "manager" },
          "test-owner-token": { uid: "test-owner-uid", role: "owner" },
      "test-employee-token": { uid: "test-employee-uid", role: "employee" },
      "test-customer-token": { uid: "test-customer-uid", role: "customer" }
        };
        if (users[token]) return users[token];
        throw Object.assign(new Error("INVALID_TOKEN"), {
          code: "auth/invalid-id-token"
        });
      }
    }
  }
};

const { initializePublicAccessPolicy } =
  require("./central-security-public-policy");

initializePublicAccessPolicy();

const {
  requireCentralSecurity,
  requireFirebaseUser,
  requireFirebaseOwner
} = require("./auth-middleware");

async function runMiddleware(middleware, method, path, authorization) {
  const req = {
    method,
    originalUrl: path,
    headers: authorization ? { authorization } : {}
  };

  const result = {
    statusCode: null,
    body: null,
    nextCalled: false
  };

  const res = {
    status(code) {
      result.statusCode = code;
      return this;
    },
    json(body) {
      result.body = body;
      return this;
    }
  };

  await middleware(req, res, () => {
    result.nextCalled = true;
  });

  return result;
}

test("GET /api/health is public", async () => {
  const result = await runMiddleware(
    requireCentralSecurity, "GET", "/api/health"
  );
  assert.equal(result.nextCalled, true);
});

test("HEAD /api/health is public", async () => {
  const result = await runMiddleware(
    requireCentralSecurity, "HEAD", "/api/health"
  );
  assert.equal(result.nextCalled, true);
});

test("GET /api/status requires authentication", async () => {
  const result = await runMiddleware(
    requireCentralSecurity, "GET", "/api/status"
  );
  assert.equal(result.statusCode, 401);
  assert.equal(result.body.error, "AUTHENTICATION_REQUIRED");
});

test("unregistered route requires authentication", async () => {
  const result = await runMiddleware(
    requireCentralSecurity, "GET", "/api/not-approved"
  );
  assert.equal(result.statusCode, 401);
  assert.equal(result.body.error, "AUTHENTICATION_REQUIRED");
});

test("POST /api/health cannot use public access", async () => {
  const result = await runMiddleware(
    requireCentralSecurity, "POST", "/api/health"
  );
  assert.equal(result.statusCode, 401);
  assert.equal(result.body.error, "AUTHENTICATION_REQUIRED");
});

test("requireFirebaseUser does not bypass /api/status", async () => {
  const result = await runMiddleware(
    requireFirebaseUser, "GET", "/api/status"
  );
  assert.equal(result.statusCode, 401);
  assert.equal(result.body.error, "AUTHENTICATION_REQUIRED");
});

test("requireFirebaseOwner does not bypass /api/health", async () => {
  const result = await runMiddleware(
    requireFirebaseOwner, "GET", "/api/health"
  );
  assert.equal(result.statusCode, 401);
  assert.equal(result.body.error, "AUTHENTICATION_REQUIRED");
});

const { registerModule } = require("./security-engine");
const { createCentralSecurityMiddleware } = require("./auth-middleware");

registerModule("central-security-audit-test", [{
  method: "GET",
  path: "/api/central-security-audit-test",
  permissions: [{ role: "owner", action: "view" }]
}]);

registerModule("central-security-employee-test", [{
  method: "GET",
  path: "/api/central-security-employee-test",
  permissions: [{ role: "employee", action: "view" }]
}]);

registerModule("central-security-employee-denied-test", [{
  method: "GET",
  path: "/api/central-security-employee-denied-test",
  permissions: [{ role: "owner", action: "view" }]
}]);

registerModule("central-security-bootstrap-test", [{
  method: "GET",
  path: "/api/security/dashboard-access",
  permissions: [{ role: "owner", action: "view" },
    { role: "manager", action: "view" },
    { role: "employee", action: "view" },
    { role: "customer", action: "view" }]
}]);

test("Employee can access dashboard role bootstrap without a module grant", async () => {
  let permissionCheckCalled = false;
  const middleware = createCentralSecurityMiddleware({
    permissionService: {
      async hasEmployeePermission() {
        permissionCheckCalled = true;
        return false;
      }
    }
  });

  const result = await runMiddleware(
    middleware,
    "GET",
    "/api/security/dashboard-access",
    "Bearer test-employee-token"
  );

  assert.equal(result.nextCalled, true);
  assert.equal(permissionCheckCalled, false);
});

test("Employee with active dynamic permission is allowed", async () => {
  const calls = [];
  const middleware = createCentralSecurityMiddleware({
    permissionService: {
      async hasEmployeePermission(input) {
        calls.push(input);
        return true;
      }
    }
  });

  const result = await runMiddleware(
    middleware, "GET", "/api/central-security-employee-test",
    "Bearer test-employee-token"
  );

  assert.equal(result.nextCalled, true);
  assert.deepEqual(calls, [{
    employeeUid: "test-employee-uid",
    module: "central-security-employee-test",
    action: "view"
  }]);
});

test("Employee without active dynamic permission is denied", async () => {
  const middleware = createCentralSecurityMiddleware({
    permissionService: {
      async hasEmployeePermission() { return false; }
    }
  });

  const result = await runMiddleware(
    middleware, "GET", "/api/central-security-employee-test",
    "Bearer test-employee-token"
  );

  assert.equal(result.statusCode, 403);
  assert.equal(result.body.error, "PERMISSION_DENIED");
});

test("Dynamic permission cannot bypass a route without Employee permission", async () => {
  let called = false;
  const middleware = createCentralSecurityMiddleware({
    permissionService: {
      async hasEmployeePermission() {
        called = true;
        return true;
      }
    }
  });

  const result = await runMiddleware(
    middleware, "GET", "/api/central-security-employee-denied-test",
    "Bearer test-employee-token"
  );

  assert.equal(result.statusCode, 403);
  assert.equal(result.body.error, "PERMISSION_DENIED");
  assert.equal(called, false);
});

test("Permission service failure denies Employee access", async () => {
  const middleware = createCentralSecurityMiddleware({
    permissionService: {
      async hasEmployeePermission() {
        throw new Error("PERMISSION_STORE_UNAVAILABLE");
      }
    }
  });

  const result = await runMiddleware(
    middleware, "GET", "/api/central-security-employee-test",
    "Bearer test-employee-token"
  );

  assert.equal(result.statusCode, 403);
  assert.equal(result.body.error, "PERMISSION_DENIED");
});


test("authorization denial writes a safe audit event", async () => {
  const events = [];
  const middleware = createCentralSecurityMiddleware({
    activityAudit: {
      async write(event) {
        events.push(event);
      }
    }
  });

  const result = await runMiddleware(
    middleware,
    "GET",
    "/api/central-security-audit-test",
    "Bearer test-manager-token"
  );

  assert.equal(result.statusCode, 403);
  assert.equal(events.length, 1);
  assert.deepEqual(events[0], {
    actor: { uid: "test-manager-uid", role: "manager" },
    eventType: "authorization.denied",
    module: "central-security",
    result: "denied",
    metadata: {
      method: "GET",
      reason: "role_permission_missing",
        pathname: "/api/central-security-audit-test",
        role: "manager",
        action: "view",
        routeModule: "central-security-audit-test"
    }
  });
});

test("audit write failure preserves the original 403 response", async () => {
  const middleware = createCentralSecurityMiddleware({
    activityAudit: {
      async write() {
        throw new Error("TEST_AUDIT_FAILURE");
      }
    }
  });

  const result = await runMiddleware(
    middleware,
    "GET",
    "/api/central-security-audit-test",
    "Bearer test-manager-token"
  );

  assert.equal(result.statusCode, 403);
  assert.equal(result.body.error, "PERMISSION_DENIED");
});

test("allowed and public requests do not write denial audits", async () => {
  const events = [];
  const middleware = createCentralSecurityMiddleware({
    activityAudit: {
      async write(event) {
        events.push(event);
      }
    }
  });

  const allowed = await runMiddleware(
    middleware,
    "GET",
    "/api/central-security-audit-test",
    "Bearer test-owner-token"
  );

  const publicResult = await runMiddleware(
    middleware,
    "GET",
    "/api/health"
  );

  assert.equal(allowed.nextCalled, true);
  assert.equal(publicResult.nextCalled, true);
  assert.equal(events.length, 0);
});


/* Gift Package Catalog RBAC tests */
registerModule("gift-package-catalog-role-test", [{
  method: "GET",
  path: "/api/gift-package-catalog",
  permissions: [
    { role: "owner", action: "view" },
    { role: "manager", action: "view" },
    { role: "employee", action: "view" }
  ]
}]);

test("Gift Package catalog allows Owner", async () => {
  const result = await runMiddleware(
    requireCentralSecurity,
    "GET",
    "/api/gift-package-catalog",
    "Bearer test-owner-token"
  );
  assert.equal(result.nextCalled, true);
});

test("Gift Package catalog allows Manager", async () => {
  const result = await runMiddleware(
    requireCentralSecurity,
    "GET",
    "/api/gift-package-catalog",
    "Bearer test-manager-token"
  );
  assert.equal(result.nextCalled, true);
});

test("Gift Package catalog allows Employee with active permission", async () => {
  const middleware = createCentralSecurityMiddleware({
    permissionService: {
      async hasEmployeePermission(input) {
        return input.employeeUid === "test-employee-uid" &&
          input.module === "gift-package-catalog-role-test" &&
          input.action === "view";
      }
    }
  });

  const result = await runMiddleware(
    middleware,
    "GET",
    "/api/gift-package-catalog",
    "Bearer test-employee-token"
  );
  assert.equal(result.nextCalled, true);
});

test("Gift Package catalog denies Customer", async () => {
  const result = await runMiddleware(
    requireCentralSecurity,
    "GET",
    "/api/gift-package-catalog",
    "Bearer test-customer-token"
  );
  assert.equal(result.statusCode, 403);
  assert.equal(result.body.error, "PERMISSION_DENIED");
});


/* Gift Package History and Trash Owner-only RBAC tests */
registerModule("gift-package-owner-only-role-test", [
  {
    method: "GET",
    path: "/api/gift-package-history",
    permissions: [{ role: "owner", action: "view" }]
  },
  {
    method: "POST",
    path: "/api/gift-packages/:id/trash",
    permissions: [{ role: "owner", action: "create" }]
  }
]);

test("Gift Package History allows Owner only", async () => {
  const result = await runMiddleware(
    requireCentralSecurity,
    "GET",
    "/api/gift-package-history",
    "Bearer test-owner-token"
  );
  assert.equal(result.nextCalled, true);
});

test("Gift Package History denies Manager", async () => {
  const result = await runMiddleware(
    requireCentralSecurity,
    "GET",
    "/api/gift-package-history",
    "Bearer test-manager-token"
  );
  assert.equal(result.statusCode, 403);
});

test("Gift Package History denies Employee", async () => {
  const result = await runMiddleware(
    requireCentralSecurity,
    "GET",
    "/api/gift-package-history",
    "Bearer test-employee-token"
  );
  assert.equal(result.statusCode, 403);
});

test("Gift Package History denies Customer", async () => {
  const result = await runMiddleware(
    requireCentralSecurity,
    "GET",
    "/api/gift-package-history",
    "Bearer test-customer-token"
  );
  assert.equal(result.statusCode, 403);
});

test("Gift Package Trash allows Owner only", async () => {
  const result = await runMiddleware(
    requireCentralSecurity,
    "POST",
    "/api/gift-packages/package-test-id/trash",
    "Bearer test-owner-token"
  );
  assert.equal(result.nextCalled, true);
});

test("Gift Package Trash denies Manager", async () => {
  const result = await runMiddleware(
    requireCentralSecurity,
    "POST",
    "/api/gift-packages/package-test-id/trash",
    "Bearer test-manager-token"
  );
  assert.equal(result.statusCode, 403);
});

test("Gift Package Trash denies Employee", async () => {
  const result = await runMiddleware(
    requireCentralSecurity,
    "POST",
    "/api/gift-packages/package-test-id/trash",
    "Bearer test-employee-token"
  );
  assert.equal(result.statusCode, 403);
});

test("Gift Package Trash denies Customer", async () => {
  const result = await runMiddleware(
    requireCentralSecurity,
    "POST",
    "/api/gift-packages/package-test-id/trash",
    "Bearer test-customer-token"
  );
  assert.equal(result.statusCode, 403);
});

test("Employee dynamic permission cannot bypass Gift Package Owner-only History", async () => {
  const middleware = createCentralSecurityMiddleware({
    permissionService: {
      async hasEmployeePermission() {
        return true;
      }
    }
  });

  const result = await runMiddleware(
    middleware,
    "GET",
    "/api/gift-package-history",
    "Bearer test-employee-token"
  );

  assert.equal(result.statusCode, 403);
});

test("Employee dynamic permission cannot bypass Gift Package Owner-only Trash", async () => {
  const middleware = createCentralSecurityMiddleware({
    permissionService: {
      async hasEmployeePermission() {
        return true;
      }
    }
  });

  const result = await runMiddleware(
    middleware,
    "POST",
    "/api/gift-packages/package-test-id/trash",
    "Bearer test-employee-token"
  );

  assert.equal(result.statusCode, 403);
});
