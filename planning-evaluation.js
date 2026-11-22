(() => {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const state = { plans: [], evaluations: new Map(), suppliers: [], busy: false };

  const metricLabels = {
    sales: "የሽያጭ ገቢ",
    orders: "የትዕዛዝ ዋጋ",
    expenses: "ወጪ",
    purchases: "ጠቅላላ ግዢ",
    raw_material_purchases: "የጥሬ ዕቃ ግዢ",
    production: "የምርት መጠን"
  };

  const statusLabels = {
    not_started: "አልተጀመረም",
    in_progress: "በሂደት ላይ",
    at_risk: "አደጋ ላይ",
    achieved: "ተሳክቷል",
    overdue: "ጊዜው አልፏል"
  };

  const periodLabels = {
    daily: "ዕለታዊ",
    weekly: "ሳምንታዊ",
    monthly: "ወርሃዊ",
    quarterly: "የሩብ ዓመት",
    yearly: "ዓመታዊ",
    custom: "በተመረጠ ጊዜ"
  };

  function escapeHtml(value) {
    return String(value ?? "").replace(/[&<>"']/g, (char) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;",
      '"': "&quot;", "'": "&#39;"
    })[char]);
  }

  function number(value) {
    const n = Number(value);
    return Number.isFinite(n) ? n : 0;
  }

  function formatNumber(value) {
    return number(value).toLocaleString("en-US", {
      maximumFractionDigits: 2
    });
  }

  function formatDate(iso) {
    if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(String(iso))) {
      return "—";
    }

    const date = new Date(`${iso}T12:00:00Z`);
    if (Number.isNaN(date.getTime())) return escapeHtml(iso);

    try {
      if (typeof window.gregorianToEthiopian === "function" &&
          typeof window.formatEthiopianDate === "function") {
        const eth = window.gregorianToEthiopian(date);
        if (eth) {
          return window.formatEthiopianDate(eth.year, eth.month, eth.day);
        }
      }
    } catch (error) {
      console.warn("Ethiopian date formatting unavailable:", error);
    }

    return iso;
  }

  function localISODate() {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Africa/Addis_Ababa",
      year: "numeric", month: "2-digit", day: "2-digit"
    }).formatToParts(new Date());
    const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
    return `${values.year}-${values.month}-${values.day}`;
  }

  function setMessage(message, isError = false) {
    const node = $("planningFormMessage");
    if (!node) return;
    node.textContent = message || "";
    node.style.color = isError ? "#b42318" : "";
  }

  function setListMessage(message, isError = false) {
    const node = $("planningListMessage");
    if (!node) return;
    node.textContent = message || "";
    node.style.color = isError ? "#b42318" : "";
  }

  async function api(path, options = {}) {
    const response = await fetch(`/api${path}`, {
      credentials: "same-origin",
      ...options,
      headers: {
        Accept: "application/json",
        ...(options.body ? { "Content-Type": "application/json" } : {}),
        ...(options.headers || {})
      }
    });

    let data;
    try {
      data = await response.json();
    } catch {
      throw new Error(`API መልስ ማንበብ አልተቻለም (HTTP ${response.status})`);
    }

    if (!response.ok || data.success === false) {
      throw new Error(data.error || `ጥያቄው አልተሳካም (HTTP ${response.status})`);
    }
    return data;
  }

  function requestId() {
    if (window.crypto && typeof window.crypto.randomUUID === "function") {
      return window.crypto.randomUUID();
    }
    return `planning-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  }

  function isPurchaseMetric(metric) {
    return ["purchases", "raw_material_purchases"].includes(metric);
  }

  function updateSupplierField() {
    const field = $("planningSupplierField");
    if (field) field.hidden = !isPurchaseMetric($("planningMetric").value);
  }

  async function loadSuppliers() {
    const select = $("planningSupplierId");
    if (!select) return;

    try {
      const data = await api("/suppliers");
      state.suppliers = Array.isArray(data.suppliers) ? data.suppliers : [];

      select.replaceChildren();
      const allOption = document.createElement("option");
      allOption.value = "";
      allOption.textContent = "ሁሉም አቅራቢዎች";
      select.appendChild(allOption);

      state.suppliers.forEach((supplier) => {
        if (!supplier || !supplier.id) return;
        const option = document.createElement("option");
        option.value = supplier.id;
        option.textContent = supplier.name || "ስም ያልተገለጸ አቅራቢ";
        select.appendChild(option);
      });
    } catch (error) {
      console.warn("Planning suppliers unavailable:", error);
    }
  }

  function getFormPayload() {
    const title = $("planningTitle").value.trim();
    const metric = $("planningMetric").value;
    const targetText = $("planningTarget").value.trim();
    const target = Number(targetText);
    const unit = $("planningUnit").value.trim();
    const periodType = $("planningPeriod").value;
    const startDate = $("planningStartDate").value;
    const endDate = $("planningEndDate").value;
    const notes = $("planningNotes").value.trim();

    if (!title || !metric || !periodType || !startDate || !endDate ||
        targetText === "" || !Number.isFinite(target) || target < 0) {
      throw new Error("ርዕስ፣ መለኪያ፣ Target፣ የጊዜ አይነትና ቀኖችን በትክክል ሙላ።");
    }
    if (endDate < startDate) {
      throw new Error("የመጨረሻ ቀን ከመጀመሪያ ቀን በፊት መሆን አይችልም።");
    }

    const payload = { title, metric, target, unit, periodType, startDate, endDate, notes };
    if (isPurchaseMetric(metric)) {
      payload.supplierId = $("planningSupplierId").value;
    }
    return payload;
  }

  function resetForm() {
    $("planningForm").reset();
    updateSupplierField();
    $("planningEditId").value = "";
    $("planningSubmit").textContent = "ዕቅድ አስቀምጥ";
    $("planningCancelEdit").hidden = true;
    setMessage("");
  }

  function startEdit(plan) {
    $("planningEditId").value = plan.id;
    $("planningTitle").value = plan.title || "";
    $("planningMetric").value = plan.metric || "sales";
    $("planningSupplierId").value = plan.supplierId || "";
    updateSupplierField();
    $("planningTarget").value = plan.target ?? "";
    $("planningUnit").value = plan.unit || "";
    $("planningPeriod").value = plan.periodType || "monthly";
    $("planningStartDate").value = plan.startDate || "";
    $("planningEndDate").value = plan.endDate || "";
    $("planningNotes").value = plan.notes || "";
    $("planningSubmit").textContent = "ለውጡን አስቀምጥ";
    $("planningCancelEdit").hidden = false;
    setMessage("ዕቅዱን እያስተካከልክ ነው።");
    $("planningForm").scrollIntoView({ behavior: "smooth", block: "start" });
  }

  function renderSummary() {
    const evaluations = state.plans.map((plan) => state.evaluations.get(plan.id)).filter(Boolean);
    const statusOf = (plan) => state.evaluations.get(plan.id)?.status || "not_started";

    $("planningTotal").textContent = String(state.plans.length);
    $("planningActive").textContent = String(state.plans.filter((p) =>
      ["in_progress", "at_risk", "not_started"].includes(statusOf(p))
    ).length);
    $("planningAchieved").textContent = String(state.plans.filter((p) =>
      statusOf(p) === "achieved"
    ).length);
    $("planningOverdue").textContent = String(state.plans.filter((p) =>
      statusOf(p) === "overdue"
    ).length);
  }

  function remainingTime(evaluation) {
    const today = evaluation.today || localISODate();
    const end = evaluation.endDate;
    if (!end) return "ቀን አልተወሰነም";

    const difference = Math.round(
      (new Date(`${end}T12:00:00Z`) - new Date(`${today}T12:00:00Z`)) / 86400000
    );
    if (evaluation.status === "achieved") return "ግቡ ተሳክቷል";
    if (difference > 0) return `${difference} ቀን ቀርቷል`;
    if (difference === 0) return "የመጨረሻ ቀን ዛሬ ነው";
    return `${Math.abs(difference)} ቀን አልፏል`;
  }

  function renderPlans() {
    const query = ($("planningSearch").value || "").trim().toLowerCase();
    const wantedStatus = $("planningStatusFilter").value;
    const visible = state.plans.filter((plan) => {
      const evaluation = state.evaluations.get(plan.id);
      const haystack = `${plan.title || ""} ${plan.notes || ""} ${metricLabels[plan.metric] || plan.metric || ""}`.toLowerCase();
      return (!query || haystack.includes(query)) &&
        (!wantedStatus || (evaluation && evaluation.status === wantedStatus));
    });

    const container = $("planningList");
    if (!visible.length) {
      container.innerHTML = "";
      setListMessage(state.plans.length
        ? "ከፍለጋው ጋር የሚስማማ ዕቅድ አልተገኘም።"
        : "እስካሁን ዕቅድ አልተመዘገበም።");
      return;
    }

    setListMessage("");
    container.innerHTML = visible.map((plan) => {
      const evaluation = state.evaluations.get(plan.id);
      const status = evaluation?.status || "not_started";
      const achievement = evaluation ? number(evaluation.achievement) : 0;
      const progress = Math.max(0, Math.min(100, achievement));
      const unit = plan.unit ? ` ${escapeHtml(plan.unit)}` : "";
      return `
        <article class="planning-plan-card" data-plan-id="${escapeHtml(plan.id)}">
          <div class="planning-plan-heading">
            <div>
              <h3>${escapeHtml(plan.title || "ርዕስ የለም")}</h3>
              <p>${escapeHtml(metricLabels[plan.metric] || plan.metric || "—")} · ${escapeHtml(periodLabels[plan.periodType] || plan.periodType || "—")}</p>
            </div>
            <span class="planning-status planning-status-${escapeHtml(status)}">${escapeHtml(statusLabels[status] || status)}</span>
          </div>
          <div class="planning-plan-dates">
            <span>መጀመሪያ፦ ${escapeHtml(formatDate(plan.startDate))}</span>
            <span>መጨረሻ፦ ${escapeHtml(formatDate(plan.endDate))}</span>
          </div>
          <div class="planning-plan-progress">
            <div><span>የግብ ስኬት</span><strong>${formatNumber(achievement)}%</strong></div>
            <div class="planning-progress-track"><span style="width:${progress}%"></span></div>
          </div>
          <p class="planning-plan-target">Target፦ ${formatNumber(plan.target)}${unit}</p>
          <p class="planning-plan-remaining">${escapeHtml(evaluation ? remainingTime(evaluation) : "ግምገማ እየተጫነ ነው")}</p>
          <div class="planning-plan-actions">
            <button type="button" data-action="evaluate" data-id="${escapeHtml(plan.id)}">ግምገማ</button>
            <button type="button" data-action="edit" data-id="${escapeHtml(plan.id)}">አስተካክል</button>
            <button type="button" data-action="extend" data-id="${escapeHtml(plan.id)}">ጊዜ አራዝም</button>
            <button type="button" data-action="history" data-id="${escapeHtml(plan.id)}">ታሪክ</button>
          </div>
        </article>`;
    }).join("");
  }

  async function loadEvaluation(id) {
    const data = await api(`/planning/${encodeURIComponent(id)}/evaluation`);
    state.evaluations.set(id, data.evaluation);
    return data.evaluation;
  }

  async function loadPlans() {
    setListMessage("ዕቅዶች እየተጫኑ ነው…");
    try {
      const data = await api("/planning");
      state.plans = Array.isArray(data.plans) ? data.plans : [];
      await Promise.all(state.plans.map(async (plan) => {
        try {
          await loadEvaluation(plan.id);
        } catch (error) {
          console.warn("Planning evaluation unavailable:", plan.id, error);
        }
      }));
      renderSummary();
      renderPlans();
    } catch (error) {
      setListMessage(error.message || "ዕቅዶችን ማንበብ አልተቻለም።", true);
    }
  }

  function renderEvaluation(evaluation) {
    const panel = $("planningEvaluationPanel");
    panel.hidden = false;
    $("planningEvaluationSubtitle").textContent = evaluation.title || "";
    const unit = evaluation.unit ? ` ${escapeHtml(evaluation.unit)}` : "";
    const status = evaluation.status || "not_started";
    const achievement = number(evaluation.achievement);
    const todayISO = evaluation.today || localISODate();
    const startMs = new Date(`${evaluation.startDate}T12:00:00Z`).getTime();
    const endMs = new Date(`${evaluation.endDate}T12:00:00Z`).getTime();
    const todayMs = new Date(`${todayISO}T12:00:00Z`).getTime();
    const totalDays = Math.max(1, Math.round((endMs - startMs) / 86400000));
    const elapsedDays = Math.round((todayMs - startMs) / 86400000);
    const timeProgress = evaluation.timeProgress == null
      ? (todayISO < evaluation.startDate ? 0 : todayISO > evaluation.endDate ? 100 : Number(Math.min(100, Math.max(0, elapsedDays / totalDays * 100)).toFixed(2)))
      : number(evaluation.timeProgress);
    const statusReasons = {
      achieved: "የዕቅዱ ግብ ተሳክቷል።",
      overdue: "የዕቅዱ የመጨረሻ ቀን አልፏል፣ ግን ግቡ አልተሟላም።",
      at_risk: "የጊዜ እድገት ከግብ ስኬት በ20 መቶኛ ነጥብ ወይም ከዚያ በላይ ቀድሟል።",
      in_progress: "ዕቅዱ በሂደት ላይ ነው።",
      not_started: "እስካሁን የግብ ስኬት አልተመዘገበም።"
    };
    const remaining = number(evaluation.remaining);
    const variance = number(evaluation.variance);
    const actual = number(evaluation.actual);
    const target = number(evaluation.target);

    $("planningEvaluationContent").innerHTML = `
      <div class="planning-evaluation-grid">
        <div><span>ሁኔታ</span><strong class="planning-status planning-status-${escapeHtml(status)}">${escapeHtml(statusLabels[status] || status)}</strong></div>
        <div><span>የግብ ስኬት</span><strong>${formatNumber(achievement)}%</strong></div>
        <div><span>የጊዜ እድገት</span><strong>${formatNumber(timeProgress)}%</strong></div>
        <div><span>Target</span><strong>${formatNumber(target)}${unit}</strong></div>
        <div><span>ትክክለኛ ውጤት</span><strong>${formatNumber(actual)}${unit}</strong></div>
        <div><span>የቀረ ግብ</span><strong>${formatNumber(remaining)}${unit}</strong></div>
        <div><span>ልዩነት (Actual − Target)</span><strong>${variance > 0 ? "+" : ""}${formatNumber(variance)}${unit}</strong></div>
        <div><span>የቀረ ጊዜ</span><strong>${escapeHtml(remainingTime(evaluation))}</strong></div>
      </div>
      <p class="planning-evaluation-reason">${escapeHtml(evaluation.statusReason || statusReasons[status] || "የሁኔታ ማብራሪያ የለም።")}</p>
      <p>የዕቅድ ጊዜ፦ ${escapeHtml(formatDate(evaluation.startDate))} – ${escapeHtml(formatDate(evaluation.endDate))}</p>
      <p>የግምገማ ቀን፦ ${escapeHtml(formatDate(todayISO))}</p>
      ${evaluation.status === "overdue" ? '<p class="planning-alert">ማስጠንቀቂያ፦ የዕቅዱ ጊዜ አልፏል። አዲስ የማስፈጸሚያ እርምጃ ይወስኑ።</p>' : ""}
      ${evaluation.status === "at_risk" ? '<p class="planning-alert">የግብ ስኬት ከጊዜ እድገት በኋላ ነው፤ የማሻሻያ እርምጃ ያቅዱ።</p>' : ""}
    `;
    panel.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }

  async function showEvaluation(id) {
    try {
      const evaluation = await loadEvaluation(id);
      renderEvaluation(evaluation);
      renderSummary();
      renderPlans();
    } catch (error) {
      setListMessage(error.message || "ግምገማውን ማሳየት አልተቻለም።", true);
    }
  }

  async function showHistory(id) {
    const content = $("planningHistoryContent");
    content.textContent = "ታሪክ እየተጫነ ነው…";
    try {
      const data = await api(`/planning/${encodeURIComponent(id)}/history`);
      const history = Array.isArray(data.history) ? data.history : [];
      if (!history.length) {
        content.textContent = "ለዚህ ዕቅድ የለውጥ ታሪክ አልተገኘም።";
        return;
      }
      content.innerHTML = history.map((entry) => `
        <article class="planning-history-entry">
          <strong>${escapeHtml(entry.updatedAt || entry.createdAt || "ቀን የለም")}</strong>
          <p>የተለወጠው መረጃ፦ ${escapeHtml(Object.keys(entry.after || {}).join(", ") || "—")}</p>
          <details><summary>የቀድሞና የአሁን መረጃ</summary>
            <h4>ከለውጡ በፊት</h4><pre>${escapeHtml(JSON.stringify(entry.before || {}, null, 2))}</pre>
            <h4>ከለውጡ በኋላ</h4><pre>${escapeHtml(JSON.stringify(entry.after || {}, null, 2))}</pre>
          </details>
        </article>`).join("");
    } catch (error) {
      content.textContent = error.message || "የለውጥ ታሪክን ማንበብ አልተቻለም።";
    }
  }

  async function extendPlan(plan) {
    const currentEnd = plan.endDate || localISODate();
    const nextEnd = window.prompt(
      `አዲሱን የመጨረሻ ቀን በYYYY-MM-DD አስገባ።\nየአሁኑ ቀን፦ ${currentEnd}`,
      currentEnd
    );
    if (nextEnd === null) return;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(nextEnd) || nextEnd <= currentEnd) {
      window.alert("አዲሱ ቀን ከአሁኑ የመጨረሻ ቀን በኋላ ያለ ትክክለኛ YYYY-MM-DD ቀን መሆን አለበት።");
      return;
    }
    try {
      await api(`/planning/${encodeURIComponent(plan.id)}`, {
        method: "PATCH",
        body: JSON.stringify({ endDate: nextEnd })
      });
      setMessage("የዕቅዱ ጊዜ ተራዝሟል።");
      await loadPlans();
      await showEvaluation(plan.id);
      await showHistory(plan.id);
    } catch (error) {
      window.alert(error.message || "ጊዜውን ማራዘም አልተቻለም።");
    }
  }

  async function submitForm(event) {
    event.preventDefault();
    if (state.busy) return;
    state.busy = true;
    $("planningSubmit").disabled = true;
    try {
      const payload = getFormPayload();
      const editingId = $("planningEditId").value;

      if (!editingId) {
        const duplicate = await api("/planning/check-duplicate", {
          method: "POST",
          body: JSON.stringify(payload)
        });
        if (duplicate.duplicate) {
          const titles = (duplicate.matches || []).map((item) => item.title).join("፣ ");
          const proceed = window.confirm(
            `${duplicate.warning || "ተመሳሳይ ዕቅድ አለ።"}\n${titles}\n\nአሁንም ይህን ዕቅድ መፍጠር ይፈልጋሉ?`
          );
          if (!proceed) return;
        }
        await api("/planning", {
          method: "POST",
          body: JSON.stringify({ ...payload, requestId: requestId() })
        });
        setMessage("ዕቅዱ ተመዝግቧል።");
      } else {
        await api(`/planning/${encodeURIComponent(editingId)}`, {
          method: "PATCH",
          body: JSON.stringify(payload)
        });
        setMessage("የዕቅዱ ለውጥ ተመዝግቧል።");
      }

      resetForm();
      await loadPlans();
    } catch (error) {
      setMessage(error.message || "ዕቅዱን ማስቀመጥ አልተቻለም።", true);
    } finally {
      state.busy = false;
      $("planningSubmit").disabled = false;
    }
  }

  function handlePlanAction(event) {
    const button = event.target.closest("button[data-action][data-id]");
    if (!button) return;
    const plan = state.plans.find((item) => item.id === button.dataset.id);
    if (!plan) return;

    if (button.dataset.action === "evaluate") showEvaluation(plan.id);
    if (button.dataset.action === "edit") startEdit(plan);
    if (button.dataset.action === "extend") extendPlan(plan);
    if (button.dataset.action === "history") showHistory(plan.id);
  }

  function init() {
    const today = localISODate();
    $("planningToday").textContent = formatDate(today);

    $("planningForm").addEventListener("submit", submitForm);
    $("planningMetric").addEventListener("change", updateSupplierField);
    updateSupplierField();
    $("planningCancelEdit").addEventListener("click", resetForm);
    $("planningReload").addEventListener("click", loadPlans);
    $("planningSearch").addEventListener("input", renderPlans);
    $("planningStatusFilter").addEventListener("change", renderPlans);
    $("planningList").addEventListener("click", handlePlanAction);
    $("planningCloseEvaluation").addEventListener("click", () => {
      $("planningEvaluationPanel").hidden = true;
    });

    loadSuppliers().finally(loadPlans);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init, { once: true });
  } else {
    init();
  }
})();
