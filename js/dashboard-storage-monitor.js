(function () {
  "use strict";

  const card = document.getElementById("yamStorageMonitorCard");
  if (!card) return;

  const message = document.getElementById("yamStorageMonitorMessage");
  const metrics = document.getElementById("yamStorageMonitorMetrics");
  const refreshButton = document.getElementById("yamStorageMonitorRefresh");
  const used = document.getElementById("yamStorageUsed");
  const remaining = document.getElementById("yamStorageRemaining");
  const percent = document.getElementById("yamStoragePercent");
  const fill = document.getElementById("yamStorageProgressFill");
  const progress = document.getElementById("yamStorageProgress");
  const fileCount = document.getElementById("yamStorageFileCount");
  const checkedAt = document.getElementById("yamStorageCheckedAt");
  const levelBox = document.getElementById("yamStorageLevel");

  let permitted = false;
  let loading = false;

  function formatBytes(value) {
    if (!Number.isFinite(value) || value < 0) return "—";
    if (value < 1024) return value + " B";
    const units = ["KB", "MB", "GB", "TB", "PB"];
    let size = value;
    let index = -1;
    do { size /= 1024; index += 1; } while (size >= 1024 && index < units.length - 1);
    return size.toFixed(size >= 100 ? 0 : size >= 10 ? 1 : 2) + " " + units[index];
  }

  function showMessage(text) {
    message.textContent = text;
    message.hidden = false;
  }

  function render(data) {
    if (data.enabled !== true) {
      metrics.hidden = true;
      showMessage("⚙️ የማከማቻ ገደቡ ገና አልተዋቀረም። በServer አካባቢ SUPABASE_STORAGE_LIMIT_BYTES ማዘጋጀት ያስፈልጋል።");
      return;
    }
    if (data.ready !== true) {
      metrics.hidden = true;
      showMessage("⏳ የመጀመሪያው የማከማቻ ምርመራ እስኪጠናቀቅ ይጠብቁ።");
      return;
    }

    const usedBytes = Number(data.totalBytes);
    const remainingBytes = Number(data.remainingBytes);
    const limitBytes = Number(data.limitBytes);
    const usage = Math.max(0, Math.min(100, Number(data.usagePercent)));

    if (![usedBytes, remainingBytes, limitBytes, usage].every(Number.isFinite)) {
      throw new Error("Invalid storage monitor response");
    }

    used.textContent = formatBytes(usedBytes);
    remaining.textContent = formatBytes(remainingBytes);
    percent.textContent = usage.toFixed(1) + "%";
    fileCount.textContent = Number(data.fileCount).toLocaleString("en-US");
    fill.style.width = usage + "%";
    progress.setAttribute("aria-valuenow", String(Math.round(usage)));

    const level = ["normal", "warning", "critical", "full"].includes(data.level)
      ? data.level : "normal";
    const labels = {
      normal: "🟢 ሁኔታው መደበኛ ነው",
      warning: "🟡 ማስጠንቀቂያ — የማከማቻ አጠቃቀም 80% ደርሷል",
      critical: "🟠 ከፍተኛ ማስጠንቀቂያ — የማከማቻ አጠቃቀም 95% ደርሷል",
      full: "🔴 ማከማቻው ሙሉ ሆኗል — 100%"
    };
    levelBox.dataset.level = level;
    levelBox.textContent = labels[level];

    if (data.checkedAt) {
      const date = new Date(data.checkedAt);
      checkedAt.textContent = Number.isNaN(date.getTime())
        ? "አልታወቀም"
        : new Intl.DateTimeFormat("am-ET", {
            dateStyle: "medium",
            timeStyle: "short",
            timeZone: "Africa/Addis_Ababa"
          }).format(date);
    } else {
      checkedAt.textContent = "ገና አልተመረመረም";
    }

    message.hidden = true;
    metrics.hidden = false;
  }

  async function loadStatus() {
    if (!permitted || loading) return;
    loading = true;
    refreshButton.disabled = true;
    try {
      const response = await fetch("/api/storage-monitor/status", {
        method: "GET",
        headers: { "Accept": "application/json" },
        cache: "no-store"
      });
      if (response.status === 403) {
        permitted = false;
        card.hidden = true;
        return;
      }
      if (!response.ok) throw new Error("HTTP " + response.status);
      const data = await response.json();
      if (!data || data.success !== true) throw new Error("Invalid API response");
      render(data);
    } catch (error) {
      showMessage("⚠️ የማከማቻ መረጃን ማምጣት አልተቻለም። እባክዎ እንደገና ያድሱ።");
      console.warn("[storage-monitor-dashboard]", error);
    } finally {
      loading = false;
      refreshButton.disabled = false;
    }
  }

  refreshButton.addEventListener("click", loadStatus);

  window.addEventListener("yam:dashboard-access-ready", function (event) {
    permitted = event.detail && event.detail.storageMonitor === true;
    if (!permitted) {
      card.hidden = true;
      return;
    }
    card.hidden = false;
    loadStatus();
    window.setInterval(loadStatus, 5 * 60 * 1000);
  }, { once: true });
})();
