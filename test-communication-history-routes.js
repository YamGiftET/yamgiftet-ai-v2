"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const http = require("node:http");
const { createCommunicationHistoryRouter } =
  require("./communication-history-routes");

test("Communication Activity History is Owner-only and filters communication logs", async () => {
  let queried = false;

  const db = {
    collection(name) {
      assert.equal(name, "activityAuditLogs");
      return {
        where(field, operator, value) {
          assert.deepEqual([field, operator, value],
            ["module", "==", "communication"]);
          return this;
        },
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
              id: "event-1",
              data: () => ({
                module: "communication",
                actorUid: "private-uid",
                actorRole: "owner",
                eventType: "communication.message.send",
                recordId: "message-1",
                result: "success",
                createdAt: "2026-12-03T08:00:00.000Z",
                metadata: { privateData: "must-not-leak" }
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
    const url = `http://127.0.0.1:${server.address().port}/api/communication/history/activity`;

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
    assert.equal(body.success, true);
    assert.equal(body.events.length, 1);
    assert.equal(body.events[0].eventType, "communication.message.send");
    assert.equal("actorUid" in body.events[0], false);
    assert.equal("metadata" in body.events[0], false);
    assert.equal(queried, true);
  } finally {
    await new Promise((resolve, reject) =>
      server.close(error => error ? reject(error) : resolve())
    );
  }
});


test("Call History Delete moves record to Universal Trash and is Owner-only", async () => {
  const calls = [];
  const db = { collection() { throw new Error("Unexpected database query"); } };

  const app = express();
  app.use((req, res, next) => {
    const role = req.headers["x-test-role"];
    req.user = role ? { role, uid: "test-uid" } : null;
    next();
  });

  app.use("/api", createCommunicationHistoryRouter({
    db,
    moveCallToTrash: async args => {
      calls.push(args);
      return { success: true, trashId: "trash-call-1" };
    }
  }));

  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));

  try {
    const url = `http://127.0.0.1:${server.address().port}/api/communication/history/calls/call-1`;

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
    assert.equal(body.trashId, "trash-call-1");
    assert.equal(calls.length, 1);
    assert.equal(calls[0].collection, "communicationCallHistory");
    assert.equal(calls[0].id, "call-1");
    assert.equal(calls[0].type, "communication-call");
    assert.equal(calls[0].actor.role, "owner");
  } finally {
    await new Promise((resolve, reject) =>
      server.close(error => error ? reject(error) : resolve())
    );
  }
});

test("Media/File History is Owner-only and returns only valid communication attachments", async () => {
  let queried = false;

  const db = {
    collection() { return {}; },
    collectionGroup(name) {
      assert.equal(name, "messages");
      return {
        orderBy(field, direction) {
          assert.deepEqual([field, direction], ["createdAt", "desc"]);
          return this;
        },
        limit(value) {
          assert.equal(value, 500);
          return this;
        },
        async get() {
          queried = true;
          return {
            docs: [
              {
                id: "valid-1",
                ref: { path: "communicationRooms/private/messages/valid-1" },
                data: () => ({
                  attachment: {
                    storagePath: "communication/private/file-1",
                    originalName: "photo.jpg",
                    mimeType: "image/jpeg",
                    size: 1200
                  },
                  senderRole: "manager",
                  createdAt: "2026-12-03T08:00:00.000Z"
                })
              },
              {
                id: "other-1",
                ref: { path: "otherCollection/messages/other-1" },
                data: () => ({
                  attachment: {
                    storagePath: "communication/private/file-2",
                    originalName: "wrong.jpg",
                    mimeType: "image/jpeg",
                    size: 1200
                  }
                })
              },
              {
                id: "wrong-path",
                ref: { path: "communicationRooms/private/messages/wrong-path" },
                data: () => ({
                  attachment: {
                    storagePath: "communication/stock/file-3",
                    originalName: "wrong-room.jpg",
                    mimeType: "image/jpeg",
                    size: 1200
                  }
                })
              }
            ]
          };
        }
      };
    }
  };

  const app = express();
  app.use((req, res, next) => {
    const role = req.headers["x-test-role"];
    req.user = role ? { role, uid: "test-uid" } : null;
    next();
  });
  app.use("/api", createCommunicationHistoryRouter({ db }));

  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));

  try {
    const url = `http://127.0.0.1:${server.address().port}/api/communication/history/media-files`;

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
    assert.equal(body.success, true);
    assert.equal(body.files.length, 1);
    assert.equal(body.files[0].id, "valid-1");
    assert.equal(body.files[0].roomId, "private");
    assert.equal(body.files[0].originalName, "photo.jpg");
    assert.equal("storagePath" in body.files[0], false);
    assert.equal("senderUid" in body.files[0], false);
    assert.equal(body.scannedMessages, 3);
    assert.equal(body.scanLimit, 500);
    assert.equal(queried, true);
  } finally {
    await new Promise((resolve, reject) =>
      server.close(error => error ? reject(error) : resolve())
    );
  }
});

test("Media/File History Delete is Owner-only and moves the message to Universal Trash", async () => {
  const calls = [];
  const db = {
    collection() { return {}; },
    collectionGroup() { throw new Error("Unexpected database query"); }
  };

  const app = express();
  app.use((req, res, next) => {
    const role = req.headers["x-test-role"];
    req.user = role ? { role, uid: "test-uid" } : null;
    next();
  });

  app.use("/api", createCommunicationHistoryRouter({
    db,
    moveMessageToTrash: async args => {
      calls.push(args);
      return { success: true, trashId: "trash-media-1" };
    }
  }));

  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));

  try {
    const url = `http://127.0.0.1:${server.address().port}/api/communication/history/media-files/private/message-1`;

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
    assert.equal(body.trashId, "trash-media-1");
    assert.equal(calls.length, 1);
    assert.equal(calls[0].collection, "communicationRooms/private/messages");
    assert.equal(calls[0].id, "message-1");
    assert.equal(calls[0].type, "communication-message");
    assert.equal(calls[0].extra.roomId, "private");
    assert.equal(calls[0].actor.role, "owner");
  } finally {
    await new Promise((resolve, reject) =>
      server.close(error => error ? reject(error) : resolve())
    );
  }
});
