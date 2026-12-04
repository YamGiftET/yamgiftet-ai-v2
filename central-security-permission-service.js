"use strict";

const { getPermissionCatalog, ROLES, ACTIONS } = require("./security-engine");

const MANAGER_SCOPES = "centralSecurityManagerScopes";
const USER_PERMISSIONS = "centralSecurityUserPermissions";

function createCentralSecurityPermissionService({
  database,
  audit,
  timestamp,
  getAccountRole,
  permissionCatalog = getPermissionCatalog
} = {}) {
  if (!database || typeof database.collection !== "function" ||
      typeof database.runTransaction !== "function") {
    throw new Error("PERMISSION_DATABASE_REQUIRED");
  }
  if (!audit || typeof audit.writeInTransaction !== "function") {
    throw new Error("PERMISSION_AUDIT_REQUIRED");
  }
  if (!timestamp || typeof timestamp.now !== "function") {
    throw new Error("PERMISSION_TIMESTAMP_REQUIRED");
  }
  if (typeof getAccountRole !== "function") {
    throw new Error("PERMISSION_ACCOUNT_ROLE_RESOLVER_REQUIRED");
  }
  if (typeof permissionCatalog !== "function") {
    throw new Error("PERMISSION_CATALOG_REQUIRED");
  }

  function requireActor(actor, allowedRoles) {
    if (!actor || typeof actor.uid !== "string" || !actor.uid.trim() ||
        !allowedRoles.includes(actor.role)) {
      throw new Error("PERMISSION_ACTOR_FORBIDDEN");
    }
  }

  function requireUid(uid) {
    if (typeof uid !== "string" || !uid.trim() ||
        uid.includes("/") || uid.length > 128) {
      throw new Error("PERMISSION_TARGET_UID_INVALID");
    }
    return uid;
  }

  function normalizePermissions(input) {
    if (!Array.isArray(input)) {
      throw new Error("PERMISSION_LIST_INVALID");
    }

    const catalog = permissionCatalog();
    const seen = new Set();

    return input.map(item => {
      if (!item || typeof item.module !== "string" ||
          typeof item.action !== "string" ||
          !ACTIONS.includes(item.action)) {
        throw new Error("PERMISSION_ENTRY_INVALID");
      }

      const key = JSON.stringify([item.module, item.action]);
      if (seen.has(key)) throw new Error("DUPLICATE_PERMISSION");
      seen.add(key);

      const module = catalog.find(entry => entry.module === item.module);
      const employeeAllowed = module?.permissions.some(permission =>
        permission.role === "employee" &&
        permission.action === item.action
      );

      if (!employeeAllowed) {
        throw new Error("PERMISSION_OUTSIDE_STATIC_POLICY");
      }

      return Object.freeze({ module: item.module, action: item.action });
    });
  }

  async function requireTargetRole(uid, expectedRole) {
    const role = await getAccountRole(uid);
    if (!ROLES.includes(role) || role !== expectedRole) {
      throw new Error("PERMISSION_TARGET_ROLE_INVALID");
    }
  }

  function auditChange(transaction, actor, eventType, targetUid, permission, operation) {
    audit.writeInTransaction(transaction, {
      actorUid: actor.uid,
      actorRole: actor.role,
      eventType,
      module: "central-security",
      result: "success",
      metadata: {
        targetUid,
        permissionModule: permission?.module || "all",
        permissionAction: permission?.action || "all",
        operation
      }
    });
  }

  async function setManagerScope({ actor, managerUid, permissions }) {
    requireActor(actor, ["owner"]);
    managerUid = requireUid(managerUid);
    await requireTargetRole(managerUid, "manager");
    const nextPermissions = normalizePermissions(permissions);
    const ref = database.collection(MANAGER_SCOPES).doc(managerUid);

    return database.runTransaction(async transaction => {
      const snapshot = await transaction.get(ref);
      const previous = snapshot.exists && Array.isArray(snapshot.data()?.permissions)
        ? snapshot.data().permissions : [];
      const previousKeys = new Set(previous.map(item =>
        JSON.stringify([item.module, item.action])
      ));
      const nextKeys = new Set(nextPermissions.map(item =>
        JSON.stringify([item.module, item.action])
      ));
      const removed = previous.filter(item =>
        !nextKeys.has(JSON.stringify([item.module, item.action]))
      );

      const employeeSnapshot = removed.length
        ? await transaction.get(database.collection(USER_PERMISSIONS))
        : null;
      const changedEmployees = [];
      const cascadeAudits = [];
      const now = timestamp.now();

      for (const doc of employeeSnapshot?.docs || []) {
        const data = doc.data();
        if (!data || !Array.isArray(data.permissions)) continue;
        let changed = false;

        const updatedPermissions = data.permissions.map(entry => {
          if (!entry || entry.status !== "active" ||
              entry.grantedByUid !== managerUid ||
              !removed.some(p => p.module === entry.module &&
                                  p.action === entry.action)) return entry;

          changed = true;
          cascadeAudits.push({
            employeeUid: data.userUid || doc.id,
            permission: { module: entry.module, action: entry.action }
          });
          return {
            ...entry,
            status: "suspended",
            suspensionReason: "manager_scope_removed",
            suspendedByUid: actor.uid,
            suspendedAt: now,
            updatedAt: now,
            updatedByUid: actor.uid,
            updatedByRole: actor.role
          };
        });

        if (changed) {
          changedEmployees.push({
            ref: doc.ref,
            data: {
              ...data,
              permissions: updatedPermissions,
              updatedAt: now,
              updatedByUid: actor.uid,
              updatedByRole: actor.role
            }
          });
        }
      }

      const plannedWrites = 1 + changedEmployees.length +
        cascadeAudits.length + nextPermissions.length + removed.length;
      if (plannedWrites > 450) {
        throw new Error("PERMISSION_SCOPE_CASCADE_LIMIT_EXCEEDED");
      }

      transaction.set(ref, {
        schemaVersion: 1,
        managerUid,
        permissions: nextPermissions,
        updatedAt: now,
        updatedByUid: actor.uid,
        updatedByRole: actor.role
      });

      for (const employee of changedEmployees) {
        transaction.set(employee.ref, employee.data);
      }
      for (const item of cascadeAudits) {
        auditChange(transaction, actor, "permission.employee.status",
          item.employeeUid, item.permission, "suspend_scope_removed");
      }
      for (const permission of nextPermissions) {
        if (!previousKeys.has(JSON.stringify([permission.module, permission.action]))) {
          auditChange(transaction, actor, "permission.manager_scope.change",
            managerUid, permission, "allow");
        }
      }
      for (const permission of removed) {
        auditChange(transaction, actor, "permission.manager_scope.change",
          managerUid, permission, "remove");
      }
      if (!nextPermissions.length && !previous.length) {
        auditChange(transaction, actor, "permission.manager_scope.change",
          managerUid, null, "clear");
      }

      return {
        success: true,
        managerUid,
        permissionCount: nextPermissions.length,
        suspendedEmployeeCount: changedEmployees.length,
        suspendedPermissionCount: cascadeAudits.length
      };
    });
  }

  async function grantEmployeePermission({ actor, employeeUid, module, action }) {
    requireActor(actor, ["owner", "manager"]);
    employeeUid = requireUid(employeeUid);
    await requireTargetRole(employeeUid, "employee");

    const [permission] = normalizePermissions([{ module, action }]);
    const userRef = database.collection(USER_PERMISSIONS).doc(employeeUid);
    const scopeRef = actor.role === "manager"
      ? database.collection(MANAGER_SCOPES).doc(actor.uid)
      : null;

    return database.runTransaction(async transaction => {
      const userSnapshot = await transaction.get(userRef);
      const scopeSnapshot = scopeRef ? await transaction.get(scopeRef) : null;

      if (actor.role === "manager") {
        const scopePermissions = scopeSnapshot?.exists &&
          Array.isArray(scopeSnapshot.data()?.permissions)
          ? scopeSnapshot.data().permissions
          : [];

        const allowed = scopePermissions.some(item =>
          item.module === permission.module &&
          item.action === permission.action
        );

        if (!allowed) throw new Error("MANAGER_SCOPE_EXCEEDED");
      }

      const current = userSnapshot.exists &&
        Array.isArray(userSnapshot.data()?.permissions)
        ? userSnapshot.data().permissions
        : [];

      const index = current.findIndex(item =>
        item.module === permission.module && item.action === permission.action
      );
      const next = current.slice();
      const now = timestamp.now();

      if (index >= 0) {
        if (actor.role === "manager" &&
            next[index].suspensionReason === "manager_scope_removed") {
          throw new Error("MANAGER_CANNOT_RESTORE_SUSPENDED_PERMISSION");
        }
        const restored = {
          ...next[index],
          status: "active",
          updatedAt: now,
          updatedByUid: actor.uid,
          updatedByRole: actor.role
        };
        if (actor.role === "owner") {
          delete restored.suspensionReason;
          delete restored.suspendedByUid;
          delete restored.suspendedAt;
        }
        next[index] = restored;
      } else {
        next.push({
          ...permission,
          status: "active",
          grantedAt: now,
          grantedByUid: actor.uid,
          grantedByRole: actor.role,
          updatedAt: now,
          updatedByUid: actor.uid,
          updatedByRole: actor.role
        });
      }

      transaction.set(userRef, {
        schemaVersion: 1,
        userUid: employeeUid,
        role: "employee",
        permissions: next,
        updatedAt: now,
        updatedByUid: actor.uid,
        updatedByRole: actor.role
      });

      auditChange(transaction, actor, "permission.employee.grant",
        employeeUid, permission, "activate");

      return { success: true, employeeUid, permission, status: "active" };
    });
  }

  async function setEmployeePermissionStatus({
    actor, employeeUid, module, action, status
  }) {
    requireActor(actor, ["owner", "manager"]);
    employeeUid = requireUid(employeeUid);

    if (!["active", "suspended"].includes(status)) {
      throw new Error("PERMISSION_STATUS_INVALID");
    }

    await requireTargetRole(employeeUid, "employee");
    const [permission] = normalizePermissions([{ module, action }]);
    const userRef = database.collection(USER_PERMISSIONS).doc(employeeUid);
    const scopeRef = actor.role === "manager"
      ? database.collection(MANAGER_SCOPES).doc(actor.uid)
      : null;

    return database.runTransaction(async transaction => {
      const userSnapshot = await transaction.get(userRef);
      const scopeSnapshot = scopeRef ? await transaction.get(scopeRef) : null;

      if (actor.role === "manager") {
        const scopePermissions = scopeSnapshot?.exists &&
          Array.isArray(scopeSnapshot.data()?.permissions)
          ? scopeSnapshot.data().permissions
          : [];
        if (!scopePermissions.some(item =>
          item.module === permission.module && item.action === permission.action
        )) {
          throw new Error("MANAGER_SCOPE_EXCEEDED");
        }
      }

      if (!userSnapshot.exists) throw new Error("EMPLOYEE_PERMISSION_NOT_FOUND");

      const current = userSnapshot.data()?.permissions;
      if (!Array.isArray(current)) throw new Error("EMPLOYEE_PERMISSION_DATA_INVALID");

      const index = current.findIndex(item =>
        item.module === permission.module && item.action === permission.action
      );
      if (index < 0) throw new Error("EMPLOYEE_PERMISSION_NOT_FOUND");

      if (status === "active" && actor.role === "manager" &&
          current[index].suspensionReason === "manager_scope_removed") {
        throw new Error("MANAGER_CANNOT_RESTORE_SUSPENDED_PERMISSION");
      }

      const next = current.slice();
      const now = timestamp.now();
      const updatedPermission = {
        ...next[index],
        status,
        updatedAt: now,
        updatedByUid: actor.uid,
        updatedByRole: actor.role
      };
      if (status === "active" && actor.role === "owner") {
        delete updatedPermission.suspensionReason;
        delete updatedPermission.suspendedByUid;
        delete updatedPermission.suspendedAt;
      }
      next[index] = updatedPermission;

      transaction.set(userRef, {
        ...userSnapshot.data(),
        permissions: next,
        updatedAt: now,
        updatedByUid: actor.uid,
        updatedByRole: actor.role
      });

      auditChange(transaction, actor, "permission.employee.status",
        employeeUid, permission, status);

      return { success: true, employeeUid, permission, status };
    });
  }

  async function getManagerScope({ actor, managerUid }) {
    requireActor(actor, ["owner", "manager"]);
    managerUid = requireUid(managerUid);

    if (actor.role === "manager" && actor.uid !== managerUid) {
      throw new Error("MANAGER_SCOPE_ACCESS_FORBIDDEN");
    }

    await requireTargetRole(managerUid, "manager");
    const snapshot = await database.collection(MANAGER_SCOPES)
      .doc(managerUid).get();

    if (!snapshot.exists) {
      return { success: true, managerUid, permissions: [] };
    }

    const data = snapshot.data();
    if (!data || data.managerUid !== managerUid ||
        !Array.isArray(data.permissions)) {
      throw new Error("MANAGER_SCOPE_DATA_INVALID");
    }

    return {
      success: true,
      managerUid,
      permissions: normalizePermissions(data.permissions)
    };
  }

  async function listEmployeePermissions({ actor, employeeUid } = {}) {
    requireActor(actor, ["owner", "manager"]);

    if (employeeUid !== undefined) {
      employeeUid = requireUid(employeeUid);
      await requireTargetRole(employeeUid, "employee");
    }

    let scopeKeys = null;
    if (actor.role === "manager") {
      const scope = await getManagerScope({ actor, managerUid: actor.uid });
      scopeKeys = new Set(scope.permissions.map(item =>
        JSON.stringify([item.module, item.action])
      ));
    }

    const collection = database.collection(USER_PERMISSIONS);
    const snapshots = employeeUid
      ? [await collection.doc(employeeUid).get()]
      : (await collection.get()).docs;

    const employees = [];
    for (const snapshot of snapshots) {
      if (!snapshot.exists) continue;
      const data = snapshot.data();

      if (!data || data.role !== "employee" ||
          typeof data.userUid !== "string" ||
          snapshot.id !== data.userUid ||
          !Array.isArray(data.permissions)) continue;

      if (employeeUid && data.userUid !== employeeUid) {
        throw new Error("EMPLOYEE_PERMISSION_DATA_INVALID");
      }

      const permissions = data.permissions.filter(item => {
        if (!item || !["active", "suspended"].includes(item.status)) return false;
        if (actor.role === "manager" && item.grantedByUid !== actor.uid) return false;
        return !scopeKeys || scopeKeys.has(
          JSON.stringify([item.module, item.action])
        );
      }).map(item => ({
        module: item.module,
        action: item.action,
        status: item.status,
        grantedByUid: item.grantedByUid || null,
        grantedByRole: item.grantedByRole || null,
        suspensionReason: item.suspensionReason || null,
        suspendedByUid: item.suspendedByUid || null,
        grantedAt: item.grantedAt || null,
        suspendedAt: item.suspendedAt || null,
        updatedAt: item.updatedAt || null
      }));

      if (permissions.length) {
        employees.push({
          employeeUid: data.userUid,
          permissions,
          updatedAt: data.updatedAt || null
        });
      }
    }

    return { success: true, count: employees.length, employees };
  }

  async function hasEmployeePermission({ employeeUid, module, action }) {
    employeeUid = requireUid(employeeUid);

    if (typeof module !== "string" || !module.trim() ||
        !ACTIONS.includes(action)) {
      return false;
    }

    const catalog = permissionCatalog();
    const modulePolicy = catalog.find(item => item.module === module);
    const staticallyAllowed = modulePolicy?.permissions.some(item =>
      item.role === "employee" && item.action === action
    );

    if (!staticallyAllowed) return false;

    const role = await getAccountRole(employeeUid);
    if (role !== "employee") return false;

    const snapshot = await database
      .collection(USER_PERMISSIONS)
      .doc(employeeUid)
      .get();

    if (!snapshot.exists) return false;

    const permissions = snapshot.data()?.permissions;
    if (!Array.isArray(permissions)) return false;

    return permissions.some(item =>
      item &&
      item.module === module &&
      item.action === action &&
      item.status === "active"
    );
  }

  return Object.freeze({
    setManagerScope,
    grantEmployeePermission,
    setEmployeePermissionStatus,
    getManagerScope,
    listEmployeePermissions,
    hasEmployeePermission
  });
}

module.exports = {
  createCentralSecurityPermissionService,
  MANAGER_SCOPES,
  USER_PERMISSIONS
};
