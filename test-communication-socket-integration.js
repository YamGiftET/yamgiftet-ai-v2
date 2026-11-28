"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { Server } = require("socket.io");
const { io: createClient } = require("socket.io-client");

const {
  createCommunicationSocketAuth
} = require("./communication-socket-auth");

const {
  resolveTrustedRole
} = require("./security-engine");

test("Socket.IO enforces Firebase authentication and trusted roles", async (t) => {
  const tokenUsers = {
    "owner-token": {
      uid: "owner-test-uid",
      email: "owner@example.test"
    },
    "manager-token": {
      uid: "manager-test-uid",
      email: "manager@example.test",
      role: "manager"
    },
    "employee-token": {
      uid: "employee-test-uid",
      role: "employee"
    },
    "customer-token": {
      uid: "customer-test-uid",
      role: "customer"
    },
    "invalid-token": null
  };

  const adminAuth = {
    async verifyIdToken(token, checkRevoked) {
      assert.equal(checkRevoked, true);

      const decoded = tokenUsers[token];

      if (!decoded) {
        throw new Error("INVALID_TOKEN");
      }

      return decoded;
    }
  };

  const server = http.createServer();
  const io = new Server(server, {
    cors: { origin: false }
  });

  io.use(createCommunicationSocketAuth({
    adminAuth,
    resolveTrustedRole,
    ownerUid: "owner-test-uid"
  }));

  io.on("connection", (socket) => {
    socket.emit("test:identity", socket.data.user);
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });

  const address = server.address();
  const url = `http://127.0.0.1:${address.port}`;

  async function connect(token) {
    return new Promise((resolve) => {
      const client = createClient(url, {
        auth: token ? { token } : {},
        transports: ["websocket"],
        reconnection: false,
        timeout: 3000
      });

      const result = {
        connected: false,
        identity: null,
        error: null
      };

      client.once("connect", () => {
        result.connected = true;
      });

      client.once("test:identity", (identity) => {
        result.identity = identity;
        client.disconnect();
        resolve(result);
      });

      client.once("connect_error", (error) => {
        result.error = error.message;
        client.disconnect();
        resolve(result);
      });

      setTimeout(() => {
        if (!result.identity && !result.error) {
          result.error = "TEST_TIMEOUT";
          client.disconnect();
          resolve(result);
        }
      }, 3500);
    });
  }

  try {
    await t.test("Owner connects with verified identity", async () => {
      const result = await connect("owner-token");

      assert.equal(result.connected, true);
      assert.deepEqual(result.identity, {
        uid: "owner-test-uid",
        email: "owner@example.test",
        role: "owner"
      });
    });

    await t.test("Manager connects with verified identity", async () => {
      const result = await connect("manager-token");

      assert.equal(result.connected, true);
      assert.equal(result.identity.uid, "manager-test-uid");
      assert.equal(result.identity.role, "manager");
    });

    for (const role of ["employee", "customer"]) {
      await t.test(`${role} is rejected`, async () => {
        const result = await connect(`${role}-token`);

        assert.equal(result.connected, false);
        assert.equal(result.error, "COMMUNICATION_ACCESS_DENIED");
      });
    }

    await t.test("Missing token is rejected", async () => {
      const result = await connect("");

      assert.equal(result.connected, false);
      assert.equal(result.error, "AUTHENTICATION_REQUIRED");
    });

    await t.test("Invalid token is rejected", async () => {
      const result = await connect("invalid-token");

      assert.equal(result.connected, false);
      assert.equal(result.error, "INVALID_OR_EXPIRED_TOKEN");
    });
  } finally {
    await new Promise((resolve) => io.close(resolve));
  }
});
