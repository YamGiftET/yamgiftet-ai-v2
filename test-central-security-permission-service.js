"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { registerModule } = require("./security-engine");
const {
  createCentralSecurityPermissionService,
  MANAGER_SCOPES,
  USER_PERMISSIONS
} = require("./central-security-permission-service");

registerModule("permission-service-test", [{
  method: "GET",
  path: "/api/permission-service-test",
  permissions: [
    { role: "employee", action: "view" },
    { role: "employee", action: "create" },
    { role: "manager", action: "view" },
    { role: "owner", action: "manage" }
  ]
}]);

const store = new Map();
let auditCount = 0;

function createDatabase() {
  return {
    collection(name) {
      return {
        kind: "collection",
        name,
        doc(id) {
          const key = `${name}/${id}`;
          return {
            key,
            id,
            async get() {
              const value = store.get(key);
              return {
                exists: value !== undefined,
                data: () => value === undefined ? undefined : structuredClone(value)
              };
            }
          };
        },
        async get() {
          const prefix = `${name}/`;
          const docs = [];
          for (const [key, value] of store.entries()) {
            if (!key.startsWith(prefix)) continue;
            const id = key.slice(prefix.length);
            docs.push({
              id,
              exists: true,
              ref: { key, id },
              data: () => structuredClone(value)
            });
          }
          return { docs };
        }
      };
    },
    async runTransaction(callback) {
      const pending = new Map();
      const transaction = {
        async get(ref) {
          if (ref.kind === "collection") {
            const prefix = `${ref.name}/`;
            const docs = [];
            for (const [key, value] of store.entries()) {
              if (!key.startsWith(prefix)) continue;
              const id = key.slice(prefix.length);
              docs.push({
                id,
                ref: { key, id },
                data: () => structuredClone(value)
              });
            }
            return { docs };
          }
          const value = store.get(ref.key);
          return {
            exists: value !== undefined,
            data: () => value === undefined ? undefined : structuredClone(value)
          };
        },
        set(ref, value) {
          pending.set(ref.key, structuredClone(value));
        }
      };
      const result = await callback(transaction);
      for (const [key, value] of pending) store.set(key, value);
      return result;
    }
  };
}

const database = createDatabase();
const audit = {
  writeInTransaction(transaction, event) {
    auditCount++;
    transaction.set(
      { key: `audit/test-${auditCount}` },
      structuredClone(event)
    );
  }
};

const roles = new Map([
  ["manager-1", "manager"],
  ["employee-1", "employee"]
]);

const service = createCentralSecurityPermissionService({
  database,
  audit,
  timestamp: { now: () => new Date("2026-12-02T12:00:00.000Z") },
  getAccountRole: async uid => roles.get(uid) || null
});

test("Owner can set a Manager scope and it is audited transactionally", async () => {
  const result = await service.setManagerScope({
    actor: { uid: "owner-1", role: "owner" },
    managerUid: "manager-1",
    permissions: [{ module: "permission-service-test", action: "view" }]
  });

  assert.equal(result.success, true);
  assert.equal(result.permissionCount, 1);
  assert.equal(store.has(`${MANAGER_SCOPES}/manager-1`), true);
  assert.equal(store.has("audit/test-1"), true);
});

test("Manager can grant an Employee permission inside Owner scope", async () => {
  const result = await service.grantEmployeePermission({
    actor: { uid: "manager-1", role: "manager" },
    employeeUid: "employee-1",
    module: "permission-service-test",
    action: "view"
  });

  assert.equal(result.success, true);
  assert.equal(result.status, "active");

  const saved = store.get(`${USER_PERMISSIONS}/employee-1`);
  assert.equal(saved.permissions[0].status, "active");
  assert.equal(saved.permissions[0].grantedByUid, "manager-1");
});

test("Manager cannot grant a permission outside Owner scope", async () => {
  await assert.rejects(
    service.grantEmployeePermission({
      actor: { uid: "manager-1", role: "manager" },
      employeeUid: "employee-1",
      module: "permission-service-test",
      action: "create"
    }),
    /MANAGER_SCOPE_EXCEEDED/
  );
});

test("Manager cannot change Manager scope", async () => {
  await assert.rejects(
    service.setManagerScope({
      actor: { uid: "manager-1", role: "manager" },
      managerUid: "manager-1",
      permissions: []
    }),
    /PERMISSION_ACTOR_FORBIDDEN/
  );
});

test("Owner and authorized Manager can suspend and restore Employee permission", async () => {
  const suspended = await service.setEmployeePermissionStatus({
    actor: { uid: "manager-1", role: "manager" },
    employeeUid: "employee-1",
    module: "permission-service-test",
    action: "view",
    status: "suspended"
  });

  assert.equal(suspended.status, "suspended");

  const restored = await service.setEmployeePermissionStatus({
    actor: { uid: "owner-1", role: "owner" },
    employeeUid: "employee-1",
    module: "permission-service-test",
    action: "view",
    status: "active"
  });

  assert.equal(restored.status, "active");
  assert.equal(
    store.get(`${USER_PERMISSIONS}/employee-1`).permissions[0].status,
    "active"
  );
});

test("Unregistered or statically disallowed permission is rejected", async () => {
  await assert.rejects(
    service.grantEmployeePermission({
      actor: { uid: "owner-1", role: "owner" },
      employeeUid: "employee-1",
      module: "missing-module",
      action: "view"
    }),
    /PERMISSION_OUTSIDE_STATIC_POLICY/
  );
});

test("Invalid target role is rejected", async () => {
  await assert.rejects(
    service.grantEmployeePermission({
      actor: { uid: "owner-1", role: "owner" },
      employeeUid: "manager-1",
      module: "permission-service-test",
      action: "view"
    }),
    /PERMISSION_TARGET_ROLE_INVALID/
  );
});

test("Permission update and audit are committed in the same transaction", async () => {
  const before = store.get(`${USER_PERMISSIONS}/employee-1`);
  const previousAuditCount = auditCount;

  const brokenAuditService = createCentralSecurityPermissionService({
    database,
    audit: {
      writeInTransaction() {
        throw new Error("AUDIT_WRITE_FAILED");
      }
    },
    timestamp: { now: () => new Date() },
    getAccountRole: async uid => roles.get(uid) || null
  });

  await assert.rejects(
    brokenAuditService.grantEmployeePermission({
      actor: { uid: "owner-1", role: "owner" },
      employeeUid: "employee-1",
      module: "permission-service-test",
      action: "create"
    }),
    /AUDIT_WRITE_FAILED/
  );

  assert.deepEqual(store.get(`${USER_PERMISSIONS}/employee-1`), before);
  assert.equal(auditCount, previousAuditCount);
});



test("Owner scope removal suspends Employee permissions granted by that Manager", async () => {
  const result = await service.setManagerScope({
    actor: { uid: "owner-1", role: "owner" },
    managerUid: "manager-1",
    permissions: []
  });
  const saved = store.get(`${USER_PERMISSIONS}/employee-1`);
  const permission = saved.permissions.find(p =>
    p.module === "permission-service-test" && p.action === "view"
  );
  assert.equal(result.suspendedPermissionCount, 1);
  assert.equal(permission.status, "suspended");
  assert.equal(permission.suspensionReason, "manager_scope_removed");
  assert.equal(permission.grantedByUid, "manager-1");
  assert.equal(permission.suspendedByUid, "owner-1");
});

test("Manager cannot reactivate a cascade-suspended permission", async () => {
  await service.setManagerScope({
    actor: { uid: "owner-1", role: "owner" },
    managerUid: "manager-1",
    permissions: [{ module: "permission-service-test", action: "view" }]
  });
  await assert.rejects(service.setEmployeePermissionStatus({
    actor: { uid: "manager-1", role: "manager" },
    employeeUid: "employee-1",
    module: "permission-service-test",
    action: "view",
    status: "active"
  }), /MANAGER_CANNOT_RESTORE_SUSPENDED_PERMISSION/);
  assert.equal(store.get(`${USER_PERMISSIONS}/employee-1`).permissions[0].status, "suspended");
});

test("Only Owner can reactivate a cascade-suspended permission", async () => {
  const result = await service.setEmployeePermissionStatus({
    actor: { uid: "owner-1", role: "owner" },
    employeeUid: "employee-1",
    module: "permission-service-test",
    action: "view",
    status: "active"
  });
  const permission = store.get(`${USER_PERMISSIONS}/employee-1`).permissions[0];
  assert.equal(result.status, "active");
  assert.equal(permission.status, "active");
  assert.equal("suspensionReason" in permission, false);
});

test("Scope cascade and audit roll back together when audit fails", async () => {
  const beforeScope = structuredClone(store.get(`${MANAGER_SCOPES}/manager-1`));
  const beforeEmployee = structuredClone(store.get(`${USER_PERMISSIONS}/employee-1`));
  const brokenService = createCentralSecurityPermissionService({
    database,
    audit: { writeInTransaction() { throw new Error("CASCADE_AUDIT_FAILED"); } },
    timestamp: { now: () => new Date("2026-12-02T12:00:00.000Z") },
    getAccountRole: async uid => roles.get(uid) || null
  });
  await assert.rejects(brokenService.setManagerScope({
    actor: { uid: "owner-1", role: "owner" },
    managerUid: "manager-1",
    permissions: []
  }), /CASCADE_AUDIT_FAILED/);
  assert.deepEqual(store.get(`${MANAGER_SCOPES}/manager-1`), beforeScope);
  assert.deepEqual(store.get(`${USER_PERMISSIONS}/employee-1`), beforeEmployee);
});

test("Dynamic permission check accepts only active Employee grants", async () => {
  await service.grantEmployeePermission({
    actor: { uid: "owner-1", role: "owner" },
    employeeUid: "employee-1",
    module: "permission-service-test",
    action: "view"
  });

  assert.equal(await service.hasEmployeePermission({
    employeeUid: "employee-1",
    module: "permission-service-test",
    action: "view"
  }), true);

  await service.setEmployeePermissionStatus({
    actor: { uid: "owner-1", role: "owner" },
    employeeUid: "employee-1",
    module: "permission-service-test",
    action: "view",
    status: "suspended"
  });

  assert.equal(await service.hasEmployeePermission({
    employeeUid: "employee-1",
    module: "permission-service-test",
    action: "view"
  }), false);
});

test("Dynamic permission check denies missing grants and non-Employee accounts", async () => {
  assert.equal(await service.hasEmployeePermission({
    employeeUid: "employee-1",
    module: "permission-service-test",
    action: "create"
  }), false);

  assert.equal(await service.hasEmployeePermission({
    employeeUid: "manager-1",
    module: "permission-service-test",
    action: "view"
  }), false);

  assert.equal(await service.hasEmployeePermission({
    employeeUid: "unknown-user",
    module: "permission-service-test",
    action: "view"
  }), false);
});


test("Manager can read only their own Manager scope", async () => {
  const result = await service.getManagerScope({
    actor: { uid: "manager-1", role: "manager" },
    managerUid: "manager-1"
  });
  assert.equal(result.success, true);
  assert.ok(result.permissions.some(item => item.action === "view"));
  await assert.rejects(service.getManagerScope({
    actor: { uid: "manager-1", role: "manager" },
    managerUid: "manager-2"
  }), /MANAGER_SCOPE_ACCESS_FORBIDDEN/);
});

test("Owner can read Manager scope and Employee permission records", async () => {
  const scope = await service.getManagerScope({
    actor: { uid: "owner-1", role: "owner" },
    managerUid: "manager-1"
  });
  assert.equal(scope.success, true);

  const result = await service.listEmployeePermissions({
    actor: { uid: "owner-1", role: "owner" }
  });
  assert.equal(result.success, true);
  assert.ok(result.employees.some(item => item.employeeUid === "employee-1"));
});

test("Manager reads only permissions they granted within current scope", async () => {
  const result = await service.listEmployeePermissions({
    actor: { uid: "manager-1", role: "manager" }
  });
  const employee = result.employees.find(item => item.employeeUid === "employee-1");
  assert.ok(employee);
  assert.ok(employee.permissions.every(item =>
    item.grantedByUid === "manager-1" &&
    item.module === "permission-service-test" &&
    item.action === "view"
  ));
});
