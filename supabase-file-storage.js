"use strict";

const { randomUUID } = require("crypto");
const {
  requireSupabaseStorage,
  SUPABASE_BUCKET
} = require("./supabase-storage-client");

function createSupabaseFileStorage() {
  function getBucket() {
    return requireSupabaseStorage().storage.from(SUPABASE_BUCKET);
  }

  function validatePath(storagePath) {
    const value = String(storagePath || "");
    if (!/^(shared-files|communication)\/[a-zA-Z0-9/_-]+$/.test(value) ||
        value.includes("..")) {
      throw new Error("SUPABASE_STORAGE_PATH_INVALID");
    }
    return value;
  }

  async function createUploadUrl({ folder, mimeType, originalName }) {
    const safeFolder = String(folder || "");
    const validFolder =
      safeFolder === "shared-files" ||
      /^communication\/(private|sales|stock|finance|orders|delivery|management|custom_[a-f0-9]{64})$/.test(safeFolder);

    if (!validFolder) {
      throw new Error("SUPABASE_STORAGE_FOLDER_INVALID");
    }

    const id = randomUUID();
    const storagePath = `${safeFolder}/${id}`;
    const result = await getBucket().createSignedUploadUrl(storagePath, {
      upsert: false
    });

    if (result.error) throw result.error;

    return {
      storageProvider: "supabase",
      storagePath: validatePath(result.data.path),
      signedUrl: result.data.signedUrl,
      token: result.data.token,
      uploadId: id,
      mimeType: String(mimeType || "application/octet-stream"),
      originalName: String(originalName || "file").slice(0, 255)
    };
  }

  async function verifyUploadedFile(storagePath) {
    const safePath = validatePath(storagePath);
    const slash = safePath.lastIndexOf("/");
    const folder = safePath.slice(0, slash);
    const filename = safePath.slice(slash + 1);

    const result = await getBucket().list(folder, {
      search: filename,
      limit: 10
    });

    if (result.error) throw result.error;

    return (result.data || []).some(item => item.name === filename);
  }

  async function createDownloadUrl(storagePath, expiresIn = 60) {
    const safePath = validatePath(storagePath);
    const result = await getBucket().createSignedUrl(
      safePath,
      Math.min(Math.max(Number(expiresIn) || 60, 30), 300)
    );

    if (result.error) throw result.error;
    return result.data.signedUrl;
  }

  async function getUsage() {
    const bucket = getBucket();
    let totalBytes = 0;
    let fileCount = 0;
    let cursor;

    do {
      const options = {
        limit: 1000,
        with_delimiter: false,
        noncurrentVersions: "exclude",
        deleteMarkers: "exclude"
      };

      if (cursor) options.cursor = cursor;

      const result = await bucket.listV2(options);
      if (result.error) throw result.error;

      const objects = result.data?.objects || [];

      for (const file of objects) {
        if (file.is_delete_marker === true) continue;

        const size = Number(file.metadata?.size);
        if (!Number.isFinite(size) || size < 0) {
          throw new Error("SUPABASE_STORAGE_FILE_SIZE_MISSING");
        }

        totalBytes += size;
        fileCount += 1;
      }

      if (!result.data?.hasNext) break;

      const nextCursor = result.data?.nextCursor;
      if (!nextCursor || nextCursor === cursor) {
        throw new Error("SUPABASE_STORAGE_PAGINATION_INVALID");
      }
      cursor = nextCursor;
    } while (true);

    return {
      bucket: SUPABASE_BUCKET,
      totalBytes,
      fileCount
    };
  }

  async function remove(storagePath) {
    const safePath = validatePath(storagePath);
    const result = await getBucket().remove([safePath]);
    if (result.error) throw result.error;
    return true;
  }

  return {
    createUploadUrl,
    verifyUploadedFile,
    createDownloadUrl,
    getUsage,
    remove
  };
}

module.exports = { createSupabaseFileStorage };
