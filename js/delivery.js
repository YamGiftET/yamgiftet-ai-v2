(function () {
  "use strict";

  const $ = id => document.getElementById(id);
  const esc = value => String(value ?? "").replace(/[&<>"']/g, ch =>
    ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" })[ch]
  );

  async function api(url, options, context) {
    const request = context && typeof context.fetch === "function"
      ? context.fetch
      : fetch;
    const response = await request(url, options);
    const data = await response.json();
    if (!response.ok || data?.success === false) {
      throw new Error(data?.error || "የመረጃ ጥያቄው አልተሳካም።");
    }
    return data;
  }

  function isDelivered(order) {
    const status = String(order.deliveryStatus || order.status || "").trim().toLowerCase();
    return order.delivered === true || order.isDelivered === true ||
      status === "delivered" || status === "delivery" ||
      ["ተሰጥቷል", "ተረክቧል", "ተረከበ", "ተረክቧል።"].includes(status);
  }

  function isCancelled(order) {
    const status = String(order.status || "").trim().toLowerCase();
    return ["ተሰርዟል", "cancelled", "canceled"].includes(status);
  }

  function orderName(order) {
    return [order.customerName, order.productName].filter(Boolean).join(" — ") || order.id;
  }

  function card(order, delivered, context) {
    const item = document.createElement("article");
    item.className = "module-item";
    item.innerHTML = `
      <h3>${esc(orderName(order))}</h3>
      <p>የትዕዛዝ ID: ${esc(order.originalOrderId || order.id)}</p>
      <p>ስልክ: ${esc(order.phone || "—")}</p>
      <p>የመረከቢያ ቀን: ${esc(order.pickupDate || "—")}</p>
      <p>ሁኔታ: ${esc(order.deliveryStatus || order.status || "—")}</p>
      ${delivered ? `<p>የተሰጠበት ቀን: ${esc(order.deliveredAt || "—")}</p>` : ""}
      ${!delivered ? `<div class="module-actions"><button type="button" class="module-primary">ተረክቧል ብለው ምልክት ያድርጉ</button></div>` : ""}`;

    if (!delivered) {
      item.querySelector("button").addEventListener("click", async () => {
        if (!confirm("ይህ ትዕዛዝ በእውነት ተረክቧል?")) return;
        try {
          await api("/api/orders/" + encodeURIComponent(order.id), {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ status: "ተሰጥቷል" })
          });
          alert("ትዕዛዙ ወደ Delivered ተዛውሯል።");
          await load(context);
        } catch (error) {
          alert(error.message);
        }
      });
    }
    return item;
  }

  async function load(context) {
    $("deliveryActive").innerHTML = "";
    $("deliveryHistory").innerHTML = "";
    $("deliveryActiveStatus").textContent = "መረጃ በመጫን ላይ...";
    $("deliveryHistoryStatus").textContent = "ታሪክ በመጫን ላይ...";

    try {
      const [activeResult, deliveredResult] = await Promise.all([
        api("/api/orders", undefined, context),
        api("/api/delivered-orders", undefined, context)
      ]);
      const active = Array.isArray(activeResult.orders) ? activeResult.orders : [];
      const delivered = Array.isArray(deliveredResult.orders) ? deliveredResult.orders : [];

      const upcoming = active.filter(order => !isDelivered(order) && !isCancelled(order));
      if (!upcoming.length) {
        $("deliveryActiveStatus").textContent = "የሚጠበቁ ማድረሶች አልተገኙም።";
      } else {
        $("deliveryActiveStatus").textContent = upcoming.length + " የሚጠበቁ ትዕዛዞች";
        upcoming.forEach(order => $("deliveryActive").appendChild(card(order, false, context)));
      }

      if (!delivered.length) {
        $("deliveryHistoryStatus").textContent = "የተሰጡ ትዕዛዞች ታሪክ አልተገኘም።";
      } else {
        $("deliveryHistoryStatus").textContent = delivered.length + " የተሰጡ ትዕዛዞች";
        delivered.forEach(order => $("deliveryHistory").appendChild(card(order, true, context)));
      }
    } catch (error) {
      $("deliveryActiveStatus").textContent = error.message;
      $("deliveryHistoryStatus").textContent = error.message;
    }
  }

  window.yamDeliveryLoad = load;
})();
