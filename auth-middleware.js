const { adminAuth } = require("./firebase");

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

    const claimsOwner =
      decoded.owner === true ||
      decoded.admin === true ||
      decoded.role === "owner" ||
      decoded.role === "admin";

    const configuredOwner =
      (OWNER_UID && decoded.uid === OWNER_UID) ||
      (
        OWNER_EMAIL &&
        decoded.email_verified === true &&
        String(decoded.email || "").trim().toLowerCase() === OWNER_EMAIL
      );

    if (!claimsOwner && !configuredOwner) {
      return res.status(403).json({
        success: false,
        error: "OWNER_ACCESS_REQUIRED"
      });
    }

    req.user = {
      uid: decoded.uid,
      email: decoded.email || null,
      role: claimsOwner ? (decoded.role || "owner") : "owner"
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

module.exports = { requireFirebaseOwner };
