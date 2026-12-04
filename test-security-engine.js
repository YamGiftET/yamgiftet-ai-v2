"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const {
  registerModule,
  getPermissionCatalog,
  authorizeModuleAction,
  authorizeRoute,
  authorizeRegisteredRoute,
  registerPublicRoute,
  authorizePublicRoute,
  resolveTrustedRole
} = require("./security-engine");

test("module manage permission is role-specific and default-deny", () => {
  registerModule("assignment-test", [{
    method: "POST",
    path: "/api/assignment-test",
    permissions: [
      { role: "manager", action: "manage" },
      { role: "owner", action: "view" }
    ]
  }]);

  assert.equal(
    authorizeModuleAction("assignment-test", { uid: "m1", role: "manager" }, "manage"),
    true
  );

  assert.equal(
    authorizeModuleAction("assignment-test", { uid: "u1", role: "owner" }, "manage"),
    true
  );

  for (const role of ["employee", "customer"]) {
    assert.equal(
      authorizeModuleAction("assignment-test", { uid: "u1", role }, "manage"),
      false
    );
  }

  assert.equal(
    authorizeModuleAction("unknown-module", { uid: "m1", role: "manager" }, "manage"),
    false
  );

  assert.equal(
    authorizeModuleAction("assignment-test", { uid: "m1", role: "manager" }, "create"),
    false
  );

  assert.equal(authorizeModuleAction("assignment-test", null, "manage"), false);
  assert.equal(authorizeModuleAction("assignment-test", { role: "guest" }, "manage"), false);
  assert.equal(authorizeModuleAction("assignment-test", { role: "manager" }, "invalid"), false);
});

test("module manage permission does not grant HTTP create access", () => {
  assert.equal(
    authorizeRoute(
      "assignment-test",
      "POST",
      "/api/assignment-test",
      { uid: "m1", role: "manager" },
      "create"
    ),
    false
  );

  assert.equal(
    authorizeRoute(
      "assignment-test",
      "POST",
      "/api/assignment-test",
      { uid: "m1", role: "manager" },
      "manage"
    ),
    true
  );
});

test("module without manage permission denies manage action", () => {
  registerModule("assignment-no-manage-test", [{
    method: "GET",
    path: "/api/assignment-no-manage-test",
    permissions: [{ role: "manager", action: "view" }]
  }]);

  assert.equal(
    authorizeModuleAction(
      "assignment-no-manage-test",
      { uid: "m1", role: "manager" },
      "manage"
    ),
    false
  );
});


test("public registry allows only explicitly registered routes", () => {
  registerPublicRoute("GET", "/api/public-catalog");

  assert.equal(authorizePublicRoute("GET", "/api/public-catalog"), true);
  assert.equal(authorizePublicRoute("HEAD", "/api/public-catalog"), true);
  assert.equal(authorizePublicRoute("POST", "/api/public-catalog"), false);
  assert.equal(authorizePublicRoute("PUT", "/api/public-catalog"), false);
  assert.equal(authorizePublicRoute("PATCH", "/api/public-catalog"), false);
  assert.equal(authorizePublicRoute("DELETE", "/api/public-catalog"), false);
  assert.equal(authorizePublicRoute("GET", "/api/private-records"), false);
  assert.equal(authorizePublicRoute("GET", "/api/public-catalog/item"), false);
});

test("public registry supports explicitly registered dynamic paths", () => {
  registerPublicRoute("GET", "/api/public-items/:itemId");

  assert.equal(authorizePublicRoute("GET", "/api/public-items/item-123"), true);
  assert.equal(authorizePublicRoute("GET", "/api/public-items/"), false);
  assert.equal(authorizePublicRoute("GET", "/api/public-items/item-123/details"), false);
});

test("public registry rejects duplicate route shapes and invalid routes", () => {
  registerPublicRoute("GET", "/api/public-items/:itemId/favorite");

  assert.throws(
    () => registerPublicRoute("GET", "/api/public-items/:id/favorite"),
    /DUPLICATE_PUBLIC_ROUTE/
  );

  for (const method of ["POST", "PUT", "PATCH", "DELETE", "OPTIONS"]) {
    assert.throws(
      () => registerPublicRoute(method, `/api/public-write-${method.toLowerCase()}`),
      /INVALID_PUBLIC_ROUTE_METHOD/
    );
  }

  assert.throws(
    () => registerPublicRoute("GET", "/api/public path"),
    /INVALID_PUBLIC_ROUTE_PATH/
  );

  assert.throws(
    () => registerPublicRoute("GET", "/api/public-items/:itemId/:itemId"),
    /INVALID_PUBLIC_ROUTE_PATH/
  );
});


test("owner has full access to registered routes only", () => {
  registerModule("owner-route-authorization-test", [{
    method: "POST",
    path: "/api/owner-route-authorization-test",
    permissions: [{ role: "manager", action: "create" }]
  }]);

  const owner = { uid: "owner-test", role: "owner" };
  const path = "/api/owner-route-authorization-test";

  assert.equal(authorizeRoute(
    "owner-route-authorization-test", "POST", path, owner, "create"
  ), true);

  assert.equal(authorizeRoute(
    "owner-route-authorization-test", "POST", path, owner, "manage"
  ), true);

  assert.equal(authorizeRegisteredRoute(
    "POST", path, owner, "create"
  ), true);

  assert.equal(authorizeRegisteredRoute(
    "POST", path, owner, "manage"
  ), true);

  assert.equal(authorizeRoute(
    "unknown-owner-test", "POST", path, owner, "create"
  ), false);

  assert.equal(authorizeRegisteredRoute(
    "POST", "/api/not-registered", owner, "create"
  ), false);

  assert.equal(authorizeRegisteredRoute(
    "POST", path, owner, "invalid"
  ), false);
});


test("trusted role resolver rejects legacy admin claims", () => {
  assert.equal(resolveTrustedRole({ uid: "a", role: "admin" }), null);
  assert.equal(resolveTrustedRole({ uid: "b", admin: true }), null);
  assert.equal(resolveTrustedRole({ uid: "c", owner: true, role: "customer" }), "customer");
  assert.equal(resolveTrustedRole({ uid: "d", role: "owner" }), "owner");
  assert.equal(resolveTrustedRole({ uid: "e" }, "e"), "owner");
  assert.equal(resolveTrustedRole({
    uid: "f", email: "owner@example.com", email_verified: true
  }, "", "owner@example.com"), "owner");
  assert.equal(resolveTrustedRole({
    uid: "g", email: "owner@example.com", email_verified: false
  }, "", "owner@example.com"), null);
});

test("GET /api/status is Owner-only", () => {
  registerModule("status-owner-only-test", [{
    method: "GET",
    path: "/api/status",
    permissions: [{ role: "owner", action: "view" }]
  }]);

  assert.equal(
    authorizeRegisteredRoute(
      "GET", "/api/status", { uid: "owner-test", role: "owner" }, "view"
    ),
    true
  );

  for (const role of ["manager", "employee", "customer"]) {
    assert.equal(
      authorizeRegisteredRoute(
        "GET", "/api/status", { uid: `${role}-test`, role }, "view"
      ),
      false,
      `${role} must not access /api/status`
    );
  }
});


test("permission catalog exposes registered role-action pairs as immutable data", () => {
  registerModule("permission-catalog-test", [
    {
      method: "GET",
      path: "/api/permission-catalog-test",
      permissions: [
        { role: "employee", action: "view" },
        { role: "manager", action: "view" },
        { role: "employee", action: "create" }
      ]
    }
  ]);

  const catalog = getPermissionCatalog();
  const entry = catalog.find(item => item.module === "permission-catalog-test");

  assert.ok(entry);
  assert.deepEqual(entry.permissions, [
    { role: "employee", action: "view" },
    { role: "manager", action: "view" },
    { role: "employee", action: "create" }
  ]);

  assert.equal(Object.isFrozen(catalog), true);
  assert.equal(Object.isFrozen(entry), true);
  assert.equal(Object.isFrozen(entry.permissions), true);
  assert.equal(Object.isFrozen(entry.permissions[0]), true);
  assert.throws(() => catalog.push({ module: "fake", permissions: [] }), TypeError);
  assert.throws(() => entry.permissions[0].action = "manage", TypeError);
});
