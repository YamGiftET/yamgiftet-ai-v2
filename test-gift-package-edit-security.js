"use strict";

const assert = require("node:assert/strict");

const {
  registerExpressRouter,
  authorizeRegisteredRoute
} = require("./security-engine");

function mockRouter(routes) {
  return {
    stack: routes.map(([method, path]) => ({
      route: {
        path,
        methods: { [method.toLowerCase()]: true }
      }
    }))
  };
}

const packageRouter = mockRouter([
  ["GET", "/gift-package-catalog"],
  ["GET", "/gift-package-history"],
  ["GET", "/gift-packages/:id/edit-data"],
  ["POST", "/gift-packages/:id/trash"],
  ["PATCH", "/gift-packages/:id"],
  ["PATCH", "/gift-packages/:id/status"]
]);

const packagePolicies = [
  {
    method: "GET",
    path: "/api/gift-package-catalog",
    permissions: ["owner", "manager", "employee"].map(role => ({
      role, action: "view"
    }))
  },
  {
    method: "GET",
    path: "/api/gift-package-history",
    permissions: [{ role: "owner", action: "view" }]
  },
  {
    method: "GET",
    path: "/api/gift-packages/:id/edit-data",
    permissions: [{ role: "owner", action: "view" }]
  },
  {
    method: "POST",
    path: "/api/gift-packages/:id/trash",
    permissions: [{ role: "owner", action: "create" }]
  },
  {
    method: "PATCH",
    path: "/api/gift-packages/:id",
    permissions: [{ role: "owner", action: "edit" }]
  },
  {
    method: "PATCH",
    path: "/api/gift-packages/:id/status",
    permissions: [{ role: "owner", action: "edit" }]
  }
];

registerExpressRouter(
  "gift-package-edit-security-test",
  packageRouter,
  "/api",
  packagePolicies
);

const assemblyRouter = mockRouter([
  ["GET", "/gift-package-assembly-history"],
  ["POST", "/gift-packages/:id/assemblies"]
]);

registerExpressRouter(
  "gift-package-assembly-security-test",
  assemblyRouter,
  "/api",
  [
    {
      method: "GET",
      path: "/api/gift-package-assembly-history",
      permissions: ["owner", "manager"].map(role => ({
        role, action: "view"
      }))
    },
    {
      method: "POST",
      path: "/api/gift-packages/:id/assemblies",
      permissions: ["owner", "manager"].map(role => ({
        role, action: "create"
      }))
    }
  ]
);

function check(label, method, path, role, action, expected) {
  const actual = authorizeRegisteredRoute(
    method, path, { uid: `test-${role}`, role }, action
  );

  assert.equal(actual, expected, label);
  console.log(`${actual ? "ALLOWED" : "DENIED"}: ${label} ✓`);
}

console.log("===== SAFE EDIT DATA PERMISSIONS =====");

check("Owner views safe edit data", "GET",
  "/api/gift-packages/pkg-123/edit-data", "owner", "view", true);

for (const role of ["manager", "employee", "customer", "unknown"]) {
  check(role + " cannot view edit data", "GET",
    "/api/gift-packages/pkg-123/edit-data", role, "view", false);
}

console.log("\n===== PACKAGE EDIT / STATUS =====");

for (const path of [
  "/api/gift-packages/pkg-123",
  "/api/gift-packages/pkg-123/status"
]) {
  check("Owner PATCH " + path, "PATCH", path, "owner", "edit", true);

  for (const role of ["manager", "employee", "customer", "unknown"]) {
    check(`${role} PATCH ${path}`, "PATCH", path, role, "edit", false);
  }
}

console.log("\n===== EXISTING PACKAGE PERMISSIONS =====");

check("Manager views catalog", "GET",
  "/api/gift-package-catalog", "manager", "view", true);

check("Employee views catalog", "GET",
  "/api/gift-package-catalog", "employee", "view", true);

check("Customer cannot view staff catalog", "GET",
  "/api/gift-package-catalog", "customer", "view", false);

check("Owner views package history", "GET",
  "/api/gift-package-history", "owner", "view", true);

check("Manager cannot view package history", "GET",
  "/api/gift-package-history", "manager", "view", false);

console.log("\n===== ASSEMBLY PERMISSIONS REGRESSION =====");

check("Manager views assembly history", "GET",
  "/api/gift-package-assembly-history", "manager", "view", true);

check("Employee cannot view assembly history", "GET",
  "/api/gift-package-assembly-history", "employee", "view", false);

check("Manager creates assembly", "POST",
  "/api/gift-packages/pkg-123/assemblies", "manager", "create", true);

check("Employee cannot create assembly", "POST",
  "/api/gift-packages/pkg-123/assemblies", "employee", "create", false);

console.log("\n===== DEFAULT DENY =====");

check("Unknown route denied", "PATCH",
  "/api/not-registered/pkg-123", "owner", "edit", false);

assert.equal(
  authorizeRegisteredRoute(
    "PATCH", "/api/gift-packages/pkg-123",
    null, "edit"
  ),
  false
);

console.log("Unauthenticated request denied ✓");
console.log("\nALL GIFT PACKAGE SECURITY TESTS PASSED");
