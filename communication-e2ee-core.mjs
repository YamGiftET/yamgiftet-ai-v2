export function createCommunicationE2EE({
  createClient,
  createStore,
  environment = globalThis
}) {
  if (typeof createClient !== "function" || typeof createStore !== "function") {
    throw new TypeError("E2EE client dependencies are required");
  }

  let active = null;
  let opening = null;
  let closing = null;

  function validate({ userId, role }) {
    if (!["owner", "manager"].includes(role)) {
      throw new Error("E2EE access denied: Owner or Manager only");
    }
    if (typeof userId !== "string" || !userId.trim()) {
      throw new Error("A valid authenticated user ID is required");
    }
    if (environment.isSecureContext !== true) {
      throw new Error("E2EE requires a secure browser context");
    }
    if (!environment.indexedDB || !environment.crypto?.subtle) {
      throw new Error("This browser does not support the required secure storage");
    }
  }

  function status() {
    return Object.freeze({
      initialized: Boolean(active),
      userId: active?.userId ?? null,
      role: active?.role ?? null,
      deviceId: active ? 1 : null,
      relayConnected: false
    });
  }

  async function open({ userId, role }) {
    validate({ userId, role });

    if (closing) await closing;

    if (active) {
      if (active.userId !== userId || active.role !== role) {
        throw new Error("Another account's E2EE session is already open");
      }
      return status();
    }

    if (opening) {
      const pending = opening;
      await pending;
      if (!active || active.userId !== userId || active.role !== role) {
        throw new Error("A different E2EE account initialization is in progress");
      }
      return status();
    }

    opening = (async () => {
      let storage = null;
      try {
        storage = await createStore();
        const client = await createClient({
          identity: { userId, deviceId: 1 },
          storage
        });

        active = { userId, role, storage, client };
        return status();
      } catch (error) {
        if (storage && typeof storage.close === "function") {
          try {
            await storage.close();
          } catch (_) {
            // Preserve the original initialization error.
          }
        }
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
        await session.client.stop();
      } catch (error) {
        stopError = error;
      }

      try {
        await session.storage.close();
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

  return Object.freeze({ open, close, status });
}
