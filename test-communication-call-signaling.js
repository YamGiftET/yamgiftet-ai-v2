"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const EventEmitter = require("node:events");

const {
  EVENTS,
  createCommunicationCallSignaling
} = require("./communication-call-signaling");

class FakeSocket extends EventEmitter {
  constructor(id, user) {
    super();
    this.id = id;
    this.data = { user };
    this.connected = true;
    this.disconnected = false;
    this.sent = [];
  }

  emit(event, ...args) {
    if (
      event.startsWith("communication:") &&
      !event.includes(":incoming") &&
      !event.includes(":accepted") &&
      !event.includes(":rejected") &&
      !event.includes(":ended") &&
      !event.includes(":signal:")
    ) {
      return super.emit(event, ...args);
    }

    this.sent.push({ event, payload: args[0] });
    return super.emit(event, ...args);
  }

  disconnect() {
    this.disconnected = true;
    this.connected = false;
    super.emit("disconnect");
  }
}

class FakeIO extends EventEmitter {
  constructor() {
    super();
    this.sockets = { sockets: new Map() };
  }

  addSocket(socket) {
    this.sockets.sockets.set(socket.id, socket);
    this.emit("connection", socket);
    return socket;
  }
}

function setup() {
  const io = new FakeIO();
  const records = new Map();
  const db = {
    collection(name) {
      if (name !== "communicationCallHistory") throw new Error("UNEXPECTED_COLLECTION");
      return {
        doc(id) {
          return {
            async set(data) { records.set(id, { ...data }); },
            async update(data) {
              if (!records.has(id)) throw new Error("HISTORY_RECORD_NOT_FOUND");
              records.set(id, { ...records.get(id), ...data });
            }
          };
        }
      };
    }
  };
  const service = createCommunicationCallSignaling({
    io,
    db,
    serverTimestamp: () => new Date(),
    ownerUid: "owner-1",
    resolveManager: async () => ({
      uid: "manager-1",
      role: "manager",
      disabled: false
    })
  });

  const owner = io.addSocket(
    new FakeSocket("owner-socket", {
      uid: "owner-1",
      role: "owner"
    })
  );

  const manager = io.addSocket(
    new FakeSocket("manager-socket", {
      uid: "manager-1",
      role: "manager"
    })
  );

  return { io, owner, manager, service, records };
}

function request(socket, event, payload) {
  return new Promise(resolve => {
    socket.emit(event, payload, resolve);
  });
}

test("requires Socket.IO and trusted Manager resolver", () => {
  assert.throws(
    () => createCommunicationCallSignaling({
      ownerUid: "owner-1",
      resolveManager: async () => null
    }),
    /COMMUNICATION_CALL_IO_REQUIRED/
  );

  assert.throws(
    () => createCommunicationCallSignaling({
      io: new FakeIO()
    }),
    /COMMUNICATION_CALL_MANAGER_RESOLVER_REQUIRED/
  );
});

test("rejects unauthorized socket identities", () => {
  const io = new FakeIO();

  createCommunicationCallSignaling({
    io,
    ownerUid: "owner-1",
    resolveManager: async () => null
  });

  const socket = io.addSocket(
    new FakeSocket("employee-socket", {
      uid: "employee-1",
      role: "employee"
    })
  );

  assert.equal(socket.disconnected, true);
});

test("fails safely when no active Manager is configured", async () => {
  const io = new FakeIO();
  createCommunicationCallSignaling({
    io,
    ownerUid: "owner-1",
    resolveManager: async () => null
  });

  const owner = io.addSocket(
    new FakeSocket("owner-socket", {
      uid: "owner-1",
      role: "owner"
    })
  );

  const result = await request(owner, EVENTS.initiate, {
    mediaType: "audio"
  });

  assert.deepEqual(result, {
    success: false,
    error: "COMMUNICATION_CALL_MANAGER_UNAVAILABLE"
  });
});

test("rejects invalid media type", async () => {
  const { owner } = setup();

  const result = await request(owner, EVENTS.initiate, {
    mediaType: "text"
  });

  assert.equal(result.success, false);
  assert.equal(
    result.error,
    "COMMUNICATION_CALL_MEDIA_TYPE_INVALID"
  );
});

test("Owner can initiate a video call to the trusted Manager", async () => {
  const { owner, manager, service, records } = setup();

  const result = await request(owner, EVENTS.initiate, {
    mediaType: "video",
    targetUid: "attacker-controlled-uid"
  });

  assert.equal(result.success, true);
  assert.equal(typeof result.callId, "string");
  assert.equal(service.getActiveCall().mediaType, "video");

  const history = records.get(result.callId);
  assert.ok(history, "call history record must be created");
  assert.equal(history.callId, result.callId);
  assert.equal(history.mediaType, "video");
  assert.equal(history.callerUid, "owner-1");
  assert.equal(history.receiverUid, "manager-1");
  assert.equal(history.status, "ringing");
  assert.equal(history.deletedAt, null);
  assert.equal("callerSocketId" in history, false);
  assert.equal("receiverSocketId" in history, false);

  const incoming = manager.sent.find(
    item => item.event === EVENTS.incoming
  );

  assert.ok(incoming);
  assert.equal(incoming.payload.callId, result.callId);
  assert.equal(incoming.payload.mediaType, "video");
  assert.equal(incoming.payload.callerRole, "owner");
  assert.equal(incoming.payload.targetUid, undefined);
});

test("rejects a second call while another call is active", async () => {
  const { owner } = setup();

  const first = await request(owner, EVENTS.initiate, {
    mediaType: "audio"
  });

  const second = await request(owner, EVENTS.initiate, {
    mediaType: "video"
  });

  assert.equal(first.success, true);
  assert.equal(second.success, false);
  assert.equal(second.error, "COMMUNICATION_CALL_BUSY");
});

test("only the selected receiver can accept the call", async () => {
  const { io, owner, manager, records } = setup();

  const attacker = io.addSocket(
    new FakeSocket("attacker-socket", {
      uid: "manager-2",
      role: "manager"
    })
  );

  const call = await request(owner, EVENTS.initiate, {
    mediaType: "audio"
  });

  const denied = await request(attacker, EVENTS.accept, {
    callId: call.callId
  });

  assert.equal(denied.success, false);
  assert.equal(denied.error, "COMMUNICATION_CALL_NOT_AVAILABLE");

  const accepted = await request(manager, EVENTS.accept, {
    callId: call.callId
  });

  assert.equal(accepted.success, true);

  const history = records.get(call.callId);
  assert.equal(history.status, "accepted");
  assert.ok(history.acceptedAt);

  assert.ok(
    owner.sent.some(item => item.event === EVENTS.accepted)
  );
});

test("relays offer only between accepted call participants", async () => {
  const { owner, manager } = setup();

  const call = await request(owner, EVENTS.initiate, {
    mediaType: "video"
  });

  const beforeAccept = await request(owner, EVENTS.offer, {
    callId: call.callId,
    signal: { type: "offer", sdp: "test-sdp" }
  });

  assert.equal(beforeAccept.success, false);

  await request(manager, EVENTS.accept, {
    callId: call.callId
  });

  const result = await request(owner, EVENTS.offer, {
    callId: call.callId,
    signal: { type: "offer", sdp: "test-sdp" }
  });

  assert.equal(result.success, true);

  assert.ok(
    manager.sent.some(item => item.event === EVENTS.signalOffer)
  );
});

test("rejects oversized signaling payloads", async () => {
  const { owner, manager } = setup();

  const call = await request(owner, EVENTS.initiate, {
    mediaType: "audio"
  });

  await request(manager, EVENTS.accept, {
    callId: call.callId
  });

  const result = await request(owner, EVENTS.offer, {
    callId: call.callId,
    signal: { sdp: "x".repeat(70000) }
  });

  assert.equal(result.success, false);
  assert.equal(result.error, "COMMUNICATION_CALL_SIGNAL_INVALID");
});

test("rejects call actions from unrelated sockets", async () => {
  const { io, owner } = setup();

  const attacker = io.addSocket(
    new FakeSocket("attacker-socket", {
      uid: "other-user",
      role: "manager"
    })
  );

  const call = await request(owner, EVENTS.initiate, {
    mediaType: "audio"
  });

  const result = await request(attacker, EVENTS.end, {
    callId: call.callId
  });

  assert.equal(result.success, false);
  assert.equal(result.error, "COMMUNICATION_CALL_NOT_AVAILABLE");
});

test("receiver can reject and clear a ringing call", async () => {
  const { owner, manager, service, records } = setup();

  const call = await request(owner, EVENTS.initiate, {
    mediaType: "audio"
  });

  const result = await request(manager, EVENTS.reject, {
    callId: call.callId
  });

  assert.equal(result.success, true);
  assert.equal(service.getActiveCall(), null);
  assert.equal(records.get(call.callId).status, "rejected");
  assert.ok(records.get(call.callId).endedAt);

  assert.ok(
    owner.sent.some(item => item.event === EVENTS.rejected)
  );
});

test("participant disconnect clears the active call", async () => {
  const { owner, service } = setup();

  const call = await request(owner, EVENTS.initiate, {
    mediaType: "audio"
  });

  assert.equal(call.success, true);

  owner.disconnect();

  await new Promise(resolve => setImmediate(resolve));
  assert.equal(service.getActiveCall(), null);
});
