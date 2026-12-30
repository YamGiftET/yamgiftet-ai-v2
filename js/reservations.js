"use strict";

/* YamGiftET AI — Stock Reservation UI
 * Backend remains the source of truth.
 * No write action is enabled unless backend health explicitly allows it.
 */

(() => {
  const API = "/api";
  let reservationsSmartDataContext = null;
  let reservationsClockTimer = null;
  let reservationsUIInitialized = false;
  const PAGE_SIZE = 100;
  const $ = (id) => document.getElementById(id);

  const state = {
    writesEnabled: false,
    healthLoaded: false,
    items: {
      rawMaterial: [],
      resaleProduct: [],
      giftPackage: [],
      selfProduct: []
    },
    reservations: [],
    section: "active",
    cursor: null,
    nextCursor: null,
    cursorHistory: [],
    page: 1,
    loading: false,
    handoverHistory: {
      reservationId: "",
      handovers: [],
      cursor: null,
      nextCursor: null,
      cursorHistory: [],
      page: 1,
      loading: false,
      handoverCount: 0,
      handedOverQuantity: 0
    },
    auditHistory: {
      reservationId: "",
      events: [],
      cursor: null,
      nextCursor: null,
      cursorHistory: [],
      page: 1,
      loading: false,
      requestVersion: 0
    }
  };

  const stockEndpoints = {
    rawMaterial: { url: "/raw-materials", key: "materials" },
    resaleProduct: { url: "/resale-products", key: "products" },
    giftPackage: { url: "/gift-packages", key: "packages" },
    selfProduct: { url: "/self-products", key: "products" }
  };

  const writeButtonIds = [
    "createReservationBtn",
    "pickupBtn",
    "finalizeBtn",
    "releaseBtn",
    "handoverBtn",
    "expireBtn"
  ];

  function escapeHtml(value) {
    return String(value ?? "").replace(/[&<>"']/g, (char) => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;"
    })[char]);
  }

  function showNotice(message, type = "info") {
    const el = $("reservationNotice");
    if (!el) return;
    el.textContent = message;
    el.className = "reservation-notice";
    if (type === "error" || type === "success") {
      el.classList.add(type);
    }
  }

  function setWriteButtons(enabled) {
    state.writesEnabled = enabled === true;
    writeButtonIds.forEach((id) => {
      const button = $(id);
      if (button) button.disabled = !state.writesEnabled;
    });
  }

  function makeRequestId(prefix = "RES") {
    let token;
    if (window.crypto && typeof window.crypto.randomUUID === "function") {
      token = window.crypto.randomUUID();
    } else {
      token = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    }
    return `${prefix}-${token}`;
  }

  async function api(path, options = {}) {
    const config = {
      method: options.method || "GET",
      headers: { Accept: "application/json" }
    };

    if (options.body !== undefined) {
      config.headers["Content-Type"] = "application/json";
      config.body = JSON.stringify(options.body);
    }

    const requestUrl = `${API}${path}`;
    const response = reservationsSmartDataContext && config.method === "GET"
      ? await reservationsSmartDataContext.fetch(requestUrl, config)
      : await fetch(requestUrl, config);
    let data;

    try {
      data = await response.json();
    } catch {
      throw new Error(`HTTP ${response.status}: Backend የሚነበብ JSON አልመለሰም።`);
    }

    if (!response.ok || data?.success === false) {
      const error = new Error(
        data?.error || `HTTP ${response.status}: Request failed`
      );
      error.status = response.status;
      error.data = data;
      throw error;
    }

    return data;
  }

  function getItemName(item) {
    return item?.materialName ||
      item?.productName ||
      item?.packageName ||
      item?.name ||
      item?.itemName ||
      item?.title ||
      item?.id ||
      "ስም አልተገለጸም";
  }

  function getItemId(item) {
    return String(item?.id || item?.itemId || item?.docId || "");
  }

  function formatNumber(value) {
    const number = Number(value);
    return Number.isFinite(number)
      ? new Intl.NumberFormat("en-US", { maximumFractionDigits: 4 }).format(number)
      : "—";
  }

  function dateValue(value) {
    if (!value) return null;
    if (value instanceof Date) return value;
    if (typeof value.toDate === "function") return value.toDate();
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : date;
  }

  function formatEthiopianDate(value) {
    const date = dateValue(value);
    if (!date) return "ቀን አልተገለጸም";

    try {
      return new Intl.DateTimeFormat("am-ET-u-ca-ethiopic", {
        timeZone: "Africa/Addis_Ababa",
        year: "numeric",
        month: "long",
        day: "numeric"
      }).format(date);
    } catch {
      return new Intl.DateTimeFormat("en-GB", {
        timeZone: "Africa/Addis_Ababa",
        year: "numeric",
        month: "short",
        day: "2-digit"
      }).format(date);
    }
  }

  function formatLocalTime(value) {
    const date = dateValue(value);
    if (!date) return "—";
    return new Intl.DateTimeFormat("en-US", {
      timeZone: "Africa/Addis_Ababa",
      hour: "2-digit",
      minute: "2-digit",
      hour12: true
    }).format(date);
  }

  function formatDateTime(value) {
    const date = dateValue(value);
    if (!date) return "—";
    return `${formatEthiopianDate(date)} • ${formatLocalTime(date)}`;
  }

  function closureHistoryHtml(record) {
  const events = Array.isArray(record.lifecycle?.events)
    ? record.lifecycle.events
    : [];
  const event = [...events].reverse().find((entry) =>
    ["RELEASE", "EXPIRE"].includes(String(entry.action || "").toUpperCase())
  );

  if (!event) return "—";

  const action = String(event.action || "").toUpperCase();
  const label = action === "EXPIRE" ? "ጊዜው አልፏል" : "ተለቋል";
  const quantity = Number(event.quantity || 0);
  const date = event.at || event.createdAt || null;
  const by = event.releasedBy || event.userId || "";
  const notes = event.notes || "";

  return `<strong>${label}</strong>: ${formatNumber(quantity)}<br>
    <small>${escapeHtml(formatDateTime(date))}</small>
    ${by ? `<br><small>By: ${escapeHtml(by)}</small>` : ""}
    ${notes ? `<br><small>${escapeHtml(notes)}</small>` : ""}`;
}

function updateClock() {
    const now = new Date();
    const clock = $("reservationClock");
    const date = $("reservationEthiopianDate");

    if (clock) {
      clock.textContent = new Intl.DateTimeFormat("en-US", {
        timeZone: "Africa/Addis_Ababa",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hour12: true
      }).format(now);
    }

    if (date) date.textContent = formatEthiopianDate(now);
  }

  function getStatus(reservation) {
    return String(
      reservation?.status ||
      reservation?.lifecycle?.status ||
      "UNKNOWN"
    ).toUpperCase();
  }

  function getRemaining(reservation) {
    if (reservation?.remainingQuantity !== undefined) {
      return Number(reservation.remainingQuantity);
    }

    const total = Number(reservation?.quantity || 0);
    const collected = Number(reservation?.collectedQuantity || 0);
    const released = Number(reservation?.releasedQuantity || 0);
    return total - collected - released;
  }

  function countdown(value) {
    const date = dateValue(value);
    if (!date) return "ማብቂያ ቀን የለም";

    const milliseconds = date.getTime() - Date.now();
    if (milliseconds <= 0) return "ጊዜው አልፏል";

    const totalMinutes = Math.floor(milliseconds / 60000);
    const days = Math.floor(totalMinutes / 1440);
    const hours = Math.floor((totalMinutes % 1440) / 60);
    const minutes = totalMinutes % 60;

    return `${days} ቀን ${hours} ሰዓት ${minutes} ደቂቃ`;
  }

  function itemLabel(type, id) {
    const item = state.items[type]?.find((entry) => getItemId(entry) === String(id));
    return item ? getItemName(item) : String(id || "—");
  }

  async function loadHealth() {
    const healthEl = $("reservationHealth");

    try {
      const data = await api("/stock-reservations/health");
      const enabled = data.firestoreWritesEnabled === true;
      setWriteButtons(enabled);
      state.healthLoaded = true;

      if (healthEl) {
        healthEl.textContent = enabled
          ? "Backend: ተነስቷል • Firestore መጻፍ: ተፈቅዷል"
          : "Backend: ተነስቷል • Firestore መጻፍ: ተዘግቷል (ማንበብ ብቻ)";
      }

      if (!enabled) {
        showNotice(
          "የማስያዣና የርክክብ ታሪክ ማንበብ ይቻላል፤ Backend Firestore መጻፍ ስለተዘጋ የመፍጠር፣ የመውሰድ፣ የማጠናቀቅ፣ የመልቀቅ፣ የማስረከብና የማብቂያ ተግባራት አይፈጸሙም።",
          "info"
        );
      }
    } catch (error) {
      setWriteButtons(false);
      state.healthLoaded = false;
      if (healthEl) healthEl.textContent = `የስርዓቱ ሁኔታ አልተረጋገጠም: ${error.message}`;
      showNotice(`የBackend ሁኔታን ማረጋገጥ አልተቻለም። ${error.message}`, "error");
    }
  }

  async function loadStockItems(type) {
    const config = stockEndpoints[type];
    if (!config) return [];

    const data = await api(config.url);
    const list = Array.isArray(data?.[config.key]) ? data[config.key] : [];
    state.items[type] = list;
    return list;
  }

  function populateItemSelect(selectId, type, allowEmpty = true) {
    const select = $(selectId);
    if (!select) return;

    const current = select.value;
    const items = state.items[type] || [];
    const firstOption = allowEmpty
      ? '<option value="">Stock Item ይምረጡ</option>'
      : "";

    select.innerHTML = firstOption + items.map((item) => {
      const id = getItemId(item);
      if (!id) return "";
      const label = `${getItemName(item)} (${id})`;
      return `<option value="${escapeHtml(id)}">${escapeHtml(label)}</option>`;
    }).join("");

    if (items.some((item) => getItemId(item) === current)) {
      select.value = current;
    }
  }

  async function loadAllStockItems() {
    const types = Object.keys(stockEndpoints);
    const results = await Promise.allSettled(types.map(loadStockItems));

    results.forEach((result, index) => {
      const type = types[index];
      if (result.status === "rejected") {
        console.error(`Stock list failed: ${type}`, result.reason);
        state.items[type] = [];
      }
    });

    const createType = $("createStockType")?.value || "";
    const availabilityType = $("availabilityType")?.value || "rawMaterial";

    populateItemSelect("createItem", createType);
    populateItemSelect("availabilityItem", availabilityType);
    updateCreateItemState();
  }

  function updateCreateItemState() {
    const type = $("createStockType")?.value || "";
    const select = $("createItem");
    if (!select) return;

    if (!type) {
      select.disabled = true;
      select.innerHTML = '<option value="">መጀመሪያ Stock Type ይምረጡ</option>';
      return;
    }

    populateItemSelect("createItem", type);
    select.disabled = (state.items[type] || []).length === 0;

    if (select.disabled) {
      select.innerHTML = '<option value="">Stock Item አልተገኘም</option>';
    }
  }

  async function refreshStockSelects() {
    const type = $("createStockType")?.value;
    const availabilityType = $("availabilityType")?.value;

    if (type) {
      try {
        await loadStockItems(type);
        populateItemSelect("createItem", type);
        updateCreateItemState();
      } catch (error) {
        showNotice(`Stock Items መጫን አልተቻለም: ${error.message}`, "error");
      }
    }

    if (availabilityType) {
      try {
        await loadStockItems(availabilityType);
        populateItemSelect("availabilityItem", availabilityType);
      } catch (error) {
        showNotice(`Availability Items መጫን አልተቻለም: ${error.message}`, "error");
      }
    }
  }

  function updateStats(records) {
    const counts = {
      total: records.length,
      reserved: 0,
      processing: 0,
      finalized: 0,
      closed: 0
    };

    records.forEach((record) => {
      const status = getStatus(record);
      if (status === "RESERVED") counts.reserved += 1;
      else if (status === "PROCESSING") counts.processing += 1;
      else if (status === "FINALIZED") counts.finalized += 1;
      else if (status === "RELEASED" || status === "EXPIRED") counts.closed += 1;
    });

    $("statTotal").textContent = counts.total;
    $("statReserved").textContent = counts.reserved;
    $("statProcessing").textContent = counts.processing;
    $("statFinalized").textContent = counts.finalized;
    $("statClosed").textContent = counts.closed;
  }

  function renderReservations() {
    const body = $("reservationTableBody");
    if (!body) return;

    const search = ($("reservationSearch")?.value || "").trim().toLowerCase();
    const statusFilter = $("reservationStatusFilter")?.value || "";
    const typeFilter = $("reservationTypeFilter")?.value || "";

    const filtered = state.reservations.filter((record) => {
      const status = getStatus(record);
      const type = String(record.stockType || "");
      const item = itemLabel(type, record.itemId);
      const searchable = [
        record.reservationId,
          record.reservationNumber,
        record.id,
        record.itemId,
        item,
        record.sourceId,
        record.sourceType,
        status
      ].join(" ").toLowerCase();

      return (!search || searchable.includes(search)) &&
        (!statusFilter || status === statusFilter) &&
        (!typeFilter || type === typeFilter);
    });

    updateStats(state.reservations);

    if (filtered.length === 0) {
      body.innerHTML = '<tr><td colspan="8">በዚህ ገጽ የሚዛመድ Reservation የለም።</td></tr>';
      return;
    }

    body.innerHTML = filtered.map((record) => {
      const id = record.reservationId || record.id || "";
      const status = getStatus(record);
      const statusClass = status.toLowerCase();
      const type = String(record.stockType || "");
      const item = itemLabel(type, record.itemId);
      const total = Number(record.quantity || 0);
      const collected = Number(record.collectedQuantity || 0);
      const remaining = getRemaining(record);
      const released = Number(record.releasedQuantity || 0);
      const expiry = record.expiresAt || record.lifecycle?.expiresAt;
      const source = `${record.sourceType || "—"} / ${record.sourceId || "—"}`;
      const closureHistory = closureHistoryHtml(record);

      return `
        <tr>
          <td>
            <strong>${record.reservationNumber ? "No. " + escapeHtml(record.reservationNumber) : escapeHtml(id)}</strong><br>
            <small>ID: ${escapeHtml(id)}</small><br>
            <span class="reservation-status ${escapeHtml(statusClass)}">${escapeHtml(status)}</span>
          </td>
          <td>${escapeHtml(item)}<br><small>${escapeHtml(type)} • ${escapeHtml(record.itemId || "")}</small></td>
          <td>${formatNumber(total)}</td>
          <td>
            የተወሰደ: ${formatNumber(collected)}<br>
            ቀሪ: ${formatNumber(remaining)}<br>
            የተለቀቀ: ${formatNumber(released)}
          </td>
          <td>${escapeHtml(source)}</td>
          <td>${escapeHtml(formatDateTime(expiry))}<br><small>${escapeHtml(countdown(expiry))}</small></td>
          <td>${closureHistory}</td>
          <td>
            <div class="reservation-row-actions">
              <button class="reservation-btn secondary" type="button" data-select-reservation="${escapeHtml(id)}">Select</button>
              ${state.section === "active" && ["FINALIZED", "RELEASED", "EXPIRED", "CANCELLED"].includes(status)
                ? `<button class="reservation-btn warning" type="button" data-archive-reservation="${escapeHtml(id)}" ${state.writesEnabled ? "" : "disabled"}>ወደ History</button>`
                : ""}
              ${state.section === "history"
                ? `<button class="reservation-btn danger" type="button" data-trash-reservation="${escapeHtml(id)}" ${state.writesEnabled ? "" : "disabled"}>ወደ Trash</button>`
                : ""}
            </div>
          </td>
        </tr>`;
    }).join("");
  }

  function renderHandoverHistory() {
    const body = $("handoverHistoryTableBody");
    if (!body) return;

    const history = state.handoverHistory;
    $("handoverHistoryCount").textContent = formatNumber(history.handoverCount);
    $("handoverHistoryQuantity").textContent = formatNumber(history.handedOverQuantity);
    $("handoverHistoryPageInfo").textContent = `ገጽ ${history.page} • ${history.handovers.length} መዝገቦች`;

    if (history.handovers.length === 0) {
      body.innerHTML = '<tr><td colspan="6">ለዚህ Reservation Handover History አልተገኘም።</td></tr>';
    } else {
      body.innerHTML = history.handovers.map((entry) => `
        <tr>
          <td>${escapeHtml(formatDateTime(entry.at))}</td>
          <td>${escapeHtml(formatNumber(entry.quantity))}</td>
          <td>${escapeHtml(entry.receivedBy || "—")}</td>
          <td>${escapeHtml(entry.handedOverBy || "—")}</td>
          <td>${escapeHtml(entry.notes || "—")}</td>
          <td>
            <button
              class="reservation-btn danger"
              type="button"
              data-trash-handover="${escapeHtml(entry.id)}"
              ${state.writesEnabled ? "" : "disabled"}
            >ወደ Trash</button>
          </td>
        </tr>
      `).join("");
    }

    const previous = $("previousHandoverHistoryPageBtn");
    const next = $("nextHandoverHistoryPageBtn");
    if (previous) previous.disabled = history.loading || history.cursorHistory.length === 0;
    if (next) next.disabled = history.loading || !history.nextCursor;
    $("loadHandoverHistoryBtn").disabled = history.loading || !history.reservationId;
  }

  async function loadHandoverHistory(options = {}) {
  const history = state.handoverHistory;
  const reservationId = history.reservationId;

  if (history.loading || !reservationId) return false;

  history.loading = true;
  const body = $("handoverHistoryTableBody");
  if (body) body.innerHTML = '<tr><td colspan="6">የርክክብ ታሪክ በመጫን ላይ…</td></tr>';
  renderHandoverHistory();

  try {
    const params = new URLSearchParams({ limit: "50" });
    if (history.cursor) params.set("cursor", history.cursor);

    const data = await api(
      `/stock-reservations/${encodeURIComponent(reservationId)}/handovers?${params.toString()}`
    );

    history.handovers = Array.isArray(data.handovers) ? data.handovers : [];
    history.nextCursor =
      typeof data.nextCursor === "string" && data.nextCursor
        ? data.nextCursor
        : null;
    history.handoverCount = Number(data.handoverCount || 0);
    history.handedOverQuantity = Number(data.handedOverQuantity || 0);

    if (options.quiet !== true) {
      showNotice("የርክክብ ታሪክ በማንበብ ብቻ ተጭኗል።", "success");
    }
    return true;
  } catch (error) {
    history.handovers = [];
    history.nextCursor = null;
    if (body) {
      body.innerHTML = `<tr><td colspan="6">${escapeHtml(error.message)}</td></tr>`;
    }
    showNotice(`የርክክብ ታሪክ መጫን አልተቻለም: ${error.message}`, "error");
    return false;
  } finally {
    history.loading = false;
    renderHandoverHistory();
  }
}

async function nextHandoverHistoryPage() {
  const history = state.handoverHistory;
  if (history.loading || !history.nextCursor) return;

  const previousCursor = history.cursor;
  const previousNextCursor = history.nextCursor;
  const previousPage = history.page;

  history.cursorHistory.push(previousCursor);
  history.cursor = previousNextCursor;
  history.nextCursor = null;
  history.page += 1;

  const loaded = await loadHandoverHistory({ quiet: true });
  if (!loaded) {
    history.cursorHistory.pop();
    history.cursor = previousCursor;
    history.nextCursor = previousNextCursor;
    history.page = previousPage;
    renderHandoverHistory();
  }
}

async function previousHandoverHistoryPage() {
  const history = state.handoverHistory;
  if (history.loading || history.cursorHistory.length === 0) return;

  const currentCursor = history.cursor;
  const currentNextCursor = history.nextCursor;
  const currentPage = history.page;
  const previousCursor = history.cursorHistory.pop();

  history.cursor = previousCursor ?? null;
  history.nextCursor = null;
  history.page = Math.max(1, currentPage - 1);

  const loaded = await loadHandoverHistory({ quiet: true });
  if (!loaded) {
    history.cursor = currentCursor;
    history.nextCursor = currentNextCursor;
    history.cursorHistory.push(previousCursor);
    history.page = currentPage;
    renderHandoverHistory();
  }
}

  const auditActionLabels = {
    CREATE: "ተመዝግቧል",
    PICKUP: "ዕቃ ተወስዷል",
    FINALIZE: "ተጠናቋል",
    HANDOVER: "ርክክብ ተፈጽሟል",
    RELEASE: "ቀሪ ዕቃ ተለቋል",
    EXPIRE: "ጊዜው አልፏል"
  };

  function renderAuditHistory() {
    const body = $("auditHistoryTableBody");
    if (!body) return;

    const history = state.auditHistory;
    const events = Array.isArray(history.events) ? history.events : [];

    const pageInfo = $("auditHistoryPageInfo");
    if (pageInfo) {
      pageInfo.textContent =
        `ገጽ ${history.page} • ${formatNumber(events.length)} መዝገቦች`;
    }

    if (events.length === 0) {
      body.innerHTML =
        '<tr><td colspan="6">ለዚህ Reservation የAudit History መዝገብ አልተገኘም።</td></tr>';
    } else {
      body.innerHTML = events.map((entry) => {
        const action = String(entry.action || "UNKNOWN").toUpperCase();
        const actionLabel = auditActionLabels[action] || action;
        const actor =
          entry.userId ||
          entry.actor ||
          entry.createdBy ||
          entry.handedOverBy ||
          "—";
        const eventNumber =
          Number.isSafeInteger(entry.eventNumber) && entry.eventNumber > 0
            ? `#${entry.eventNumber}`
            : "—";
        const legacyLabel = entry.legacy
          ? '<span class="reservation-status">የቀድሞ መዝገብ</span>'
          : "";
        const timestamp = entry.at || entry.createdAt || entry.timestamp;
        const fullDetails = escapeHtml(
          JSON.stringify(entry, null, 2) || "{}"
        );

        return `
          <tr>
            <td>${escapeHtml(eventNumber)}</td>
            <td>
              <strong>${escapeHtml(actionLabel)}</strong>
              ${legacyLabel}
              <br><small>${escapeHtml(action)}</small>
            </td>
            <td>${escapeHtml(formatDateTime(timestamp))}</td>
            <td>${escapeHtml(actor)}</td>
            <td>${escapeHtml(entry.quantity ?? entry.amount ?? "—")}</td>
            <td>
              <details>
                <summary>ሙሉ መረጃ አሳይ</summary>
                <pre style="white-space:pre-wrap;overflow-wrap:anywhere;max-width:560px">${fullDetails}</pre>
              </details>
            </td>
          </tr>`;
      }).join("");
    }

    const previous = $("previousAuditHistoryPageBtn");
    const next = $("nextAuditHistoryPageBtn");
    const load = $("loadAuditHistoryBtn");

    if (previous) {
      previous.disabled =
        history.loading || history.cursorHistory.length === 0;
    }
    if (next) {
      next.disabled = history.loading || !history.nextCursor;
    }
    if (load) {
      load.disabled = history.loading || !history.reservationId;
    }
  }

  async function loadAuditHistory(options = {}) {
    const history = state.auditHistory;
    const reservationId = history.reservationId;

    if (history.loading || !reservationId) return false;

    const requestVersion = ++history.requestVersion;
    history.loading = true;

    const body = $("auditHistoryTableBody");
    if (body) {
      body.innerHTML =
        '<tr><td colspan="6">የAudit History መረጃ በመጫን ላይ…</td></tr>';
    }
    renderAuditHistory();

    try {
      const params = new URLSearchParams({ limit: "50" });
      if (history.cursor) params.set("cursor", history.cursor);

      const data = await api(
        `/stock-reservations/${encodeURIComponent(reservationId)}/events?${params.toString()}`
      );

      // Ignore a response belonging to an older reservation selection.
      if (
        requestVersion !== history.requestVersion ||
        reservationId !== history.reservationId
      ) {
        return false;
      }

      history.events = Array.isArray(data.events) ? data.events : [];
      history.nextCursor =
        typeof data.nextCursor === "string" && data.nextCursor
          ? data.nextCursor
          : null;

      if (options.quiet !== true) {
        showNotice("የAudit History መረጃ በRead-only ተጭኗል።", "success");
      }
      return true;
    } catch (error) {
      // A stale request must not clear or overwrite the current reservation.
      if (
        requestVersion !== history.requestVersion ||
        reservationId !== history.reservationId
      ) {
        return false;
      }

      // Preserve the last successfully loaded page when pagination fails.
      history.nextCursor = null;

      if (body) {
        body.innerHTML =
          `<tr><td colspan="6">${escapeHtml(error.message)}</td></tr>`;
      }
      showNotice(`የAudit History መጫን አልተቻለም: ${error.message}`, "error");
      return false;
    } finally {
      // Only the latest request may change the current loading state.
      if (requestVersion === history.requestVersion) {
        history.loading = false;
        renderAuditHistory();
      }
    }
  }

  async function nextAuditHistoryPage() {
    const history = state.auditHistory;
    if (history.loading || !history.nextCursor) return;

    const reservationId = history.reservationId;
    const requestVersionBefore = history.requestVersion;
    const previousCursor = history.cursor;
    const previousNextCursor = history.nextCursor;
    const previousPage = history.page;

    history.cursorHistory.push(previousCursor);
    history.cursor = previousNextCursor;
    history.nextCursor = null;
    history.page += 1;

    const loaded = await loadAuditHistory({ quiet: true });

    if (
      reservationId !== history.reservationId ||
      history.requestVersion !== requestVersionBefore + 1
    ) {
      return;
    }

    if (!loaded) {
      history.cursorHistory.pop();
      history.cursor = previousCursor;
      history.nextCursor = previousNextCursor;
      history.page = previousPage;
      renderAuditHistory();
    }
  }

  async function previousAuditHistoryPage() {
    const history = state.auditHistory;
    if (history.loading || history.cursorHistory.length === 0) return;

    const reservationId = history.reservationId;
    const requestVersionBefore = history.requestVersion;
    const currentCursor = history.cursor;
    const currentNextCursor = history.nextCursor;
    const currentPage = history.page;
    const previousCursor = history.cursorHistory.pop();

    history.cursor = previousCursor ?? null;
    history.nextCursor = null;
    history.page = Math.max(1, currentPage - 1);

    const loaded = await loadAuditHistory({ quiet: true });

    if (
      reservationId !== history.reservationId ||
      history.requestVersion !== requestVersionBefore + 1
    ) {
      return;
    }

    if (!loaded) {
      history.cursor = currentCursor;
      history.nextCursor = currentNextCursor;
      history.cursorHistory.push(previousCursor);
      history.page = currentPage;
      renderAuditHistory();
    }
  }

async function loadReservations(options = {}) {
    if (state.loading) return;
    state.loading = true;

    const body = $("reservationTableBody");
    if (body) body.innerHTML = '<tr><td colspan="8">Reservation መረጃ በመጫን ላይ…</td></tr>';

    try {
      const params = new URLSearchParams({ limit: String(PAGE_SIZE) });
      params.set("section", state.section);
      if (state.cursor) params.set("cursor", state.cursor);

      const data = await api(`/stock-reservations?${params.toString()}`);
      state.reservations = Array.isArray(data.reservations) ? data.reservations : [];
      state.nextCursor = typeof data.nextCursor === "string" && data.nextCursor ? data.nextCursor : null;

      renderReservations();

      const hasMore = data.hasMore === true;
      $("nextPageBtn").disabled = !hasMore;
      $("previousPageBtn").disabled = state.cursorHistory.length === 0;
      $("reservationPageInfo").textContent =
        `ገጽ ${state.page} • ${state.reservations.length} መዝገቦች` +
        (hasMore ? " • ተጨማሪ መዝገቦች አሉ" : " • የመዝገቦች መጨረሻ");

      if (options.quiet !== true) {
        showNotice(`${state.reservations.length} Reservation መዝገቦች ተጭነዋል።`, "success");
      }
      return true;
    } catch (error) {
      if (body) {
        body.innerHTML = `<tr><td colspan="8">${escapeHtml(error.message)}</td></tr>`;
      }
      showNotice(`የማስያዣ ዝርዝር መጫን አልተቻለም: ${error.message}`, "error");
      return false;
    } finally {
      state.loading = false;
    }
  }

  async function nextPage() {
    if (state.loading || !state.nextCursor) return;

    const previousCursor = state.cursor;
    const previousNextCursor = state.nextCursor;
    const previousPage = state.page;

    state.cursorHistory.push(previousCursor);
    state.cursor = previousNextCursor;
    state.page = previousPage + 1;

    const loaded = await loadReservations({ quiet: true });
    if (!loaded) {
      state.cursorHistory.pop();
      state.cursor = previousCursor;
      state.nextCursor = previousNextCursor;
      state.page = previousPage;
      $("nextPageBtn").disabled = !state.nextCursor;
      $("previousPageBtn").disabled = state.cursorHistory.length === 0;
      $("reservationPageInfo").textContent = `Page ${state.page}`;
    }
  }

  async function previousPage() {
    if (state.loading || state.cursorHistory.length === 0) return;

    const currentCursor = state.cursor;
    const currentNextCursor = state.nextCursor;
    const currentPage = state.page;
    const previousCursor = state.cursorHistory.pop() || null;

    state.cursor = previousCursor;
    state.page = Math.max(1, currentPage - 1);

    const loaded = await loadReservations({ quiet: true });
    if (!loaded) {
      state.cursorHistory.push(previousCursor);
      state.cursor = currentCursor;
      state.nextCursor = currentNextCursor;
      state.page = currentPage;
      $("nextPageBtn").disabled = !state.nextCursor;
      $("previousPageBtn").disabled = state.cursorHistory.length === 0;
      $("reservationPageInfo").textContent = `Page ${state.page}`;
    }
  }

  async function checkAvailability() {
    const type = $("availabilityType").value;
    const itemId = $("availabilityItem").value;
    const result = $("availabilityResult");

    if (!type || !itemId) {
      showNotice("የዕቃ አይነትና ዕቃ ይምረጡ።", "error");
      return;
    }

    result.textContent = "ያለው የዕቃ መጠን በመፈተሽ ላይ…";

    try {
      const params = new URLSearchParams({ stockType: type, itemId });
      const data = await api(`/stock-reservations/availability?${params.toString()}`);

      result.textContent = JSON.stringify({
        success: data.success,
        readOnly: data.readOnly,
        stockType: data.stockType,
        itemId: data.itemId,
        itemName: data.itemName,
        stock: data.stock,
        reservedQuantity: data.reservedQuantity,
        availableStock: data.availableStock,
        batchTracked: data.batchTracked,
        batchCount: data.batchCount,
        stockConsistent: data.stockConsistent
      }, null, 2);

      showNotice(
        data.stockConsistent === true
          ? "የዕቃ መጠን ተመርምሯል፤ Backend የክምችት ተስማሚነት ምልክት TRUE ነው።"
          : "የዕቃ መጠን ምላሽ ተገኝቷል፤ የክምችት ተስማሚነት ሁኔታ አልተረጋገጠም።",
        data.stockConsistent === true ? "success" : "error"
      );
    } catch (error) {
      result.textContent = error.message;
      showNotice(`የዕቃ መጠንን ማረጋገጥ አልተቻለም: ${error.message}`, "error");
    }
  }

  async function createReservation(event) {
    event.preventDefault();

    if (!state.writesEnabled) {
      showNotice("Backend Firestore መጻፍ ዝግ ነው። ማስያዣ መፍጠር አይቻልም።", "error");
      return;
    }

    const expiresInput = $("createExpiresAt").value.trim();
    let expiresAt = "";

    const expiryMatch = expiresInput.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/);
    if (expiryMatch) {
      const [, year, month, day, hour, minute] = expiryMatch;
      const parts = [year, month, day, hour, minute].map(Number);
      const [y, mo, d, h, mi] = parts;
      const check = new Date(Date.UTC(y, mo - 1, d, h, mi));

      if (
        check.getUTCFullYear() === y &&
        check.getUTCMonth() === mo - 1 &&
        check.getUTCDate() === d &&
        check.getUTCHours() === h &&
        check.getUTCMinutes() === mi
      ) {
        const expiryDate = new Date(`${expiresInput}:00+03:00`);
        if (Number.isFinite(expiryDate.getTime())) {
          expiresAt = expiryDate.toISOString();
        }
      }
    }

    const payload = {
      requestId: $("createRequestId").value.trim(),
      stockType: $("createStockType").value,
      itemId: $("createItem").value,
      quantity: Number($("createQuantity").value),
      sourceType: $("createSourceType").value,
      sourceId: $("createSourceId").value.trim(),
      expiresAt
    };

    if (!payload.requestId || !payload.stockType || !payload.itemId ||
        !payload.sourceId || !Number.isFinite(payload.quantity) ||
        payload.quantity <= 0 || !expiresAt) {
      showNotice("የማስያዣ ቅጹን በትክክል ይሙሉ፤ የማብቂያ ቀኑም ትክክለኛ ይሁን።", "error");
      return;
    }

    if (Date.parse(expiresAt) <= Date.now()) {
      showNotice("የማብቂያ ቀንና ሰዓት ከአሁኑ ጊዜ በኋላ መሆን አለበት።", "error");
      return;
    }

    const button = $("createReservationBtn");
    button.disabled = true;

    try {
      const data = await api("/stock-reservations", {
        method: "POST",
        body: payload
      });

      showNotice(
        `Reservation ተፈጥሯል። No. ${data.reservation?.reservationNumber || "—"} | ID: ${data.reservation?.reservationId || "Backend response"}`,
        "success"
      );

      $("reservationCreateForm").reset();
      $("createRequestId").value = makeRequestId("CREATE");
      updateCreateItemState();
      await loadReservations({ quiet: true });
    } catch (error) {
      showNotice(`ማስያዣ መፍጠር አልተሳካም: ${error.message}`, "error");
    } finally {
      button.disabled = !state.writesEnabled;
    }
  }

  function actionPayload() {
    return {
      reservationId: $("actionReservationId").value.trim(),
      requestId: $("actionRequestId").value.trim(),
      notes: $("actionNotes").value.trim()
    };
  }

  async function runReservationAction(action) {
    if (!state.writesEnabled) {
      showNotice("Backend Firestore መጻፍ ዝግ ነው። ይህ ተግባር አይፈጸምም።", "error");
      return;
    }

    const base = actionPayload();
    if (!base.reservationId || !base.requestId) {
      showNotice("Reservation ID እና ለዚህ Action ልዩ Request ID ያስፈልጋሉ።", "error");
      return;
    }

    let endpoint;
    let body = {
      requestId: base.requestId,
      notes: base.notes
    };

    if (action === "pickup") {
      const quantity = Number($("pickupQuantity").value);
      if (!Number.isFinite(quantity) || quantity <= 0) {
        showNotice("የሚወሰደውን መጠን ከዜሮ በላይ ያስገቡ።", "error");
        return;
      }

      endpoint = `/stock-reservations/${encodeURIComponent(base.reservationId)}/pickup`;
      body.quantity = quantity;
      body.handedBy = $("handedBy").value.trim();
      body.customerConfirmed = $("customerConfirmed").value === "true";
    } else if (action === "finalize") {
      endpoint = `/stock-reservations/${encodeURIComponent(base.reservationId)}/finalize`;
      body.finalizedBy = $("handedBy").value.trim();
    } else if (action === "release") {
      endpoint = `/stock-reservations/${encodeURIComponent(base.reservationId)}/release`;
      body.releasedBy = $("handedBy").value.trim();
    } else if (action === "handover") {
      const quantity = Number($("handoverQuantity").value);
      const receivedBy = $("handoverReceivedBy").value.trim();
      const handedOverBy = $("handoverBy").value.trim();
      const customerConfirmed = $("handoverCustomerConfirmed").value === "true";

      if (!Number.isFinite(quantity) || quantity <= 0) {
        showNotice("የሚረከቡትን መጠን ከዜሮ በላይ ያስገቡ።", "error");
        return;
      }
      if (!receivedBy || receivedBy.length > 120 || handedOverBy.length > 120) {
        showNotice("የተረካቢው ስም ያስፈልጋል፤ የስሙ ርዝመትም ትክክለኛ ይሁን።", "error");
        return;
      }
      if (!customerConfirmed) {
        showNotice("የደንበኛ የርክክብ ማረጋገጫ ያስፈልጋል።", "error");
        return;
      }

      endpoint = `/stock-reservations/${encodeURIComponent(base.reservationId)}/handover`;
      body.quantity = quantity;
      body.receivedBy = receivedBy;
      body.handedOverBy = handedOverBy;
      body.customerConfirmed = true;
    } else {
      return;
    }

    const buttonId = {
      pickup: "pickupBtn",
      finalize: "finalizeBtn",
      release: "releaseBtn",
      handover: "handoverBtn"
    }[action];

    const button = $(buttonId);
    button.disabled = true;

    try {
      const data = await api(endpoint, { method: "POST", body });
      const reservation = data.reservation || {};
      showNotice(
        `${action.toUpperCase()} ተሳክቷል። ሁኔታ: ${reservation.status || "Backend response"} • የተወሰደ: ${formatNumber(reservation.collectedQuantity)} • ቀሪ: ${formatNumber(reservation.remainingQuantity)}`,
        "success"
      );

      $("actionRequestId").value = makeRequestId(action.toUpperCase());
      await loadReservations({ quiet: true });
      if (action === "handover" && state.handoverHistory.reservationId === base.reservationId) {
        state.handoverHistory.cursor = null;
        state.handoverHistory.nextCursor = null;
        state.handoverHistory.cursorHistory = [];
        state.handoverHistory.page = 1;
        await loadHandoverHistory({ quiet: true });
      }
    } catch (error) {
      showNotice(`${action.toUpperCase()} አልተሳካም: ${error.message}`, "error");
    } finally {
      button.disabled = !state.writesEnabled;
    }
  }

  async function expireReservations() {
    if (!state.writesEnabled) {
      showNotice("Backend Firestore መጻፍ ዝግ ነው። የማብቂያ ሂደት አይፈጸምም።", "error");
      return;
    }

    const button = $("expireBtn");
    button.disabled = true;
    let cursor = null;
    let totals = {
      scanned: 0,
      processed: 0,
      skipped: 0,
      replayed: 0,
      errorCount: 0
    };
    let pages = 0;

    try {
      do {
        const body = cursor ? { cursor } : {};
        const data = await api("/stock-reservations/expire", {
          method: "POST",
          body
        });

        pages += 1;
        totals.scanned += Number(data.scanned || 0);
        totals.processed += Number(data.processed || 0);
        totals.skipped += Number(data.skipped || 0);
        totals.replayed += Number(data.replayed || 0);
        totals.errorCount += Number(data.errorCount || 0);

        if (data.errorCount > 0) {
          throw new Error(
            `የማብቂያ ሂደት ስህተቶች ተመዝግበዋል: ${JSON.stringify(data.errors || [])}`
          );
        }

        cursor = data.hasMore === true ? data.nextCursor : null;

        if (data.hasMore === true && !cursor) {
          throw new Error("Backend hasMore=true አለ፤ ግን nextCursor አልተሰጠም።");
        }

        if (pages >= 1000 && cursor) {
          throw new Error("የማብቂያ ሂደት 1000 ገጽ የደህንነት ገደብ ደርሷል። በቀጣይ ጊዜ ይቀጥሉ።");
        }
      } while (cursor);

      $("recoveryResult").textContent = JSON.stringify(totals, null, 2);
      showNotice(
        `የማብቂያ ሂደት ተጠናቋል። የተመረመሩ: ${totals.scanned} • የተከናወኑ: ${totals.processed} • የተዘለሉ: ${totals.skipped} • እንደገና የተተገበሩ: ${totals.replayed}`,
        "success"
      );
      await loadReservations({ quiet: true });
    } catch (error) {
      $("recoveryResult").textContent = error.message;
      showNotice(`የማብቂያ ሂደት ተቋርጧል: ${error.message}`, "error");
    } finally {
      button.disabled = !state.writesEnabled;
    }
  }

  async function recoverAction() {
    const requestId = $("recoveryRequestId").value.trim();
    if (!requestId) {
      showNotice("የመልሶ ማግኛ ጥያቄ መለያ ያስገቡ።", "error");
      return;
    }

    const result = $("recoveryResult");
    result.textContent = "መልሶ ማግኛ በመፈተሽ ላይ…";

    try {
      const params = new URLSearchParams({ requestId });
      const data = await api(`/stock-reservations/recover?${params.toString()}`);
      result.textContent = JSON.stringify(data, null, 2);
      showNotice("የመልሶ ማግኛ መረጃ በማንበብ ብቻ ተመርምሯል።", "success");
    } catch (error) {
      result.textContent = error.message;
      showNotice(`መልሶ ማግኛን ማረጋገጥ አልተቻለም: ${error.message}`, "error");
    }
  }

  function bindEvents() {
    $("reservationCreateForm")?.addEventListener("submit", createReservation);

    $("createStockType")?.addEventListener("change", async () => {
      const type = $("createStockType").value;
      if (!type) {
        updateCreateItemState();
        return;
      }
      try {
        await loadStockItems(type);
        populateItemSelect("createItem", type);
        updateCreateItemState();
      } catch (error) {
        showNotice(`Stock Items መጫን አልተቻለም: ${error.message}`, "error");
      }
    });

    $("availabilityType")?.addEventListener("change", async () => {
      const type = $("availabilityType").value;
      try {
        await loadStockItems(type);
        populateItemSelect("availabilityItem", type);
      } catch (error) {
        showNotice(`Availability Items መጫን አልተቻለም: ${error.message}`, "error");
      }
    });

    $("checkAvailabilityBtn")?.addEventListener("click", checkAvailability);
    $("reservationSectionTabs")?.addEventListener("click", async (event) => {
      const button = event.target.closest("[data-reservation-section]");
      if (!button || state.loading) return;

      const section = button.dataset.reservationSection;
      if (!["active", "history"].includes(section) || section === state.section) return;

      state.section = section;
      state.cursor = null;
      state.nextCursor = null;
      state.cursorHistory = [];
      state.page = 1;

      $("reservationActiveTab").setAttribute("aria-pressed", String(section === "active"));
      $("reservationHistoryTab").setAttribute("aria-pressed", String(section === "history"));

      await loadReservations();
    });

    $("refreshReservationsBtn")?.addEventListener("click", async () => {
      state.cursor = null;
      state.nextCursor = null;
      state.cursorHistory = [];
      state.page = 1;
      if (reservationsSmartDataContext) {
        await window.YamSmartDataManager.refresh("reservations");
      } else {
        await loadReservations();
      }
    });

    $("nextPageBtn")?.addEventListener("click", nextPage);
    $("previousPageBtn")?.addEventListener("click", previousPage);

    $("reservationSearch")?.addEventListener("input", renderReservations);
    $("reservationStatusFilter")?.addEventListener("change", renderReservations);
    $("reservationTypeFilter")?.addEventListener("change", renderReservations);

    $("reservationTableBody")?.addEventListener("click", async (event) => {
      const archiveButton = event.target.closest("[data-archive-reservation]");
      const trashButton = event.target.closest("[data-trash-reservation]");

      if (archiveButton || trashButton) {
        if (!state.writesEnabled) {
          showNotice("Backend Firestore Writes ዝግ ናቸው።", "error");
          return;
        }

        const isArchive = Boolean(archiveButton);
        const target = archiveButton || trashButton;
        const id = target.dataset.archiveReservation || target.dataset.trashReservation;

        if (!window.confirm(isArchive
          ? "ይህ Reservation ወደ History እንዲዛወር ያረጋግጡ።"
          : "ይህ Reservation ወደ Universal Trash እንዲዛወር ያረጋግጡ።")) return;

        target.disabled = true;
        try {
          const endpoint = isArchive ? "archive" : "trash";
          await api(`/stock-reservations/${encodeURIComponent(id)}/${endpoint}`, {
            method: "POST",
            body: {}
          });
          showNotice(isArchive
            ? "Reservation ወደ History ተዛውሯል።"
            : "Reservation ወደ Universal Trash ተዛውሯል።", "success");
          await loadReservations({ quiet: true });
        } catch (error) {
          target.disabled = false;
          showNotice(error.message || "Action አልተሳካም።", "error");
        }
        return;
      }

      const button = event.target.closest("[data-select-reservation]");
      if (!button) return;
      $("actionReservationId").value = button.dataset.selectReservation || "";
      const history = state.handoverHistory;
      history.reservationId = button.dataset.selectReservation || "";
      history.handovers = [];
      history.cursor = null;
      history.nextCursor = null;
      history.cursorHistory = [];
      history.page = 1;
      history.handoverCount = 0;
      history.handedOverQuantity = 0;
      $("handoverHistoryReservationId").value = history.reservationId;
      $("handoverHistoryTableBody").innerHTML =
        '<tr><td colspan="6">History ለማየት History አሳይን ይጫኑ።</td></tr>';
      renderHandoverHistory();

      const audit = state.auditHistory;
      audit.requestVersion += 1;
      audit.loading = false;
      audit.reservationId = history.reservationId;
      audit.events = [];
      audit.cursor = null;
      audit.nextCursor = null;
      audit.cursorHistory = [];
      audit.page = 1;
      const auditId = $("auditHistoryReservationId");
      if (auditId) auditId.value = audit.reservationId;
      const auditBody = $("auditHistoryTableBody");
      if (auditBody) {
        auditBody.innerHTML =
          '<tr><td colspan="6">History ለማየት የAudit History አሳይን ይጫኑ።</td></tr>';
      }
      renderAuditHistory();

      $("actionRequestId").value = makeRequestId("ACTION");
      $("pickupQuantity").focus();
      showNotice("Reservation ተመርጧል። Action ከመፈጸምዎ በፊት ID እና Quantity ያረጋግጡ።", "info");
    });

    $("loadHandoverHistoryBtn")?.addEventListener("click", async () => {
      const history = state.handoverHistory;
      if (!history.reservationId) return;
      history.cursor = null;
      history.nextCursor = null;
      history.cursorHistory = [];
      history.page = 1;
      await loadHandoverHistory();
    });

    $("nextHandoverHistoryPageBtn")?.addEventListener("click", nextHandoverHistoryPage);
    $("previousHandoverHistoryPageBtn")?.addEventListener("click", previousHandoverHistoryPage);

    $("handoverHistoryTableBody")?.addEventListener("click", async (event) => {
      const button = event.target.closest("[data-trash-handover]");
      if (!button) return;

      if (!state.writesEnabled) {
        showNotice("Backend Firestore Writes ዝግ ናቸው።", "error");
        return;
      }

      const history = state.handoverHistory;
      const reservationId = history.reservationId;
      const handoverId = button.dataset.trashHandover;

      if (!reservationId || !handoverId) {
        showNotice("Reservation ወይም Handover ID አልተገኘም።", "error");
        return;
      }

      if (!window.confirm("ይህን የHandover History መዝገብ ብቻ ወደ Universal Trash ማስገባት ያረጋግጡ።")) return;

      button.disabled = true;
      try {
        await api(
          `/stock-reservations/${encodeURIComponent(reservationId)}/handovers/${encodeURIComponent(handoverId)}/trash`,
          { method: "POST", body: {} }
        );
        showNotice("የHandover History መዝገብ ወደ Universal Trash ተዛውሯል።", "success");
        await loadHandoverHistory({ quiet: true });
      } catch (error) {
        button.disabled = false;
        showNotice(error.message || "Handover History Trash አልተሳካም።", "error");
      }
    });

    $("loadAuditHistoryBtn")?.addEventListener("click", async () => {
      const history = state.auditHistory;
      if (!history.reservationId) return;
      history.cursor = null;
      history.nextCursor = null;
      history.cursorHistory = [];
      history.page = 1;
      await loadAuditHistory();
    });

    $("nextAuditHistoryPageBtn")?.addEventListener("click", nextAuditHistoryPage);
    $("previousAuditHistoryPageBtn")?.addEventListener("click", previousAuditHistoryPage);

    $("pickupBtn")?.addEventListener("click", () => runReservationAction("pickup"));
    $("finalizeBtn")?.addEventListener("click", () => runReservationAction("finalize"));
    $("releaseBtn")?.addEventListener("click", () => runReservationAction("release"));
    $("handoverBtn")?.addEventListener("click", () => runReservationAction("handover"));
    $("expireBtn")?.addEventListener("click", expireReservations);
    $("recoverBtn")?.addEventListener("click", recoverAction);
  }

  function initializeUI() {
    if (reservationsUIInitialized) return;
    reservationsUIInitialized = true;
    setWriteButtons(false);
    bindEvents();
    $("createRequestId").value = makeRequestId("CREATE");
    $("actionRequestId").value = makeRequestId("ACTION");
  }

  window.yamReservationsSetContext = context => {
    reservationsSmartDataContext = context || null;
    if (!context && reservationsClockTimer !== null) {
      window.clearInterval(reservationsClockTimer);
      reservationsClockTimer = null;
    }
  };

  window.yamReservationsStart = async context => {
    window.yamReservationsSetContext(context);
    initializeUI();

    if (reservationsClockTimer !== null) {
      window.clearInterval(reservationsClockTimer);
    }

    updateClock();
    reservationsClockTimer = window.setInterval(updateClock, 1000);

    if (context && typeof context.addCleanup === "function") {
      context.addCleanup(() => {
        if (reservationsClockTimer !== null) {
          window.clearInterval(reservationsClockTimer);
          reservationsClockTimer = null;
        }
      });
    }

    setWriteButtons(false);
    await loadHealth();
    await loadAllStockItems();
    await loadReservations();
  };

  initializeUI();
})();
