"use strict";

const crypto = require("crypto");

const EVENTS = Object.freeze({
  initiate: "communication:call:initiate",
  incoming: "communication:call:incoming",
  accept: "communication:call:accept",
  accepted: "communication:call:accepted",
  reject: "communication:call:reject",
  rejected: "communication:call:rejected",
  end: "communication:call:end",
  ended: "communication:call:ended",
  offer: "communication:call:offer",
  answer: "communication:call:answer",
  ice: "communication:call:ice",
  signalOffer: "communication:call:signal:offer",
  signalAnswer: "communication:call:signal:answer",
  signalIce: "communication:call:signal:ice"
});

const MAX_SIGNAL_BYTES = 65536;

function createCommunicationCallSignaling({
  io,
  db,
  serverTimestamp = () => new Date(),
  ownerUid,
  resolveManager,
  ringTimeoutMs = 30000,
  maxCallDurationMs = 7200000
} = {}) {
  if (!io || typeof io.on !== "function") {
    throw new Error("COMMUNICATION_CALL_IO_REQUIRED");
  }
  if (typeof resolveManager !== "function") {
    throw new Error("COMMUNICATION_CALL_MANAGER_RESOLVER_REQUIRED");
  }

  let activeCall = null;

  function ack(fn, result) {
    if (typeof fn === "function") fn(result);
  }

  function historyRef(callId) {
    if (!db || typeof db.collection !== "function") {
      throw new Error("COMMUNICATION_CALL_HISTORY_DATABASE_REQUIRED");
    }
    return db.collection("communicationCallHistory").doc(callId);
  }

  function findUserSockets(uid) {
    const sockets = io.sockets && io.sockets.sockets;
    if (!sockets || typeof sockets.values !== "function") return [];
    return Array.from(sockets.values()).filter(candidate =>
      candidate && candidate.connected !== false &&
      candidate.data && candidate.data.user &&
      candidate.data.user.uid === uid
    );
  }

  function emitTo(socketId, event, payload) {
    const sockets = io.sockets && io.sockets.sockets;
    const target = sockets && sockets.get(socketId);
    if (target) target.emit(event, payload);
  }

  async function clearCall(reason, notify = true, force = false) {
    if (!activeCall) return;

    const call = activeCall;
    const endedAtMs = Date.now();

    try {
      await historyRef(call.callId).update({
        status: reason,
        endedAt: serverTimestamp(),
        durationMs: call.accepted && call.acceptedAtMs
          ? Math.max(0, endedAtMs - call.acceptedAtMs)
          : 0
      });
    } catch (error) {
      if (!force) throw error;
      console.error("COMMUNICATION_CALL_HISTORY_FINALIZE_FAILED");
    }

    if (activeCall !== call) return;

    activeCall = null;
    if (call.ringTimer) clearTimeout(call.ringTimer);
    if (call.durationTimer) clearTimeout(call.durationTimer);

    if (notify) {
      const payload = { callId: call.callId, reason };
      emitTo(call.callerSocketId, EVENTS.ended, payload);
      if (call.receiverSocketId) {
        emitTo(call.receiverSocketId, EVENTS.ended, payload);
      }
    }
  }

  function getCallParticipant(socket, callId) {
    if (!activeCall || activeCall.callId !== callId) return null;

    if (socket.id === activeCall.callerSocketId) {
      return { call: activeCall, otherSocketId: activeCall.receiverSocketId };
    }
    if (activeCall.accepted && socket.id === activeCall.receiverSocketId) {
      return { call: activeCall, otherSocketId: activeCall.callerSocketId };
    }
    return null;
  }

  function validSignal(value) {
    if (!value || typeof value !== "object") return false;
    try {
      return Buffer.byteLength(JSON.stringify(value), "utf8") <= MAX_SIGNAL_BYTES;
    } catch (_) {
      return false;
    }
  }

  io.on("connection", socket => {
    const user = socket.data && socket.data.user;
    if (
      !user || typeof user.uid !== "string" ||
      !["owner", "manager"].includes(user.role)
    ) {
      socket.disconnect(true);
      return;
    }

    let eventCount = 0;
    let eventWindowStart = Date.now();

    function rateAllowed() {
      const now = Date.now();
      if (now - eventWindowStart >= 10000) {
        eventWindowStart = now;
        eventCount = 0;
      }
      eventCount += 1;
      return eventCount <= 30;
    }

    socket.on(EVENTS.initiate, async (payload, acknowledge) => {
      if (!rateAllowed()) {
        return ack(acknowledge, { success: false, error: "COMMUNICATION_CALL_RATE_LIMITED" });
      }

      try {
        if (activeCall) {
          return ack(acknowledge, { success: false, error: "COMMUNICATION_CALL_BUSY" });
        }

        const mediaType = payload && payload.mediaType;
        if (!["audio", "video"].includes(mediaType)) {
          return ack(acknowledge, { success: false, error: "COMMUNICATION_CALL_MEDIA_TYPE_INVALID" });
        }
        if (typeof ownerUid !== "string" || !ownerUid) {
          return ack(acknowledge, { success: false, error: "COMMUNICATION_CALL_OWNER_UNAVAILABLE" });
        }

        const manager = await resolveManager();
        if (
          !manager || typeof manager.uid !== "string" || !manager.uid ||
          manager.role !== "manager" || manager.disabled === true
        ) {
          return ack(acknowledge, { success: false, error: "COMMUNICATION_CALL_MANAGER_UNAVAILABLE" });
        }

        let recipientUid;
        if (user.role === "owner" && user.uid === ownerUid) {
          recipientUid = manager.uid;
        } else if (user.role === "manager" && user.uid === manager.uid) {
          recipientUid = ownerUid;
        } else {
          return ack(acknowledge, { success: false, error: "COMMUNICATION_CALL_IDENTITY_NOT_ALLOWED" });
        }

        const recipients = findUserSockets(recipientUid);
        if (!recipients.length) {
          return ack(acknowledge, { success: false, error: "COMMUNICATION_CALL_RECIPIENT_OFFLINE" });
        }

        const callId = crypto.randomUUID();
        const recipient = recipients[0];
        const startedAtMs = Date.now();

        const call = {
          callId,
          mediaType,
          callerUid: user.uid,
          callerRole: user.role,
          callerSocketId: socket.id,
          receiverUid: recipientUid,
          receiverSocketId: recipient.id,
          accepted: false,
          acceptedAtMs: null,
          ringTimer: null,
          durationTimer: null
        };

        await historyRef(callId).set({
          callId,
          mediaType,
          callerUid: user.uid,
          callerRole: user.role,
          receiverUid: recipientUid,
          status: "ringing",
          startedAt: serverTimestamp(),
          acceptedAt: null,
          endedAt: null,
          durationMs: 0,
          deletedAt: null
        });

        activeCall = call;
        call.ringTimer = setTimeout(() => {
          clearCall("no_answer", true, true).catch(() => {});
        }, ringTimeoutMs);
        if (call.ringTimer.unref) call.ringTimer.unref();

        recipient.emit(EVENTS.incoming, {
          callId,
          mediaType,
          callerRole: user.role
        });

        return ack(acknowledge, { success: true, callId });
      } catch (_) {
        return ack(acknowledge, {
          success: false,
          error: "COMMUNICATION_CALL_HISTORY_UNAVAILABLE"
        });
      }
    });

    socket.on(EVENTS.accept, async (payload, acknowledge) => {
      if (!rateAllowed()) {
        return ack(acknowledge, { success: false, error: "COMMUNICATION_CALL_RATE_LIMITED" });
      }

      const call = activeCall;
      if (
        !call || call.callId !== (payload && payload.callId) ||
        socket.id !== call.receiverSocketId || call.accepted
      ) {
        return ack(acknowledge, { success: false, error: "COMMUNICATION_CALL_NOT_AVAILABLE" });
      }

      try {
        await historyRef(call.callId).update({
          status: "accepted",
          acceptedAt: serverTimestamp()
        });
      } catch (_) {
        return ack(acknowledge, {
          success: false,
          error: "COMMUNICATION_CALL_HISTORY_UNAVAILABLE"
        });
      }

      if (activeCall !== call) {
        return ack(acknowledge, { success: false, error: "COMMUNICATION_CALL_NOT_AVAILABLE" });
      }

      if (call.ringTimer) clearTimeout(call.ringTimer);
      call.ringTimer = null;
      call.accepted = true;
      call.acceptedAtMs = Date.now();

      call.durationTimer = setTimeout(() => {
        clearCall("maximum_duration", true, true).catch(() => {});
      }, maxCallDurationMs);
      if (call.durationTimer.unref) call.durationTimer.unref();

      emitTo(call.callerSocketId, EVENTS.accepted, {
        callId: call.callId,
        mediaType: call.mediaType
      });
      ack(acknowledge, { success: true, callId: call.callId });
    });

    socket.on(EVENTS.reject, async (payload, acknowledge) => {
      if (!rateAllowed()) {
        return ack(acknowledge, { success: false, error: "COMMUNICATION_CALL_RATE_LIMITED" });
      }

      const call = activeCall;
      if (
        !call || call.callId !== (payload && payload.callId) ||
        socket.id !== call.receiverSocketId || call.accepted
      ) {
        return ack(acknowledge, { success: false, error: "COMMUNICATION_CALL_NOT_AVAILABLE" });
      }

      try {
        await clearCall("rejected", false);
      } catch (_) {
        return ack(acknowledge, {
          success: false,
          error: "COMMUNICATION_CALL_HISTORY_UNAVAILABLE"
        });
      }

      emitTo(call.callerSocketId, EVENTS.rejected, { callId: call.callId });
      ack(acknowledge, { success: true });
    });

    socket.on(EVENTS.end, async (payload, acknowledge) => {
      if (!rateAllowed()) {
        return ack(acknowledge, { success: false, error: "COMMUNICATION_CALL_RATE_LIMITED" });
      }

      const participant = getCallParticipant(socket, payload && payload.callId);
      if (!participant) {
        return ack(acknowledge, { success: false, error: "COMMUNICATION_CALL_NOT_AVAILABLE" });
      }

      try {
        await clearCall("ended");
        ack(acknowledge, { success: true });
      } catch (_) {
        ack(acknowledge, {
          success: false,
          error: "COMMUNICATION_CALL_HISTORY_UNAVAILABLE"
        });
      }
    });

    for (const [event, outgoingEvent] of [
      [EVENTS.offer, EVENTS.signalOffer],
      [EVENTS.answer, EVENTS.signalAnswer],
      [EVENTS.ice, EVENTS.signalIce]
    ]) {
      socket.on(event, (payload, acknowledge) => {
        if (!rateAllowed()) {
          return ack(acknowledge, { success: false, error: "COMMUNICATION_CALL_RATE_LIMITED" });
        }

        const participant = getCallParticipant(socket, payload && payload.callId);
        if (
          !participant || !participant.call.accepted ||
          !validSignal(payload && payload.signal)
        ) {
          return ack(acknowledge, { success: false, error: "COMMUNICATION_CALL_SIGNAL_INVALID" });
        }

        emitTo(participant.otherSocketId, outgoingEvent, {
          callId: participant.call.callId,
          signal: payload.signal
        });
        ack(acknowledge, { success: true });
      });
    }

    socket.on("disconnect", () => {
      if (
        activeCall &&
        (activeCall.callerSocketId === socket.id ||
         activeCall.receiverSocketId === socket.id)
      ) {
        clearCall("participant_disconnected", true, true).catch(() => {});
      }
    });
  });

  return {
    getActiveCall: () => activeCall
      ? {
          callId: activeCall.callId,
          mediaType: activeCall.mediaType,
          accepted: activeCall.accepted
        }
      : null
  };
}

module.exports = {
  EVENTS,
  MAX_SIGNAL_BYTES,
  createCommunicationCallSignaling
};
