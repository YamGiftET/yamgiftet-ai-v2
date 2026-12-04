"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const http = require("node:http");
const {
  createCommunicationHistoryRouter
} = require("./communication-history-routes");

test("Call History is Owner-only and returns active history fields only", async () => {
  let queried = false;

  const db = {
    collection(name) {
      assert.equal(name, "communicationCallHistory");
      return {
        where(field, operator, value) {
          assert.deepEqual([field, operator, value], ["deletedAt", "==", null]);
          return this;
        },
        orderBy(field, direction) {
          assert.deepEqual([field, direction], ["startedAt", "desc"]);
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
              id: "call-1",
              data: () => ({
                callId: "call-1",
                mediaType: "audio",
                callerUid: "private-caller",
                callerRole: "owner",
                receiverUid: "private-manager",
                status: "ended",
                startedAt: new Date("2026-12-03T08:00:00.000Z"),
                acceptedAt: null,
                endedAt: new Date("2026-12-03T08:02:00.000Z"),
                durationMs: 120000,
                deletedAt: null,
                callerSocketId: "must-not-leak"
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
    const url = `http://127.0.0.1:${server.address().port}/api/communication/history/calls`;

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
    assert.equal(body.calls.length, 1);
    assert.equal(body.calls[0].callId, "call-1");
    assert.equal(body.calls[0].mediaType, "audio");
    assert.equal(body.calls[0].status, "ended");
    assert.equal(body.calls[0].durationMs, 120000);
    assert.equal(body.calls[0].startedAt, "2026-12-03T08:00:00.000Z");
    assert.equal("callerUid" in body.calls[0], false);
    assert.equal("receiverUid" in body.calls[0], false);
    assert.equal("callerSocketId" in body.calls[0], false);
    assert.equal(queried, true);
  } finally {
    await new Promise((resolve, reject) =>
      server.close(error => error ? reject(error) : resolve())
    );
  }
});
