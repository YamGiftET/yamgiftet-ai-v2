(function () {
  "use strict";

  const API = "/api/shared-reminders";
  const MONTHS = [
    "መስከረም", "ጥቅምት", "ኅዳር", "ታኅሣሥ", "ጥር",
    "የካቲት", "መጋቢት", "ሚያዝያ", "ግንቦት", "ሰኔ",
    "ሐምሌ", "ነሐሴ", "ጳጉሜን"
  ];

  const $ = id => document.getElementById(id);
  let smartDataContext = null;
  let initialized = false;

  const state = {
    items: [],
    filter: "all",
    editingId: null,
    loading: false
  };

  function escapeHtml(value) {
    return String(value == null ? "" : value).replace(/[&<>"']/g, char => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    })[char]);
  }

  function addOptions(select, start, end, formatter) {
    select.innerHTML = "";
    for (let value = start; value <= end; value++) {
      const option = document.createElement("option");
      option.value = String(value);
      option.textContent = formatter ? formatter(value) : String(value);
      select.appendChild(option);
    }
  }

  function ethiopianToday() {
    const now = new Date();
    const localParts = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Africa/Addis_Ababa",
      year: "numeric", month: "2-digit", day: "2-digit"
    }).formatToParts(now);
    const part = type => Number(localParts.find(item => item.type === type)?.value);
    const gregorian = new Date(Date.UTC(part("year"), part("month") - 1, part("day"), 12));
    if (typeof window.gregorianToEthiopian !== "function") {
      throw new Error("ETHIOPIAN_CALENDAR_HELPER_UNAVAILABLE");
    }
    return window.gregorianToEthiopian(gregorian);
  }

  function initDateInputs() {
    const today = ethiopianToday();
    addOptions($("srEthMonth"), 1, 13, value => MONTHS[value - 1]);
    addOptions($("srEthDay"), 1, 30);
    $("srEthYear").value = today.year;
    $("srEthMonth").value = String(today.month);
    updateMonthDays();
    $("srEthDay").value = String(today.day);

    addOptions($("srHour"), 1, 12, value => String(value).padStart(2, "0"));
    addOptions($("srMinute"), 0, 59, value => String(value).padStart(2, "0"));

    const nowParts = new Intl.DateTimeFormat("en-US", {
      timeZone: "Africa/Addis_Ababa",
      hour: "numeric", minute: "numeric", hour12: true
    }).formatToParts(new Date());
    const hour = Number(nowParts.find(item => item.type === "hour")?.value || 12);
    const minute = Number(nowParts.find(item => item.type === "minute")?.value || 0);
    const period = nowParts.find(item => item.type === "dayPeriod")?.value || "AM";
    $("srHour").value = String(hour);
    $("srMinute").value = String(minute);
    $("srPeriod").value = period.toUpperCase();

    updateHeaderDate();
  }

  function updateMonthDays() {
    const year = Number($("srEthYear").value);
    const month = Number($("srEthMonth").value);
    const oldDay = Number($("srEthDay").value || 1);
    const days = month === 13 ? (year % 4 === 3 ? 6 : 5) : 30;
    addOptions($("srEthDay"), 1, days);
    $("srEthDay").value = String(Math.min(oldDay, days));
  }

  function updateHeaderDate() {
    const year = Number($("srEthYear").value);
    const month = Number($("srEthMonth").value);
    const day = Number($("srEthDay").value);
    if (year && month && day) {
      $("srToday").textContent = `${day} ${MONTHS[month - 1]} ${year}`;
    }
  }

  function getDueAtIso() {
    const year = Number($("srEthYear").value);
    const month = Number($("srEthMonth").value);
    const day = Number($("srEthDay").value);
    const hour12 = Number($("srHour").value);
    const minute = Number($("srMinute").value);
    const period = $("srPeriod").value;

    if (!year || !month || !day || !hour12 || !Number.isInteger(minute)) {
      throw new Error("ቀንና ሰዓት በትክክል ይምረጡ።");
    }
    if (typeof window.ethiopianToGregorian !== "function") {
      throw new Error("ETHIOPIAN_CALENDAR_HELPER_UNAVAILABLE");
    }

    const maxDay = month === 13 ? (year % 4 === 3 ? 6 : 5) : 30;
    if (day < 1 || day > maxDay) throw new Error("የኢትዮጵያ ቀኑ ትክክል አይደለም።");

    const gregorian = window.ethiopianToGregorian(year, month, day);
    let hour24 = hour12 % 12;
    if (period === "PM") hour24 += 12;

    // Interpret selected wall-clock time as Africa/Addis_Ababa (UTC+03:00).
    const utcMillis = Date.UTC(
      gregorian.year, gregorian.month - 1, gregorian.day,
      hour24 - 3, minute, 0, 0
    );
    const date = new Date(utcMillis);
    if (!Number.isFinite(date.getTime())) throw new Error("የተመረጠው ጊዜ ትክክል አይደለም።");
    return date.toISOString();
  }

  function formatDate(value) {
    const date = value && value.toDate ? value.toDate() : new Date(value);
    if (!Number.isFinite(date.getTime())) return "ያልታወቀ ቀን";
    return new Intl.DateTimeFormat("am-ET-u-ca-ethiopic", {
      timeZone: "Africa/Addis_Ababa",
      year: "numeric", month: "long", day: "numeric",
      hour: "numeric", minute: "2-digit", hour12: true
    }).format(date);
  }

  function dateMillis(value) {
    const date = value && value.toDate ? value.toDate() : new Date(value);
    return date.getTime();
  }

  function classify(item) {
    if (item.status === "completed") return "completed";
    if (dateMillis(item.dueAt) < Date.now()) return "overdue";
    return "upcoming";
  }

  function showStatus(message, kind) {
    const node = $("srStandaloneStatus");
    node.textContent = message || "";
    node.className = "sr-status" + (kind ? " is-" + kind : "");
  }

  async function request(path, options) {
    const requestOptions = Object.assign({
      credentials: "same-origin",
      cache: "no-store",
      headers: { "Accept": "application/json" }
    }, options || {});
    const method = String(requestOptions.method || "GET").toUpperCase();
    const response = method === "GET" &&
      smartDataContext && typeof smartDataContext.fetch === "function"
      ? await smartDataContext.fetch(path, requestOptions)
      : await fetch(path, requestOptions);

    let data;
    try { data = await response.json(); }
    catch (_) { throw new Error("ከServer የተሳሳተ ምላሽ ተመልሷል።"); }

    if (!response.ok || !data || data.success !== true) {
      throw new Error(data?.error || data?.message || ("HTTP " + response.status));
    }
    return data;
  }

  function renderStats() {
    const counts = { total: state.items.length, upcoming: 0, overdue: 0, completed: 0 };
    state.items.forEach(item => { counts[classify(item)]++; });
    $("srCountTotal").textContent = counts.total;
    $("srCountUpcoming").textContent = counts.upcoming;
    $("srCountOverdue").textContent = counts.overdue;
    $("srCountCompleted").textContent = counts.completed;
  }

  function renderList() {
    renderStats();
    const filtered = state.items.filter(item =>
      state.filter === "all" || classify(item) === state.filter
    );
    const list = $("srStandaloneList");

    if (!filtered.length) {
      list.innerHTML = '<div class="sr-empty-state"><span>📭</span><p>በዚህ ምድብ ውስጥ ማስታወሻ የለም።</p></div>';
      return;
    }

    list.innerHTML = filtered.map(item => {
      const status = classify(item);
      const statusText = status === "completed" ? "ተጠናቋል" :
        status === "overdue" ? "ጊዜው አልፏል" : "የሚመጣ";
      const cardClass = status === "completed" ? "is-completed" :
        status === "overdue" ? "is-overdue" : "";
      const badgeClass = status === "completed" ? "completed" :
        status === "overdue" ? "overdue" : "";
      return `
        <article class="sr-reminder-card ${cardClass}" data-reminder-id="${escapeHtml(item.id)}">
          <div class="sr-reminder-top">
            <div>
              <h3>${escapeHtml(item.title)}</h3>
              ${item.description ? `<p>${escapeHtml(item.description)}</p>` : ""}
              <div class="sr-reminder-due">🕒 ${escapeHtml(formatDate(item.dueAt))}</div>
            </div>
            <span class="sr-reminder-badge ${badgeClass}">${statusText}</span>
          </div>
          <div class="sr-reminder-actions">
            ${status !== "completed" ? `<button class="sr-action-btn" data-action="edit" data-id="${escapeHtml(item.id)}">✏️ አርትዕ</button>` : ""}
            ${status !== "completed" ? `<button class="sr-action-btn complete" data-action="complete" data-id="${escapeHtml(item.id)}">✓ አጠናቅቅ</button>` : ""}
            <button class="sr-action-btn" data-action="history" data-id="${escapeHtml(item.id)}">📜 ታሪክ</button>
            <button class="sr-action-btn delete" data-action="delete" data-id="${escapeHtml(item.id)}">🗑️ ወደ Trash</button>
          </div>
        </article>`;
    }).join("");
  }

  async function loadReminders() {
    if (state.loading) return;
    state.loading = true;
    $("srStandaloneRefresh").disabled = true;
    try {
      const data = await request(API + "?limit=200");
      if (!Array.isArray(data.items)) throw new Error("የማስታወሻ ዝርዝሩ ቅርጽ ትክክል አይደለም።");
      state.items = data.items.slice().sort((a, b) => dateMillis(a.dueAt) - dateMillis(b.dueAt));
      renderList();
    } catch (error) {
      showStatus(error.message || "ማስታወሻዎችን ማምጣት አልተቻለም።", "error");
      $("srStandaloneList").innerHTML =
        '<div class="sr-empty-state"><span>⚠️</span><p>መረጃውን ማምጣት አልተቻለም። ፈቃድዎን እና የServer ሁኔታን ያረጋግጡ።</p></div>';
    } finally {
      state.loading = false;
      $("srStandaloneRefresh").disabled = false;
    }
  }

  function resetForm() {
    state.editingId = null;
    $("srStandaloneForm").reset();
    $("srFormHeading").textContent = "አዲስ ማስታወሻ ፍጠር";
    $("srSaveButton").innerHTML = "<span>＋</span> ማስታወሻ አስቀምጥ";
    $("srCancelEdit").hidden = true;
    initDateInputs();
  }

  function beginEdit(id) {
    const item = state.items.find(entry => entry.id === id);
    if (!item || item.status === "completed") return;

    const due = new Date(dateMillis(item.dueAt));
    const local = new Date(due.getTime() + 3 * 60 * 60 * 1000);
    const gregorian = {
      year: local.getUTCFullYear(),
      month: local.getUTCMonth() + 1,
      day: local.getUTCDate()
    };
    const eth = window.gregorianToEthiopian(
      new Date(Date.UTC(gregorian.year, gregorian.month - 1, gregorian.day, 12))
    );
    let hour = local.getUTCHours();
    const period = hour >= 12 ? "PM" : "AM";
    hour = hour % 12 || 12;

    $("srNewTitle").value = item.title || "";
    $("srNewDescription").value = item.description || "";
    $("srEthYear").value = eth.year;
    $("srEthMonth").value = String(eth.month);
    updateMonthDays();
    $("srEthDay").value = String(eth.day);
    $("srHour").value = String(hour);
    $("srMinute").value = String(local.getUTCMinutes());
    $("srPeriod").value = period;

    state.editingId = id;
    $("srFormHeading").textContent = "ማስታወሻ አርትዕ";
    $("srSaveButton").textContent = "ለውጡን አስቀምጥ";
    $("srCancelEdit").hidden = false;
    showStatus("የማስታወሻውን መረጃ አስተካክለው ያስቀምጡ።");
    $("srStandaloneForm").scrollIntoView({ behavior: "smooth", block: "start" });
  }

  async function saveReminder(event) {
    event.preventDefault();
    if ($("srSaveButton").disabled) return;

    const title = $("srNewTitle").value.trim();
    const description = $("srNewDescription").value.trim();
    if (!title) return showStatus("የማስታወሻ ርዕስ ያስፈልጋል።", "error");

    let dueAt;
    try { dueAt = getDueAtIso(); }
    catch (error) { return showStatus(error.message, "error"); }

    const payload = { title, description, dueAt };
    const editingId = state.editingId;
    $("srSaveButton").disabled = true;

    try {
      if (editingId) {
        await request(API + "/" + encodeURIComponent(editingId), {
          method: "PATCH",
          headers: { "Content-Type": "application/json", "Accept": "application/json" },
          body: JSON.stringify(payload)
        });
        showStatus("ማስታወሻው በተሳካ ሁኔታ ተሻሽሏል።", "success");
      } else {
        await request(API, {
          method: "POST",
          headers: { "Content-Type": "application/json", "Accept": "application/json" },
          body: JSON.stringify(payload)
        });
        showStatus("አዲሱ ማስታወሻ ተፈጥሯል።", "success");
      }
      resetForm();
      await loadReminders();
    } catch (error) {
      showStatus(error.message || "ማስቀመጥ አልተቻለም።", "error");
    } finally {
      $("srSaveButton").disabled = false;
    }
  }

  async function completeReminder(id) {
    const item = state.items.find(entry => entry.id === id);
    if (!item || !window.confirm("ይህን ማስታወሻ እንደተጠናቀቀ ማስመዝገብ ይፈልጋሉ?")) return;
    try {
      await request(API + "/" + encodeURIComponent(id) + "/complete", { method: "PATCH" });
      showStatus("ማስታወሻው ተጠናቋል።", "success");
      await loadReminders();
    } catch (error) {
      showStatus(error.message || "ማጠናቀቅ አልተቻለም።", "error");
    }
  }

  async function deleteReminder(id) {
    const item = state.items.find(entry => entry.id === id);
    if (!item) return;
    if (!window.confirm("“" + item.title + "” ወደ Trash እንዲገባ ይፈልጋሉ? ይህ Soft Delete ነው።")) return;
    try {
      await request(API + "/" + encodeURIComponent(id), { method: "DELETE" });
      showStatus("ማስታወሻው Soft Delete ተደርጓል።", "success");
      if (state.editingId === id) resetForm();
      await loadReminders();
    } catch (error) {
      showStatus(error.message || "ማስወገድ አልተቻለም።", "error");
    }
  }

  function historyActionLabel(action) {
    return ({
      created: "ማስታወሻ ተፈጠረ",
      updated: "ማስታወሻ ተሻሻለ",
      completed: "ማስታወሻ ተጠናቀቀ",
      deleted: "ማስታወሻ Soft Delete ተደረገ"
    })[action] || "የማስታወሻ እንቅስቃሴ";
  }

  async function showHistory(id) {
    const item = state.items.find(entry => entry.id === id);
    if (!item) return;
    $("srHistoryPanel").hidden = false;
    $("srHistoryTitle").textContent = item.title;
    $("srHistoryList").innerHTML = '<div class="sr-empty-state"><p>ታሪክ በመጫን ላይ…</p></div>';
    $("srHistoryPanel").scrollIntoView({ behavior: "smooth", block: "start" });

    try {
      const data = await request(API + "/" + encodeURIComponent(id) + "/history");
      if (!Array.isArray(data.items)) throw new Error("የHistory ምላሽ ቅርጽ ትክክል አይደለም።");
      $("srHistoryList").innerHTML = data.items.length ? data.items.map(entry => `
        <article class="sr-history-item">
          <strong>${escapeHtml(historyActionLabel(entry.action))}</strong>
          <p>${escapeHtml(entry.actorRole || "")} · ${escapeHtml(entry.actorUid || "")}</p>
          <time>${escapeHtml(formatDate(entry.createdAt))}</time>
        </article>`).join("") :
        '<div class="sr-empty-state"><p>የታሪክ መዝገብ የለም።</p></div>';
    } catch (error) {
      $("srHistoryList").innerHTML =
        `<div class="sr-empty-state"><p>${escapeHtml(error.message || "History ማምጣት አልተቻለም።")}</p></div>`;
    }
  }

  function bindEvents() {
    // Bind date listeners once; resetForm() may rebuild the options repeatedly.
    $("srEthMonth").addEventListener("change", () => {
      updateMonthDays();
      updateHeaderDate();
    });
    $("srEthYear").addEventListener("change", () => {
      updateMonthDays();
      updateHeaderDate();
    });
    $("srEthDay").addEventListener("change", updateHeaderDate);

    $("srStandaloneForm").addEventListener("submit", saveReminder);
    $("srStandaloneRefresh").addEventListener("click", loadReminders);
    $("srCancelEdit").addEventListener("click", () => {
      resetForm();
      showStatus("አርትዖቱ ተቋርጧል።");
    });
    $("srCloseHistory").addEventListener("click", () => {
      $("srHistoryPanel").hidden = true;
    });

    document.querySelectorAll(".sr-tab").forEach(button => {
      button.addEventListener("click", () => {
        state.filter = button.dataset.filter || "all";
        document.querySelectorAll(".sr-tab").forEach(tab =>
          tab.classList.toggle("is-active", tab === button)
        );
        renderList();
      });
    });

    $("srStandaloneList").addEventListener("click", event => {
      const button = event.target.closest("button[data-action][data-id]");
      if (!button) return;
      const id = button.dataset.id;
      if (button.dataset.action === "edit") beginEdit(id);
      if (button.dataset.action === "complete") completeReminder(id);
      if (button.dataset.action === "delete") deleteReminder(id);
      if (button.dataset.action === "history") showHistory(id);
    });
  }

  async function start(context) {
    if (context !== undefined) smartDataContext = context;
    if (initialized) return loadReminders();

    try {
      initDateInputs();
      bindEvents();
      initialized = true;
      return loadReminders();
    } catch (error) {
      console.error("[dashboard-shared-reminders] initialization failed:", error);
      showStatus(error.message || "ሞጁሉን ማስጀመር አልተቻለም።", "error");
      throw error;
    }
  }

  window.yamSharedRemindersSetContext = function (context) {
    smartDataContext = context || null;
  };

  window.yamSharedRemindersStart = start;
  window.yamSharedRemindersLoad = loadReminders;
})();
