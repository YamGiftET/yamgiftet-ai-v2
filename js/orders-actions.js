(function () {
  "use strict";

  const $ = (id) => document.getElementById(id);

  function esc(value) {
    return String(value ?? "").replace(/[&<>"']/g, (ch) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;",
      '"': "&quot;", "'": "&#39;"
    })[ch]);
  }

  function birr(value) {
    const amount = Number(value || 0);
    return Number.isFinite(amount)
      ? amount.toLocaleString("en-ET", {
          minimumFractionDigits: 2,
          maximumFractionDigits: 2
        }) + " ETB"
      : "0.00 ETB";
  }

  async function requestOrder(id) {
    const response = await fetch(
      "/api/orders/" + encodeURIComponent(id)
    );
    const result = await response.json();

    if (!response.ok || !result?.success || !result.order) {
      throw new Error(result?.error || "ትዕዛዙን ማግኘት አልተቻለም።");
    }
    return result.order;
  }

  async function refreshOrders() {
    const manager = window.YamSmartDataManager;

    if (
      manager &&
      manager.getRegisteredModules().includes("orders-list")
    ) {
      await manager.refresh("orders-list");
      return;
    }

    if (typeof window.yamOrdersListRefresh === "function") {
      await window.yamOrdersListRefresh();
    } else {
      window.location.reload();
    }
  }

  function closeModal(id) {
    $(id)?.remove();
  }

  function modalShell(id, heading, content) {
    closeModal(id);

    const modal = document.createElement("div");
    modal.id = id;
    modal.innerHTML = `
      <div class="yam-order-modal-overlay">
        <section class="yam-order-modal" role="dialog"
          aria-modal="true" aria-label="${esc(heading)}">
          <header class="yam-order-modal-header">
            <h3>${esc(heading)}</h3>
            <button type="button" class="yam-cancel-edit"
              data-close="${id}" aria-label="Close">✕</button>
          </header>
          <div class="yam-order-form">${content}</div>
        </section>
      </div>`;

    modal.querySelector("[data-close]").addEventListener("click", () => {
      closeModal(id);
    });
    modal.querySelector(".yam-order-modal-overlay")
      .addEventListener("click", (event) => {
        if (event.target === event.currentTarget) closeModal(id);
      });

    document.body.appendChild(modal);
    return modal;
  }

  function initDate(prefix, storedValue) {
    const yearSelect = $(prefix + "Year");
    const monthSelect = $(prefix + "Month");
    const daySelect = $(prefix + "Day");

    if (!yearSelect || !monthSelect || !daySelect) {
      throw new Error("የኢትዮጵያ ቀን መስኮች አልተገኙም።");
    }

    const parts = String(storedValue || "").split("-");
    let selectedYear = Number(parts[0]);
    let selectedMonth = Number(parts[1]);
    let selectedDay = Number(parts[2]);

    if (
      !selectedYear || !selectedMonth || !selectedDay ||
      selectedMonth < 1 || selectedMonth > 13
    ) {
      const today = gregorianToEthiopian(new Date());
      selectedYear = today.year;
      selectedMonth = today.month;
      selectedDay = today.day;
    }

    const today = gregorianToEthiopian(new Date());
    yearSelect.innerHTML = "";
    for (let year = today.year - 2; year <= today.year + 5; year++) {
      const option = new Option(String(year), String(year));
      option.selected = year === selectedYear;
      yearSelect.add(option);
    }

    monthSelect.innerHTML = "";
    ETHIOPIAN_MONTHS.forEach((name, index) => {
      const month = index + 1;
      const option = new Option(`${month}. ${name}`, String(month));
      option.selected = month === selectedMonth;
      monthSelect.add(option);
    });

    function updateDays() {
      const max = getEthiopianMonthDays(
        Number(yearSelect.value),
        Number(monthSelect.value)
      );
      const wanted = Number(daySelect.value) || selectedDay || 1;
      daySelect.innerHTML = "";
      for (let day = 1; day <= max; day++) {
        const option = new Option(String(day), String(day));
        option.selected = day === Math.min(wanted, max);
        daySelect.add(option);
      }
    }

    yearSelect.addEventListener("change", updateDays);
    monthSelect.addEventListener("change", updateDays);
    updateDays();
  }

  function dateFields(prefix, label) {
    return `
      <label>${label}
        <div class="yam-ethiopian-date-row">
          <select id="${prefix}Year" aria-label="${label} ዓመት"></select>
          <select id="${prefix}Month" aria-label="${label} ወር"></select>
          <select id="${prefix}Day" aria-label="${label} ቀን"></select>
        </div>
      </label>`;
  }

  window.editYamOrder = async function (orderId) {
    try {
      const order = await requestOrder(orderId);
      const modal = modalShell("yamOrderEditModal", "✏️ ትዕዛዝ ማስተካከያ", `
        <label>👤 የደንበኛ ስም
          <input id="yamEditCustomerName" value="${esc(order.customerName)}" required>
        </label>
        <label>📱 ስልክ
          <input id="yamEditPhone" value="${esc(order.phone)}" required>
        </label>
        <label>🎁 ምርት
          <input id="yamEditProduct" value="${esc(order.productName)}" required>
        </label>
        <label>📝 የትዕዛዝ መረጃ
          <textarea id="yamEditOrderInfo">${esc(order.orderInfo)}</textarea>
        </label>
        <label>💰 ጠቅላላ ዋጋ
          <input type="number" id="yamEditTotal" min="0" step="0.01"
            value="${Number(order.totalAmount || 0)}" required>
        </label>
        <label>💵 የተከፈለ (በPayment Engine ብቻ ይቀየራል)
          <input type="number" id="yamEditDeposit" min="0" step="0.01"
            value="${Number(order.deposit || 0)}" readonly>
        </label>
        <label>🛠️ የሥራ ወጪ
          <input type="number" id="yamEditCost" min="0" step="0.01"
            value="${Number(order.workCost || 0)}" required>
        </label>
        ${dateFields("yamEditOrderDate", "📅 የትዕዛዝ ቀን")}
        ${dateFields("yamEditPickupDate", "📦 የመረከቢያ ቀን")}
        <label>🔄 ሁኔታ
          <select id="yamEditStatus">
            ${[
              ["አዲስ", "አዲስ"],
              ["በሥራ ላይ", "በሥራ ላይ"],
              ["ተጠናቋል", "ተጠናቋል"],
              ["ተሰጥቷል", "📦 ተሰጥቷል"],
              ["ተሰርዟል", "❌ ተሰርዟል"]
            ].map(([value, label]) =>
              `<option value="${esc(value)}">${esc(label)}</option>`
            ).join("")}
          </select>
        </label>
        <label>📝 ማስታወሻ
          <textarea id="yamEditNotes">${esc(order.notes)}</textarea>
        </label>
        <p id="yamEditMessage" role="status"></p>
        <div class="yam-order-modal-actions">
          <button type="button" class="yam-save-edit" id="yamEditSave">💾 አስቀምጥ</button>
          <button type="button" class="yam-cancel-edit" data-close="yamOrderEditModal">መሰረዝ</button>
        </div>
      `);

      modal.querySelector('[data-close]').addEventListener("click", () => {
        closeModal("yamOrderEditModal");
      });

      initDate("yamEditOrderDate", order.orderDate);
      initDate("yamEditPickupDate", order.pickupDate);
      $("yamEditStatus").value = order.status || "አዲስ";

      $("yamEditSave").addEventListener("click", async () => {
        const message = $("yamEditMessage");
        const button = $("yamEditSave");
        const total = Number($("yamEditTotal").value);
        const deposit = Number($("yamEditDeposit").value);
        const cost = Number($("yamEditCost").value);

        const data = {
          customerName: $("yamEditCustomerName").value.trim(),
          phone: $("yamEditPhone").value.trim(),
          productName: $("yamEditProduct").value.trim(),
          orderInfo: $("yamEditOrderInfo").value,
          totalAmount: total,
          deposit,
          workCost: cost,
          orderDate: getEthiopianDate("yamEditOrderDate"),
          pickupDate: getEthiopianDate("yamEditPickupDate"),
          status: $("yamEditStatus").value || "አዲስ",
          notes: $("yamEditNotes").value
        };

        if (!data.customerName || !data.phone || !data.productName) {
          message.textContent = "የደንበኛ ስም፣ ስልክ እና ምርት ያስፈልጋሉ።";
          return;
        }
        if (
          !Number.isFinite(total) || !Number.isFinite(deposit) ||
          !Number.isFinite(cost) || total < 0 || deposit < 0 || cost < 0 ||
          total < deposit
        ) {
          message.textContent = "የዋጋና የወጪ ቁጥሮችን ያረጋግጡ፤ ጠቅላላ ዋጋ ከተከፈለው ማነስ አይችልም።";
          return;
        }

        button.disabled = true;
        message.textContent = "⏳ በማስቀመጥ ላይ...";
        try {
          const response = await fetch(
            "/api/orders/" + encodeURIComponent(orderId),
            {
              method: "PATCH",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(data)
            }
          );
          const result = await response.json();
          if (!response.ok || !result?.success) {
            throw new Error(result?.error || "የትዕዛዝ ማስተካከያው አልተሳካም።");
          }
          closeModal("yamOrderEditModal");
          alert("የትዕዛዙ መረጃ ተስተካክሏል።");
          await refreshOrders();
        } catch (error) {
          message.textContent = "❌ " + (error.message || "ማስተካከል አልተቻለም።");
          button.disabled = false;
        }
      });
    } catch (error) {
      console.error("Order edit load failed:", error);
      alert("ትዕዛዙን ማስተካከል አልተቻለም። " + (error.message || ""));
    }
  };

  window.openYamOrderPayment = async function (orderId) {
    try {
      const order = await requestOrder(orderId);
      const remaining = Math.max(
        Number(order.remaining ?? (Number(order.totalAmount || 0) - Number(order.deposit || 0))),
        0
      );

      if (remaining <= 0) {
        alert("ይህ ትዕዛዝ ሙሉ ተከፍሏል።");
        return;
      }

      const modal = modalShell("yamOrderPaymentModal", "💰 የትዕዛዝ ክፍያ", `
        <p><strong>👤 ደንበኛ:</strong> ${esc(order.customerName)}</p>
        <p><strong>🎁 ምርት:</strong> ${esc(order.productName || order.product || "—")}</p>
        <p><strong>💵 የቀረው:</strong> <span id="yamPaymentRemaining">${esc(birr(remaining))}</span></p>
        <label>💰 የክፍያ መጠን
          <input type="number" id="yamPaymentAmount" min="0.01"
            max="${remaining}" step="0.01" required>
        </label>
        <label>📅 የክፍያ ቀን
          <input type="date" id="yamPaymentDate"
            value="${new Date().toISOString().slice(0, 10)}" required>
        </label>
        <label>💳 የክፍያ ዘዴ
          <input id="yamPaymentMethod" placeholder="ጥሬ ገንዘብ / ባንክ / Telebirr">
        </label>
        <label>ℹ️ የክፍያ መረጃ
          <input id="yamPaymentInfo">
        </label>
        <label>📝 ማስታወሻ
          <textarea id="yamPaymentNote" rows="2"></textarea>
        </label>
        <label>🧾 የክፍያ ደረሰኝ ፎቶ
          <input type="file" id="yamPaymentReceipt" accept="image/*">
        </label>
        <p id="yamPaymentMessage" role="status"></p>
        <div class="yam-order-modal-actions">
          <button type="button" class="yam-save-edit" id="yamPaymentSubmitBtn">💾 ክፍያውን መዝግብ</button>
          <button type="button" class="yam-cancel-edit" data-close="yamOrderPaymentModal">መሰረዝ</button>
        </div>
      `);

      modal.querySelector('[data-close]').addEventListener("click", () => {
        closeModal("yamOrderPaymentModal");
      });

      $("yamPaymentSubmitBtn").addEventListener("click", async () => {
        const amountInput = $("yamPaymentAmount");
        const amount = Number(amountInput.value);
        const message = $("yamPaymentMessage");
        const button = $("yamPaymentSubmitBtn");

        if (!Number.isFinite(amount) || amount <= 0 || amount > remaining) {
          message.textContent = "የክፍያ መጠኑ ከ0 በላይ እና ከቀሪ ክፍያው ያልበለጠ መሆን አለበት።";
          return;
        }
        if (!$("yamPaymentDate").value) {
          message.textContent = "የክፍያ ቀን ያስፈልጋል።";
          return;
        }

        const formData = new FormData();
        formData.append("amount", String(amount));
        formData.append("paymentDate", $("yamPaymentDate").value);
        formData.append("paymentMethod", $("yamPaymentMethod").value);
        formData.append("paymentInfo", $("yamPaymentInfo").value);
        formData.append("note", $("yamPaymentNote").value);

        const receipt = $("yamPaymentReceipt").files?.[0];
        if (receipt) formData.append("receipt", receipt);

        button.disabled = true;
        message.textContent = "⏳ ክፍያው እየተመዘገበ ነው...";
        try {
          const response = await fetch(
            "/api/orders/" + encodeURIComponent(orderId) + "/payments",
            { method: "POST", body: formData }
          );
          const result = await response.json();
          if (!response.ok || !result?.success) {
            throw new Error(result?.error || "ክፍያውን መመዝገብ አልተቻለም።");
          }

          message.textContent = "ክፍያው ተመዝግቧል። ቀሪ: " + birr(result.remaining);
          await refreshOrders();
          if (Number(result.remaining || 0) <= 0) {
            closeModal("yamOrderPaymentModal");
          } else {
            amountInput.value = "";
            amountInput.max = String(result.remaining);
            $("yamPaymentRemaining").textContent = birr(result.remaining);
            button.disabled = false;
          }
        } catch (error) {
          message.textContent = "❌ " + (error.message || "ክፍያውን መመዝገብ አልተቻለም።");
          button.disabled = false;
        }
      });
    } catch (error) {
      console.error("Order payment load failed:", error);
      alert("የክፍያ ቅጹን መክፈት አልተቻለም። " + (error.message || ""));
    }
  };

  window.markYamOrderDelivered = async function (orderId) {
    if (!orderId) {
      alert("የትዕዛዝ ID አልተገኘም።");
      return;
    }
    if (!window.confirm("ይህ ትዕዛዝ ለደንበኛው ተሰጥቷል ብለው ያረጋግጣሉ?")) {
      return;
    }

    try {
      const response = await fetch(
        "/api/orders/" + encodeURIComponent(orderId),
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ status: "ተሰጥቷል" })
        }
      );
      const result = await response.json();
      if (!response.ok || !result?.success) {
        throw new Error(result?.error || "የDelivered ማረጋገጫው አልተሳካም።");
      }
      alert("ትዕዛዙ ወደ Delivered ተዛውሯል።");
      await refreshOrders();
    } catch (error) {
      console.error("Mark delivered failed:", error);
      alert("ትዕዛዙን Delivered ማድረግ አልተቻለም። " + (error.message || ""));
    }
  };
})();
