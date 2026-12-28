"use strict";

const { randomUUID } = require("crypto");

const SHARED_FILE_MAX_SIZE = 50 * 1024 * 1024;
const SHARED_FILE_ALLOWED_TYPES = {
  ".jpg": ["image/jpeg"], ".jpeg": ["image/jpeg"],
  ".png": ["image/png"], ".webp": ["image/webp"],
  ".gif": ["image/gif"], ".mp4": ["video/mp4"],
  ".mov": ["video/quicktime"],
  ".mkv": ["video/x-matroska", "video/matroska"],
  ".3gp": ["video/3gpp", "audio/3gpp"],
  ".webm": ["video/webm", "audio/webm"],
  ".mp3": ["audio/mpeg"], ".m4a": ["audio/mp4", "audio/x-m4a"],
  ".aac": ["audio/aac", "audio/aacp"], ".amr": ["audio/amr"],
  ".ogg": ["audio/ogg", "video/ogg"],
  ".wav": ["audio/wav", "audio/x-wav"],
  ".pdf": ["application/pdf"], ".txt": ["text/plain"],
  ".csv": ["text/csv", "application/csv", "application/vnd.ms-excel"],
  ".doc": ["application/msword"],
  ".docx": ["application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
  ".xls": ["application/vnd.ms-excel", "application/msexcel"],
  ".xlsx": ["application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"],
  ".ppt": ["application/vnd.ms-powerpoint"],
  ".pptx": ["application/vnd.openxmlformats-officedocument.presentationml.presentation"]
};
function normalizeSharedMime(value) {
  return String(value || "").toLowerCase().split(";")[0].trim();
}
function sharedFileTypeAllowed(name, mimeType) {
  const ext = require("path").extname(String(name || "").toLowerCase());
  const types = SHARED_FILE_ALLOWED_TYPES[ext];
  return !!types && types.includes(normalizeSharedMime(mimeType));
}

function sharedFileContentMatches(name, mimeType, buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 1) return false;

  const ext = require("path").extname(String(name || "").toLowerCase());
  const has = (offset, hex) =>
    buffer.subarray(offset, offset + hex.length / 2).equals(Buffer.from(hex, "hex"));
  const text = (start, length) =>
    buffer.toString("ascii", start, Math.min(buffer.length, start + length));

  switch (ext) {
    case ".jpg":
    case ".jpeg":
      return has(0, "ffd8ff");

    case ".png":
      return has(0, "89504e470d0a1a0a");

    case ".gif":
      return text(0, 6) === "GIF87a" || text(0, 6) === "GIF89a";

    case ".webp":
      return text(0, 4) === "RIFF" && text(8, 4) === "WEBP";

    case ".pdf":
      return text(0, 5) === "%PDF-";

    case ".mp4":
    case ".mov":
    case ".3gp":
    case ".m4a": {
      if (buffer.length < 12 || text(4, 4) !== "ftyp") return false;
      const brand = text(8, 4);
      if (ext === ".mov") return brand === "qt  ";
      if (ext === ".3gp") return brand.startsWith("3gp");
      if (ext === ".m4a") return brand === "M4A " || brand.startsWith("mp4");
      return brand !== "qt  " && !brand.startsWith("3gp");
    }

    case ".mkv":
    case ".webm":
      return has(0, "1a45dfa3");

    case ".mp3":
      return text(0, 3) === "ID3" ||
        (buffer.length > 1 && buffer[0] === 0xff &&
         (buffer[1] & 0xe0) === 0xe0);

    case ".aac":
      return buffer.length > 2 && buffer[0] === 0xff &&
        (buffer[1] & 0xf6) === 0xf0;

    case ".amr":
      return text(0, 6) === "#!AMR\n";

    case ".ogg":
      return text(0, 4) === "OggS";

    case ".wav":
      return text(0, 4) === "RIFF" && text(8, 4) === "WAVE";

    case ".doc":
    case ".xls":
    case ".ppt":
      return has(0, "d0cf11e0a1b11ae1");

    case ".docx":
    case ".xlsx":
    case ".pptx": {
      if (!has(0, "504b0304")) return false;
      const entries = buffer.toString("latin1");
      if (!entries.includes("[Content_Types].xml")) return false;
      if (ext === ".docx") return entries.includes("word/document.xml");
      if (ext === ".xlsx") return entries.includes("xl/workbook.xml");
      return entries.includes("ppt/presentation.xml");
    }

    case ".txt":
    case ".csv": {
      try {
        const decoded = new TextDecoder("utf-8", { fatal: true }).decode(buffer);
        if (decoded.includes("\u0000")) return false;
        for (const char of decoded) {
          const code = char.codePointAt(0);
          if (code < 32 && code !== 9 && code !== 10 && code !== 13) {
            return false;
          }
        }
        return true;
      } catch (_) {
        return false;
      }
    }

    default:
      return false;
  }
}

function createSharedFileEngine({
  db,
  storageBucket,
  supabaseFileStorage = null,
  serverTimestamp = () => new Date(),
  listCacheTtlMs = 15000
} = {}) {
  if (!db || !storageBucket) {
    throw new Error("SHARED_FILE_ENGINE_DEPENDENCIES_REQUIRED");
  }

  const files = db.collection("sharedFiles");
  const history = db.collection("sharedFileHistory");
  const pendingUploads = db.collection("pendingSharedFileUploads");

  const safeListCacheTtlMs = Math.min(
    Math.max(Number(listCacheTtlMs) || 0, 0),
    120000
  );
  const listCache = new Map();
  const listInFlight = new Map();
  let listCacheVersion = 0;

  function invalidateListCache() {
    listCacheVersion += 1;
    listCache.clear();
    listInFlight.clear();
  }

  function cloneListItems(items) {
    return items.map(item => ({ ...item }));
  }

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
    const safeLimit = Math.min(
      Math.max(Number(limit) || 200, 1),
      500
    );
    const cacheKey = String(safeLimit);
    const now = Date.now();
    const cached = listCache.get(cacheKey);

    if (cached && cached.expiresAt > now) {
      return cloneListItems(cached.items);
    }

    if (cached) listCache.delete(cacheKey);

    const existingRequest = listInFlight.get(cacheKey);
    if (existingRequest) return cloneListItems(await existingRequest);

    const versionAtStart = listCacheVersion;

    const request = (async () => {
      try {
        const snapshot = await files
          .orderBy("createdAt", "desc")
          .limit(safeLimit)
          .get();

        const items = snapshot.docs
          .map(doc => ({ id: doc.id, ...doc.data() }))
          .filter(file => file.isDeleted !== true);

        if (
          safeListCacheTtlMs > 0 &&
          versionAtStart === listCacheVersion
        ) {
          listCache.set(cacheKey, {
            items: cloneListItems(items),
            expiresAt: Date.now() + safeListCacheTtlMs
          });
        }

        return items;
      } finally {
        if (listInFlight.get(cacheKey) === request) {
          listInFlight.delete(cacheKey);
        }
      }
    })();

    listInFlight.set(cacheKey, request);
    return cloneListItems(await request);
  }

  async function get(fileId) {
    const doc = await files.doc(String(fileId || "")).get();
    if (!doc.exists || doc.data().isDeleted === true) return null;
    return { id: doc.id, ...doc.data() };
  }

  async function upload({ buffer, originalName, mimeType, size, actor }) {
    const safeSize = Number(size);
    const safeMime = normalizeSharedMime(mimeType);
    if (!Buffer.isBuffer(buffer) || !actor?.uid ||
        !Number.isSafeInteger(safeSize) || safeSize < 1 ||
        safeSize > SHARED_FILE_MAX_SIZE || buffer.length !== safeSize ||
        !sharedFileTypeAllowed(originalName, safeMime)) {
      throw new Error("SHARED_FILE_UPLOAD_INVALID");
    }

    if (!sharedFileContentMatches(originalName, safeMime, buffer)) {
      throw new Error("SHARED_FILE_CONTENT_INVALID");
    }

    const id = randomUUID();
    const storagePath = `communication/shared-files/${id}`;
    const object = storageBucket.file(storagePath);

    await object.save(buffer, {
      resumable: false,
      metadata: {
        contentType: safeMime,
        metadata: {
          originalName: String(originalName || "").slice(0, 255)
        }
      }
    });

    const data = {
      name: String(originalName || "file").slice(0, 255),
      mimeType: safeMime,
      size: safeSize,
      storagePath,
      uploadedBy: actor.uid,
      uploadedByRole: actor.role,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      isDeleted: false
    };

    try {
      await files.doc(id).set(data);
      invalidateListCache();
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
    const type = normalizeSharedMime(mimeType);
    const fileSize = Number(size);

    if (!name || !sharedFileTypeAllowed(name, type) ||
        !Number.isSafeInteger(fileSize) ||
        fileSize < 1 || fileSize > SHARED_FILE_MAX_SIZE) {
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

    if (!Number.isSafeInteger(Number(pending.size)) ||
        Number(pending.size) < 1 ||
        Number(pending.size) > SHARED_FILE_MAX_SIZE ||
        !sharedFileTypeAllowed(pending.name, pending.mimeType)) {
      throw new Error("SHARED_FILE_UPLOAD_METADATA_INVALID");
    }

    const inspected = await supabaseFileStorage.inspectUploadedFile(
      pending.storagePath,
      SHARED_FILE_MAX_SIZE
    );

    if (inspected.size !== Number(pending.size)) {
      await supabaseFileStorage.remove(pending.storagePath).catch(() => {});
      await pendingRef.delete().catch(() => {});
      throw new Error("SHARED_FILE_UPLOAD_SIZE_MISMATCH");
    }

    if (!sharedFileContentMatches(
      pending.name,
      pending.mimeType,
      inspected.buffer
    )) {
      await supabaseFileStorage.remove(pending.storagePath).catch(() => {});
      await pendingRef.delete().catch(() => {});
      throw new Error("SHARED_FILE_CONTENT_INVALID");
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
    invalidateListCache();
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
    invalidateListCache();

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
    invalidateListCache();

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
