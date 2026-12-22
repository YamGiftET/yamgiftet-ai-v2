import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import "fake-indexeddb/auto";
import { webcrypto } from "node:crypto";
import { openDB, deleteDB } from "idb";
import { createPrivateHistory } from "./communication-private-history.mjs";

const DB_NAME = "yamgift-private-history-test";

beforeEach(async () => {
  await deleteDB(DB_NAME);
});

function createHistory() {
  return createPrivateHistory({
    cryptoProvider: webcrypto,
    indexedDBProvider: globalThis.indexedDB,
    databaseName: DB_NAME
  });
}

const sample = {
  id: "message-001",
  text: "Secret YamGift message",
  senderId: "owner-uid",
  senderRole: "owner",
  direction: "outgoing",
  createdAt: "2026-12-22T14:00:00.000Z"
};


test("uses the injected IndexedDB provider", async () => {
  let openCalls = 0;

  const provider = {
    open(...args) {
      openCalls += 1;
      return globalThis.indexedDB.open(...args);
    }
  };

  const history = createPrivateHistory({
    cryptoProvider: webcrypto,
    indexedDBProvider: provider,
    databaseName: DB_NAME
  });

  await history.open({
    userId: "provider-owner",
    peerUid: "provider-manager"
  });

  assert.equal(openCalls, 1);
  assert.equal(await history.save({
    ...sample,
    id: "provider-message"
  }), true);
  assert.equal((await history.list()).length, 1);
  assert.equal(openCalls, 1);

  await history.close();
});

test("opens a separate history database with a non-extractable key", async () => {
  const history = createHistory();

  const result = await history.open({
    userId: "owner-uid",
    peerUid: "manager-uid"
  });

  assert.equal(result.keyExtractable, false);
  assert.equal(typeof result.sessionId, "string");
  assert.equal(result.sessionId.length, 64);

  await history.close();
});

test("encrypts messages and restores them after reopening", async () => {
  const first = createHistory();

  await first.open({
    userId: "owner-uid",
    peerUid: "manager-uid"
  });

  assert.equal(await first.save(sample), true);
  await first.close();

  const second = createHistory();

  await second.open({
    userId: "owner-uid",
    peerUid: "manager-uid"
  });

  assert.deepEqual(await second.list(), [sample]);

  await second.close();
});

test("does not store plaintext message content", async () => {
  const history = createHistory();

  await history.open({
    userId: "owner-uid",
    peerUid: "manager-uid"
  });

  await history.save(sample);

  const database = await openDB(DB_NAME, 1);
  const records = await database.getAll("encryptedMessages");

  assert.equal(records.length, 1);
  assert.equal(
    JSON.stringify(records).includes(sample.text),
    false
  );

  database.close();
  await history.close();
});

test("rejects duplicate message IDs", async () => {
  const history = createHistory();

  await history.open({
    userId: "owner-uid",
    peerUid: "manager-uid"
  });

  assert.equal(await history.save(sample), true);
  assert.equal(await history.save(sample), false);
  assert.equal((await history.list()).length, 1);

  await history.close();
});

test("isolates different account and peer identities", async () => {
  const ownerHistory = createHistory();

  await ownerHistory.open({
    userId: "owner-uid",
    peerUid: "manager-uid"
  });

  await ownerHistory.save(sample);
  await ownerHistory.close();

  const otherHistory = createHistory();

  await otherHistory.open({
    userId: "another-owner",
    peerUid: "manager-uid"
  });

  assert.deepEqual(await otherHistory.list(), []);

  await otherHistory.close();
});

test("rejects invalid messages and invalid identities", async () => {
  const history = createHistory();

  await assert.rejects(
    history.open({ userId: "same", peerUid: "same" }),
    /Invalid private history identity/
  );

  await history.open({
    userId: "owner-uid",
    peerUid: "manager-uid"
  });

  await assert.rejects(
    history.save({ ...sample, direction: "unknown" }),
    /Invalid private history message/
  );

  await history.close();
});

test("rejects tampered ciphertext", async () => {
  const history = createHistory();

  const { sessionId } = await history.open({
    userId: "owner-uid",
    peerUid: "manager-uid"
  });

  await history.save(sample);
  await history.close();

  const database = await openDB(DB_NAME, 1);
  const recordKey = `${sessionId}:${sample.id}`;
  const record = await database.get("encryptedMessages", recordKey);

  assert.ok(record);
  assert.ok(record.ciphertext instanceof ArrayBuffer);

  const corrupted = new Uint8Array(record.ciphertext);
  corrupted[0] ^= 0xff;
  record.ciphertext = corrupted.buffer;

  await database.put("encryptedMessages", record);
  database.close();

  const reopened = createHistory();

  await reopened.open({
    userId: "owner-uid",
    peerUid: "manager-uid"
  });

  await assert.rejects(
    reopened.list(),
    error => error.name === "OperationError"
  );

  await reopened.close();
});
