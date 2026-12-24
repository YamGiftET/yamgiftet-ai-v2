(function () {
  "use strict";

  const root = document.getElementById("yamDashboardNotifications");
  if (!root) return;

  const API = "/api/notifications";
  const $ = id => document.getElementById(id);

  const labels = {
    communication: "ግንኙነት",
    calls: "ጥሪዎች",
    appointments: "ቀጠሮዎች",
    tasks: "ሥራዎች",
    orders: "ትዕዛዞች",
    payments: "ክፍያዎች",
    inventory: "እቃ ክምችት",
    reminders: "ማስታወሻዎች",
    system: "ስርዓት"
  };

  const icons = {
    communication: "💬", calls: "📞",
    appointments: "📅", tasks: "📋",
    orders: "🛍️", payments: "💳",
    inventory: "📦", reminders: "⏰",
    system: "⚙️"
  };

  let activeTab = "all";
  let activeItems = [];
  let trashItems = [];
  let settings = null;
  let permitted = false;
  let loading = false;

  function esc(value) {
    return String(value == null ? "" : value).replace(
      /[&<>"']/g,
      ch => ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;"
      })[ch]
    );
  }

  function dateValue(value) {
    if (value == null) return null;
    if (typeof value.toDate === "function") return value.toDate();
    if (typeof value.toMillis === "function") return new Date(value.toMillis());
    if (typeof value === "object") {
      if (typeof value._seconds === "number") return new Date(value._seconds * 1000);
      if (typeof value.seconds === "number") return new Date(value.seconds * 1000);
    }
    if (typeof value === "number") return new Date(value < 1e12 ? value * 1000 : value);
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? null : d;
  }

  function formatDate(value) {
    const date = dateValue(value);
    if (!date || Number.isNaN(date.getTime())) return "ቀን አልተገለጸም";

    try {
      const day = new Intl.DateTimeFormat("am-ET-u-ca-ethiopic", {
        timeZone: "Africa/Addis_Ababa",
        year: "numeric",
        month: "long",
        day: "numeric"
      }).format(date);

      const time = new Intl.DateTimeFormat("am-ET", {
        timeZone: "Africa/Addis_Ababa",
        hour: "2-digit",
        minute: "2-digit",
        hour12: true
      }).format(date);

      return day + " • " + time;
    } catch (_) {
      return date.toLocaleString();
    }
  }

  function status(message, error) {
    const el = $("yamDNStatus");
    if (!el) return;
    el.textContent = message || "";
    el.hidden = !message;
    el.classList.toggle("is-error", !!error);
  }

  async function request(path, options) {
    const response = await fetch(API + path, {
      ...(options || {}),
      headers: {
        "Content-Type": "application/json",
        ...((options || {}).headers || {})
      }
    });

    let data = {};
    try {
      data = await response.json();
    } catch (_) {}

    if (!response.ok || data.success === false) {
      throw new Error(
        data.message || data.error || ("HTTP_" + response.status)
      );
    }
    return data;
  }

  function renderStats() {
    const unread = activeItems.filter(item => item.readAt == null).length;

    $("yamDNTotal").textContent = String(activeItems.length);
    $("yamDNUnread").textContent = String(unread);
    $("yamDNTrashCount").textContent = String(trashItems.length);

    const badge = $("yamNotificationsUnreadBadge");
    if (badge) {
      badge.textContent = unread > 99 ? "99+" : String(unread);
      badge.hidden = unread === 0;
    }
  }

  function renderList() {
    const list = $("yamDNList");
    if (!list) return;

    const source = activeTab === "trash" ? trashItems : activeItems;
    const query = ($("yamDNSearch").value || "").trim().toLocaleLowerCase();
    const type = $("yamDNType").value;

    const items = source.filter(item => {
      if (activeTab === "unread" && item.readAt != null) return false;
      if (type && item.type !== type) return false;

      const haystack = [
        item.title || "",
        item.body || "",
        item.type || ""
      ].join(" ").toLocaleLowerCase();

      return !query || haystack.includes(query);
    });

    if (!items.length) {
      list.innerHTML =
        '<div class="yam-dn-empty">' +
        '<span>🔔</span><strong>ማሳወቂያ አልተገኘም</strong>' +
        '<p>በዚህ ምድብ ውስጥ የሚታይ ማሳወቂያ የለም።</p></div>';
      return;
    }

    list.innerHTML = items.map(item => {
      const id = esc(item.id);
      const type = labels[item.type] || item.type || "ሌላ";
      const icon = icons[item.type] || "🔔";
      const unread = item.readAt == null;

      let actions = "";

      if (activeTab === "trash") {
        actions =
          '<button type="button" data-dn-action="restore" data-id="' + id + '">↩️ መመለስ</button>' +
          '<button type="button" class="danger" data-dn-action="delete" data-id="' + id + '">🗑️ በቋሚነት ሰርዝ</button>';
      } else {
        actions =
          (unread
            ? '<button type="button" data-dn-action="read" data-id="' + id + '">✓ አንብብ</button>'
            : "") +
          '<button type="button" data-dn-action="detail" data-id="' + id + '">ℹ️ ዝርዝር</button>' +
          '<button type="button" class="danger" data-dn-action="trash" data-id="' + id + '">🗑️ Trash</button>';
      }

      return (
        '<article class="yam-dn-item' + (unread ? " is-unread" : "") + '">' +
          '<div class="yam-dn-item-icon">' + icon + '</div>' +
          '<div class="yam-dn-item-content">' +
            '<div class="yam-dn-item-heading">' +
              '<strong>' + esc(item.title || "ማሳወቂያ") + '</strong>' +
              (unread ? '<span class="yam-dn-unread-dot">አዲስ</span>' : "") +
            '</div>' +
            '<p>' + esc(item.body || "") + '</p>' +
            '<small>' + esc(type) + ' • ' + esc(formatDate(item.createdAt)) + '</small>' +
            '<div class="yam-dn-actions">' + actions + '</div>' +
            '<div class="yam-dn-detail" id="yam-dn-detail-' + id + '" hidden>' +
              '<p><strong>ዓይነት:</strong> ' + esc(type) + '</p>' +
              '<p><strong>ቀን:</strong> ' + esc(formatDate(item.createdAt)) + '</p>' +
              '<p><strong>ሁኔታ:</strong> ' + (unread ? "ያልተነበበ" : "የተነበበ") + '</p>' +
            '</div>' +
          '</div>' +
        '</article>'
      );
    }).join("");
  }

  async function loadData() {
    if (loading || !permitted) return;
    loading = true;

    try {
      const results = await Promise.all([
        request("?limit=100"),
        request("/trash?limit=100")
      ]);

      activeItems = Array.isArray(results[0].notifications)
        ? results[0].notifications : [];

      trashItems = Array.isArray(results[1].notifications)
        ? results[1].notifications : [];

      renderStats();
      renderList();
      status("ማሳወቂያዎች ተዘምነዋል።");
    } catch (error) {
      status("ማሳወቂያዎችን መጫን አልተቻለም፦ " + error.message, true);
    } finally {
      loading = false;
    }
  }

  async function loadSettings() {
    try {
      const data = await request("/settings");
      settings = data.settings || {};

      $("yamDNEnabled").checked = settings.enabled !== false;
      $("yamDNSound").checked = settings.soundEnabled !== false;

      const types = settings.types || {};
      document.querySelectorAll("[data-dn-type-setting]").forEach(input => {
        input.checked = types[input.dataset.dnTypeSetting] !== false;
      });

      const mute = $("yamDNMuteStatus");
      if (mute) {
        mute.textContent = settings.mutedUntil
          ? "ማሳወቂያዎች ለጊዜው ዝም ብለዋል።"
          : "ማሳወቂያዎች ንቁ ናቸው።";
      }
    } catch (error) {
      status("Settings መጫን አልተቻለም፦ " + error.message, true);
    }
  }

  async function performAction(action, id) {
    const encoded = encodeURIComponent(id);

    try {
      if (action === "detail") {
        const detail = $("yam-dn-detail-" + id);
        if (detail) detail.hidden = !detail.hidden;
        return;
      }

      if (action === "read") {
        await request("/" + encoded + "/read", {
          method: "PATCH",
          body: "{}"
        });
        status("ማሳወቂያው ተነብቧል።");
      } else if (action === "trash") {
        await request("/" + encoded + "/trash", {
          method: "PATCH",
          body: "{}"
        });
        status("ማሳወቂያው ወደ Trash ተወስዷል።");
      } else if (action === "restore") {
        await request("/" + encoded + "/restore", {
          method: "PATCH",
          body: "{}"
        });
        status("ማሳወቂያው ተመልሷል።");
      } else if (action === "delete") {
        if (!window.confirm("ይህን ማሳወቂያ በቋሚነት ማጥፋት ይፈልጋሉ?")) return;
        await request("/" + encoded + "/permanent", {
          method: "DELETE"
        });
        status("ማሳወቂያው በቋሚነት ተሰርዟል።");
      }

      await loadData();
    } catch (error) {
      status("ተግባሩ አልተሳካም፦ " + error.message, true);
    }
  }

  async function saveSettings() {
    const types = {};
    document.querySelectorAll("[data-dn-type-setting]").forEach(input => {
      types[input.dataset.dnTypeSetting] = input.checked;
    });

    try {
      await request("/settings", {
        method: "PATCH",
        body: JSON.stringify({
          enabled: $("yamDNEnabled").checked,
          soundEnabled: $("yamDNSound").checked,
          types
        })
      });
      status("የማሳወቂያ Settings ተቀምጠዋል።");
      await loadSettings();
    } catch (error) {
      status("Settings ማስቀመጥ አልተቻለም፦ " + error.message, true);
    }
  }

  async function muteFor(minutes) {
    try {
      const mutedUntil = minutes > 0
        ? new Date(Date.now() + minutes * 60000).toISOString()
        : null;

      await request("/settings", {
        method: "PATCH",
        body: JSON.stringify({ mutedUntil })
      });

      status(minutes > 0
        ? "ማሳወቂያዎች ለጊዜው ዝም ብለዋል።"
        : "የMute ሁኔታ ተሰርዟል።");

      await loadSettings();
    } catch (error) {
      status("የMute ለውጥ አልተሳካም፦ " + error.message, true);
    }
  }

  root.addEventListener("click", event => {
    const tab = event.target.closest("[data-dn-tab]");
    if (tab) {
      activeTab = tab.dataset.dnTab;
      root.querySelectorAll("[data-dn-tab]").forEach(button => {
        button.classList.toggle("active", button === tab);
      });
      renderList();
      return;
    }

    const action = event.target.closest("[data-dn-action]");
    if (action) {
      performAction(action.dataset.dnAction, action.dataset.id);
    }
  });

  $("yamDNSearch").addEventListener("input", renderList);
  $("yamDNType").addEventListener("change", renderList);
  $("yamDNRefresh").addEventListener("click", loadData);
  $("yamDNSaveSettings").addEventListener("click", saveSettings);
  $("yamDNMarkAll").addEventListener("click", async () => {
    try {
      await request("/read-all", { method: "PATCH", body: "{}" });
      status("ያልተነበቡ ማሳወቂያዎች ተነብበዋል።");
      await loadData();
    } catch (error) {
      status("ሁሉንም ማንበብ አልተቻለም፦ " + error.message, true);
    }
  });

  root.querySelectorAll("[data-dn-mute]").forEach(button => {
    button.addEventListener("click", () => {
      muteFor(Number(button.dataset.dnMute));
    });
  });

  window.addEventListener("yam:dashboard-access-ready", event => {
    permitted = event.detail?.notifications === true;
    root.hidden = !permitted;

    if (permitted) {
      loadData();
      loadSettings();
      window.setInterval(loadData, 60000);
    }
  });

  window.addEventListener("yamForegroundPush", () => {
    if (permitted) loadData();
  });
})();
