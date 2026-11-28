"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const express = require("express");
const cors = require("cors");
const { Server } = require("socket.io");
const { io: createClient } = require("socket.io-client");

const {
  createCommunicationSocketAuth
} = require("./communication-socket-auth");

const {
  resolveTrustedRole
} = require("./security-engine");

const ALLOWED_ORIGIN = "https://yamgiftet.github.io";

function request(serverAddress, path, origin) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      hostname: "127.0.0.1",
      port: serverAddress.port,
      path,
      method: "GET",
      headers: origin ? { Origin: origin } : {}
    }, (res) => {
      let body = "";

      res.setEncoding("utf8");
      res.on("data", (chunk) => {
        body += chunk;
      });
      res.on("end", () => {
        resolve({
          status: res.statusCode,
          headers: res.headers,
          body
        });
      });
    });

    req.on("error", reject);
    req.end();
  });
}

function connectSocket(url, token, origin) {
  return new Promise((resolve) => {
    const client = createClient(url, {
      auth: { token },
      transports: ["websocket"],
      reconnection: false,
      timeout: 3000,
      ...(origin
        ? { extraHeaders: { Origin: origin } }
        : {})
    });

    let settled = false;

    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      client.disconnect();
      resolve(result);
    };

    const timer = setTimeout(() => {
      finish({ connected: false, error: "TEST_TIMEOUT" });
    }, 4000);

    client.once("connect", () => {
      finish({ connected: true, error: null });
    });

    client.once("connect_error", (error) => {
      finish({ connected: false, error: error.message });
    });
  });
}

test("Communication CORS runtime integration", async (t) => {
  const serverSource = fs.readFileSync("server.js", "utf8");

  const tokenUsers = {
    "owner-token": {
      uid: "owner-test-uid",
      email: "owner@example.test"
    }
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

  const app = express();
  const server = http.createServer(app);

  app.use(cors({ origin: ALLOWED_ORIGIN }));
  app.get("/health", (_req, res) => {
    res.json({ ok: true });
  });

  const io = new Server(server, {
    cors: {
      origin: ALLOWED_ORIGIN,
      methods: ["GET", "POST"]
    },
    allowRequest: (req, callback) => {
      const origin = req.headers.origin;

      if (!origin || origin === ALLOWED_ORIGIN) {
        return callback(null, true);
      }

      return callback("ORIGIN_NOT_ALLOWED", false);
    }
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

  t.after(async () => {
    await new Promise((resolve) => io.close(resolve));
  });

  await t.test("Production server source uses the exact GitHub Pages origin", () => {
    assert.ok(serverSource.includes(
      'const ALLOWED_FRONTEND_ORIGIN = "https://yamgiftet.github.io";'
    ));
    assert.ok(serverSource.includes(
      "app.use(cors({ origin: ALLOWED_FRONTEND_ORIGIN }));"
    ));
    assert.ok(serverSource.includes(
      "origin: ALLOWED_FRONTEND_ORIGIN"
    ));
    assert.ok(serverSource.includes(
      'return callback("ORIGIN_NOT_ALLOWED", false);'
    ));
  });

  await t.test("Express allows the configured frontend origin", async () => {
    const result = await request(address, "/health", ALLOWED_ORIGIN);

    assert.equal(result.status, 200);
    assert.equal(
      result.headers["access-control-allow-origin"],
      ALLOWED_ORIGIN
    );
  });

  await t.test("Express CORS header does not match an untrusted request origin", async () => {
    const result = await request(
      address,
      "/health",
      "https://untrusted.example"
    );

    assert.equal(result.status, 200);
    assert.equal(
      result.headers["access-control-allow-origin"],
      ALLOWED_ORIGIN
    );
    assert.notEqual(
      result.headers["access-control-allow-origin"],
      "https://untrusted.example"
    );
  });

  await t.test("Socket.IO polling accepts the configured frontend origin", async () => {
    const result = await request(
      address,
      "/socket.io/?EIO=4&transport=polling",
      ALLOWED_ORIGIN
    );

    assert.equal(result.status, 200);
    assert.equal(
      result.headers["access-control-allow-origin"],
      ALLOWED_ORIGIN
    );
  });

  await t.test("Socket.IO rejects an untrusted browser origin", async () => {
    const result = await request(
      address,
      "/socket.io/?EIO=4&transport=polling",
      "https://untrusted.example"
    );

    assert.equal(result.status, 403);
  });

  await t.test("Authenticated Owner connects from the allowed origin", async () => {
    const result = await connectSocket(
      url,
      "owner-token",
      ALLOWED_ORIGIN
    );

    assert.equal(result.connected, true);
  });

  await t.test("Socket.IO permits clients without an Origin header", async () => {
    const result = await connectSocket(url, "owner-token");

    assert.equal(result.connected, true);
  });
});
