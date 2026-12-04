(function () {
  "use strict";

  const $ = id => document.getElementById(id);
  const API = "/api/security/users";
  let loaded = false;
  let loading = false;

  function message(text, isError) {
    const node = $("yamUserManagementMessage");
    if (!node) return;
    node.textContent = text || "";
    node.style.color = isError ? "#b91c1c" : "#065f46";
  }

  async function api(path, options) {
    const response = await fetch(path, Object.assign({
      headers: { "Accept": "application/json" },
      cache: "no-store"
    }, options || {}));

    let data = {};
    try { data = await response.json(); } catch (_) {}
    if (!response.ok || data.success !== true) {
      const error = data.error || ("HTTP_" + response.status);
      throw new Error(error);
    }
    return data;
  }

  function errorText(error) {
    const map = {
      INVALID_EMAIL: "የኢሜይል አድራሻው ትክክል አይደለም።",
      PASSWORD_LENGTH_MUST_BE_12_TO_128: "የይለፍ ቃሉ ከ12 እስከ 128 ቁምፊ መሆን አለበት።",
      ROLE_NOT_ALLOWED: "የተመረጠው ሚና አይፈቀድም።",
      EMAIL_ALREADY_EXISTS: "ይህ ኢሜይል አስቀድሞ ተመዝግቧል።",
      USER_CREATION_FAILED: "መለያው መፍጠር አልተሳካም።",
      USER_LIST_FAILED: "የመለያ ዝርዝሩን ማምጣት አልተቻለም።",
      OWNER_ACCOUNT_PROTECTED: "የOwner መለያ ከዚህ ሊቀየር አይችልም።",
      USER_NOT_FOUND: "መለያው አልተገኘም።",
      ROLE_CHANGE_FAILED: "የመለያ ሚና መቀየር አልተሳካም።",
      STATUS_CHANGE_FAILED: "የመለያ ሁኔታ መቀየር አልተሳካም።",
      SESSION_REVOCATION_FAILED: "የመግቢያ ክፍለ ጊዜዎችን መሰረዝ አልተሳካም።",
      ROLE_UPDATED_SESSION_REVOCATION_FAILED: "ሚናው ተቀይሯል፤ ግን sessions መሰረዝ አልተሳካም። የመለያውን ሁኔታ ያረጋግጡ።",
      ROLE_CHANGED_AUDIT_FAILED: "ሚናው ተቀይሯል፤ sessions ተሰርዘዋል፤ ግን Audit መመዝገብ አልተሳካም።",
      STATUS_UPDATED_SESSION_REVOCATION_FAILED: "የመለያው ሁኔታ ተቀይሯል፤ ግን sessions መሰረዝ አልተሳካም። ሁኔታውን ያረጋግጡ።",
      STATUS_CHANGED_AUDIT_FAILED: "የመለያው ሁኔታ ተቀይሯል፤ sessions ተሰርዘዋል፤ ግን Audit መመዝገብ አልተሳካም።",
      SESSIONS_REVOKED_AUDIT_FAILED: "Sessions ተሰርዘዋል፤ ግን Audit መመዝገብ አልተሳካም።"
    };
    return map[error.message] || ("ስህተት: " + error.message);
  }

  function cell(row, value, className) {
    const td = document.createElement("td");
    td.textContent = value == null || value === "" ? "—" : String(value);
    if (className) td.className = className;
    row.appendChild(td);
    return td;
  }

  function makeButton(label, action, uid) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = label;
    button.addEventListener("click", () => action(uid, button));
    return button;
  }

  function renderUsers(users) {
    const host = $("yamUserManagementList");
    if (!host) return;
    host.replaceChildren();

    const managed = users.filter(user =>
      user && (user.role === "manager" || user.role === "employee")
    );

    if (!managed.length) {
      host.textContent = "እስካሁን Manager/Employee መለያ አልተፈጠረም።";
      return;
    }

    const wrap = document.createElement("div");
    wrap.className = "yam-user-management-table-wrap";
    const table = document.createElement("table");
    table.className = "yam-user-management-table";
    const thead = document.createElement("thead");
    const headRow = document.createElement("tr");
    ["ስም / ኢሜይል", "ሚና", "ሁኔታ", "የመጨረሻ መግቢያ", "እርምጃ"].forEach(label => {
      const th = document.createElement("th");
      th.textContent = label;
      headRow.appendChild(th);
    });
    thead.appendChild(headRow);
    table.appendChild(thead);

    const tbody = document.createElement("tbody");
    managed.forEach(user => {
      const tr = document.createElement("tr");
      const identity = document.createElement("td");
      const name = document.createElement("strong");
      name.textContent = user.displayName || "—";
      const email = document.createElement("div");
      email.textContent = user.email || "—";
      identity.append(name, email);
      tr.appendChild(identity);

      cell(tr, user.role === "manager" ? "Manager" : "Employee");
      cell(tr, user.disabled ? "ታግዷል" : "ንቁ", "yam-user-management-status");
      cell(tr, user.lastSignInTime || "ገና አልገባም");

      const actions = document.createElement("td");
      const roleSelect = document.createElement("select");
      roleSelect.setAttribute("aria-label", "የመለያ ሚና");
      [
        { value: "manager", label: "Manager" },
        { value: "employee", label: "Employee" }
      ].forEach(optionData => {
        const option = document.createElement("option");
        option.value = optionData.value;
        option.textContent = optionData.label;
        roleSelect.appendChild(option);
      });
      roleSelect.value = user.role;

      actions.appendChild(roleSelect);
      actions.appendChild(makeButton("ሚና ቀይር", async (uid, button) => {
        if (roleSelect.value === user.role) {
          message("ሚናው አልተቀየረም።", false);
          return;
        }
        if (!confirm("የዚህን መለያ ሚና መቀየር ይፈልጋሉ? ክፍለ ጊዜዎቹም ይሰረዛሉ።")) return;
        button.disabled = true;
        try {
          await api(API + "/" + encodeURIComponent(uid) + "/role", {
            method: "PATCH",
            headers: { "Content-Type": "application/json", "Accept": "application/json" },
            body: JSON.stringify({ role: roleSelect.value })
          });
          message("የመለያው ሚና ተቀይሯል።", false);
          await loadUsers();
        } catch (error) {
          message(errorText(error), true);
          button.disabled = false;
          if ([
            "ROLE_UPDATED_SESSION_REVOCATION_FAILED",
            "ROLE_CHANGED_AUDIT_FAILED"
          ].includes(error.message)) {
            await loadUsers();
          }
        }
      }, user.uid));

      actions.appendChild(makeButton(user.disabled ? "አንቃ" : "አግድ", async (uid, button) => {
        const nextDisabled = !user.disabled;
        if (!confirm(nextDisabled
          ? "ይህን መለያ ማገድ ይፈልጋሉ?"
          : "ይህን መለያ እንደገና ማንቃት ይፈልጋሉ?")) return;
        button.disabled = true;
        try {
          await api(API + "/" + encodeURIComponent(uid) + "/status", {
            method: "PATCH",
            headers: { "Content-Type": "application/json", "Accept": "application/json" },
            body: JSON.stringify({ disabled: nextDisabled })
          });
          message(nextDisabled ? "መለያው ታግዷል።" : "መለያው ነቅቷል።", false);
          await loadUsers();
        } catch (error) {
          message(errorText(error), true);
          button.disabled = false;
          if ([
            "STATUS_UPDATED_SESSION_REVOCATION_FAILED",
            "STATUS_CHANGED_AUDIT_FAILED"
          ].includes(error.message)) {
            await loadUsers();
          }
        }
      }, user.uid));

      actions.appendChild(makeButton("Sessions ሰርዝ", async (uid, button) => {
        if (!confirm("የዚህን ተጠቃሚ የመግቢያ sessions መሰረዝ ይፈልጋሉ?")) return;
        button.disabled = true;
        try {
          await api(API + "/" + encodeURIComponent(uid) + "/revoke-sessions", {
            method: "POST",
            headers: { "Content-Type": "application/json", "Accept": "application/json" },
            body: "{}"
          });
          message("የመግቢያ sessions ተሰርዘዋል።", false);
        } catch (error) {
          message(errorText(error), true);
        } finally {
          button.disabled = false;
        }
      }, user.uid));

      tr.appendChild(actions);
      tbody.appendChild(tr);
    });

    table.appendChild(tbody);
    wrap.appendChild(table);
    host.appendChild(wrap);
  }

  async function loadUsers() {
    if (loading) return;
    loading = true;
    const host = $("yamUserManagementList");
    if (host) host.textContent = "የመለያ ዝርዝሩ በመጫን ላይ ነው…";
    const refresh = $("yamUserManagementRefresh");
    if (refresh) refresh.disabled = true;

    try {
      const data = await api(API, { method: "GET" });
      renderUsers(Array.isArray(data.users) ? data.users : []);
      loaded = true;
    } catch (error) {
      if (host) host.textContent = errorText(error);
      message(errorText(error), true);
    } finally {
      loading = false;
      if (refresh) refresh.disabled = false;
    }
  }

  document.addEventListener("DOMContentLoaded", function () {
    const card = $("yamUserManagementCard");
    const panel = $("yamUserManagementPanel");
    const form = $("yamUserCreateForm");
    if (!card || !panel || !form) return;

    card.addEventListener("click", function () {
      const open = panel.hidden;
      panel.hidden = !open;
      card.setAttribute("aria-expanded", String(open));
      if (open && !loaded) loadUsers();
      if (open) panel.scrollIntoView({ behavior: "smooth", block: "nearest" });
    });

    $("yamUserManagementRefresh").addEventListener("click", loadUsers);

    form.addEventListener("submit", async function (event) {
      event.preventDefault();
      const submit = $("yamUserCreateSubmit");
      const payload = {
        displayName: $("yamNewUserName").value.trim(),
        email: $("yamNewUserEmail").value.trim(),
        password: $("yamNewUserPassword").value,
        role: $("yamNewUserRole").value
      };

      if (payload.password.length < 12 || payload.password.length > 128) {
        message("የይለፍ ቃሉ ከ12 እስከ 128 ቁምፊ መሆን አለበት።", true);
        return;
      }

      submit.disabled = true;
      message("መለያው በመፍጠር ላይ ነው…", false);
      try {
        const result = await api(API, {
          method: "POST",
          headers: { "Content-Type": "application/json", "Accept": "application/json" },
          body: JSON.stringify(payload)
        });
        $("yamNewUserPassword").value = "";
        form.reset();
        message(
          (result.user && result.user.email ? result.user.email : payload.email) +
          " — መለያው ተፈጥሯል።",
          false
        );
        loaded = false;
        await loadUsers();
      } catch (error) {
        message(errorText(error), true);
      } finally {
        submit.disabled = false;
      }
    });
  });
})();
