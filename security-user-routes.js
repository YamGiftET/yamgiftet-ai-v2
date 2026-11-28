"use strict";

const express = require("express");
const { db, adminAuth } = require("./firebase");
const { FieldValue } = require("firebase-admin/firestore");

const router = express.Router();

const ALLOWED_NEW_ROLES = Object.freeze(["manager", "employee"]);

function clean(value) {
  return typeof value === "string" ? value.trim() : "";
}

function ownerOnly(req, res, next) {
  if (!req.user || req.user.role !== "owner" || !req.user.uid) {
    return res.status(403).json({
      success: false,
      error: "OWNER_ACCESS_REQUIRED"
    });
  }
  return next();
}

function getAccountRole(user) {
  const claims = user.customClaims || {};

  if (
    claims.owner === true ||
    claims.admin === true ||
    claims.role === "owner" ||
    claims.role === "admin"
  ) {
    return "owner";
  }

  const knownRoles = ["manager", "employee", "customer"];

  return knownRoles.includes(claims.role)
    ? claims.role
    : "unassigned";
}

function isProtectedOwnerAccount(user) {
  if (!user) return false;

  const configuredUid = clean(process.env.YAM_OWNER_UID);
  const configuredEmail = clean(process.env.YAM_OWNER_EMAIL).toLowerCase();
  const targetEmail = clean(user.email).toLowerCase();

  return (
    getAccountRole(user) === "owner" ||
    Boolean(configuredUid && user.uid === configuredUid) ||
    Boolean(configuredEmail && targetEmail === configuredEmail)
  );
}

async function writeSecurityAudit({
  actorUid,
  targetUid,
  targetEmail,
  eventType,
  role,
  previousRole,
  disabled,
  result
}) {
  const ref = db.collection("securityAuditLogs").doc();

  await ref.create({
    eventType,
    actorUid,
    targetUid,
    targetEmail: targetEmail || null,
    role: role || null,
    previousRole: previousRole || null,
    ...(typeof disabled === "boolean" ? { disabled } : {}),
    result: result || "success",
    createdAt: FieldValue.serverTimestamp()
  });

  return ref.id;
}

/*
 * OWNER ONLY: CREATE MANAGER / EMPLOYEE
 * Password is sent to Firebase Auth only.
 * It is never written to Firestore or logs.
 */
router.post("/security/users", ownerOnly, async (req, res) => {
  const body = req.body || {};
  const allowedFields = new Set([
    "email",
    "password",
    "displayName",
    "role"
  ]);

  if (
    Object.keys(body).some(key => !allowedFields.has(key))
  ) {
    return res.status(400).json({
      success: false,
      error: "UNEXPECTED_INPUT_FIELD"
    });
  }

  const email = clean(body.email).toLowerCase();
  const password = typeof body.password === "string"
    ? body.password
    : "";
  const displayName = clean(body.displayName);
  const role = clean(body.role).toLowerCase();

  if (
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
    email.length > 254
  ) {
    return res.status(400).json({
      success: false,
      error: "INVALID_EMAIL"
    });
  }

  if (password.length < 12 || password.length > 128) {
    return res.status(400).json({
      success: false,
      error: "PASSWORD_LENGTH_MUST_BE_12_TO_128"
    });
  }

  if (!ALLOWED_NEW_ROLES.includes(role)) {
    return res.status(400).json({
      success: false,
      error: "ROLE_NOT_ALLOWED"
    });
  }

  if (displayName.length > 100) {
    return res.status(400).json({
      success: false,
      error: "DISPLAY_NAME_TOO_LONG"
    });
  }

  let createdUser = null;

  try {
    createdUser = await adminAuth.createUser({
      email,
      password,
      ...(displayName ? { displayName } : {}),
      emailVerified: false,
      disabled: false
    });

    await adminAuth.setCustomUserClaims(createdUser.uid, {
      role
    });

    const auditId = await writeSecurityAudit({
      actorUid: req.user.uid,
      targetUid: createdUser.uid,
      targetEmail: email,
      eventType: "USER_CREATED",
      role
    });

    return res.status(201).json({
      success: true,
      user: {
        uid: createdUser.uid,
        email,
        displayName: createdUser.displayName || null,
        role,
        disabled: false,
        emailVerified: false
      },
      auditId,
      message: "USER_CREATED"
    });
  } catch (error) {
    const code = error && error.code;

    if (createdUser) {
      try {
        await adminAuth.deleteUser(createdUser.uid);
      } catch (rollbackError) {
        console.error(
          "USER_CREATION_ROLLBACK_FAILED:",
          rollbackError.code || "UNKNOWN"
        );
      }
    }

    if (code === "auth/email-already-exists") {
      return res.status(409).json({
        success: false,
        error: "EMAIL_ALREADY_EXISTS"
      });
    }

    console.error(
      "SECURITY_USER_CREATE_FAILED:",
      code || "UNKNOWN"
    );

    return res.status(500).json({
      success: false,
      error: "USER_CREATION_FAILED"
    });
  }
});

/* OWNER ONLY: LIST AUTH ACCOUNTS */
router.get("/security/users", ownerOnly, async (req, res) => {
  try {
    const pageToken = req.query.pageToken;
    if (
      pageToken !== undefined &&
      (typeof pageToken !== "string" || pageToken.length > 4096)
    ) {
      return res.status(400).json({
        success: false,
        error: "INVALID_PAGE_TOKEN"
      });
    }

    const page = await adminAuth.listUsers(
      1000,
      pageToken || undefined
    );

    const users = page.users.map(user => ({
      uid: user.uid,
      email: user.email || null,
      displayName: user.displayName || null,
      role: getAccountRole(user),
      disabled: user.disabled,
      emailVerified: user.emailVerified,
      creationTime: user.metadata.creationTime || null,
      lastSignInTime: user.metadata.lastSignInTime || null
    }));

    return res.json({
      success: true,
      count: users.length,
      users,
      nextPageToken: page.pageToken || null
    });
  } catch (error) {
    console.error(
      "SECURITY_USER_LIST_FAILED:",
      error.code || "UNKNOWN"
    );

    return res.status(500).json({
      success: false,
      error: "USER_LIST_FAILED"
    });
  }
});

/* OWNER ONLY: READ SECURITY AUDIT HISTORY */
router.get("/security/audit", ownerOnly, async (req, res) => {
  try {
    const rawLimit = req.query.limit === undefined
      ? 50
      : Number(req.query.limit);

    if (
      !Number.isInteger(rawLimit) ||
      rawLimit < 1 ||
      rawLimit > 100
    ) {
      return res.status(400).json({
        success: false,
        error: "INVALID_AUDIT_LIMIT"
      });
    }

    const snapshot = await db
      .collection("securityAuditLogs")
      .orderBy("createdAt", "desc")
      .limit(rawLimit)
      .get();

    const events = snapshot.docs.map(doc => {
      const data = doc.data() || {};
      const timestamp = data.createdAt &&
        typeof data.createdAt.toDate === "function"
        ? data.createdAt.toDate().toISOString()
        : null;

      return {
        id: doc.id,
        eventType: data.eventType || null,
        actorUid: data.actorUid || null,
        targetUid: data.targetUid || null,
        targetEmail: data.targetEmail || null,
        role: data.role || null,
        previousRole: data.previousRole || null,
        disabled: typeof data.disabled === "boolean"
          ? data.disabled
          : null,
        result: data.result || null,
        createdAt: timestamp
      };
    });

    return res.json({
      success: true,
      count: events.length,
      events
    });
  } catch (error) {
    console.error(
      "SECURITY_AUDIT_READ_FAILED:",
      error.code || "UNKNOWN"
    );

    return res.status(500).json({
      success: false,
      error: "SECURITY_AUDIT_READ_FAILED"
    });
  }
});


/* OWNER ONLY: CHANGE MANAGED USER ROLE */
router.patch("/security/users/:uid/role", ownerOnly, async (req, res) => {
  const uid = clean(req.params.uid);
  const body = req.body || {};

  if (!/^[A-Za-z0-9_-]{1,128}$/.test(uid)) {
    return res.status(400).json({ success: false, error: "INVALID_UID" });
  }

  if (
    !body ||
    typeof body !== "object" ||
    Array.isArray(body) ||
    Object.keys(body).some(key => key !== "role")
  ) {
    return res.status(400).json({
      success: false,
      error: "INVALID_ROLE_INPUT"
    });
  }

  const role = clean(body.role).toLowerCase();
  if (!ALLOWED_NEW_ROLES.includes(role)) {
    return res.status(400).json({
      success: false,
      error: "ROLE_NOT_ALLOWED"
    });
  }

  try {
    const target = await adminAuth.getUser(uid);
    const previousRole = getAccountRole(target);

    if (isProtectedOwnerAccount(target)) {
      return res.status(403).json({
        success: false,
        error: "OWNER_ACCOUNT_PROTECTED"
      });
    }

    if (previousRole === role) {
      return res.json({
        success: true,
        unchanged: true,
        uid,
        role
      });
    }

    const claims = { ...(target.customClaims || {}), role };
    await adminAuth.setCustomUserClaims(uid, claims);

    try {
      await adminAuth.revokeRefreshTokens(uid);
    } catch (revokeError) {
      let accountDisabled = false;

      try {
        await adminAuth.updateUser(uid, { disabled: true });
        accountDisabled = true;
      } catch (containmentError) {
        console.error(
          "SECURITY_ROLE_CONTAINMENT_FAILED:",
          containmentError.code || "UNKNOWN"
        );
      }

      try {
        await writeSecurityAudit({
          actorUid: req.user.uid,
          targetUid: uid,
          targetEmail: target.email,
          eventType: "USER_ROLE_CHANGED",
          previousRole,
          role,
          result: accountDisabled
            ? "role-updated-revoke-failed-account-disabled"
            : "role-updated-revoke-and-containment-failed"
        });
      } catch (auditError) {
        console.error(
          "SECURITY_ROLE_PARTIAL_AUDIT_FAILED:",
          auditError.code || "UNKNOWN"
        );
      }

      console.error(
        "SECURITY_ROLE_REVOKE_FAILED:",
        revokeError.code || "UNKNOWN"
      );

      return res.status(500).json({
        success: false,
        error: "ROLE_UPDATED_SESSION_REVOCATION_FAILED",
        uid,
        role,
        accountDisabled
      });
    }

    let auditId;
    try {
      auditId = await writeSecurityAudit({
        actorUid: req.user.uid,
        targetUid: uid,
        targetEmail: target.email,
        eventType: "USER_ROLE_CHANGED",
        previousRole,
        role,
        result: "success"
      });
    } catch (auditError) {
      console.error(
        "SECURITY_ROLE_AUDIT_FAILED:",
        auditError.code || "UNKNOWN"
      );

      return res.status(500).json({
        success: false,
        error: "ROLE_CHANGED_AUDIT_FAILED",
        uid,
        previousRole,
        role,
        sessionsRevoked: true
      });
    }

    return res.json({
      success: true,
      uid,
      previousRole,
      role,
      sessionsRevoked: true,
      auditId
    });


  } catch (error) {
    const code = error && error.code;
    console.error("SECURITY_ROLE_CHANGE_FAILED:", code || "UNKNOWN");

    return res.status(code === "auth/user-not-found" ? 404 : 500).json({
      success: false,
      error: code === "auth/user-not-found"
        ? "USER_NOT_FOUND"
        : "ROLE_CHANGE_FAILED"
    });
  }
});

/* OWNER ONLY: ENABLE OR DISABLE MANAGED USER */
router.patch("/security/users/:uid/status", ownerOnly, async (req, res) => {
  const uid = clean(req.params.uid);
  const body = req.body || {};

  if (!/^[A-Za-z0-9_-]{1,128}$/.test(uid)) {
    return res.status(400).json({ success: false, error: "INVALID_UID" });
  }

  if (
    !body ||
    typeof body !== "object" ||
    Array.isArray(body) ||
    Object.keys(body).length !== 1 ||
    typeof body.disabled !== "boolean"
  ) {
    return res.status(400).json({
      success: false,
      error: "DISABLED_MUST_BE_BOOLEAN"
    });
  }

  try {
    const target = await adminAuth.getUser(uid);
    const role = getAccountRole(target);

    if (isProtectedOwnerAccount(target)) {
      return res.status(403).json({
        success: false,
        error: "OWNER_ACCOUNT_PROTECTED"
      });
    }

    if (target.disabled === body.disabled) {
      return res.json({
        success: true,
        unchanged: true,
        uid,
        disabled: target.disabled
      });
    }

    await adminAuth.updateUser(uid, { disabled: body.disabled });

    try {
      await adminAuth.revokeRefreshTokens(uid);
    } catch (revokeError) {
      let accountDisabled = body.disabled;

      if (body.disabled === false) {
        try {
          await adminAuth.updateUser(uid, { disabled: true });
          accountDisabled = true;
        } catch (containmentError) {
          accountDisabled = false;
          console.error(
            "SECURITY_STATUS_CONTAINMENT_FAILED:",
            containmentError.code || "UNKNOWN"
          );
        }
      }

      try {
        await writeSecurityAudit({
          actorUid: req.user.uid,
          targetUid: uid,
          targetEmail: target.email,
          eventType: "USER_STATUS_CHANGED",
          role,
          disabled: accountDisabled,
          result: accountDisabled
            ? "status-updated-revoke-failed-account-disabled"
            : "status-updated-revoke-and-containment-failed"
        });
      } catch (auditError) {
        console.error(
          "SECURITY_STATUS_PARTIAL_AUDIT_FAILED:",
          auditError.code || "UNKNOWN"
        );
      }

      console.error(
        "SECURITY_STATUS_REVOKE_FAILED:",
        revokeError.code || "UNKNOWN"
      );

      return res.status(500).json({
        success: false,
        error: "STATUS_UPDATED_SESSION_REVOCATION_FAILED",
        disabled: accountDisabled
      });
    }

    let auditId;
    try {
      auditId = await writeSecurityAudit({
        actorUid: req.user.uid,
        targetUid: uid,
        targetEmail: target.email,
        eventType: "USER_STATUS_CHANGED",
        role,
        disabled: body.disabled,
        result: "success"
      });
    } catch (auditError) {
      console.error(
        "SECURITY_STATUS_AUDIT_FAILED:",
        auditError.code || "UNKNOWN"
      );

      return res.status(500).json({
        success: false,
        error: "STATUS_CHANGED_AUDIT_FAILED",
        uid,
        disabled: body.disabled,
        sessionsRevoked: true
      });
    }

    return res.json({
      success: true,
      uid,
      disabled: body.disabled,
      sessionsRevoked: true,
      auditId
    });


  } catch (error) {
    const code = error && error.code;
    console.error("SECURITY_STATUS_CHANGE_FAILED:", code || "UNKNOWN");

    return res.status(code === "auth/user-not-found" ? 404 : 500).json({
      success: false,
      error: code === "auth/user-not-found"
        ? "USER_NOT_FOUND"
        : "STATUS_CHANGE_FAILED"
    });
  }
});

/* OWNER ONLY: REVOKE USER REFRESH TOKENS */
router.post("/security/users/:uid/revoke-sessions", ownerOnly, async (req, res) => {
  const uid = clean(req.params.uid);
  const body = req.body || {};

  if (!/^[A-Za-z0-9_-]{1,128}$/.test(uid)) {
    return res.status(400).json({ success: false, error: "INVALID_UID" });
  }

  if (
    !body ||
    typeof body !== "object" ||
    Array.isArray(body) ||
    Object.keys(body).length !== 0
  ) {
    return res.status(400).json({
      success: false,
      error: "REQUEST_BODY_MUST_BE_EMPTY"
    });
  }

  try {
    const target = await adminAuth.getUser(uid);
    const role = getAccountRole(target);

    if (isProtectedOwnerAccount(target)) {
      return res.status(403).json({
        success: false,
        error: "OWNER_ACCOUNT_PROTECTED"
      });
    }

    await adminAuth.revokeRefreshTokens(uid);

    let auditId;
    try {
      auditId = await writeSecurityAudit({
        actorUid: req.user.uid,
        targetUid: uid,
        targetEmail: target.email,
        eventType: "USER_SESSIONS_REVOKED",
        role,
        result: "success"
      });
    } catch (auditError) {
      console.error(
        "SECURITY_SESSION_AUDIT_FAILED:",
        auditError.code || "UNKNOWN"
      );

      return res.status(500).json({
        success: false,
        error: "SESSIONS_REVOKED_AUDIT_FAILED",
        uid,
        sessionsRevoked: true
      });
    }

    return res.json({
      success: true,
      uid,
      sessionsRevoked: true,
      auditId
    });


  } catch (error) {
    const code = error && error.code;
    console.error("SECURITY_REVOKE_SESSIONS_FAILED:", code || "UNKNOWN");

    return res.status(code === "auth/user-not-found" ? 404 : 500).json({
      success: false,
      error: code === "auth/user-not-found"
        ? "USER_NOT_FOUND"
        : "SESSION_REVOCATION_FAILED"
    });
  }
});


module.exports = router;
