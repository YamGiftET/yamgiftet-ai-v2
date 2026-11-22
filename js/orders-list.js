(() => {
  "use strict";

  const activeBody = document.getElementById("dashboardOrdersBody");
  const historyBody = document.getElementById("dashboardHistoryBody");
  const deliveredBody = document.getElementById("dashboardDeliveredBody");
  const trashBody = document.getElementById("universalTrashBody");

  if (!activeBody || !historyBody) return;

  const esc = value => String(value ?? "").replace(/[&<>"']/g, char => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[char]);

  const money = value => {
    if (value === null || value === undefined || value === "") return "—";
    const number = Number(value);
    return Number.isFinite(number)
      ? number.toLocaleString("en-US", { maximumFractionDigits: 2 }) + " ብር"
      : "—";
  };

  async function getJson(url) {
    const response = await fetch(url, { credentials: "same-origin" });
    if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
    const data = await response.json();
    if (data.success !== true) throw new Error(`${url}: API failed`);
    return data;
  }

  async function getOrders(url) {
    const data = await getJson(url);
    if (!Array.isArray(data.orders)) {
      throw new Error(`${url}: orders array missing`);
    }
    return data.orders;
  }

  function showEmpty(body, colspan, message) {
    if (!body) return;
    body.replaceChildren();
    const row = document.createElement("tr");
    const cell = document.createElement("td");
    cell.colSpan = colspan;
    cell.textContent = message;
    row.appendChild(cell);
    body.appendChild(row);
  }

  function renderRows(body, rows, colspan, emptyMessage, getCells) {
    if (!body) return;
    body.replaceChildren();

    if (!rows.length) {
      showEmpty(body, colspan, emptyMessage);
      return;
    }

    rows.forEach(item => {
      const row = document.createElement("tr");
      getCells(item).forEach(value => {
        const cell = document.createElement("td");
        cell.innerHTML = value;
        row.appendChild(cell);
      });
      body.appendChild(row);
    });
  }

  function renderActive(orders) {
    renderRows(activeBody, orders, 14, "አሁን ያሉ ትዕዛዞች የሉም።", order => {
      const photo = order.photoUrl
        ? `<img src="${esc(order.photoUrl)}" alt="የትዕዛዝ ፎቶ" class="dashboard-order-photo">`
        : "—";

      return [
        esc(order.customerName),
        order.phone ? `<a href="tel:${esc(order.phone)}">${esc(order.phone)}</a>` : "—",
        esc(order.productName),
        `${esc(order.quantity ?? 0)} ${esc(order.unit || "pcs")}`,
        esc(order.orderDate),
        esc(order.pickupDate),
        esc(order.deliveryCountdownText || "—"),
        money(order.totalAmount),
        money(order.deposit),
        money(order.remaining),
        money(order.profit),
        esc(order.status || "አዲስ"),
        photo,
        `<div class="orders-action-buttons">
          <button type="button" onclick="window.editYamOrder && window.editYamOrder('${esc(order.id)}')">✏️ Edit</button>
          <button type="button" onclick="window.openYamOrderPayment && window.openYamOrderPayment('${esc(order.id)}')">💰 Payment</button>
          <button type="button" onclick="window.markYamOrderDelivered && window.markYamOrderDelivered('${esc(order.id)}')">📦 Delivered</button>
        </div>`
      ];
    });
  }

  function renderHistory(orders) {
    renderRows(historyBody, orders, 9, "የትዕዛዝ ሂስትሪ የለም።", order => {
      const completed = order.paymentCompletedAt ||
        order.historyArchivedAt || order.updatedAt || "";

      return [
        esc(order.customerName),
        esc(order.phone),
        esc(order.productName),
        money(order.totalAmount),
        money(order.deposit),
        money(order.remaining),
        esc(completed),
        "ተጠናቋል",
        "—"
      ];
    });
  }

  function renderDelivered(orders) {
    renderRows(deliveredBody, orders, 6, "የተሰጡ ትዕዛዞች የሉም።", order => [
      esc(order.customerName || order.displayName),
      esc(order.phone),
      esc(order.productName),
      money(order.totalAmount),
      esc(order.deliveredAt || order.deliveryDate || order.updatedAt || ""),
      esc(order.status || "ተሰጥቷል")
    ]);
  }

  function renderTrash(items) {
    renderRows(trashBody, items, 4, "በUniversal Trash ውስጥ መረጃ የለም።", item => {
      const info = item.displayName || item.customerName ||
        item.productName || item.name || item.originalId || item.id || "—";
      const type = item.trashType || item.type || "—";
      const source = item.sourceCollection || item.sourceLocation || "—";
      const deletedAt = item.deletedAt || "";

      return [
        esc(info),
        esc(type),
        esc(source),
        esc(deletedAt)
      ];
    });
  }

  async function loadSection(body, loader, renderer, colspan, errorMessage) {
    if (!body) return;
    try {
      renderer(await loader());
    } catch (error) {
      console.error("Orders section loading failed:", error);
      showEmpty(body, colspan, errorMessage);
    }
  }

  async function load() {
    await Promise.all([
      loadSection(
        activeBody,
        () => getOrders("/api/orders"),
        renderActive,
        14,
        "ትዕዛዞችን መጫን አልተቻለም። እባክዎ ያድሱ።"
      ),
      loadSection(
        historyBody,
        () => getOrders("/api/order-history"),
        renderHistory,
        9,
        "ሂስትሪን መጫን አልተቻለም።"
      ),
      loadSection(
        deliveredBody,
        () => getOrders("/api/delivered-orders"),
        renderDelivered,
        6,
        "የተሰጡ ትዕዛዞችን መጫን አልተቻለም።"
      ),
      loadSection(
        trashBody,
        async () => {
          const data = await getJson("/api/universal-trash");
          if (!Array.isArray(data.items)) {
            throw new Error("/api/universal-trash: items array missing");
          }
          return data.items;
        },
        renderTrash,
        4,
        "Universal Trash መጫን አልተቻለም።"
      )
    ]);
  }

  window.yamOrdersListRefresh = load;

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", load, { once: true });
  } else {
    load();
  }
})();
