(function () {
  "use strict";

  const API = "/api/shared-reminders";
  const $ = id => document.getElementById(id);
  const form = $("srForm");
  const list = $("srList");
  const status = $("srStatus");
  if (!form || !list) return;

  let items = [];
  let busy = false;
  let loading = false;

  function esc(value) {
    return String(value ?? "").replace(/[&<>"']/g, c => ({
      "&":"&amp;", "<":"&lt;", ">":"&gt;",
      '"':"&quot;", "'":"&#39;"
    })[c]);
  }

  function dateValue(value) {
    if (!value) return null;
    if (typeof value === "object" && value._seconds) {
      return new Date(value._seconds * 1000);
    }
    if (typeof value === "object" && value.seconds) {
      return new Date(value.seconds * 1000);
    }
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? null : d;
  }

  function toUtcIso(value) {
    const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(String(value || ""));
    if (!m) throw new Error("ትክክለኛ ቀንና ሰዓት ያስገቡ።");
    const [, y, mo, d, h, mi] = m.map((v, i) => i ? Number(v) : v);
    return new Date(Date.UTC(y, mo - 1, d, h - 3, mi)).toISOString();
  }

  function toAddisInput(value) {
    const d = dateValue(value);
    if (!d) return "";
    const parts = new Intl.DateTimeFormat("en-GB", {
      timeZone:"Africa/Addis_Ababa",
      year:"numeric", month:"2-digit", day:"2-digit",
      hour:"2-digit", minute:"2-digit", hourCycle:"h23"
    }).formatToParts(d);
    const v = Object.fromEntries(parts.map(p => [p.type, p.value]));
    return v.year + "-" + v.month + "-" + v.day + "T" + v.hour + ":" + v.minute;
  }

  function formatDate(value) {
    const d = dateValue(value);
    if (!d) return "ቀን አልተገለጸም";
    return new Intl.DateTimeFormat("am-ET-u-ca-ethiopic", {
      timeZone:"Africa/Addis_Ababa",
      year:"numeric", month:"long", day:"numeric",
      hour:"2-digit", minute:"2-digit", hour12:true
    }).format(d);
  }

  function show(message, error = false) {
    status.textContent = message;
    status.className = "sr-status" + (error ? " error" : "");
  }

  async function request(path = "", options = {}) {
    const response = await fetch(API + path, {
      ...options,
      headers: {
        "Content-Type":"application/json",
        ...(options.headers || {})
      }
    });
    let data = {};
    try { data = await response.json(); } catch (_) {}
    if (!response.ok || data.success === false) {
      throw new Error(data.error || data.message || "ጥያቄው አልተሳካም");
    }
    return data;
  }

  function render() {
    if (!items.length) {
      list.innerHTML = '<div class="sr-empty">📌 ገና የተመዘገበ የጋራ ማስታወሻ የለም።</div>';
      return;
    }

    list.innerHTML = items.map(item => {
      const done = item.status === "completed";
      return `
        <article class="sr-card ${done ? "done" : ""}">
          <div class="sr-card-head">
            <div>
              <h3>${esc(item.title)}</h3>
              <p class="sr-due">🕒 ${esc(formatDate(item.dueAt))}</p>
            </div>
            <span class="sr-state">${done ? "✓ ተጠናቋል" : "በመጠባበቅ ላይ"}</span>
          </div>
          ${item.description ? `<p class="sr-description">${esc(item.description).replace(/\n/g,"<br>")}</p>` : ""}
          <div class="sr-actions">
            ${!done ? `<button data-action="complete" data-id="${esc(item.id)}">✓ ተጠናቋል</button>
            <button data-action="edit" data-id="${esc(item.id)}">✎ አስተካክል</button>` : ""}
            <button data-action="history" data-id="${esc(item.id)}">📜 ታሪክ</button>
            <button class="sr-delete" data-action="delete" data-id="${esc(item.id)}">🗑 አጥፋ</button>
          </div>
          <div class="sr-history" id="sr-history-${esc(item.id)}" hidden></div>
        </article>`;
    }).join("");
  }

  async function load() {
    if (loading) return;
    loading = true;
    list.innerHTML = '<div class="sr-empty">ማስታወሻዎች እየተጫኑ ነው…</div>';
    try {
      const data = await request();
      items = data.items || [];
      render();
    } catch (error) {
      list.innerHTML = "";
      show("ማስታወሻዎችን መጫን አልተቻለም፦ " + error.message, true);
    } finally {
      loading = false;
    }
  }

  form.addEventListener("submit", async event => {
    event.preventDefault();
    if (busy) return;

    const title = $("srTitle").value.trim();
    const description = $("srDescription").value.trim();
    const dueAt = $("srDueAt").value;

    if (!title || !dueAt) {
      show("ርዕስና የሚፈጸምበት ቀን/ሰዓት ያስፈልጋሉ።", true);
      return;
    }

    busy = true;
    try {
      await request("", {
        method:"POST",
        body:JSON.stringify({
          title,
          description,
          dueAt:toUtcIso(dueAt)
        })
      });
      form.reset();
      show("የጋራ ማስታወሻው ተመዝግቧል።");
      await load();
    } catch (error) {
      show("ማስታወሻውን ማስቀመጥ አልተቻለም፦ " + error.message, true);
    } finally {
      busy = false;
    }
  });

  list.addEventListener("click", async event => {
    const button = event.target.closest("[data-action]");
    if (!button || busy) return;

    const id = button.dataset.id;
    const action = button.dataset.action;
    const item = items.find(x => x.id === id);
    if (!item) return;

    busy = true;
    try {
      if (action === "complete") {
        if (!confirm("ይህ ሥራ ተጠናቋል?")) return;
        await request("/" + encodeURIComponent(id) + "/complete", {method:"PATCH"});
        show("ሥራው ተጠናቋል ተብሎ ተመዝግቧል።");
        await load();
      }

      if (action === "delete") {
        if (!confirm("ይህን ማስታወሻ ማጥፋት ይፈልጋሉ?")) return;
        await request("/" + encodeURIComponent(id), {method:"DELETE"});
        show("ማስታወሻው ወደ ተሰረዙ ተመዝግቧል።");
        await load();
      }

      if (action === "edit") {
        const title = prompt("የማስታወሻ ርዕስ፦", item.title);
        if (title === null) return;
        const description = prompt("የሥራ ዝርዝር፦", item.description || "");
        if (description === null) return;

        const localDate = toAddisInput(item.dueAt);
        const dueText = prompt("የሚፈጸምበት ቀንና ሰዓት (YYYY-MM-DDTHH:mm)፦", localDate);
        if (dueText === null) return;
        if (!title.trim() || !dueText) throw new Error("ርዕስና ቀን/ሰዓት ያስፈልጋሉ።");

        await request("/" + encodeURIComponent(id), {
          method:"PATCH",
          body:JSON.stringify({
            title:title.trim(),
            description,
            dueAt:toUtcIso(dueText)
          })
        });
        show("ማስታወሻው ተስተካክሏል።");
        await load();
      }

      if (action === "history") {
        const panel = $("sr-history-" + id);
        if (!panel.hidden) {
          panel.hidden = true;
        } else {
          const data = await request("/" + encodeURIComponent(id) + "/history");
          panel.innerHTML = (data.items || []).map(entry => `
            <p>• ${esc(({created:"ተፈጠረ",updated:"ተስተካከለ",completed:"ተጠናቀቀ",deleted:"ተሰረዘ"}[entry.action] || "ሌላ ለውጥ"))} — ${esc(({owner:"ባለቤት",manager:"አስተዳዳሪ"}[entry.actorRole] || "ተጠቃሚ"))}
            <small>${esc(formatDate(entry.createdAt))}</small></p>
          `).join("") || "የታሪክ መረጃ የለም።";
          panel.hidden = false;
        }
      }
    } catch (error) {
      show("ለውጡን ማከናወን አልተቻለም፦ " + error.message, true);
    } finally {
      busy = false;
    }
  });

  $("srRefresh").addEventListener("click", load);
  load();
})();
