import assert from "node:assert/strict";
import { createCommunicationE2EE } from "./communication-e2ee-core.mjs";

const MANAGER_ACI = "AQEBAQEBAQEBAQEBAQEBAQ";

const env = {
  isSecureContext: true,
  indexedDB: {},
  crypto: { subtle: {} }
};

function makeHistory(calls = []) {
  const messages = new Map();

  return {
    failNextSave: false,
    async open(identity) {
      calls.push("history.open");
      this.identity = identity;
    },
    async save(message) {
      calls.push("history.save");
      if (this.failNextSave) {
        this.failNextSave = false;
        throw new Error("simulated encrypted history failure");
      }
      if (messages.has(message.id)) return false;
      messages.set(message.id, message);
      return true;
    },
    async list() {
      calls.push("history.list");
      return [...messages.values()];
    },
    async close() {
      calls.push("history.close");
    },
    messages
  };
}

function makeSafetyResult(userId = MANAGER_ACI, trustState = "UNVERIFIED_TOFU") {
  return {
    userId,
    numeric: "1234567890".repeat(6),
    fingerprint: new Uint8Array([1, 2, 3]),
    identityType: "aci",
    trustState,
    confirmation: {
      version: 2,
      userId,
      identityType: "aci",
      fingerprint: "AQID",
      remoteIdentityCommitment: "test-commitment"
    }
  };
}

function makeClient(calls = []) {
  return {
    deviceId: 42,
    relayConnectionState: { state: "connected", since: 1 },
    syncStatus: "synced",
    hook: null,
    hooks: new Map(),
    relayListener: null,
    subscribeRelayConnectionState(listener) {
      calls.push("relay.subscribe");
      this.relayListener = listener;
      return () => {
        calls.push("relay.unsubscribe");
        if (this.relayListener === listener) this.relayListener = null;
      };
    },
    registerHook(name, callback) {
      calls.push(`hook.register:${name}`);
      this.hooks.set(name, callback);
      if (name === "onMessageDecrypted") {
        this.hook = callback;
      }
    },
    startRelaySubscription() {
      calls.push("relay.start");
    },
    verifyResults: [],
    verifyResult: makeSafetyResult(),
    transparencyOutcome: { kind: "pass" },
    async verify(userId) {
      calls.push("client.verify");
      this.lastVerifiedUserId = userId;
      return this.verifyResults.length ? this.verifyResults.shift() : this.verifyResult;
    },
    async checkContactKeyTransparency(userId) {
      calls.push("client.transparency");
      this.lastTransparencyUserId = userId;
      return this.transparencyOutcome;
    },
    async confirmSafetyNumber(confirmation) {
      calls.push("client.confirmSafetyNumber");
      this.lastConfirmation = confirmation;
    },
    async send(peerUid, content, options = {}) {
      calls.push("client.send");
      this.lastSend = { peerUid, content, options };
      return {
        messageId: "outgoing-message-1",
        clientMessageId: options.clientMessageId,
        clientTimestamp: 1766400000000,
        recipientDeviceCount: 1
      };
    },
    async stop() {
      calls.push("client.stop");
    }
  };
}

function fixture(overrides = {}) {
  const calls = [];
  const storage = {
    async close() {
      calls.push("storage.close");
    }
  };
  const client = makeClient(calls);
  const history = makeHistory(calls);

  const e2ee = createCommunicationE2EE({
    environment: env,
    async createHistory() {
      calls.push("history.create");
      return history;
    },
    async createStore() {
      calls.push("store.create");
      return storage;
    },
    async createClient(options) {
      calls.push("client.create");
      assert.equal(options.identity.userId, "owner-uid");
      assert.equal("deviceId" in options.identity, false);
      assert.equal(options.storage, storage);
      return client;
    },
    async resolvePeerAccountAddress({ client: resolvedClient, peerUid, userId }) {
      calls.push("peer.resolve");
      assert.equal(resolvedClient, client);
      assert.equal(peerUid, "manager-uid");
      assert.equal(userId, "owner-uid");
      return MANAGER_ACI;
    },
    ...overrides
  });

  return { e2ee, calls, storage, client, history };
}

function openOwner(e2ee, overrides = {}) {
  return e2ee.open({
    userId: "owner-uid",
    role: "owner",
    peerUid: "manager-uid",
    onMessage: async () => {},
    ...overrides
  });
}

function envelope(overrides = {}) {
  return {
    messageId: "message-1",
    sessionId: "session-1",
    senderId: MANAGER_ACI,
    senderDeviceId: 7,
    conversationId: "private",
    content: JSON.stringify({
      v: 1,
      type: "text",
      text: "Hello Owner"
    }),
    timestamp: 1766400000000,
    receivedAt: 1766400001000,
    isGroup: false,
    arrivedSealed: false,
    ...overrides
  };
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

await test("Owner can initialize and reports SDK status", async () => {
  const { e2ee } = fixture();
  const result = await openOwner(e2ee);

  assert.equal(result.initialized, true);
  assert.equal(result.role, "owner");
  assert.equal(result.peerUid, "manager-uid");
  assert.equal(result.deviceId, 42);
  assert.equal(result.relayState, "connected");
  assert.equal(result.relayConnected, true);
  assert.equal(result.syncStatus, "synced");

  await e2ee.close();
});

await test("Outgoing text is relayed before encrypted history persistence", async () => {
  const { e2ee, client, calls, history } = fixture();
  await openOwner(e2ee);

  const result = await e2ee.sendText("Hello Manager", {
    clientMessageId: "logical-send-1"
  });

  assert.equal(client.lastSend.peerUid, MANAGER_ACI);
  assert.deepEqual(
    JSON.parse(client.lastSend.content),
    { v: 1, type: "text", text: "Hello Manager" }
  );
  assert.equal(client.lastSend.options.clientMessageId, "logical-send-1");
  assert.equal(result.message.id, "outgoing-message-1");
  assert.equal(result.message.direction, "outgoing");
  assert.equal(result.message.senderRole, "owner");
  assert.equal(history.messages.size, 1);
  assert.ok(calls.indexOf("client.send") < calls.lastIndexOf("history.save"));

  await e2ee.close();
});

await test("Relay send failure does not save plaintext or history", async () => {
  const { e2ee, client, history } = fixture();
  await openOwner(e2ee);

  client.send = async () => {
    throw new Error("simulated relay failure");
  };

  await assert.rejects(
    e2ee.sendText("Not accepted", { clientMessageId: "logical-fail-1" }),
    error => error.code === "E2EE_SEND_FAILED" &&
      error.clientMessageId === "logical-fail-1"
  );

  assert.equal(history.messages.size, 0);
  await e2ee.close();
});

await test("Accepted outgoing message can retry local save without resending", async () => {
  const { e2ee, client, history, calls } = fixture();
  await openOwner(e2ee);

  history.failNextSave = true;

  await assert.rejects(
    e2ee.sendText("Accepted once", { clientMessageId: "logical-retry-1" }),
    error => error.code === "E2EE_LOCAL_HISTORY_SAVE_FAILED" &&
      error.relayAccepted === true
  );

  const sendsBeforeRetry = calls.filter(x => x === "client.send").length;
  const result = await e2ee.retrySaveOutgoing("logical-retry-1");
  const sendsAfterRetry = calls.filter(x => x === "client.send").length;

  assert.equal(sendsBeforeRetry, 1);
  assert.equal(sendsAfterRetry, 1);
  assert.equal(result.message.id, "outgoing-message-1");
  assert.equal(history.messages.size, 1);

  await e2ee.close();
});

await test("Identity lock blocks retrying an accepted outgoing local save", async () => {
  const { e2ee, client, history, calls } = fixture();
  await openOwner(e2ee);
  history.failNextSave = true;

  await assert.rejects(
    e2ee.sendText("Accepted before identity change", {
      clientMessageId: "identity-retry-1"
    }),
    error => error.code === "E2EE_LOCAL_HISTORY_SAVE_FAILED" &&
      error.relayAccepted === true
  );

  const savesBeforeLock = calls.filter(x => x === "history.save").length;
  client.hooks.get("onIdentityChanged")({
    userId: MANAGER_ACI,
    identityType: "aci",
    status: "CHANGED"
  });

  await assert.rejects(
    e2ee.retrySaveOutgoing("identity-retry-1"),
    error => error.code === "E2EE_IDENTITY_CHANGED"
  );

  assert.equal(
    calls.filter(x => x === "history.save").length,
    savesBeforeLock
  );
  assert.equal(history.messages.size, 0);
  assert.equal(calls.filter(x => x === "client.send").length, 1);
  await e2ee.close();
});

await test("Manager can initialize a local E2EE client", async () => {
  const managerClient = makeClient();
  managerClient.deviceId = 7;
  managerClient.relayConnectionState = {
    state: "connecting",
    since: 2
  };

  const { e2ee } = fixture({
    async createClient(options) {
      assert.equal(options.identity.userId, "manager-uid");
      return managerClient;
    }
  });

  const result = await e2ee.open({
    userId: "manager-uid",
    role: "manager",
    peerUid: "owner-uid",
    onMessage: async () => {}
  });

  assert.equal(result.initialized, true);
  assert.equal(result.role, "manager");
  assert.equal(result.peerUid, "owner-uid");
  assert.equal(result.deviceId, 7);
  assert.equal(result.relayState, "connecting");
  assert.equal(result.relayConnected, false);

  await e2ee.close();
});

await test("Relay reconnecting is not reported as connected", async () => {
  const { e2ee, client } = fixture();
  await openOwner(e2ee);

  client.relayConnectionState = {
    state: "reconnecting",
    since: 3
  };

  assert.equal(e2ee.status().relayState, "reconnecting");
  assert.equal(e2ee.status().relayConnected, false);

  await e2ee.close();
});

await test("Relay state changes are delivered and unsubscribed on close", async () => {
  const states = [];
  const { e2ee, client } = fixture();

  await openOwner(e2ee, {
    onRelayState(state) {
      states.push(state.state);
    }
  });

  assert.deepEqual(states, ["connected"]);
  assert.equal(typeof client.relayListener, "function");

  client.relayConnectionState = {
    state: "reconnecting",
    since: 10
  };
  client.relayListener(client.relayConnectionState);

  assert.deepEqual(states, ["connected", "reconnecting"]);

  await e2ee.close();

  assert.equal(client.relayListener, null);
  assert.equal(e2ee.status().initialized, false);
});

await test("Relay state callback errors do not interrupt E2EE initialization", async () => {
  const { e2ee } = fixture();

  const result = await openOwner(e2ee, {
    onRelayState() {
      throw new Error("simulated UI callback failure");
    }
  });

  assert.equal(result.initialized, true);
  await e2ee.close();
});

await test("Other roles are denied", async () => {
  const { e2ee } = fixture();

  await assert.rejects(
    e2ee.open({
      userId: "employee-uid",
      role: "employee"
    }),
    /Owner or Manager only/
  );
});

await test("Missing authenticated UID is denied", async () => {
  const { e2ee } = fixture();

  await assert.rejects(
    e2ee.open({
      userId: "",
      role: "owner"
    }),
    /valid authenticated user ID/
  );
});

await test("Insecure browser context is denied", async () => {
  const insecure = createCommunicationE2EE({
    environment: { ...env, isSecureContext: false },
    createHistory: async () => makeHistory(),
    createStore: async () => ({}),
    createClient: async () => ({})
  });

  await assert.rejects(
    insecure.open({
      userId: "owner-uid",
      role: "owner",
      peerUid: "manager-uid",
      onMessage: async () => {}
    }),
    /secure browser context/
  );
});

await test("Same account reuses its active session", async () => {
  const { e2ee, calls } = fixture();

  await openOwner(e2ee);
  await openOwner(e2ee);

  assert.equal(
    calls.filter(x => x === "store.create").length,
    1
  );

  await e2ee.close();
});

await test("Different account cannot reuse active session", async () => {
  const { e2ee } = fixture();

  await openOwner(e2ee);

  await assert.rejects(
    e2ee.open({
      userId: "manager-uid",
      role: "manager",
      peerUid: "owner-uid",
      onMessage: async () => {}
    }),
    /Another account/
  );

  await e2ee.close();
});

await test("Close stops client and closes local storage", async () => {
  const { e2ee, calls } = fixture();

  await openOwner(e2ee);
  await e2ee.close();

  assert.deepEqual(
    calls.slice(-4),
    ["relay.unsubscribe", "client.stop", "storage.close", "history.close"]
  );
  assert.equal(e2ee.status().initialized, false);
});

await test("Initialization failure closes created storage", async () => {
  const calls = [];

  const e2ee = createCommunicationE2EE({
    environment: env,
    createHistory: async () => makeHistory(calls),
    createStore: async () => ({
      async close() {
        calls.push("storage.close");
      }
    }),
    resolvePeerAccountAddress: async () => MANAGER_ACI,
    createClient: async () => {
      throw new Error("simulated initialization failure");
    }
  });

  await assert.rejects(
    e2ee.open({
      userId: "owner-uid",
      role: "owner",
      peerUid: "manager-uid",
      onMessage: async () => {}
    }),
    /simulated initialization failure/
  );

  assert.ok(calls.includes("storage.close"));
  assert.ok(calls.includes("history.close"));
  assert.equal(e2ee.status().initialized, false);
});

await test("Incoming hook is registered before relay subscription", async () => {
  const { e2ee, calls } = fixture();

  await openOwner(e2ee);

  const hookIndex = calls.indexOf(
    "hook.register:onMessageDecrypted"
  );
  const relayIndex = calls.indexOf("relay.start");

  assert.ok(hookIndex >= 0);
  assert.ok(relayIndex > hookIndex);

  await e2ee.close();
});

await test("Valid trusted incoming message is sanitized and delivered", async () => {
  const received = [];
  const { e2ee, client } = fixture();

  await openOwner(e2ee, {
    async onMessage(message) {
      received.push(message);
    }
  });

  await client.hook(envelope());

  assert.equal(received.length, 1);
  assert.equal(received[0].id, "message-1");
  assert.equal(received[0].senderId, "manager-uid");
  assert.equal(received[0].senderRole, "manager");
  assert.equal(received[0].senderDeviceId, 7);
  assert.equal(received[0].text, "Hello Owner");
  assert.equal(
    received[0].createdAt,
    new Date(1766400000000).toISOString()
  );
  assert.equal(Object.isFrozen(received[0]), true);

  await e2ee.close();
});

await test("Incoming message from an untrusted sender is ignored", async () => {
  let delivered = 0;
  const { e2ee, client } = fixture();

  await openOwner(e2ee, {
    async onMessage() {
      delivered++;
    }
  });

  await client.hook(envelope({
    senderId: "unknown-user"
  }));

  assert.equal(delivered, 0);
  await e2ee.close();
});

await test("Incoming group messages are ignored", async () => {
  let delivered = 0;
  const { e2ee, client } = fixture();

  await openOwner(e2ee, {
    async onMessage() {
      delivered++;
    }
  });

  await client.hook(envelope({ isGroup: true }));

  assert.equal(delivered, 0);
  await e2ee.close();
});

await test("Malformed JSON and invalid payload schemas are ignored", async () => {
  let delivered = 0;
  const { e2ee, client } = fixture();

  await openOwner(e2ee, {
    async onMessage() {
      delivered++;
    }
  });

  await client.hook(envelope({
    content: "{invalid-json"
  }));

  await client.hook(envelope({
    messageId: "message-2",
    content: JSON.stringify({
      v: 1,
      type: "text",
      text: "Valid",
      extra: "unexpected"
    })
  }));

  await client.hook(envelope({
    messageId: "message-3",
    content: JSON.stringify({
      v: 2,
      type: "text",
      text: "Wrong version"
    })
  }));

  assert.equal(delivered, 0);
  await e2ee.close();
});

await test("Duplicate incoming message IDs are delivered only once", async () => {
  let delivered = 0;
  const { e2ee, client } = fixture();

  await openOwner(e2ee, {
    async onMessage() {
      delivered++;
    }
  });

  const message = envelope();

  await client.hook(message);
  await client.hook(message);

  assert.equal(delivered, 1);
  await e2ee.close();
});

await test("Missing trusted peer UID is rejected", async () => {
  const { e2ee } = fixture();

  await assert.rejects(
    e2ee.open({
      userId: "owner-uid",
      role: "owner",
      onMessage: async () => {}
    }),
    /trusted E2EE peer UID/
  );
});

await test("Missing incoming message handler is rejected", async () => {
  const { e2ee } = fixture();

  await assert.rejects(
    e2ee.open({
      userId: "owner-uid",
      role: "owner",
      peerUid: "manager-uid"
    }),
    /incoming message handler/
  );
});

await test("Incoming callback failure does not mark message as delivered", async () => {
  let attempts = 0;
  const { e2ee, client } = fixture();

  await openOwner(e2ee, {
    async onMessage() {
      attempts++;
      if (attempts === 1) {
        throw new Error("simulated persistence failure");
      }
    }
  });

  const message = envelope();

  await assert.rejects(
    client.hook(message),
    /simulated persistence failure/
  );

  await client.hook(message);

  assert.equal(attempts, 2);
  await e2ee.close();
});


await test("Safety number uses trusted peer and does not verify identity by itself", async () => {
  const { e2ee, client } = fixture();
  await openOwner(e2ee);
  const result = await e2ee.getSafetyNumber();
  assert.equal(client.lastVerifiedUserId, MANAGER_ACI);
  assert.equal(result.userId, "manager-uid");
  assert.equal(result.numeric, "1234567890".repeat(6));
  assert.equal(result.trustState, "UNVERIFIED_TOFU");
  assert.equal(e2ee.status().safetyNumberVerified, false);
  await e2ee.close();
});

await test("Invalid safety-number peer identity is rejected", async () => {
  const { e2ee, client } = fixture();
  await openOwner(e2ee);
  client.verifyResult = makeSafetyResult("attacker-uid");
  await assert.rejects(e2ee.getSafetyNumber(), /invalid safety number/);
  await e2ee.close();
});

await test("Invalid safety-number format is rejected", async () => {
  const { e2ee, client } = fixture();
  await openOwner(e2ee);
  client.verifyResult = { ...makeSafetyResult(), numeric: "12345" };
  await assert.rejects(e2ee.getSafetyNumber(), /invalid safety number/);
  await e2ee.close();
});

await test("Transparency failure blocks confirmation", async () => {
  const { e2ee, client } = fixture();
  await openOwner(e2ee);
  await e2ee.getSafetyNumber();
  client.transparencyOutcome = { kind: "unavailable", reason: "not-pinned" };
  await assert.rejects(e2ee.checkPeerKeyTransparency(), /transparency did not pass/);
  await assert.rejects(
    e2ee.confirmPeerSafetyNumber({ comparisonConfirmed: true }),
    /Generate the peer safety number/
  );
  assert.equal(e2ee.status().safetyNumberVerified, false);
  assert.equal(e2ee.status().keyTransparencyKind, "unavailable");
  await e2ee.close();
});

await test("Explicit safety-number comparison is required", async () => {
  const { e2ee, client } = fixture();
  await openOwner(e2ee);
  await e2ee.getSafetyNumber();
  await e2ee.checkPeerKeyTransparency();
  await assert.rejects(
    e2ee.confirmPeerSafetyNumber({ comparisonConfirmed: false }),
    /explicitly compared/
  );
  assert.equal(client.lastConfirmation, undefined);
  await e2ee.close();
});

await test("Confirmation passes exact SDK evidence and requires VERIFIED", async () => {
  const { e2ee, client } = fixture();
  await openOwner(e2ee);
  const initial = makeSafetyResult();
  client.verifyResults = [initial, makeSafetyResult(MANAGER_ACI, "VERIFIED")];
  await e2ee.getSafetyNumber();
  await e2ee.checkPeerKeyTransparency();
  const result = await e2ee.confirmPeerSafetyNumber({ comparisonConfirmed: true });
  assert.equal(client.lastConfirmation, initial.confirmation);
  assert.equal(result.trustState, "VERIFIED");
  assert.equal(result.safetyNumberVerified, true);
  assert.equal(e2ee.status().safetyNumberVerified, true);
  await e2ee.close();
});

await test("Confirmation remains unverified if SDK does not promote trust", async () => {
  const { e2ee, client } = fixture();
  await openOwner(e2ee);
  client.verifyResults = [makeSafetyResult(), makeSafetyResult()];
  await e2ee.getSafetyNumber();
  await e2ee.checkPeerKeyTransparency();
  await assert.rejects(
    e2ee.confirmPeerSafetyNumber({ comparisonConfirmed: true }),
    /did not report the peer identity as VERIFIED/
  );
  assert.equal(e2ee.status().safetyNumberVerified, false);
  await e2ee.close();
});


await test("Identity CHANGED locks session and clears previous trust", async () => {
  const { e2ee, client } = fixture();
  await openOwner(e2ee);
  client.verifyResults = [makeSafetyResult(), makeSafetyResult(MANAGER_ACI, "VERIFIED")];
  await e2ee.getSafetyNumber();
  await e2ee.checkPeerKeyTransparency();
  await e2ee.confirmPeerSafetyNumber({ comparisonConfirmed: true });
  assert.equal(e2ee.status().safetyNumberVerified, true);

  client.hooks.get("onIdentityChanged")({
    userId: MANAGER_ACI, identityType: "aci", status: "CHANGED"
  });

  assert.equal(e2ee.status().identityChangePending, true);
  assert.equal(e2ee.status().identityChangeStatus, "CHANGED");
  assert.equal(e2ee.status().safetyNumberVerified, false);
  assert.equal(e2ee.status().keyTransparencyKind, null);
  await e2ee.close();
});

await test("Identity ROLLBACK locks the trusted peer session", async () => {
  const { e2ee, client } = fixture();
  await openOwner(e2ee);
  client.hooks.get("onIdentityChanged")({
    userId: MANAGER_ACI, identityType: "pni", status: "ROLLBACK"
  });
  assert.equal(e2ee.status().identityChangePending, true);
  assert.equal(e2ee.status().identityChangeStatus, "ROLLBACK");
  await e2ee.close();
});

await test("Untrusted or malformed identity events are ignored", async () => {
  const { e2ee, client } = fixture();
  await openOwner(e2ee);
  const hook = client.hooks.get("onIdentityChanged");
  hook({ userId: "attacker-uid", identityType: "aci", status: "CHANGED" });
  hook({ userId: MANAGER_ACI, identityType: "unknown", status: "CHANGED" });
  hook({ userId: MANAGER_ACI, identityType: "aci", status: "ACCEPTED" });
  hook(null);
  assert.equal(e2ee.status().identityChangePending, false);
  assert.equal(e2ee.status().identityChangeStatus, null);
  await e2ee.close();
});

await test("Identity lock blocks safety, transparency, confirmation and sending", async () => {
  const { e2ee, client, calls } = fixture();
  await openOwner(e2ee);
  client.hooks.get("onIdentityChanged")({
    userId: MANAGER_ACI, identityType: "aci", status: "CHANGED"
  });
  const isIdentityError = error => error.code === "E2EE_IDENTITY_CHANGED";

  await assert.rejects(e2ee.getSafetyNumber(), isIdentityError);
  await assert.rejects(e2ee.checkPeerKeyTransparency(), isIdentityError);
  await assert.rejects(
    e2ee.confirmPeerSafetyNumber({ comparisonConfirmed: true }),
    isIdentityError
  );
  await assert.rejects(
    e2ee.sendText("Blocked message", { clientMessageId: "blocked-1" }),
    isIdentityError
  );
  assert.equal(calls.includes("client.send"), false);
  await e2ee.close();
});

await test("Identity lock rejects incoming messages before UI delivery", async () => {
  let delivered = 0;
  const { e2ee, client } = fixture();
  await openOwner(e2ee, { async onMessage() { delivered++; } });

  client.hooks.get("onIdentityChanged")({
    userId: MANAGER_ACI, identityType: "aci", status: "CHANGED"
  });

  await assert.rejects(
    client.hook(envelope()),
    error => error.code === "E2EE_IDENTITY_CHANGED"
  );
  assert.equal(delivered, 0);
  await e2ee.close();
});

await test("Identity change during safety-number verification rejects stale result", async () => {
  const { e2ee, client } = fixture();
  await openOwner(e2ee);

  client.verify = async userId => {
    client.hooks.get("onIdentityChanged")({
      userId: MANAGER_ACI, identityType: "aci", status: "CHANGED"
    });
    return makeSafetyResult(userId);
  };

  await assert.rejects(
    e2ee.getSafetyNumber(),
    error => error.code === "E2EE_IDENTITY_CHANGED"
  );
  assert.equal(e2ee.status().identityChangePending, true);
  assert.equal(e2ee.status().safetyNumberVerified, false);
  await e2ee.close();
});

console.log("\nE2EE CLIENT TESTS FINISHED");
