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

  async function inspectUploadedFile(storagePath, maxBytes = 50 * 1024 * 1024) {
    const safePath = validatePath(storagePath);
    const bucket = getBucket();

    const infoResult = await bucket.info(safePath);
    if (infoResult.error) throw infoResult.error;

    const expectedSize = Number(infoResult.data?.size);
    if (!Number.isSafeInteger(expectedSize) ||
        expectedSize < 1 || expectedSize > maxBytes) {
      throw new Error("SUPABASE_STORAGE_FILE_SIZE_INVALID");
    }

    const downloadResult = await bucket.download(safePath);
    if (downloadResult.error) throw downloadResult.error;

    const blob = downloadResult.data;
    if (!blob || typeof blob.arrayBuffer !== "function") {
      throw new Error("SUPABASE_STORAGE_DOWNLOAD_INVALID");
    }

    if (blob.size !== expectedSize) {
      throw new Error("SUPABASE_STORAGE_FILE_SIZE_MISMATCH");
    }

    const buffer = Buffer.from(await blob.arrayBuffer());
    if (buffer.length !== expectedSize || buffer.length > maxBytes) {
      throw new Error("SUPABASE_STORAGE_FILE_SIZE_MISMATCH");
    }

    return {
      size: buffer.length,
      mimeType: String(infoResult.data?.contentType || ""),
      buffer
    };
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
    const supabase = requireSupabaseStorage();
    const bucketResult = await supabase.storage.listBuckets();

    if (bucketResult.error) throw bucketResult.error;

    const listedBuckets = Array.isArray(bucketResult.data)
      ? bucketResult.data
      : [];

    const bucketNames = listedBuckets
      .map(item => String(item?.name || "").trim())
      .filter(Boolean);

    if (new Set(bucketNames).size !== bucketNames.length) {
      throw new Error("SUPABASE_STORAGE_BUCKET_LIST_INVALID");
    }

    let totalBytes = 0;
    let fileCount = 0;

    for (const bucketName of bucketNames) {
      const bucket = supabase.storage.from(bucketName);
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

          if (!Number.isSafeInteger(size) || size < 0) {
            throw new Error("SUPABASE_STORAGE_FILE_SIZE_MISSING");
          }

          totalBytes += size;
          fileCount += 1;

          if (
            !Number.isSafeInteger(totalBytes) ||
            !Number.isSafeInteger(fileCount)
          ) {
            throw new Error("SUPABASE_STORAGE_USAGE_OVERFLOW");
          }
        }

        if (!result.data?.hasNext) break;

        const nextCursor = result.data?.nextCursor;
        if (!nextCursor || nextCursor === cursor) {
          throw new Error("SUPABASE_STORAGE_PAGINATION_INVALID");
        }

        cursor = nextCursor;
      } while (true);
    }

    return {
      bucket: "all-buckets",
      bucketCount: bucketNames.length,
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
    inspectUploadedFile,
    verifyUploadedFile,
    createDownloadUrl,
    getUsage,
    remove
  };
}

module.exports = { createSupabaseFileStorage };
