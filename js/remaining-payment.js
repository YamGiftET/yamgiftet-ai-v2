(function () {
  "use strict";

  const $ = id => document.getElementById(id);
  const esc = value => String(value ?? "").replace(/[&<>"']/g, ch =>
    ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" })[ch]
  );
  const money = value => (Number(value || 0)).toLocaleString("en-ET", {
    minimumFractionDigits: 2, maximumFractionDigits: 2
  }) + " ETB";

  let smartDataContext = null;

  async function api(url, options = {}, context = smartDataContext) {
    const response = context && (!options.method || options.method === "GET")
      ? await context.fetch(url, options)
      : await fetch(url, options);
    const data = await response.json();
    if (!response.ok || data?.success === false) {
      throw new Error(data?.error || "የመረጃ ጥያቄው አልተሳካም።");
    }
    return data;
  }

  function orderName(order) {
    return [order.customerName, order.productName].filter(Boolean).join(" — ") || order.id;
  }

  function renderOrder(order) {
    const item = document.createElement("article");
    item.className = "module-item";
    item.innerHTML = `
      <h3>${esc(orderName(order))}</h3>
      <p>የትዕዛዝ ID: ${esc(order.id)}</p>
      <p>ጠቅላላ: ${money(order.totalAmount)}</p>
      <p>የተከፈለ: ${money(order.deposit)}</p>
      <p><strong>ቀሪ: ${money(order.remaining)}</strong></p>
      <div class="module-actions">
        <button type="button" class="module-primary">ክፍያ መመዝገብ</button>
      </div>`;
    item.querySelector("button").addEventListener("click", () => pay(order));
    return item;
  }

  async function pay(order) {
    const amountText = prompt(
      "የሚከፈለውን መጠን ያስገቡ።\nቀሪ: " + money(order.remaining)
    );
    if (amountText === null) return;

    const amount = Number(amountText);
    if (!Number.isFinite(amount) || amount <= 0 || amount > Number(order.remaining)) {
      alert("የክፍያውን መጠን ያረጋግጡ።");
      return;
    }

    const paymentMethod = prompt("የክፍያ ዘዴ (ለምሳሌ: Cash, Bank, Telebirr)", "") || "";
    const note = prompt("ማስታወሻ (አማራጭ)", "") || "";

    if (!confirm(money(amount) + " ክፍያ ለመመዝገብ ይፈልጋሉ?")) return;

    try {
      await api("/api/orders/" + encodeURIComponent(order.id) + "/payments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          amount,
          paymentDate: new Date().toISOString(),
          paymentMethod,
          note
        })
      });
      alert("ክፍያው ተመዝግቧል።");
      await loadAll();
      $("rpHistoryOrder").value = order.id;
      await loadHistory();
    } catch (error) {
      alert(error.message);
    }
  }

  let historyChoices = [];

  async function loadHistoryChoices(active, history, delivered) {
    const map = new Map();
    [...active, ...history, ...delivered].forEach(order => {
      const id = String(order.originalOrderId || order.id || "").trim();
      if (!id) return;
      if (!map.has(id)) map.set(id, { id, customerName: order.customerName || "", productName: order.productName || "" });
    });

    historyChoices = [...map.values()];
    const select = $("rpHistoryOrder");
    select.innerHTML = '<option value="">ትዕዛዝ ይምረጡ</option>';
    historyChoices.forEach(order => {
      const option = document.createElement("option");
      option.value = order.id;
      option.textContent = orderName(order);
      select.appendChild(option);
    });
  }

  async function loadHistory(context = smartDataContext) {
    const id = $("rpHistoryOrder").value;
    $("rpHistory").innerHTML = "";
    if (!id) {
      $("rpHistoryStatus").textContent = "ትዕዛዝ ይምረጡ።";
      return;
    }

    $("rpHistoryStatus").textContent = "ታሪክ በመጫን ላይ...";
    try {
      const result = await api("/api/orders/" + encodeURIComponent(id) + "/payments", {}, context);
      const payments = Array.isArray(result.payments) ? result.payments : [];
      if (!payments.length) {
        $("rpHistoryStatus").textContent = "ለዚህ ትዕዛዝ የክፍያ ታሪክ አልተገኘም።";
        return;
      }

      $("rpHistoryStatus").textContent = payments.length + " የክፍያ መዝገቦች";
      const table = document.createElement("table");
      table.className = "module-table";
      table.innerHTML = `
        <thead><tr><th>ቀን</th><th>መጠን</th><th>ዘዴ</th><th>ማስታወሻ</th></tr></thead>
        <tbody></tbody>`;
      payments.forEach(payment => {
        const tr = document.createElement("tr");
        tr.innerHTML = `
          <td>${esc(payment.paymentDate || payment.createdAt || "—")}</td>
          <td>${money(payment.amount)}</td>
          <td>${esc(payment.paymentMethod || "—")}</td>
          <td>${esc(payment.note || payment.paymentInfo || "—")}</td>`;
        table.querySelector("tbody").appendChild(tr);
      });
      $("rpHistory").appendChild(table);
    } catch (error) {
      $("rpHistoryStatus").textContent = error.message;
    }
  }

  async function loadAll(context = smartDataContext) {
    $("rpStatus").textContent = "መረጃ በመጫን ላይ...";
    $("rpOrders").innerHTML = "";
    try {
      const [activeResult, historyResult, deliveredResult] = await Promise.all([
        api("/api/orders", {}, context),
        api("/api/order-history", {}, context),
        api("/api/delivered-orders", {}, context)
      ]);

      const active = Array.isArray(activeResult.orders) ? activeResult.orders : [];
      const history = Array.isArray(historyResult.orders) ? historyResult.orders : [];
      const delivered = Array.isArray(deliveredResult.orders) ? deliveredResult.orders : [];

      const unpaid = active.filter(order =>
        Number(order.remaining ?? (Number(order.totalAmount || 0) - Number(order.deposit || 0))) > 0
      );

      if (!unpaid.length) {
        $("rpStatus").textContent = "ቀሪ ክፍያ ያላቸው ትዕዛዞች አልተገኙም።";
      } else {
        $("rpStatus").textContent = unpaid.length + " ትዕዛዞች ቀሪ ክፍያ አላቸው።";
        unpaid.forEach(order => $("rpOrders").appendChild(renderOrder(order)));
      }
      await loadHistoryChoices(active, history, delivered);
    } catch (error) {
      $("rpStatus").textContent = error.message;
    }
  }

  window.yamRemainingPaymentSetContext = context => {
    smartDataContext = context || null;
  };

  window.yamRemainingPaymentLoad = context => {
    return loadAll(context || smartDataContext);
  };

  $("rpLoadHistory").addEventListener("click", () => loadHistory());
})();
