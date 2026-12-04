"use strict";

const { normalizeActor } = require("./record-access");

function makeError(code) {
  const error = new Error(code);
  error.code = code;
  return error;
}

function createCustomerAccountLinking({
  db,
  adminAuth,
  activityAudit,
  serverTimestamp
} = {}) {
  if (!db || typeof db.runTransaction !== "function" ||
      typeof db.collection !== "function") {
    throw makeError("CUSTOMER_LINK_DATABASE_REQUIRED");
  }

  if (!adminAuth || typeof adminAuth.getUser !== "function" ||
      typeof adminAuth.setCustomUserClaims !== "function" ||
      typeof adminAuth.revokeRefreshTokens !== "function" ||
      typeof adminAuth.updateUser !== "function") {
    throw makeError("CUSTOMER_LINK_AUTH_REQUIRED");
  }

  if (!activityAudit ||
      typeof activityAudit.writeInTransaction !== "function") {
    throw makeError("CUSTOMER_LINK_AUDIT_REQUIRED");
  }

  if (typeof serverTimestamp !== "function") {
    throw makeError("CUSTOMER_LINK_TIMESTAMP_REQUIRED");
  }

  async function link({ actor, uid, contactId } = {}) {
    const trustedActor = normalizeActor(actor);

    if (trustedActor.role !== "owner") {
      throw makeError("CUSTOMER_LINK_OWNER_REQUIRED");
    }

    if (typeof uid !== "string" ||
        !/^[A-Za-z0-9_-]{1,128}$/.test(uid)) {
      throw makeError("CUSTOMER_LINK_UID_INVALID");
    }

    if (typeof contactId !== "string" ||
        !contactId.trim() ||
        contactId.trim().length > 128 ||
        contactId.includes("/")) {
      throw makeError("CUSTOMER_LINK_CONTACT_ID_INVALID");
    }

    const safeContactId = contactId.trim();

    let target;
    try {
      target = await adminAuth.getUser(uid);
    } catch (error) {
      if (error && error.code === "auth/user-not-found") {
        throw makeError("CUSTOMER_LINK_USER_NOT_FOUND");
      }
      throw error;
    }

    if (!target || target.uid !== uid) {
      throw makeError("CUSTOMER_LINK_TARGET_INVALID");
    }

    if (target.disabled !== false) {
      throw makeError("CUSTOMER_LINK_TARGET_DISABLED");
    }

    const claims = target.customClaims || {};

    if (
      claims.owner === true ||
      claims.admin === true ||
      claims.role === "owner" ||
      claims.role === "admin"
    ) {
      throw makeError("CUSTOMER_LINK_OWNER_ACCOUNT_PROTECTED");
    }

    if (claims.role && claims.role !== "customer") {
      throw makeError("CUSTOMER_LINK_ROLE_NOT_ELIGIBLE");
    }

    const linkRef = db.collection("customerAccountLinks").doc(uid);
    const contactRef = db.collection("contacts").doc(safeContactId);

    const reservation = await db.runTransaction(async transaction => {
      const [linkSnapshot, contactSnapshot] = await Promise.all([
        transaction.get(linkRef),
        transaction.get(contactRef)
      ]);

      if (!contactSnapshot.exists) {
        throw makeError("CUSTOMER_LINK_CONTACT_NOT_FOUND");
      }

      const contact = contactSnapshot.data() || {};
      const existingLink = linkSnapshot.exists
        ? linkSnapshot.data() || {}
        : null;

      if (existingLink && existingLink.status === "active") {
        if (
          existingLink.contactId === safeContactId &&
          contact.customerUid === uid
        ) {
          return { unchanged: true };
        }
        throw makeError("CUSTOMER_LINK_ALREADY_LINKED");
      }

      if (existingLink && existingLink.contactId !== safeContactId) {
        throw makeError("CUSTOMER_LINK_UID_ALREADY_RESERVED");
      }

      if (contact.customerUid && contact.customerUid !== uid) {
        throw makeError("CUSTOMER_LINK_CONTACT_ALREADY_LINKED");
      }

      if (contact.customerUid === uid && !existingLink) {
        throw makeError("CUSTOMER_LINK_STATE_INCONSISTENT");
      }

      if (existingLink && existingLink.status !== "pending_claim") {
        throw makeError("CUSTOMER_LINK_STATE_INVALID");
      }

      if (!existingLink) {
        transaction.create(linkRef, {
          uid,
          contactId: safeContactId,
          status: "pending_claim",
          createdByUid: trustedActor.uid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp()
        });

        activityAudit.writeInTransaction(transaction, {
          actor: trustedActor,
          eventType: "customer.account.link_reserved",
          module: "security-users",
          recordId: uid,
          result: "success",
          metadata: { contactId: safeContactId }
        });
      }

      return { unchanged: false };
    });

    if (reservation.unchanged) {
      return {
        changed: false,
        uid,
        contactId: safeContactId,
        status: "active"
      };
    }

    if (claims.role !== "customer") {
      await adminAuth.setCustomUserClaims(uid, {
        ...claims,
        role: "customer"
      });
    }

    try {
      await adminAuth.revokeRefreshTokens(uid);
    } catch (error) {
      try {
        await adminAuth.updateUser(uid, { disabled: true });
      } catch (containmentError) {
        console.error(
          "CUSTOMER_LINK_CONTAINMENT_FAILED:",
          containmentError.code || "UNKNOWN"
        );
      }

      throw makeError("CUSTOMER_LINK_SESSION_REVOCATION_FAILED");
    }

    await db.runTransaction(async transaction => {
      const [linkSnapshot, contactSnapshot] = await Promise.all([
        transaction.get(linkRef),
        transaction.get(contactRef)
      ]);

      if (!linkSnapshot.exists || !contactSnapshot.exists) {
        throw makeError("CUSTOMER_LINK_RESERVATION_MISSING");
      }

      const linkData = linkSnapshot.data() || {};
      const contact = contactSnapshot.data() || {};

      if (
        linkData.uid !== uid ||
        linkData.contactId !== safeContactId ||
        linkData.status !== "pending_claim"
      ) {
        throw makeError("CUSTOMER_LINK_RESERVATION_INVALID");
      }

      if (contact.customerUid && contact.customerUid !== uid) {
        throw makeError("CUSTOMER_LINK_CONTACT_ALREADY_LINKED");
      }

      transaction.update(contactRef, {
        customerUid: uid,
        customerLinkedAt: serverTimestamp(),
        customerLinkedByUid: trustedActor.uid
      });

      transaction.update(linkRef, {
        status: "active",
        activatedAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
        activatedByUid: trustedActor.uid
      });

      activityAudit.writeInTransaction(transaction, {
        actor: trustedActor,
        eventType: "customer.account.link_activated",
        module: "security-users",
        recordId: uid,
        result: "success",
        metadata: { contactId: safeContactId }
      });
    });

    return {
      changed: true,
      uid,
      contactId: safeContactId,
      status: "active"
    };
  }

  return { link };
}

module.exports = { createCustomerAccountLinking };
