"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const http = require("node:http");
const { createCommunicationHistoryRouter } =
  require("./communication-history-routes");

test("Chat History is Owner-only and returns message fields", async () => {
  let queried = false;
  const db = {
    collection() {
      throw new Error("Wrong Firestore query");
    },
    collectionGroup(name) {
      assert.equal(name, "messages");
      return {
        orderBy(field, direction) {
          assert.deepEqual([field, direction], ["createdAt", "desc"]);
          return this;
        },
        limit(value) {
          assert.equal(value, 50);
          return this;
        },
        async get() {
          queried = true;
          return {
            docs: [{
              id: "message-1",
              data: () => ({
                roomId: "sales",
                text: "Test message",
                senderUid: "sender-1",
                senderRole: "manager",
                createdAt: "2026-12-03T08:00:00.000Z"
              })
            }]
          };
        }
      };
    }
  };

  const app = express();
  app.use((req, res, next) => {
    req.user = req.headers["x-test-role"]
      ? { role: req.headers["x-test-role"], uid: "test-uid" }
      : null;
    next();
  });
  app.use("/api", createCommunicationHistoryRouter({ db }));

  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));

  try {
    const url = `http://127.0.0.1:${server.address().port}/api/communication/history/chat`;

    const denied = await fetch(url, {
      headers: { "x-test-role": "manager" }
    });
    assert.equal(denied.status, 403);
    assert.equal(queried, false);

    const allowed = await fetch(url, {
      headers: { "x-test-role": "owner" }
    });
    assert.equal(allowed.status, 200);
    const body = await allowed.json();
    assert.equal(body.messages[0].roomId, "sales");
    assert.equal(body.messages[0].text, "Test message");
    assert.equal(queried, true);
  } finally {
    await new Promise((resolve, reject) =>
      server.close(error => error ? reject(error) : resolve())
    );
  }
});
