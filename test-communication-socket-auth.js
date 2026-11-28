"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const {
  createCommunicationSocketAuth
} = require("./communication-socket-auth");

const {
  resolveTrustedRole
} = require("./security-engine");

function makeSocket({ token, authorization, forgedUser } = {}) {
  return {
    handshake: {
      auth: token ? { token } : {},
      headers: authorization ? { authorization } : {}
    },
    data: {},
    forgedUser
  };
}

function makeAuth(decodedByToken) {
  const calls = [];

  return {
    calls,
    adminAuth: {
      async verifyIdToken(token, checkRevoked) {
        calls.push({ token, checkRevoked });

        if (decodedByToken[token] instanceof Error) {
          throw decodedByToken[token];
        }

        if (!decodedByToken[token]) {
          throw new Error("INVALID_TOKEN");
        }

        return decodedByToken[token];
      }
    }
  };
}

function runMiddleware(middleware, socket) {
  return new Promise((resolve) => {
    middleware(socket, (error) => resolve(error || null));
  });
}

test("rejects missing token", async () => {
  const { adminAuth, calls } = makeAuth({});
  const middleware = createCommunicationSocketAuth({
    adminAuth,
    resolveTrustedRole,
    ownerUid: "owner-uid"
  });

  const socket = makeSocket();
  const error = await runMiddleware(middleware, socket);

  assert.equal(error.message, "AUTHENTICATION_REQUIRED");
  assert.equal(calls.length, 0);
  assert.equal(socket.data.user, undefined);
});

test("rejects invalid or expired token", async () => {
  const { adminAuth, calls } = makeAuth({
    bad: new Error("TOKEN_EXPIRED")
  });
  const middleware = createCommunicationSocketAuth({
    adminAuth,
    resolveTrustedRole
  });

  const error = await runMiddleware(
    middleware,
    makeSocket({ token: "bad" })
  );

  assert.equal(error.message, "INVALID_OR_EXPIRED_TOKEN");
  assert.deepEqual(calls, [
    { token: "bad", checkRevoked: true }
  ]);
});

test("accepts configured owner UID and uses verified identity", async () => {
  const { adminAuth, calls } = makeAuth({
    ownerToken: {
      uid: "owner-uid",
      email: "owner@example.test",
      role: null
    }
  });
  const middleware = createCommunicationSocketAuth({
    adminAuth,
    resolveTrustedRole,
    ownerUid: " owner-uid "
  });

  const socket = makeSocket({
    token: "ownerToken",
    forgedUser: { uid: "attacker", role: "owner" }
  });
  const error = await runMiddleware(middleware, socket);

  assert.equal(error, null);
  assert.deepEqual(socket.data.user, {
    uid: "owner-uid",
    email: "owner@example.test",
    role: "owner"
  });
  assert.equal(calls[0].checkRevoked, true);
});

test("accepts manager role from verified token", async () => {
  const { adminAuth } = makeAuth({
    managerToken: {
      uid: "manager-uid",
      email: "manager@example.test",
      role: "manager"
    }
  });
  const middleware = createCommunicationSocketAuth({
    adminAuth,
    resolveTrustedRole
  });

  const socket = makeSocket({ token: "managerToken" });
  const error = await runMiddleware(middleware, socket);

  assert.equal(error, null);
  assert.equal(socket.data.user.role, "manager");
  assert.equal(socket.data.user.uid, "manager-uid");
});

for (const role of ["employee", "customer", null]) {
  test(`rejects ${role} role`, async () => {
    const { adminAuth } = makeAuth({
      roleToken: {
        uid: `${role}-uid`,
        role
      }
    });
    const middleware = createCommunicationSocketAuth({
      adminAuth,
      resolveTrustedRole
    });

    const socket = makeSocket({ token: "roleToken" });
    const error = await runMiddleware(middleware, socket);

    assert.equal(error.message, "COMMUNICATION_ACCESS_DENIED");
    assert.equal(socket.data.user, undefined);
  });
}

test("accepts Bearer authorization header", async () => {
  const { adminAuth } = makeAuth({
    managerToken: {
      uid: "manager-uid",
      role: "manager"
    }
  });
  const middleware = createCommunicationSocketAuth({
    adminAuth,
    resolveTrustedRole
  });

  const socket = makeSocket({
    authorization: "Bearer managerToken"
  });
  const error = await runMiddleware(middleware, socket);

  assert.equal(error, null);
  assert.equal(socket.data.user.uid, "manager-uid");
});

test("rejects malformed verified identity", async () => {
  const { adminAuth } = makeAuth({
    malformedToken: { email: "nobody@example.test", role: "manager" }
  });
  const middleware = createCommunicationSocketAuth({
    adminAuth,
    resolveTrustedRole
  });

  const error = await runMiddleware(
    middleware,
    makeSocket({ token: "malformedToken" })
  );

  assert.equal(error.message, "COMMUNICATION_ACCESS_DENIED");
});

test("validates required dependencies", () => {
  assert.throws(
    () => createCommunicationSocketAuth({}),
    /adminAuth\.verifyIdToken is required/
  );

  assert.throws(
    () => createCommunicationSocketAuth({
      adminAuth: { verifyIdToken() {} }
    }),
    /resolveTrustedRole must be a function/
  );
});
