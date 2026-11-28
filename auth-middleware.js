const { adminAuth } = require("./firebase");
const { resolveTrustedRole, ROLES, authorizeRegisteredRoute } = require("./security-engine");

const OWNER_UID = String(process.env.YAM_OWNER_UID || "").trim();
const OWNER_EMAIL = String(process.env.YAM_OWNER_EMAIL || "").trim().toLowerCase();

async function requireFirebaseOwner(req, res, next) {
  const pathname = String(req.originalUrl || "").split("?")[0];

  if (
    req.method === "OPTIONS" ||
    pathname === "/api/health" ||
    pathname === "/api/status"
  ) {
    return next();
  }

  const authorization = String(req.headers.authorization || "");
  const match = authorization.match(/^Bearer\s+(.+)$/i);

  if (!match) {
    return res.status(401).json({
      success: false,
      error: "AUTHENTICATION_REQUIRED"
    });
  }

  try {
    const decoded = await adminAuth.verifyIdToken(match[1], true);

    const role = resolveTrustedRole(decoded, OWNER_UID, OWNER_EMAIL);

    if (role !== "owner") {
      return res.status(403).json({
        success: false,
        error: "OWNER_ACCESS_REQUIRED"
      });
    }

    req.user = {
      uid: decoded.uid,
      email: decoded.email || null,
      role
    };

    return next();
  } catch (error) {
    const code = error && error.code;

    console.warn("Firebase token verification failed:", code || "INVALID_TOKEN");

    return res.status(401).json({
      success: false,
      error: "INVALID_OR_EXPIRED_TOKEN"
    });
  }
}


async function requireFirebaseUser(req, res, next) {
  const pathname = String(req.originalUrl || "").split("?")[0];

  if (
    req.method === "OPTIONS" ||
    pathname === "/api/health" ||
    pathname === "/api/status"
  ) {
    return next();
  }

  const authorization = String(req.headers.authorization || "");
  const match = authorization.match(/^Bearer\s+(.+)$/i);

  if (!match) {
    return res.status(401).json({
      success: false,
      error: "AUTHENTICATION_REQUIRED"
    });
  }

  try {
    const decoded = await adminAuth.verifyIdToken(match[1], true);
    const role = resolveTrustedRole(decoded, OWNER_UID, OWNER_EMAIL);

    if (!role || !ROLES.includes(role)) {
      return res.status(403).json({
        success: false,
        error: "ROLE_NOT_ASSIGNED"
      });
    }

    req.user = {
      uid: decoded.uid,
      email: decoded.email || null,
      role
    };

    return next();
  } catch (error) {
    console.warn(
      "Firebase user token verification failed:",
      error && error.code ? error.code : "INVALID_TOKEN"
    );

    return res.status(401).json({
      success: false,
      error: "INVALID_OR_EXPIRED_TOKEN"
    });
  }
}

function requireRoles(...allowedRoles) {
  const roles = allowedRoles.flat();

  if (!roles.length || !roles.every(role => ROLES.includes(role))) {
    throw new Error("INVALID_ALLOWED_ROLES");
  }

  return function roleGuard(req, res, next) {
    if (!req.user || !req.user.uid) {
      return res.status(401).json({
        success: false,
        error: "AUTHENTICATION_REQUIRED"
      });
    }

    if (!roles.includes(req.user.role)) {
      return res.status(403).json({
        success: false,
        error: "ROLE_ACCESS_DENIED"
      });
    }

    return next();
  };
}

function requireCentralSecurity(req, res, next) {
  const pathname = String(req.originalUrl || "").split("?")[0];

  // Preserve public health/status checks and CORS preflight.
  if (
    req.method === "OPTIONS" ||
    pathname === "/api/health" ||
    pathname === "/api/status"
  ) {
    return next();
  }

  return requireFirebaseUser(req, res, () => {
    const method = String(req.method || "").toUpperCase();

    const actionByMethod = {
      GET: "view",
      HEAD: "view",
      POST: "create",
      PUT: "edit",
      PATCH: "edit",
      DELETE: "delete"
    };

    const action = actionByMethod[method];

    if (
      action &&
      authorizeRegisteredRoute(method, pathname, req.user, action)
    ) {
      return next();
    }

    // Unregistered routes and unauthorized roles are denied.
    return res.status(403).json({
      success: false,
      error: "SECURITY_POLICY_NOT_REGISTERED"
    });
  });
}

module.exports = {
  requireFirebaseOwner,
  requireFirebaseUser,
  requireRoles,
  requireCentralSecurity
};
