"use strict";

const express = require("express");

function createCentralSecurityPermissionRouter({ permissionService }) {
  if (!permissionService ||
      typeof permissionService.getManagerScope !== "function" ||
      typeof permissionService.listEmployeePermissions !== "function" ||
      typeof permissionService.setManagerScope !== "function" ||
      typeof permissionService.grantEmployeePermission !== "function" ||
      typeof permissionService.setEmployeePermissionStatus !== "function") {
    throw new Error("INVALID_PERMISSION_SERVICE");
  }

  const router = express.Router();

  function actorFrom(req) {
    if (!req.user || !req.user.uid ||
        !["owner", "manager"].includes(req.user.role)) {
      throw new Error("PERMISSION_ACCESS_FORBIDDEN");
    }
    return { uid: req.user.uid, role: req.user.role };
  }

  function sendError(res, error) {
    const code = error && error.message || "UNKNOWN";

    const forbidden = new Set([
      "PERMISSION_ACCESS_FORBIDDEN",
      "PERMISSION_ACTOR_FORBIDDEN",
      "MANAGER_SCOPE_ACCESS_FORBIDDEN",
      "MANAGER_SCOPE_EXCEEDED",
      "MANAGER_CANNOT_RESTORE_SUSPENDED_PERMISSION"
    ]);

    const badRequest = new Set([
      "PERMISSION_TARGET_UID_INVALID",
      "PERMISSION_LIST_INVALID",
      "PERMISSION_ENTRY_INVALID",
      "PERMISSION_STATUS_INVALID",
      "PERMISSION_OUTSIDE_STATIC_POLICY",
      "DUPLICATE_PERMISSION"
    ]);

    const notFound = new Set([
      "EMPLOYEE_PERMISSION_NOT_FOUND",
      "PERMISSION_TARGET_ROLE_INVALID"
    ]);

    if (forbidden.has(code)) {
      return res.status(403).json({ success: false, error: code });
    }

    if (badRequest.has(code)) {
      return res.status(400).json({ success: false, error: code });
    }

    if (notFound.has(code)) {
      return res.status(404).json({ success: false, error: code });
    }

    if (code === "PERMISSION_SCOPE_CASCADE_LIMIT_EXCEEDED") {
      return res.status(409).json({ success: false, error: code });
    }

    console.error("CENTRAL_PERMISSION_ROUTE_FAILED:", code);
    return res.status(500).json({
      success: false,
      error: "PERMISSION_OPERATION_FAILED"
    });
  }

  router.get("/security/permissions/manager-scope", async (req, res) => {
    try {
      const actor = actorFrom(req);
      const managerUid = actor.role === "owner"
        ? req.query.managerUid
        : actor.uid;

      if (typeof managerUid !== "string" || !managerUid.trim()) {
        return res.status(400).json({
          success: false,
          error: "MANAGER_UID_REQUIRED"
        });
      }

      return res.json(await permissionService.getManagerScope({
        actor, managerUid: managerUid.trim()
      }));
    } catch (error) {
      return sendError(res, error);
    }
  });

  router.get("/security/permissions/employees", async (req, res) => {
    try {
      const actor = actorFrom(req);
      const employeeUid = req.query.employeeUid;
      if (employeeUid !== undefined && typeof employeeUid !== "string") {
        return res.status(400).json({
          success: false,
          error: "INVALID_EMPLOYEE_UID"
        });
      }

      return res.json(await permissionService.listEmployeePermissions({
        actor,
        ...(employeeUid ? { employeeUid } : {})
      }));
    } catch (error) {
      return sendError(res, error);
    }
  });

  router.put("/security/permissions/manager-scope", async (req, res) => {
    try {
      const actor = actorFrom(req);
      if (actor.role !== "owner") {
        return res.status(403).json({
          success: false,
          error: "OWNER_ACCESS_REQUIRED"
        });
      }

      const body = req.body || {};
      if (!body || typeof body !== "object" || Array.isArray(body) ||
          Object.keys(body).some(key =>
            !["managerUid", "permissions"].includes(key)) ||
          typeof body.managerUid !== "string" ||
          !Array.isArray(body.permissions)) {
        return res.status(400).json({
          success: false,
          error: "INVALID_MANAGER_SCOPE_INPUT"
        });
      }

      return res.json(await permissionService.setManagerScope({
        actor,
        managerUid: body.managerUid,
        permissions: body.permissions
      }));
    } catch (error) {
      return sendError(res, error);
    }
  });

  router.post("/security/permissions/employees/:uid/grants", async (req, res) => {
    try {
      const actor = actorFrom(req);
      const body = req.body || {};
      if (!body || typeof body !== "object" || Array.isArray(body) ||
          Object.keys(body).some(key => !["module", "action"].includes(key)) ||
          typeof body.module !== "string" ||
          typeof body.action !== "string") {
        return res.status(400).json({
          success: false,
          error: "INVALID_PERMISSION_GRANT_INPUT"
        });
      }

      return res.json(await permissionService.grantEmployeePermission({
        actor,
        employeeUid: req.params.uid,
        module: body.module,
        action: body.action
      }));
    } catch (error) {
      return sendError(res, error);
    }
  });

  router.patch("/security/permissions/employees/:uid/status", async (req, res) => {
    try {
      const actor = actorFrom(req);
      const body = req.body || {};
      if (!body || typeof body !== "object" || Array.isArray(body) ||
          Object.keys(body).some(key =>
            !["module", "action", "status"].includes(key)) ||
          typeof body.module !== "string" ||
          typeof body.action !== "string" ||
          !["active", "suspended"].includes(body.status)) {
        return res.status(400).json({
          success: false,
          error: "INVALID_PERMISSION_STATUS_INPUT"
        });
      }

      return res.json(await permissionService.setEmployeePermissionStatus({
        actor,
        employeeUid: req.params.uid,
        module: body.module,
        action: body.action,
        status: body.status
      }));
    } catch (error) {
      return sendError(res, error);
    }
  });

  return router;
}

module.exports = { createCentralSecurityPermissionRouter };
