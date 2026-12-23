"use strict";

const { randomUUID } = require("crypto");

function createSharedFileEngine({
  db,
  storageBucket,
  serverTimestamp = () => new Date()
} = {}) {
  if (!db || !storageBucket) {
    throw new Error("SHARED_FILE_ENGINE_DEPENDENCIES_REQUIRED");
  }

  const files = db.collection("sharedFiles");
  const history = db.collection("sharedFileHistory");

  function storagePathIsValid(path) {
    return /^communication\/shared-files\/[0-9a-f-]{36}$/i.test(
      String(path || "")
    );
  }

  async function recordHistory(fileId, eventType, actor, details = {}) {
    await history.add({
      fileId,
      eventType,
      actorUid: actor.uid,
      actorRole: actor.role,
      details,
      createdAt: serverTimestamp()
    });
  }

  async function list({ limit = 200 } = {}) {
    const snapshot = await files
      .orderBy("createdAt", "desc")
      .limit(Math.min(Math.max(Number(limit) || 200, 1), 500))
      .get();

    return snapshot.docs
      .map(doc => ({ id: doc.id, ...doc.data() }))
      .filter(file => file.isDeleted !== true);
  }

  async function get(fileId) {
    const doc = await files.doc(String(fileId || "")).get();
    if (!doc.exists || doc.data().isDeleted === true) return null;
    return { id: doc.id, ...doc.data() };
  }

  async function upload({ buffer, originalName, mimeType, size, actor }) {
    if (!Buffer.isBuffer(buffer) || !actor?.uid) {
      throw new Error("SHARED_FILE_UPLOAD_INVALID");
    }

    const id = randomUUID();
    const storagePath = `communication/shared-files/${id}`;
    const object = storageBucket.file(storagePath);

    await object.save(buffer, {
      resumable: false,
      metadata: {
        contentType: mimeType,
        metadata: {
          originalName: String(originalName || "").slice(0, 255)
        }
      }
    });

    const data = {
      name: String(originalName || "file").slice(0, 255),
      mimeType: String(mimeType || "application/octet-stream"),
      size: Number(size) || buffer.length,
      storagePath,
      uploadedBy: actor.uid,
      uploadedByRole: actor.role,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      isDeleted: false
    };

    try {
      await files.doc(id).set(data);
      await recordHistory(id, "uploaded", actor, {
        name: data.name,
        size: data.size
      });
    } catch (error) {
      await object.delete({ ignoreNotFound: true }).catch(() => {});
      throw error;
    }

    return { id, ...data };
  }

  async function rename(fileId, newName, actor) {
    const file = await get(fileId);
    if (!file) return null;

    const name = String(newName || "").trim().slice(0, 255);
    if (!name) throw new Error("SHARED_FILE_NAME_REQUIRED");

    await files.doc(file.id).update({
      name,
      updatedAt: serverTimestamp()
    });

    await recordHistory(file.id, "renamed", actor, {
      oldName: file.name,
      newName: name
    });

    return { ...file, name };
  }

  async function remove(fileId, actor) {
    const file = await get(fileId);
    if (!file) return null;
    if (!storagePathIsValid(file.storagePath)) {
      throw new Error("SHARED_FILE_STORAGE_PATH_INVALID");
    }

    try {
      await storageBucket.file(file.storagePath).delete({ ignoreNotFound: true });
    } catch (error) {
      try {
        await recordHistory(file.id, "delete_failed", actor, {
          name: file.name,
          error: error.message
        });
      } catch (_) {}
      throw error;
    }

    await files.doc(file.id).update({
      isDeleted: true,
      deletedAt: serverTimestamp(),
      deletedBy: actor.uid,
      updatedAt: serverTimestamp(),
      storageDeleteFailed: false
    });

    await recordHistory(file.id, "deleted", actor, { name: file.name });
    return { id: file.id, deleted: true };
  }

  async function getDownload(fileId, actor) {
    const file = await get(fileId);
    if (!file) return null;

    if (!storagePathIsValid(file.storagePath)) {
      throw new Error("SHARED_FILE_STORAGE_PATH_INVALID");
    }

    await recordHistory(file.id, "downloaded", actor, {
      name: file.name
    });

    return {
      ...file,
      stream: storageBucket.file(file.storagePath).createReadStream()
    };
  }

  async function getHistory({ limit = 200 } = {}) {
    const snapshot = await history
      .orderBy("createdAt", "desc")
      .limit(Math.min(Math.max(Number(limit) || 200, 1), 500))
      .get();

    return snapshot.docs.map(doc => ({
      id: doc.id,
      ...doc.data()
    }));
  }

  return {
    list,
    get,
    upload,
    rename,
    remove,
    getDownload,
    getHistory
  };
}

module.exports = { createSharedFileEngine };
