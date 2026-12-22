import assert from "node:assert/strict";
import { createCommunicationE2EE } from "./communication-e2ee-core.mjs";

const env = {
  isSecureContext: true,
  indexedDB: {},
  crypto: { subtle: {} }
};

function fixture(overrides = {}) {
  const calls = [];
  const storage = {
    async close() { calls.push("storage.close"); }
  };
  const client = {
    async stop() { calls.push("client.stop"); }
  };

  const e2ee = createCommunicationE2EE({
    environment: env,
    async createStore() {
      calls.push("store.create");
      return storage;
    },
    async createClient(options) {
      calls.push("client.create");
      assert.equal(options.identity.deviceId, 1);
      assert.ok(options.storage === storage);
      return client;
    },
    ...overrides
  });

  return { e2ee, calls, storage, client };
}

async function test(name, fn) {
  try {
    await fn();
    console.log("PASS:", name);
  } catch (error) {
    console.error("FAIL:", name, error);
    process.exitCode = 1;
  }
}

await test("Owner can initialize a local E2EE client", async () => {
  const { e2ee } = fixture();
  const result = await e2ee.open({ userId: "owner-uid", role: "owner" });
  assert.equal(result.initialized, true);
  assert.equal(result.role, "owner");
  assert.equal(result.deviceId, 1);
  await e2ee.close();
});

await test("Manager can initialize a local E2EE client", async () => {
  const { e2ee } = fixture();
  const result = await e2ee.open({ userId: "manager-uid", role: "manager" });
  assert.equal(result.initialized, true);
  assert.equal(result.role, "manager");
  await e2ee.close();
});

await test("Other roles are denied", async () => {
  const { e2ee } = fixture();
  await assert.rejects(
    e2ee.open({ userId: "employee-uid", role: "employee" }),
    /Owner or Manager only/
  );
});

await test("Missing authenticated UID is denied", async () => {
  const { e2ee } = fixture();
  await assert.rejects(
    e2ee.open({ userId: "", role: "owner" }),
    /valid authenticated user ID/
  );
});

await test("Insecure browser context is denied", async () => {
  const { e2ee } = fixture();
  const insecure = createCommunicationE2EE({
    environment: { ...env, isSecureContext: false },
    createStore: async () => ({}),
    createClient: async () => ({})
  });
  await assert.rejects(
    insecure.open({ userId: "owner-uid", role: "owner" }),
    /secure browser context/
  );
});

await test("Same account reuses its active session", async () => {
  const { e2ee, calls } = fixture();
  await e2ee.open({ userId: "owner-uid", role: "owner" });
  await e2ee.open({ userId: "owner-uid", role: "owner" });
  assert.equal(calls.filter(x => x === "store.create").length, 1);
  await e2ee.close();
});

await test("Different account cannot reuse active session", async () => {
  const { e2ee } = fixture();
  await e2ee.open({ userId: "owner-uid", role: "owner" });
  await assert.rejects(
    e2ee.open({ userId: "manager-uid", role: "manager" }),
    /Another account/
  );
  await e2ee.close();
});

await test("Close stops client and closes local storage", async () => {
  const { e2ee, calls } = fixture();
  await e2ee.open({ userId: "owner-uid", role: "owner" });
  await e2ee.close();
  assert.deepEqual(calls.slice(-2), ["client.stop", "storage.close"]);
  assert.equal(e2ee.status().initialized, false);
});

await test("Initialization failure closes created storage", async () => {
  const calls = [];
  const e2ee = createCommunicationE2EE({
    environment: env,
    createStore: async () => ({
      async close() { calls.push("storage.close"); }
    }),
    createClient: async () => {
      throw new Error("simulated initialization failure");
    }
  });

  await assert.rejects(
    e2ee.open({ userId: "owner-uid", role: "owner" }),
    /simulated initialization failure/
  );
  assert.deepEqual(calls, ["storage.close"]);
  assert.equal(e2ee.status().initialized, false);
});

console.log("\nE2EE CLIENT TESTS FINISHED");
