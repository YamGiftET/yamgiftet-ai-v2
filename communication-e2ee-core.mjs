export function createCommunicationE2EE({
  createClient,
  createStore,
  createHistory,
  resolvePeerAccountAddress,
  environment = globalThis
}) {
  if (typeof createClient !== "function" ||
      typeof createStore !== "function" ||
      typeof createHistory !== "function" ||
      typeof resolvePeerAccountAddress !== "function") {
    throw new TypeError("E2EE client dependencies are required");
  }

  let active = null;
  let opening = null;
  let closing = null;

  function validate({ userId, role, peerUid, onMessage, onRelayState }) {
    if (!["owner", "manager"].includes(role)) {
      throw new Error("E2EE access denied: Owner or Manager only");
    }
    if (typeof userId !== "string" || !userId.trim()) {
      throw new Error("A valid authenticated user ID is required");
    }
    if (typeof peerUid !== "string" ||
        !peerUid.trim() || peerUid === userId) {
      throw new Error("A valid trusted E2EE peer UID is required");
    }
    if (typeof onMessage !== "function") {
      throw new Error("An E2EE incoming message handler is required");
    }
    if (onRelayState !== undefined && typeof onRelayState !== "function") {
      throw new Error("Relay state handler must be a function");
    }
    if (environment.isSecureContext !== true) {
      throw new Error("E2EE requires a secure browser context");
    }
    if (!environment.indexedDB || !environment.crypto?.subtle) {
      throw new Error("This browser does not support the required secure storage");
    }
  }

  function status() {
    const client = active?.client ?? null;
    const relayState = client?.relayConnectionState?.state ?? "stopped";

    return Object.freeze({
      initialized: Boolean(active),
      userId: active?.userId ?? null,
      role: active?.role ?? null,
      peerUid: active?.peerUid ?? null,
      deviceId: client?.deviceId ?? null,
      relayState,
      relayConnected: relayState === "connected",
      syncStatus: client?.syncStatus ?? null,
      safetyNumberVerified: active?.safetyNumberVerified === true,
      keyTransparencyKind: active?.keyTransparency?.kind ?? null,
      identityChangePending: active?.identityChangePending === true,
      identityChangeStatus: active?.identityChange?.status ?? null
    });
  }

  function identityChangedError() {
    const error = new Error("Peer identity changed; fresh verification is required");
    error.code = "E2EE_IDENTITY_CHANGED";
    return error;
  }

  function assertIdentityTrusted(session) {
    if (session.identityChangePending) throw identityChangedError();
  }

  function createIncomingHandler({
    peerUid,
  peerAccountAddress, role, onMessage, history, persistedIds, pendingIncoming,
    isIdentityBlocked
  }) {
    const seen = new Set();

    return async function onMessageDecrypted(envelope) {
      if (isIdentityBlocked?.()) throw identityChangedError();
      if (!envelope || typeof envelope !== "object") return;
      if (envelope.isGroup === true) return;
      if (envelope.senderId !== peerAccountAddress) return;
      if (typeof envelope.messageId !== "string" ||
          !envelope.messageId.trim()) return;
      if (typeof envelope.content !== "string" ||
          envelope.content.length > 65536) return;
      if (!Number.isFinite(envelope.timestamp)) return;
      if (!Number.isFinite(envelope.senderDeviceId) ||
          envelope.senderDeviceId < 1) return;
      if (seen.has(envelope.messageId)) return;

      let payload;
      try {
        payload = JSON.parse(envelope.content);
      } catch (_) {
        return;
      }

      if (!payload || typeof payload !== "object" ||
          Array.isArray(payload)) return;

      const keys = Object.keys(payload).sort();
      if (keys.length !== 3 ||
          keys[0] !== "text" ||
          keys[1] !== "type" ||
          keys[2] !== "v" ||
          payload.v !== 1 ||
          payload.type !== "text" ||
          typeof payload.text !== "string" ||
          !payload.text.trim() ||
          payload.text.length > 16000) {
        return;
      }

      const message = Object.freeze({
        id: envelope.messageId,
        senderId: peerUid,
        senderRole: role === "owner" ? "manager" : "owner",
        senderDeviceId: envelope.senderDeviceId,
        conversationId:
          typeof envelope.conversationId === "string"
            ? envelope.conversationId
            : null,
        text: payload.text,
        createdAt: new Date(envelope.timestamp).toISOString(),
        receivedAt: Number.isFinite(envelope.receivedAt)
          ? envelope.receivedAt
          : null
      });

      if (persistedIds.has(message.id) && !pendingIncoming.has(message.id)) {
        seen.add(message.id);
        return;
      }

      if (!persistedIds.has(message.id)) {
        const saved = await history.save({
          id: message.id,
          text: message.text,
          senderId: message.senderId,
          senderRole: message.senderRole,
          direction: "incoming",
          createdAt: message.createdAt
        });
        persistedIds.add(message.id);
        if (!saved) {
          seen.add(message.id);
          return;
        }
        pendingIncoming.add(message.id);
      }

      if (isIdentityBlocked?.()) throw identityChangedError();
      await onMessage(message);
      pendingIncoming.delete(message.id);
      seen.add(envelope.messageId);

      if (seen.size > 2000) {
        const oldest = seen.values().next().value;
        seen.delete(oldest);
      }
    };
  }

  async function open({ userId, role, peerUid, onMessage, onRelayState }) {
    validate({ userId, role, peerUid, onMessage, onRelayState });

    if (closing) await closing;

    if (active) {
      if (active.userId !== userId ||
          active.role !== role ||
          active.peerUid !== peerUid) {
        throw new Error("Another account's E2EE session is already open");
      }
      return status();
    }

    if (opening) {
      const pending = opening;
      await pending;
      if (!active ||
          active.userId !== userId ||
          active.role !== role ||
          active.peerUid !== peerUid) {
        throw new Error("A different E2EE account initialization is in progress");
      }
      return status();
    }

    opening = (async () => {
      let storage = null;
      let client = null;
      let history = null;
      let unsubscribeRelayState = null;
      let session = null;

      try {
        history = await createHistory();
        if (!history ||
            typeof history.open !== "function" ||
            typeof history.save !== "function" ||
            typeof history.list !== "function" ||
            typeof history.close !== "function") {
          throw new Error("Encrypted private history is unavailable");
        }
        await history.open({ userId, peerUid });

        const persistedIds = new Set(
          (await history.list()).map((message) => message.id)
        );
        const pendingIncoming = new Set();

        storage = await createStore();
        client = await createClient({
          identity: { userId },
          storage
        });

        if (typeof client.registerHook !== "function" ||
            typeof client.startRelaySubscription !== "function" ||
            typeof client.subscribeRelayConnectionState !== "function") {
          throw new Error("E2EE client does not support required relay features");
        }

        const peerAccountAddress = await resolvePeerAccountAddress({
          client,
          peerUid,
          userId
        });

        if (
          typeof peerAccountAddress !== "string" ||
          !/^[A-Za-z0-9_-]{22}$/.test(peerAccountAddress)
        ) {
          throw new Error("Peer Relay ACI is missing or invalid");
        }

        const incomingHandler = createIncomingHandler({
          peerUid,
        peerAccountAddress,
          role,
          onMessage,
          history,
          persistedIds,
          pendingIncoming,
          isIdentityBlocked: () =>
            Boolean(session && active === session && session.identityChangePending)
        });

        client.registerHook("onMessageDecrypted", incomingHandler);

        active = session = {
          userId,
          role,
          peerUid,
          peerAccountAddress,
          storage,
          client,
          history,
          persistedIds,
          pendingIncoming,
          pendingOutgoing: new Map(),
          safetyNumber: null,
          keyTransparency: null,
          safetyNumberVerified: false,
          identityChangePending: false,
          identityChange: null,
          unsubscribeRelayState: null
        };

        client.registerHook("onIdentityChanged", (event) => {
          if (active !== session || !event || typeof event !== "object") return;
          if (event.userId !== session.peerAccountAddress) return;
          if (!["aci", "pni"].includes(event.identityType)) return;
          if (!["CHANGED", "ROLLBACK"].includes(event.status)) return;

          session.identityChangePending = true;
          session.identityChange = Object.freeze({
            status: event.status,
            identityType: event.identityType,
            ...(typeof event.direction === "string"
              ? { direction: event.direction }
              : {})
          });
          session.safetyNumber = null;
          session.keyTransparency = null;
          session.safetyNumberVerified = false;
        });

        const relayListener = (state) => {
          if (!active ||
              active.userId !== userId ||
              !state ||
              typeof state.state !== "string") return;

          if (typeof onRelayState === "function") {
            const snapshot = Object.freeze({
              state: state.state,
              ...(typeof state.reason === "string"
                ? { reason: state.reason }
                : {}),
              ...(Number.isFinite(state.since)
                ? { since: state.since }
                : {})
            });

            try {
              onRelayState(snapshot);
            } catch (_) {
              // UI callback failures must not interrupt relay processing.
            }
          }
        };

        unsubscribeRelayState =
          client.subscribeRelayConnectionState(relayListener);

        if (typeof unsubscribeRelayState !== "function") {
          throw new Error("E2EE relay subscription did not return an unsubscribe function");
        }

        active.unsubscribeRelayState = unsubscribeRelayState;
        relayListener(client.relayConnectionState);

        client.startRelaySubscription();

        return status();
      } catch (error) {
        if (unsubscribeRelayState) {
          try {
            unsubscribeRelayState();
          } catch (_) {
            // Preserve the original initialization error.
          }
        }

        if (client && typeof client.stop === "function") {
          try {
            await client.stop();
          } catch (_) {
            // Preserve the original initialization error.
          }
        }

        if (storage && typeof storage.close === "function") {
          try {
            await storage.close();
          } catch (_) {
            // Preserve the original initialization error.
          }
        }

        if (history && typeof history.close === "function") {
          try {
            await history.close();
          } catch (_) {
            // Preserve the original initialization error.
          }
        }

        active = null;
        throw error;
      }
    })();

    try {
      return await opening;
    } finally {
      opening = null;
    }
  }

  async function close() {
    if (opening) {
      try {
        await opening;
      } catch (_) {
        return status();
      }
    }

    if (closing) return closing;
    if (!active) return status();

    const session = active;
    active = null;

    closing = (async () => {
      let stopError = null;

      try {
        session.unsubscribeRelayState?.();
      } catch (error) {
        stopError = error;
      }

      try {
        await session.client.stop();
      } catch (error) {
        if (!stopError) stopError = error;
      }

      try {
        await session.storage.close();
      } catch (error) {
        if (!stopError) stopError = error;
      }

      try {
        await session.history.close();
      } catch (error) {
        if (!stopError) stopError = error;
      }

      if (stopError) throw stopError;
      return status();
    })();

    try {
      return await closing;
    } finally {
      closing = null;
    }
  }

  async function getSafetyNumber() {
    if (!active) throw new Error("E2EE session is not open");

    const session = active;
    assertIdentityTrusted(session);
    if (typeof session.client.verify !== "function") {
      throw new Error("SDK safety-number verification is unavailable");
    }

    session.safetyNumber = null;
    session.keyTransparency = null;
    session.safetyNumberVerified = false;

    const result = await session.client.verify(session.peerAccountAddress);
    assertIdentityTrusted(session);

    if (
      !result ||
      result.userId !== session.peerAccountAddress ||
      typeof result.numeric !== "string" ||
      !/^\d{60}$/.test(result.numeric) ||
      !result.confirmation ||
      result.confirmation.version !== 2 ||
      result.confirmation.userId !== session.peerAccountAddress ||
      !["aci", "pni"].includes(result.confirmation.identityType)
    ) {
      throw new Error("SDK returned an invalid safety number");
    }

    if (active !== session) {
      throw new Error("E2EE session changed during safety-number generation");
    }

    session.safetyNumber = result;
    return Object.freeze({
      userId: session.peerUid,
      numeric: result.numeric,
      trustState: result.trustState ?? null
    });
  }

  async function checkPeerKeyTransparency() {
    if (!active) throw new Error("E2EE session is not open");

    const session = active;
    assertIdentityTrusted(session);
    if (!session.safetyNumber) {
      throw new Error("Generate the peer safety number before checking transparency");
    }
    if (typeof session.client.checkContactKeyTransparency !== "function") {
      throw new Error("SDK key-transparency check is unavailable");
    }

    session.keyTransparency = null;
    session.safetyNumberVerified = false;

    const outcome = await session.client.checkContactKeyTransparency(session.peerAccountAddress);
    assertIdentityTrusted(session);

    if (
      !outcome ||
      !["pass", "failure", "not-logged", "unavailable"].includes(outcome.kind)
    ) {
      throw new Error("SDK returned an invalid key-transparency result");
    }

    if (active !== session) {
      throw new Error("E2EE session changed during key-transparency check");
    }

    session.keyTransparency = Object.freeze({
      kind: outcome.kind,
      ...(outcome.kind === "unavailable" && typeof outcome.reason === "string"
        ? { reason: outcome.reason }
        : {}),
      ...(outcome.kind === "failure" && typeof outcome.error?.code === "string"
        ? { errorCode: outcome.error.code }
        : {})
    });

    if (outcome.kind !== "pass") {
      session.safetyNumber = null;
      throw new Error("Peer key transparency did not pass");
    }

    return session.keyTransparency;
  }

  async function confirmPeerSafetyNumber({ comparisonConfirmed } = {}) {
    if (!active) throw new Error("E2EE session is not open");

    const session = active;
    assertIdentityTrusted(session);

    if (comparisonConfirmed !== true) {
      throw new Error("Both devices' safety numbers must be explicitly compared");
    }
    if (!session.safetyNumber) {
      throw new Error("Generate the peer safety number before confirmation");
    }
    if (session.keyTransparency?.kind !== "pass") {
      throw new Error("Peer key transparency must pass before confirmation");
    }
    if (typeof session.client.confirmSafetyNumber !== "function") {
      throw new Error("SDK safety-number confirmation is unavailable");
    }

    const exactConfirmation = session.safetyNumber.confirmation;
    if (
      exactConfirmation.version !== 2 ||
      exactConfirmation.userId !== session.peerAccountAddress
    ) {
      throw new Error("Safety-number confirmation evidence is invalid");
    }

    await session.client.confirmSafetyNumber(exactConfirmation);
    assertIdentityTrusted(session);

    if (active !== session) {
      throw new Error("E2EE session changed during safety-number confirmation");
    }

    const verified = await session.client.verify(session.peerAccountAddress);
    assertIdentityTrusted(session);

    if (active !== session) {
      throw new Error("E2EE session changed during final identity verification");
    }

    if (
      !verified ||
      verified.userId !== session.peerAccountAddress ||
      verified.trustState !== "VERIFIED"
    ) {
      session.safetyNumberVerified = false;
      throw new Error("SDK did not report the peer identity as VERIFIED");
    }

    session.safetyNumberVerified = true;
    return Object.freeze({
      userId: session.peerUid,
      trustState: verified.trustState,
      safetyNumberVerified: true
    });
  }

  async function sendText(text, { clientMessageId } = {}) {
    if (!active) throw new Error("E2EE session is not open");
    if (typeof text !== "string" || !text.trim() || text.length > 16000) {
      throw new TypeError("Message text must contain 1 to 16000 characters");
    }
    if (typeof active.client.send !== "function") {
      throw new Error("E2EE client does not support encrypted sending");
    }

    const session = active;
    assertIdentityTrusted(session);
    const logicalId = clientMessageId ?? environment.crypto?.randomUUID?.();
    if (typeof logicalId !== "string" || !logicalId.trim()) {
      throw new Error("A secure outgoing message ID could not be created");
    }

    let result;
    try {
      result = await session.client.send(
        session.peerAccountAddress,
        JSON.stringify({ v: 1, type: "text", text }),
        { clientMessageId: logicalId }
      );
    } catch (cause) {
      if (session.identityChangePending) {
        const error = identityChangedError();
        error.clientMessageId = logicalId;
        throw error;
      }
      const error = new Error("Encrypted message send failed", { cause });
      error.code = "E2EE_SEND_FAILED";
      error.clientMessageId = logicalId;
      throw error;
    }

    if (session.identityChangePending) {
      const error = identityChangedError();
      error.clientMessageId = logicalId;
      error.relayAccepted = true;
      throw error;
    }

    if (!result ||
        typeof result.messageId !== "string" ||
        !result.messageId ||
        !Number.isFinite(result.clientTimestamp)) {
      const error = new Error("Relay returned an invalid send result");
      error.code = "E2EE_INVALID_SEND_RESULT";
      error.clientMessageId = logicalId;
      throw error;
    }

    const record = {
      id: result.messageId,
      text,
      senderId: session.userId,
      senderRole: session.role,
      direction: "outgoing",
      createdAt: new Date(result.clientTimestamp).toISOString()
    };

    try {
      await session.history.save(record);
      session.persistedIds.add(record.id);
    } catch (cause) {
      session.pendingOutgoing.set(logicalId, { record, result });
      const error = new Error(
        "Relay accepted message but encrypted local history save failed",
        { cause }
      );
      error.code = "E2EE_LOCAL_HISTORY_SAVE_FAILED";
      error.clientMessageId = logicalId;
      error.relayAccepted = true;
      throw error;
    }

    if (session.identityChangePending) {
      const error = identityChangedError();
      error.clientMessageId = logicalId;
      error.relayAccepted = true;
      throw error;
    }

    return Object.freeze({
      ...result,
      clientMessageId: result.clientMessageId ?? logicalId,
      message: Object.freeze(record)
    });
  }

  async function retrySaveOutgoing(clientMessageId) {
    if (!active) throw new Error("E2EE session is not open");
    assertIdentityTrusted(active);
    const pending = active.pendingOutgoing.get(clientMessageId);
    if (!pending) throw new Error("No pending local history save exists");

    await active.history.save(pending.record);
    active.persistedIds.add(pending.record.id);
    active.pendingOutgoing.delete(clientMessageId);

    return Object.freeze({
      ...pending.result,
      clientMessageId: pending.result.clientMessageId ?? clientMessageId,
      message: Object.freeze(pending.record)
    });
  }

  async function listHistory() {
    if (!active) throw new Error("E2EE session is not open");
    return active.history.list();
  }

  return Object.freeze({
    open,
    close,
    status,
    getSafetyNumber,
    checkPeerKeyTransparency,
    confirmPeerSafetyNumber,
    sendText,
    retrySaveOutgoing,
    listHistory
  });
}
