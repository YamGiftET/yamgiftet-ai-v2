import { wrap } from "idb";

const DB_NAME = "yamgift-private-history";
const DB_VERSION = 1;
const KEY_STORE = "encryptionKeys";
const MESSAGE_STORE = "encryptedMessages";

function openPrivateHistoryDB(indexedDBProvider, name, version, callbacks = {}) {
  const request = indexedDBProvider.open(name, version);
  const openPromise = wrap(request);

  if (callbacks.upgrade) {
    request.addEventListener("upgradeneeded", event => {
      callbacks.upgrade(
        wrap(request.result),
        event.oldVersion,
        event.newVersion,
        wrap(request.transaction),
        event
      );
    });
  }

  if (callbacks.blocked) {
    request.addEventListener("blocked", event => {
      callbacks.blocked(event.oldVersion, event.newVersion, event);
    });
  }

  return openPromise;
}


function validateIdentity(userId, peerUid) {
  if (
    typeof userId !== "string" || !userId.trim() ||
    typeof peerUid !== "string" || !peerUid.trim() ||
    userId === peerUid
  ) {
    throw new Error("Invalid private history identity");
  }
}

function bytesToHex(bytes) {
  return Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
}

export function createPrivateHistory({
  cryptoProvider = globalThis.crypto,
  indexedDBProvider = globalThis.indexedDB,
  databaseName = DB_NAME
} = {}) {
  if (!cryptoProvider?.subtle || !cryptoProvider?.getRandomValues) {
    throw new Error("WebCrypto is unavailable");
  }

  if (!indexedDBProvider) {
    throw new Error("IndexedDB is unavailable");
  }

  let db = null;
  let sessionId = null;
  let encryptionKey = null;

  async function open({ userId, peerUid }) {
    validateIdentity(userId, peerUid);

    if (db) {
      throw new Error("Private history is already open");
    }

    const identityBytes = new TextEncoder().encode(
      `yamgift-private-history-v1\0${userId}\0${peerUid}`
    );

    const digest = await cryptoProvider.subtle.digest(
      "SHA-256",
      identityBytes
    );

    sessionId = bytesToHex(new Uint8Array(digest));

    db = await openPrivateHistoryDB(indexedDBProvider, databaseName, DB_VERSION, {
      upgrade(database) {
        if (!database.objectStoreNames.contains(KEY_STORE)) {
          database.createObjectStore(KEY_STORE, { keyPath: "id" });
        }

        if (!database.objectStoreNames.contains(MESSAGE_STORE)) {
          const store = database.createObjectStore(
            MESSAGE_STORE,
            { keyPath: "key" }
          );
          store.createIndex("by-session", "sessionId");
        }
      },
      blocked() {
        throw new Error("Private history database upgrade is blocked");
      }
    });

    const existing = await db.get(KEY_STORE, sessionId);

    if (existing?.key) {
      encryptionKey = existing.key;
    } else {
      const generatedKey = await cryptoProvider.subtle.generateKey(
        { name: "AES-GCM", length: 256 },
        false,
        ["encrypt", "decrypt"]
      );

      try {
        await db.add(KEY_STORE, {
          id: sessionId,
          key: generatedKey
        });
        encryptionKey = generatedKey;
      } catch (error) {
        if (error?.name !== "ConstraintError") throw error;

        const winner = await db.get(KEY_STORE, sessionId);
        if (!winner?.key) throw error;
        encryptionKey = winner.key;
      }
    }

    if (encryptionKey.extractable !== false) {
      throw new Error("Stored AES key must be non-extractable");
    }

    return Object.freeze({
      sessionId,
      keyExtractable: encryptionKey.extractable
    });
  }

  function assertOpen() {
    if (!db || !encryptionKey || !sessionId) {
      throw new Error("Private history is not open");
    }
  }

  async function save(message) {
    assertOpen();

    if (
      !message ||
      typeof message.id !== "string" ||
      !message.id.trim() ||
      typeof message.text !== "string" ||
      !message.text.length ||
      !["owner", "manager"].includes(message.senderRole) ||
      !["incoming", "outgoing"].includes(message.direction) ||
      typeof message.createdAt !== "string"
    ) {
      throw new Error("Invalid private history message");
    }

    const recordKey = `${sessionId}:${message.id}`;

    if (await db.get(MESSAGE_STORE, recordKey)) {
      return false;
    }

    const payload = {
      id: message.id,
      text: message.text,
      senderId: message.senderId,
      senderRole: message.senderRole,
      direction: message.direction,
      createdAt: message.createdAt
    };

    const iv = cryptoProvider.getRandomValues(new Uint8Array(12));
    const additionalData = new TextEncoder().encode(
      `${sessionId}:${message.id}:v1`
    );

    const plaintext = new TextEncoder().encode(JSON.stringify(payload));

    const ciphertext = await cryptoProvider.subtle.encrypt(
      {
        name: "AES-GCM",
        iv,
        additionalData,
        tagLength: 128
      },
      encryptionKey,
      plaintext
    );

    const record = {
      key: recordKey,
      sessionId,
      iv: iv.buffer.slice(0),
      ciphertext
    };

    try {
      await db.add(MESSAGE_STORE, record);
      return true;
    } catch (error) {
      if (error?.name === "ConstraintError") return false;
      throw error;
    }
  }

  async function list() {
    assertOpen();

    const records = await db.getAllFromIndex(
      MESSAGE_STORE,
      "by-session",
      sessionId
    );

    const messages = [];

    for (const record of records) {
      const id = record.key.slice(sessionId.length + 1);

      const additionalData = new TextEncoder().encode(
        `${sessionId}:${id}:v1`
      );

      const plaintext = await cryptoProvider.subtle.decrypt(
        {
          name: "AES-GCM",
          iv: record.iv,
          additionalData,
          tagLength: 128
        },
        encryptionKey,
        record.ciphertext
      );

      messages.push(JSON.parse(new TextDecoder().decode(plaintext)));
    }

    messages.sort((a, b) =>
      a.createdAt.localeCompare(b.createdAt)
    );

    return messages;
  }

  async function close() {
    if (db) db.close();
    db = null;
    sessionId = null;
    encryptionKey = null;
  }

  return Object.freeze({ open, save, list, close });
}
