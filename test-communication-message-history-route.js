"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const http = require("node:http");
const { createCommunicationHistoryRouter } =
  require("./communication-history-routes");

test("Message History DELETE is Owner-only and targets Universal Trash", async () => {
  const calls = [];
  const app = express();

  app.use((req, res, next) => {
    const role = req.headers["x-test-role"];
    req.user = role ? { role, uid: "test-uid" } : null;
    next();
  });

  app.use("/api", createCommunicationHistoryRouter({
    db: {
      collection() {
        throw new Error("Unexpected database query");
      }
    },
    moveMessageToTrash: async args => {
      calls.push(args);
      return { success: true, trashId: "trash-message-1" };
    }
  }));

  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));

  try {
    const url =
      `http://127.0.0.1:${server.address().port}` +
      "/api/communication/history/chat/room-1/message-1";

    const denied = await fetch(url, {
      method: "DELETE",
      headers: { "x-test-role": "manager" }
    });

    assert.equal(denied.status, 403);
    assert.equal(calls.length, 0);

    const allowed = await fetch(url, {
      method: "DELETE",
      headers: { "x-test-role": "owner" }
    });

    assert.equal(allowed.status, 200);

    const body = await allowed.json();
    assert.equal(body.success, true);
    assert.equal(body.movedToTrash, true);
    assert.equal(body.trashId, "trash-message-1");
    assert.equal(calls.length, 1);
    assert.equal(
      calls[0].collection,
      "communicationRooms/room-1/messages"
    );
    assert.equal(calls[0].id, "message-1");
    assert.equal(calls[0].type, "communication-message");
    assert.equal(calls[0].extra.roomId, "room-1");
    assert.equal(calls[0].actor.role, "owner");
  } finally {
    await new Promise((resolve, reject) =>
      server.close(error => error ? reject(error) : resolve())
    );
  }
});
