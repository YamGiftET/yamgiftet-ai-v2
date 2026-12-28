"use strict";

const MONITOR_COLLECTION = "systemStorageMonitor";
const MONITOR_ID = "supabase-yamgiftet-files";

function createSupabaseStorageMonitor({
  db,
  supabaseFileStorage,
  notificationEngine,
  ownerUid,
  resolveManager,
  limitBytes,
  serverTimestamp
}) {
  if (!db || typeof db.runTransaction !== "function") {
    throw new Error("SUPABASE_STORAGE_MONITOR_FIRESTORE_REQUIRED");
  }
  if (!supabaseFileStorage || typeof supabaseFileStorage.getUsage !== "function") {
    throw new Error("SUPABASE_STORAGE_MONITOR_STORAGE_REQUIRED");
  }
  if (!notificationEngine || typeof notificationEngine.createForRecipients !== "function") {
    throw new Error("SUPABASE_STORAGE_MONITOR_NOTIFICATIONS_REQUIRED");
  }
  if (typeof resolveManager !== "function") {
    throw new Error("SUPABASE_STORAGE_MONITOR_MANAGER_RESOLVER_REQUIRED");
  }

  const quotaBytes = Number(limitBytes);
  if (!Number.isSafeInteger(quotaBytes) || quotaBytes <= 0) {
    throw new Error("SUPABASE_STORAGE_LIMIT_BYTES_INVALID");
  }

  let running = false;
  let runningPromise = null;

  function getLevel(percent) {
    if (percent >= 100) return "full";
    if (percent >= 95) return "critical";
    if (percent >= 80) return "warning";
    return "normal";
  }

  function formatBytes(bytes) {
    const units = ["B", "KB", "MB", "GB", "TB"];
    let value = bytes;
    let index = 0;

    while (value >= 1024 && index < units.length - 1) {
      value /= 1024;
      index += 1;
    }

    return `${value.toFixed(index === 0 ? 0 : 2)} ${units[index]}`;
  }

  async function deliverPendingAlert(stateRef) {
    const snapshot = await stateRef.get();
    if (!snapshot.exists) return;

    const pending = snapshot.data()?.pendingAlert;
    if (!pending?.eventId) return;

    const recipientOwnerUid = String(ownerUid || "").trim();
    const manager = await resolveManager();

    if (!recipientOwnerUid || !manager?.uid || manager.disabled === true) {
      console.error("[supabase-storage-monitor] alert recipients unavailable");
      return;
    }

    await notificationEngine.createForRecipients({
      recipientUids: [recipientOwnerUid, manager.uid],
      type: "system",
      title: pending.title,
      body: pending.body,
      route: "/notifications.html",
      sourceId: MONITOR_ID,
      idempotencyKey: pending.eventId,
      metadata: pending.metadata
    });

    await db.runTransaction(async transaction => {
      const current = await transaction.get(stateRef);

      if (
        current.exists &&
        current.data()?.pendingAlert?.eventId === pending.eventId
      ) {
        transaction.set(stateRef, {
          pendingAlert: null,
          lastAlertSentAt: typeof serverTimestamp === "function"
            ? serverTimestamp()
            : new Date()
        }, { merge: true });
      }
    });
  }

  function run() {
    if (runningPromise) return runningPromise;

    running = true;
    runningPromise = (async () => {
    try {
      const stateRef = db.collection(MONITOR_COLLECTION).doc(MONITOR_ID);

      await deliverPendingAlert(stateRef);

      const usage = await supabaseFileStorage.getUsage();
      const totalBytes = Number(usage.totalBytes);
      const fileCount = Number(usage.fileCount);

      if (
        !Number.isSafeInteger(totalBytes) || totalBytes < 0 ||
        !Number.isSafeInteger(fileCount) || fileCount < 0
      ) {
        throw new Error("SUPABASE_STORAGE_USAGE_INVALID");
      }

      const usagePercent = (totalBytes / quotaBytes) * 100;
      const nextLevel = getLevel(usagePercent);

      const titles = {
        warning: "የStorage አቅም ማስጠንቀቂያ",
        critical: "ከፍተኛ የStorage ማስጠንቀቂያ",
        full: "የStorage አቅም ሞልቷል"
      };

      const descriptions = {
        warning: "Storage አጠቃቀም 80% ደርሷል።",
        critical: "Storage አጠቃቀም 95% ደርሷል። በቅርቡ አቅሙ ሊሞላ ይችላል።",
        full: "Storage አጠቃቀም 100% ወይም ከዚያ በላይ ሆኗል።"
      };

      await db.runTransaction(async transaction => {
        const snapshot = await transaction.get(stateRef);
        const previous = snapshot.exists ? snapshot.data() || {} : {};
        const previousLevel = previous.level || "normal";
        let cycle = Number(previous.cycle) || 0;
        let pendingAlert = previous.pendingAlert || null;

        const levels = ["normal", "warning", "critical", "full"];
        const previousRank = levels.indexOf(previousLevel);
        const nextRank = levels.indexOf(nextLevel);

        if (
          nextLevel === "normal" &&
          previousLevel !== "normal"
        ) {
          cycle += 1;
        } else if (nextRank > previousRank && nextRank > 0) {
          const eventId =
            `supabase-storage:${MONITOR_ID}:${cycle}:${nextLevel}`;

          const newAlert = {
            eventId,
            level: nextLevel,
            title: titles[nextLevel],
            body:
              `${descriptions[nextLevel]} አጠቃቀም: ` +
              `${usagePercent.toFixed(1)}% ` +
              `(${formatBytes(totalBytes)} / ${formatBytes(quotaBytes)}).`,
            metadata: {
              bucket: usage.bucket || "all-buckets",
              bucketCount: Number(usage.bucketCount) || 0,
              totalBytes,
              fileCount,
              limitBytes: quotaBytes,
              usagePercent: Number(usagePercent.toFixed(2)),
              threshold: nextLevel
            }
          };

          const pendingRank = pendingAlert
            ? levels.indexOf(pendingAlert.level)
            : -1;

          if (!pendingAlert || nextRank > pendingRank) {
            pendingAlert = newAlert;
          }
        }

        transaction.set(stateRef, {
          bucket: usage.bucket || "all-buckets",
          bucketCount: Number(usage.bucketCount) || 0,
          level: nextLevel,
          cycle,
          totalBytes,
          fileCount,
          limitBytes: quotaBytes,
          usagePercent: Number(usagePercent.toFixed(2)),
          checkedAt: typeof serverTimestamp === "function"
            ? serverTimestamp()
            : new Date(),
          pendingAlert
        }, { merge: true });
      });

      await deliverPendingAlert(stateRef);

      return {
        level: nextLevel,
        totalBytes,
        fileCount,
        bucketCount: Number(usage.bucketCount) || 0,
        limitBytes: quotaBytes,
        usagePercent: Number(usagePercent.toFixed(2))
      };
    } catch (error) {
      console.error(
        "[supabase-storage-monitor] run failed:",
        error?.message || error
      );
      throw error;
    } finally {
      running = false;
      runningPromise = null;
    }
    })();

    return runningPromise;
  }

  return Object.freeze({ run });
}

module.exports = { createSupabaseStorageMonitor };
