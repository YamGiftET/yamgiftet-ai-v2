"use strict";

function createCommunicationSocketAuth({
  adminAuth,
  resolveTrustedRole,
  ownerUid = "",
  ownerEmail = ""
} = {}) {
  if (!adminAuth || typeof adminAuth.verifyIdToken !== "function") {
    throw new TypeError("adminAuth.verifyIdToken is required");
  }

  if (typeof resolveTrustedRole !== "function") {
    throw new TypeError("resolveTrustedRole must be a function");
  }

  const trustedOwnerUid = String(ownerUid || "").trim();
  const trustedOwnerEmail = String(ownerEmail || "").trim().toLowerCase();

  return async function communicationSocketAuth(socket, next) {
    try {
      const authToken =
        socket.handshake.auth &&
        typeof socket.handshake.auth.token === "string"
          ? socket.handshake.auth.token
          : "";

      const authorization = String(
        socket.handshake.headers.authorization || ""
      );
      const match = authorization.match(/^Bearer\s+(.+)$/i);
      const token = authToken || (match ? match[1] : "");

      if (!token) {
        return next(new Error("AUTHENTICATION_REQUIRED"));
      }

      const decoded = await adminAuth.verifyIdToken(token, true);
      const role = resolveTrustedRole(
        decoded,
        trustedOwnerUid,
        trustedOwnerEmail
      );

      if (role !== "owner" && role !== "manager") {
        return next(new Error("COMMUNICATION_ACCESS_DENIED"));
      }

      socket.data.user = {
        uid: decoded.uid,
        email: decoded.email || null,
        role
      };

      return next();
    } catch (_) {
      return next(new Error("INVALID_OR_EXPIRED_TOKEN"));
    }
  };
}

module.exports = {
  createCommunicationSocketAuth
};
