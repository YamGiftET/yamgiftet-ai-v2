"use strict";

const { randomUUID } = require("crypto");

function createSharedFileEngine({
  db,
  storageBucket,
  supabaseFileStorage = null,
  serverTimestamp = () => new Date()
} = {}) {
  if (!db || !storageBucket) {
    throw new Error("SHARED_FILE_ENGINE_DEPENDENCIES_REQUIRED");
  }

  const files = db.collection("sharedFiles");
  const history = db.collection("sharedFileHistory");
  const pendingUploads = db.collection("pendingSharedFileUploads");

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

  async function createSupabaseUpload({
    originalName,
    mimeType,
    size,
    actor
  }) {
    if (!supabaseFileStorage || !actor?.uid) {
      throw new Error("SUPABASE_SHARED_FILE_UPLOAD_UNAVAILABLE");
    }

    const name = String(originalName || "").trim().slice(0, 255);
    const type = String(mimeType || "").trim().toLowerCase();
    const fileSize = Number(size);

    if (!name || !type || !Number.isSafeInteger(fileSize) ||
        fileSize < 1 || fileSize > 50 * 1024 * 1024) {
      throw new Error("SHARED_FILE_UPLOAD_INVALID");
    }

    const upload = await supabaseFileStorage.createUploadUrl({
      folder: "shared-files",
      mimeType: type,
      originalName: name
    });

    const pending = {
      uploadId: upload.uploadId,
      storageProvider: "supabase",
      storagePath: upload.storagePath,
      name,
      mimeType: type,
      size: fileSize,
      actorUid: actor.uid,
      actorRole: actor.role,
      createdAtMs: Date.now(),
      expiresAtMs: Date.now() + 30 * 60 * 1000
    };

    await pendingUploads.doc(upload.uploadId).set(pending);

    return {
      uploadId: upload.uploadId,
      storagePath: upload.storagePath,
      signedUrl: upload.signedUrl,
      token: upload.token
    };
  }

  async function finalizeSupabaseUpload(uploadId, actor) {
    if (!supabaseFileStorage || !actor?.uid) {
      throw new Error("SUPABASE_SHARED_FILE_UPLOAD_UNAVAILABLE");
    }

    const id = String(uploadId || "");
    if (!/^[0-9a-f-]{36}$/i.test(id)) {
      throw new Error("SHARED_FILE_UPLOAD_NOT_FOUND");
    }

    const pendingRef = pendingUploads.doc(id);
    const pendingDoc = await pendingRef.get();

    if (!pendingDoc.exists) {
      throw new Error("SHARED_FILE_UPLOAD_NOT_FOUND");
    }

    const pending = pendingDoc.data();

    if (String(pending.actorUid) !== String(actor.uid) ||
        String(pending.actorRole) !== String(actor.role)) {
      throw new Error("SHARED_FILE_UPLOAD_ACCESS_DENIED");
    }

    if (Number(pending.expiresAtMs) < Date.now()) {
      await pendingRef.delete().catch(() => {});
      throw new Error("SHARED_FILE_UPLOAD_EXPIRED");
    }

    if (pending.storageProvider !== "supabase" ||
        !/^shared-files\/[0-9a-f-]{36}$/i.test(String(pending.storagePath || ""))) {
      throw new Error("SHARED_FILE_STORAGE_PATH_INVALID");
    }

    const uploaded = await supabaseFileStorage.verifyUploadedFile(
      pending.storagePath
    );

    if (!uploaded) {
      throw new Error("SHARED_FILE_UPLOAD_NOT_COMPLETE");
    }

    const fileRef = files.doc(id);
    const existing = await fileRef.get();

    if (existing.exists) {
      await pendingRef.delete().catch(() => {});
      return { id, ...existing.data() };
    }

    const data = {
      name: pending.name,
      mimeType: pending.mimeType,
      size: pending.size,
      storageProvider: "supabase",
      storagePath: pending.storagePath,
      uploadedBy: actor.uid,
      uploadedByRole: actor.role,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      isDeleted: false
    };

    await fileRef.set(data);
    await recordHistory(id, "uploaded", actor, {
      name: data.name,
      size: data.size,
      storageProvider: "supabase"
    });
    await pendingRef.delete();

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
    const provider = file.storageProvider || "firebase";

    if (provider === "supabase") {
      if (!/^shared-files\/[0-9a-f-]{36}$/i.test(String(file.storagePath || ""))) {
        throw new Error("SHARED_FILE_STORAGE_PATH_INVALID");
      }
      await supabaseFileStorage.remove(file.storagePath);
    } else if (provider === "firebase") {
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
    } else {
      throw new Error("SHARED_FILE_STORAGE_PROVIDER_INVALID");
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

    const provider = file.storageProvider || "firebase";

    await recordHistory(file.id, "downloaded", actor, {
      name: file.name,
      storageProvider: provider
    });

    if (provider === "supabase") {
      if (!/^shared-files\/[0-9a-f-]{36}$/i.test(String(file.storagePath || ""))) {
        throw new Error("SHARED_FILE_STORAGE_PATH_INVALID");
      }
      return {
        ...file,
        downloadUrl: await supabaseFileStorage.createDownloadUrl(
          file.storagePath,
          120
        )
      };
    }

    if (provider !== "firebase" || !storagePathIsValid(file.storagePath)) {
      throw new Error("SHARED_FILE_STORAGE_PATH_INVALID");
    }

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
    createSupabaseUpload,
    finalizeSupabaseUpload,
    rename,
    remove,
    getDownload,
    getHistory
  };
}

module.exports = { createSharedFileEngine };
