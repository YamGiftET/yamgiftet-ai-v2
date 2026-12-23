(function () {
  "use strict";

  const $ = id => document.getElementById(id);
  const API = "/api/notifications";
  const typeLabels = {
    communication:"ግንኙነት", calls:"ጥሪዎች", appointments:"ቀጠሮዎች",
    tasks:"ሥራዎች", orders:"ትዕዛዞች", payments:"ክፍያዎች",
    inventory:"እቃ ክምችት", reminders:"ማስታወሻዎች", system:"ስርዓት"
  };
  const typeIcons = {
    communication:"💬", calls:"📞", appointments:"📅", tasks:"📋",
    orders:"🛍️", payments:"💳", inventory:"📦", reminders:"⏰", system:"⚙️"
  };
  const typeColors = {
    communication:["#2876bd","#eaf3fc"], calls:["#7952ad","#f1ebfa"],
    appointments:["#168b83","#e7f6f3"], tasks:["#bd8124","#fff4df"],
    orders:["#c15c39","#fff0e9"], payments:["#24875d","#e8f5ed"],
    inventory:["#537c9d","#edf4f9"], reminders:["#a16caa","#f7eef8"],
    system:["#66736d","#eef1ef"]
  };

  let activeTab = "all";
  let activeItems = [];
  let trashItems = [];
  let settings = null;
  let busy = false;

  function showStatus(message, error) {
    const el = $("nhStatus");
    el.textContent = message;
    el.classList.remove("nh-hidden", "error");
    if (error) el.classList.add("error");
    else el.classList.remove("error");
  }
  function clearStatus() { $("nhStatus").classList.add("nh-hidden"); }

  async function request(path, options) {
    const response = await fetch(API + path, {
      ...(options || {}),
      headers: { "Content-Type":"application/json", ...((options || {}).headers || {}) }
    });
    let data;
    try { data = await response.json(); } catch (_) { data = {}; }
    if (!response.ok || data.success === false) {
      throw new Error(data.message || data.error || ("HTTP_" + response.status));
    }
    return data;
  }

  function timestamp(value) {
    if (value == null) return null;
    if (typeof value.toDate === "function") {
      const d = value.toDate();
      return Number.isNaN(d.getTime()) ? null : d;
    }
    if (typeof value.toMillis === "function") {
      const d = new Date(value.toMillis());
      return Number.isNaN(d.getTime()) ? null : d;
    }
    if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
    if (typeof value === "object") {
      if (typeof value._seconds === "number") return new Date(value._seconds * 1000);
      if (typeof value.seconds === "number") return new Date(value.seconds * 1000);
    }
    if (typeof value === "number") return new Date(value < 1e12 ? value * 1000 : value);
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? null : d;
  }

  function formatDate(value) {
    const date = timestamp(value);
    if (!date) return "ቀን አልተገለጸም";
    try {
      const day = new Intl.DateTimeFormat("am-ET-u-ca-ethiopic", {
        timeZone:"Africa/Addis_Ababa", year:"numeric", month:"long", day:"numeric"
      }).format(date);
      const time = new Intl.DateTimeFormat("am-ET", {
        timeZone:"Africa/Addis_Ababa", hour:"2-digit", minute:"2-digit", hour12:true
      }).format(date);
      return day + " • " + time;
    } catch (_) {
      return new Intl.DateTimeFormat("am-ET", {
        timeZone:"Africa/Addis_Ababa", dateStyle:"medium", timeStyle:"short"
      }).format(date);
    }
  }

  function esc(value) {
    return String(value == null ? "" : value).replace(/[&<>"']/g, ch => ({
      "&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"
    })[ch]);
  }

  function renderStats() {
    $("nhTotal").textContent = activeItems.length;
    $("nhUnread").textContent = activeItems.filter(x => x.readAt == null).length;
    $("nhTrashCount").textContent = trashItems.length;
  }

  function renderList() {
    const list = $("nhList");
    const source = activeTab === "trash" ? trashItems : activeItems;
    const query = $("nhSearch").value.trim().toLocaleLowerCase();
    const type = $("nhType").value;
    const items = source.filter(item => {
      if (activeTab === "unread" && item.readAt != null) return false;
      if (type && item.type !== type) return false;
      const haystack = [item.title,item.body,item.type].join(" ").toLocaleLowerCase();
      return !query || haystack.includes(query);
    });

    if (!items.length) {
      list.innerHTML = '<div class="nh-empty"><span>🔔</span><strong>' +
        (activeTab === "trash" ? "በቆሻሻ መጣያ ውስጥ ምንም የለም" :
        activeTab === "unread" ? "ያልተነበበ ማሳወቂያ የለም" : "ማሳወቂያ አልተገኘም") +
        '</strong><p>አዲስ ማሳወቂያ ሲመጣ እዚህ ይታያል።</p></div>';
      return;
    }

    list.innerHTML = items.map(item => {
      const type = typeLabels[item.type] ? item.type : "system";
      const colors = typeColors[type];
      const inTrash = activeTab === "trash";
      const unread = item.readAt == null && !inTrash;
      return `
        <article class="nh-card ${unread ? "unread" : ""}" style="--nh-color:${colors[0]};--nh-tint:${colors[1]}">
          <div class="nh-card-main">
            <div class="nh-icon">${typeIcons[type]}</div>
            <div class="nh-content">
              <div class="nh-card-head">
                <h3>${esc(item.title || "ማሳወቂያ")}</h3>
                ${unread ? '<span class="nh-pill nh-unread"><i class="nh-dot"></i> አዲስ</span>' :
                  '<span class="nh-pill">' + (inTrash ? "በቆሻሻ መጣያ" : "የተነበበ") + '</span>'}
              </div>
              <p class="nh-body">${esc(item.body || "")}</p>
              <div class="nh-meta">
                <span>${esc(typeLabels[type])}</span>
                <span>•</span>
                <time>${esc(formatDate(item.createdAt))}</time>
              </div>
            </div>
          </div>
          <div class="nh-card-actions">
            <button class="nh-btn" data-action="detail" data-id="${esc(item.id)}">ዝርዝር</button>
            ${inTrash ? `
              <button class="nh-btn" data-action="restore" data-id="${esc(item.id)}">↶ መልስ</button>
              <button class="nh-btn nh-danger" data-action="delete" data-id="${esc(item.id)}">በቋሚነት አጥፋ</button>
            ` : `
              ${unread ? `<button class="nh-btn" data-action="read" data-id="${esc(item.id)}">✓ አንብብ</button>` : ""}
              <button class="nh-btn nh-danger" data-action="trash" data-id="${esc(item.id)}">🗑 ወደ ቆሻሻ መጣያ</button>
            `}
          </div>
          <div class="nh-detail nh-hidden" id="nh-detail-${esc(item.id)}">
            ${esc(item.body || "ተጨማሪ ዝርዝር የለምፀ")}
            ${item.sourceId ? "\nየምንጭ መለያ፦ " + esc(item.sourceId) : ""}
          </div>
        </article>`;
    }).join("");
  }

  async function loadSettings() {
    const data = await request("/settings");
    settings = data.settings || {};
    $("nhEnabled").checked = settings.enabled !== false;
    $("nhSound").checked = settings.soundEnabled !== false;
    $("nhTypes").innerHTML = Object.keys(typeLabels).map(key => `
      <div class="nh-setting">
        <label for="nh-type-${key}">${typeLabels[key]}</label>
        <input id="nh-type-${key}" type="checkbox" data-type="${key}"
          ${!settings.types || settings.types[key] !== false ? "checked" : ""}>
      </div>`).join("");
    const mutedUntil = Number(settings.mutedUntil || 0);
    $("nhMuteStatus").textContent = mutedUntil > Date.now()
      ? "ዝምታ እስከ፦ " + formatDate(mutedUntil) : "የዝምታ ጊዜ አልተዘጋጀም።";
  }

  async function loadData() {
    if (busy) return;
    busy = true;
    clearStatus();
    $("nhList").innerHTML = '<div class="nh-loading">ማሳወቂያዎች እየተጫኑ ነው…</div>';
    try {
      const [active, trash] = await Promise.all([
        request("?limit=100"),
        request("/trash?limit=100")
      ]);
      activeItems = Array.isArray(active.notifications) ? active.notifications : [];
      trashItems = Array.isArray(trash.notifications) ? trash.notifications : [];
      renderStats();
      renderList();
    } catch (error) {
      $("nhList").innerHTML = '<div class="nh-empty"><span>⚠️</span><strong>ማሳወቂያዎችን መጫን አልተቻለም</strong><p>' + esc(error.message) + '</p></div>';
      showStatus("የማሳወቂያ መረጃን ማግኘት አልተቻለም። ግንኙነቱን ያረጋግጡ።", true);
    } finally { busy = false; }
  }

  async function saveSettings() {
    const types = {};
    document.querySelectorAll("[data-type]").forEach(el => { types[el.dataset.type] = el.checked; });
    try {
      const data = await request("/settings", {
        method:"PATCH",
        body:JSON.stringify({
          enabled:$("nhEnabled").checked,
          soundEnabled:$("nhSound").checked,
          types
        })
      });
      settings = data.settings || settings;
      showStatus("የማሳወቂያ ቅንብሮች ተቀምጠዋል።");
      await loadSettings();
    } catch (error) { showStatus("ቅንብሮቹን ማስቀመጥ አልተቻለም፦ " + error.message, true); }
  }

  async function muteFor(duration) {
    try {
      const mutedUntil = duration === 0 ? null : Date.now() + duration;
      const data = await request("/settings", {
        method:"PATCH", body:JSON.stringify({mutedUntil})
      });
      settings = data.settings || settings;
      await loadSettings();
      showStatus(duration ? "ማሳወቂያዎች ለተመረጠው ጊዜ ዝም ብለዋል።" : "የዝምታ ሁኔታ ተሰርዟል።");
    } catch (error) { showStatus("የዝምታ ቅንብር አልተቀመጠም፦ " + error.message, true); }
  }

  async function performAction(action, id) {
    const encoded = encodeURIComponent(id);
    try {
      if (action === "read") {
        await request("/" + encoded + "/read", {method:"PATCH",body:"{}"});
        showStatus("ማሳወቂያው ተነብቧል።");
      } else if (action === "trash") {
        await request("/" + encoded + "/trash", {method:"PATCH",body:"{}"});
        showStatus("ማሳወቂያው ወደ ቆሻሻ መጣያ ተወስዷል።");
      } else if (action === "restore") {
        await request("/" + encoded + "/restore", {method:"PATCH",body:"{}"});
        showStatus("ማሳወቂያው ተመልሷል።");
      } else if (action === "delete") {
        if (!window.confirm("ይህን ማሳወቂያ በቋሚነት ማጥፋት ይፈልጋሉ? ይህ ተግባር መመለስ አይቻልም።")) return;
        await request("/" + encoded + "/permanent", {method:"DELETE"});
        showStatus("ማሳወቂያው በቋሚነት ተሰርዟል።");
      } else if (action === "detail") {
        const detail = $("nh-detail-" + id);
        if (detail) detail.classList.toggle("nh-hidden");
        return;
      }
      await loadData();
    } catch (error) { showStatus("ተግባሩን መፈጸም አልተቻለም፦ " + error.message, true); }
  }

  // FCM foreground messages: refresh history and display an OS notification.
  window.addEventListener("yamForegroundPush", async event => {
    const detail = event.detail || {};
    const title = String(detail.title || "YamGiftET — ማሳወቂያ").trim();
    const body = String(detail.body || "").trim();
    const data = detail.data || {};

    // Refresh the notification history independently of OS notification permission.
    loadData();

    if (!body || !("Notification" in window) ||
        Notification.permission !== "granted" ||
        !("serviceWorker" in navigator)) {
      return;
    }

    try {
      const registration = await navigator.serviceWorker.ready;
      await registration.showNotification(title, {
        body,
        tag: String(data.notificationId || ""),
        renotify: false,
        data: {
          route: String(data.route || "/yamgiftet-ai-v2/notifications.html")
        }
      });
    } catch (error) {
      console.warn("Foreground push display failed:", error);
    }
  });

  document.querySelectorAll("[data-tab]").forEach(button => {
    button.addEventListener("click", () => {
      activeTab = button.dataset.tab;
      document.querySelectorAll("[data-tab]").forEach(x => x.classList.toggle("active", x === button));
      $("nhType").value = "";
      renderList();
    });
  });

  $("nhList").addEventListener("click", event => {
    const button = event.target.closest("[data-action]");
    if (!button) return;
    performAction(button.dataset.action, button.dataset.id);
  });
  $("nhSearch").addEventListener("input", renderList);
  $("nhType").addEventListener("change", renderList);
  $("nhRefresh").addEventListener("click", loadData);
  $("nhMarkAll").addEventListener("click", async () => {
    try {
      await request("/read-all", {method:"PATCH",body:"{}"});
      showStatus("ያልተነበቡ ማሳወቂያዎች ሁሉ ተነብበዋል።");
      await loadData();
    } catch (error) { showStatus("ሁሉንም ማንበብ አልተቻለም፦ " + error.message, true); }
  });
  $("nhSaveSettings").addEventListener("click", saveSettings);
  document.querySelectorAll("[data-mute]").forEach(button =>
    button.addEventListener("click", () => muteFor(Number(button.dataset.mute)))
  );

  (async function init() {
    try {
      await Promise.all([loadData(), loadSettings()]);
    } catch (error) {
      showStatus("የማሳወቂያ ገጹን ማስጀመር አልተቻለም፦ " + error.message, true);
    }
  })();
})();
