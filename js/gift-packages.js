(() => {
  "use strict";

  const statusEl = document.getElementById("giftPackageCatalogStatus");
  const grid = document.getElementById("giftPackageCatalog");
  const historySection = document.getElementById("giftPackageHistorySection");
  const historyStatus = document.getElementById("giftPackageHistoryStatus");
  const historyGrid = document.getElementById("giftPackageHistory");
  const assemblyHistorySection = document.getElementById("giftPackageAssemblyHistorySection");
  const assemblyHistoryStatus = document.getElementById("giftPackageAssemblyHistoryStatus");
  const assemblyHistoryGrid = document.getElementById("giftPackageAssemblyHistory");
  const createSection = document.getElementById("giftPackageCreateSection");
  const createForm = document.getElementById("giftPackageCreateForm");
  const componentsEl = document.getElementById("giftPackageComponents");
  const createStatus = document.getElementById("giftPackageCreateStatus");
  const editSection = document.getElementById("giftPackageEditSection");
  const editForm = document.getElementById("giftPackageEditForm");
  const editComponentsEl = document.getElementById("giftPackageEditComponents");
  const editStatus = document.getElementById("giftPackageEditStatus");
  const editComponentsEnabled = document.getElementById("giftPackageEditComponentsEnabled");
  const editComponentsWrap = document.getElementById("giftPackageEditComponentsWrap");

  let products = [];
  let currentRole = "";
  let createSetupDone = false;

  function makeText(tag, className, value) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    el.textContent = value == null ? "" : String(value);
    return el;
  }

  async function requestJSON(url, options = {}, context = null) {
    const requestOptions = {
      ...options,
      headers: {
        Accept: "application/json",
        ...(options.headers || {})
      },
      cache: "no-store"
    };
    const response = context && (!options.method || options.method.toUpperCase() === "GET")
      ? await context.fetch(url, requestOptions)
      : await fetch(url, requestOptions);
    const data = await response.json();
    if (!response.ok || data.success !== true) {
      const error = new Error(data.error || data.message || "Request failed");
      error.status = response.status;
      throw error;
    }
    return data;
  }

  function localDateValue() {
    const now = new Date();
    const year = now.getFullYear();
    const month = String(now.getMonth() + 1).padStart(2, "0");
    const day = String(now.getDate()).padStart(2, "0");
    return year + "-" + month + "-" + day;
  }

  function newRequestId() {
    if (window.crypto && typeof window.crypto.randomUUID === "function") {
      return window.crypto.randomUUID();
    }
    return "assembly-" + Date.now().toString(36) + "-" +
      Math.random().toString(36).slice(2) + "-" +
      Math.random().toString(36).slice(2);
  }

  function renderCatalog(packages) {
    if (!packages.length) {
      grid.replaceChildren();
      statusEl.textContent = "የተመዘገቡ ፓኬጆች የሉም።";
      return;
    }

    const canAssemble = ["owner", "manager"].includes(currentRole);

    const cards = packages.map(pkg => {
      const card = makeText("article", "gp-card", "");
      card.append(
        makeText("h2", "", pkg.packageName || "ስም ያልተገለጸ"),
        makeText("p", "", pkg.description || "መግለጫ የለም"),
        makeText("p", "", "ምድብ: " + (pkg.category || "ያልተገለጸ")),
        makeText("p", "gp-price",
          pkg.priceStage === "assembled" && pkg.finalPrice != null &&
          Number.isFinite(Number(pkg.finalPrice))
            ? "የመጨረሻ ዋጋ: " + Number(pkg.finalPrice).toLocaleString("en-US") + " ብር"
            : pkg.priceStage === "pre-assembly" && pkg.temporaryPrice != null &&
              Number.isFinite(Number(pkg.temporaryPrice))
              ? "የጊዜያዊ ዋጋ: " + Number(pkg.temporaryPrice).toLocaleString("en-US") + " ብር"
              : "ዋጋ አልተረጋገጠም"),
        makeText("p", "gp-status", "ሁኔታ: " +
          (pkg.status === "active" ? "ንቁ" :
            pkg.status === "inactive" ? "ዝግ" : "ያልታወቀ"))
      );

      if (currentRole === "owner") {
        const actions = makeText("div", "gp-owner-actions", "");
        const editButton = makeText("button", "", "✏️ Edit");
        editButton.type = "button";
        editButton.dataset.packageEdit = String(pkg.id || "");
        const statusButton = makeText("button", "",
          pkg.status === "active" ? "Deactivate" : "Activate");
        statusButton.type = "button";
        statusButton.dataset.packageStatus = String(pkg.id || "");
        statusButton.dataset.nextStatus =
          pkg.status === "active" ? "inactive" : "active";
        actions.append(editButton, statusButton);
        card.append(actions);
      }

      if (canAssemble) {
        const prepared = Number(pkg.preparedStock);
        const reserved = Number(pkg.reservedQuantity);
        const available = Number(pkg.availablePreparedStock);

        card.append(
          makeText("p", "gp-status",
            "የተዘጋጀ Stock: " +
            (Number.isSafeInteger(prepared) ? prepared : "—") + " pcs"),
          makeText("p", "gp-status",
            "የተያዘ Reservation: " +
            (Number.isSafeInteger(reserved) ? reserved : "—") + " pcs"),
          makeText("p", "gp-status",
            "ለሽያጭ የሚገኝ: " +
            (Number.isSafeInteger(available) ? available : "—") + " pcs")
        );

        if (pkg.status === "active") {
          const form = document.createElement("form");
          form.dataset.assemblyForm = "true";
          form.dataset.packageId = String(pkg.id || "");
          form.dataset.packageName = String(pkg.packageName || "");

          const heading = makeText("h3", "", "📦 Package Assembly");
          const quantityLabel = makeText("label", "", "የሚዘጋጀው ብዛት (pcs)");
          const quantity = document.createElement("input");
          quantity.type = "number";
          quantity.name = "quantity";
          quantity.min = "1";
          quantity.step = "1";
          quantity.value = "1";
          quantity.required = true;
          quantity.inputMode = "numeric";
          quantityLabel.append(quantity);

          const dateLabel = makeText("label", "", "የAssembly ቀን");
          const date = document.createElement("input");
          date.type = "date";
          date.name = "assemblyDate";
          date.value = localDateValue();
          date.required = true;
          dateLabel.append(date);

          const submit = makeText("button", "", "Assembly አከናውን");
          submit.type = "submit";

          const message = makeText("p", "gp-status", "");
          message.setAttribute("role", "status");
          message.dataset.assemblyStatus = "true";

          form.append(heading, quantityLabel, dateLabel, submit, message);
          card.append(form);
        }
      }

      return card;
    });

    grid.replaceChildren(...cards);
    statusEl.textContent = "የፓኬጅ ብዛት: " + packages.length;
  }

  function formatDate(value) {
    if (!value) return "—";
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? String(value) : date.toLocaleString();
  }

  async function submitAssembly(form) {
    const packageId = form.dataset.packageId;
    const packageName = form.dataset.packageName || "Package";
    const quantityInput = form.elements.quantity;
    const dateInput = form.elements.assemblyDate;
    const submit = form.querySelector('button[type="submit"]');
    const message = form.querySelector("[data-assembly-status]");

    const quantity = Number(quantityInput.value);
    const assemblyDate = String(dateInput.value || "");

    if (!packageId) {
      message.textContent = "Package ID አልተገኘም።";
      return;
    }
    if (!Number.isSafeInteger(quantity) || quantity <= 0) {
      message.textContent = "Assembly Quantity ከ0 በላይ የሆነ ሙሉ ቁጥር ይሁን።";
      quantityInput.focus();
      return;
    }
    if (!assemblyDate) {
      message.textContent = "የAssembly ቀን ያስገቡ።";
      dateInput.focus();
      return;
    }

    const signature = quantity + "|" + assemblyDate;
    if (
      !form.dataset.pendingRequestId ||
      form.dataset.pendingSignature !== signature
    ) {
      form.dataset.pendingRequestId = newRequestId();
      form.dataset.pendingSignature = signature;
    }

    const requestId = form.dataset.pendingRequestId;
    submit.disabled = true;
    quantityInput.disabled = true;
    dateInput.disabled = true;
    message.textContent = "Assembly በማከናወን ላይ…";

    try {
      const result = await requestJSON(
        "/api/gift-packages/" + encodeURIComponent(packageId) + "/assemblies",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            requestId,
            quantity,
            assemblyDate
          })
        }
      );

      delete form.dataset.pendingRequestId;
      delete form.dataset.pendingSignature;

      const assembled = result.assembly || {};
      message.textContent =
        "Assembly ተሳክቷል። የተዘጋጀ: " +
        Number(assembled.assembledQuantity || quantity) +
        " pcs፤ ጠቅላላ Prepared Stock: " +
        Number(assembled.preparedStock || 0) + " pcs።";

      await loadPage();
    } catch (error) {
      console.error("Gift Package Assembly:", error);
      message.textContent =
        "Assembly አልተሳካም፦ " + error.message +
        "። እንደገና ሲሞክሩ ተመሳሳይ Quantity እና Date ከተጠቀሙ የቀድሞ requestId ይጠቀማል።";
    } finally {
      submit.disabled = false;
      quantityInput.disabled = false;
      dateInput.disabled = false;
    }
  }

  grid?.addEventListener("submit", event => {
    const form = event.target.closest("form[data-assembly-form]");
    if (!form) return;
    event.preventDefault();
    submitAssembly(form);
  });

  async function moveToTrash(packageId, packageName, button) {
    if (!packageId || button.disabled) return;
    if (!confirm("“" + packageName + "” ወደ Universal Trash ማስገባት ይፈልጋሉ?")) return;
    button.disabled = true;
    try {
      await requestJSON("/api/gift-packages/" + encodeURIComponent(packageId) + "/trash",
        { method: "POST" });
      alert("ፓኬጁ ወደ Universal Trash ተወስዷል።");
      await loadPage();
    } catch (error) {
      console.error("Gift Package Trash:", error);
      alert("ወደ Trash ማስገባት አልተቻለም።\n" + error.message);
      button.disabled = false;
    }
  }

  function renderHistory(events, packages) {
    const activePackages = new Map(packages.map(pkg => [String(pkg.id), pkg]));
    const actionShown = new Set();
    if (!events.length) {
      historyGrid.replaceChildren();
      historyStatus.textContent = "የHistory መዝገብ የለም።";
      return;
    }
    const cards = events.map(event => {
      const card = makeText("article", "gp-card", "");
      const name = event.packageName || "ስም ያልተገለጸ";
      const labels = {created:"ተፈጥሯል",restored:"ከTrash ተመልሷል",trashed:"ወደ Trash ገብቷል"};
      card.append(
        makeText("h2", "", name),
        makeText("p", "", "ድርጊት: " + (labels[event.eventType] || event.eventType || "ያልታወቀ")),
        makeText("p", "", "ቀን: " + formatDate(event.eventAt)),
        makeText("p", "", "Package ID: " + (event.packageId || "—"))
      );
      const id = String(event.packageId || "");
      const current = activePackages.get(id);
      if (current && ["created","restored"].includes(event.eventType) && !actionShown.has(id)) {
        actionShown.add(id);
        const button = makeText("button", "", "🗑️ ወደ Universal Trash");
        button.type = "button";
        button.addEventListener("click", () => moveToTrash(id, current.packageName || name, button));
        card.append(button);
      }
      return card;
    });
    historyGrid.replaceChildren(...cards);
    historyStatus.textContent = "የHistory መዝገብ: " + events.length;
  }

  function renderAssemblyHistory(assemblies) {
    if (!assemblies.length) {
      assemblyHistoryGrid.replaceChildren();
      assemblyHistoryStatus.textContent = "የAssembly History መዝገብ የለም።";
      return;
    }

    const cards = assemblies.map(item => {
      const card = makeText("article", "gp-card", "");
      card.append(
        makeText("h2", "", item.packageName || "Package"),
        makeText("p", "", "የተዘጋጀ ብዛት: " +
          Number(item.assembledQuantity || 0) + " " + (item.unit || "pcs")),
        makeText("p", "", "የAssembly ቀን: " + (item.assemblyDate || "—")),
        makeText("p", "", "የተመዘገበበት: " + formatDate(item.createdAt)),
        makeText("p", "gp-status", "Assembly ID: " + (item.id || "—"))
      );
      return card;
    });

    assemblyHistoryGrid.replaceChildren(...cards);
    assemblyHistoryStatus.textContent = "የAssembly መዝገብ: " + assemblies.length;
  }

  function addComponentRow(container = componentsEl, initial = null, statusTarget = createStatus) {
    if (!products.length) {
      if (statusTarget) {
        statusTarget.textContent = "ምርቶች አልተገኙም። መጀመሪያ Resale ወይም Self Product ይመዝግቡ።";
      }
      return;
    }

    const row = document.createElement("div");
    row.className = "gp-component";

    const type = document.createElement("select");
    type.add(new Option("Resale Product", "resaleProduct"));
    type.add(new Option("Self Product", "selfProduct"));
    type.value = initial?.itemType || "resaleProduct";

    const productSelect = document.createElement("select");
    const quantity = document.createElement("input");
    quantity.type = "number";
    quantity.min = "0.001";
    quantity.step = "any";
    quantity.value = String(initial?.quantity ?? 1);
    quantity.required = true;
    quantity.setAttribute("aria-label", "Quantity");

    function refreshProducts() {
      const matches = products.filter(p => p.itemType === type.value);
      productSelect.replaceChildren();
      matches.forEach(p => productSelect.add(new Option(p.productName, p.id)));
      if (initial?.itemId && type.value === initial.itemType) {
        productSelect.value = initial.itemId;
      }
    }

    type.addEventListener("change", refreshProducts);
    refreshProducts();

    const remove = makeText("button", "", "አስወግድ");
    remove.type = "button";
    remove.addEventListener("click", () => row.remove());

    row.append(type, productSelect, quantity, remove);
    container.append(row);
  }

  async function setupCreateForm(context = null) {
    if (createSetupDone || currentRole !== "owner") return;
    createSection.hidden = false;

    try {
      const [resale, self] = await Promise.all([
        requestJSON("/api/resale-products", {}, context),
        requestJSON("/api/self-products", {}, context)
      ]);
      products = [
        ...(Array.isArray(resale.products) ? resale.products : []).map(p => ({
          id: String(p.id), productName: p.productName || "Unnamed",
          itemType: "resaleProduct", unit: "pcs"
        })),
        ...(Array.isArray(self.products) ? self.products : []).map(p => ({
          id: String(p.id), productName: p.productName || "Unnamed",
          itemType: "selfProduct", unit: p.unit || "pcs"
        }))
      ];
      createSetupDone = true;
      addComponentRow();
    } catch (error) {
      console.error("Gift Package create setup:", error);
      createStatus.textContent = "የመፍጠሪያ መረጃ ማምጣት አልተቻለም። " + error.message;
    }
  }

  document.getElementById("giftPackageAddComponent")?.addEventListener("click", addComponentRow);

  createForm?.addEventListener("submit", async event => {
    event.preventDefault();
    const rows = [...componentsEl.querySelectorAll(".gp-component")];
    const components = rows.map(row => {
      const [type, productSelect, quantity] = row.querySelectorAll("select, input");
      const product = products.find(p => p.itemType === type.value && p.id === productSelect.value);
      return {
        itemType: type.value,
        itemId: productSelect.value,
        quantity: Number(quantity.value),
        unit: product ? product.unit : "pcs"
      };
    });
    if (!components.length || components.some(c => !c.itemId || !Number.isFinite(c.quantity) || c.quantity <= 0)) {
      createStatus.textContent = "ትክክለኛ ምርትና Quantity ያስገቡ።";
      return;
    }
    const submit = createForm.querySelector('button[type="submit"]');
    submit.disabled = true;
    createStatus.textContent = "በመመዝገብ ላይ…";
    try {
      const form = new FormData(createForm);
      await requestJSON("/api/gift-packages", {
        method: "POST",
        headers: {"Content-Type":"application/json"},
        body: JSON.stringify({
          packageName: String(form.get("packageName") || "").trim(),
          description: String(form.get("description") || "").trim(),
          category: String(form.get("category") || "").trim(),
          photoUrl: String(form.get("photoUrl") || "").trim(),
          components
        })
      });
      createForm.reset();
      componentsEl.replaceChildren();
      addComponentRow();
      createStatus.textContent = "ፓኬጁ በተሳካ ሁኔታ ተመዝግቧል።";
      await loadPage();
    } catch (error) {
      console.error("Gift Package create:", error);
      createStatus.textContent = "መመዝገብ አልተሳካም፦ " + error.message;
    } finally {
      submit.disabled = false;
    }
  });

  async function openEditForm(packageId) {
    if (currentRole !== "owner" || !packageId) return;
    editStatus.textContent = "የEdit መረጃ በማምጣት ላይ…";
    editSection.hidden = false;
    editSection.scrollIntoView({ behavior: "smooth", block: "start" });

    try {
      const result = await requestJSON(
        "/api/gift-packages/" + encodeURIComponent(packageId) + "/edit-data"
      );
      const pkg = result.package || {};
      editForm.elements.packageId.value = pkg.id || packageId;
      editForm.elements.packageName.value = pkg.packageName || "";
      editForm.elements.description.value = pkg.description || "";
      editForm.elements.category.value = pkg.category || "";
      editForm.elements.photoUrl.value = pkg.photoUrl || "";

      editComponentsEnabled.checked = false;
      editComponentsWrap.hidden = true;
      editComponentsEl.replaceChildren();
      (Array.isArray(pkg.components) ? pkg.components : []).forEach(item => {
        addComponentRow(editComponentsEl, item, editStatus);
      });
      editStatus.textContent = "የPackage መረጃ ተጭኗል።";
    } catch (error) {
      console.error("Gift Package edit data:", error);
      editStatus.textContent = "የEdit መረጃ ማምጣት አልተቻለም፦ " + error.message;
    }
  }

  async function changePackageStatus(packageId, nextStatus, button) {
    if (currentRole !== "owner" || !packageId || button.disabled) return;
    const label = nextStatus === "active" ? "Activate" : "Deactivate";
    if (!confirm("የPackage ሁኔታን " + label + " ማድረግ ይፈልጋሉ?")) return;

    button.disabled = true;
    try {
      await requestJSON(
        "/api/gift-packages/" + encodeURIComponent(packageId) + "/status",
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ status: nextStatus })
        }
      );
      await loadPage();
    } catch (error) {
      console.error("Gift Package status:", error);
      alert("የPackage ሁኔታ መቀየር አልተሳካም፦ " + error.message);
      button.disabled = false;
    }
  }

  grid?.addEventListener("click", event => {
    const editButton = event.target.closest("button[data-package-edit]");
    if (editButton) {
      openEditForm(editButton.dataset.packageEdit);
      return;
    }

    const statusButton = event.target.closest("button[data-package-status]");
    if (statusButton) {
      changePackageStatus(
        statusButton.dataset.packageStatus,
        statusButton.dataset.nextStatus,
        statusButton
      );
    }
  });

  editComponentsEnabled?.addEventListener("change", () => {
    editComponentsWrap.hidden = !editComponentsEnabled.checked;
  });

  document.getElementById("giftPackageEditAddComponent")?.addEventListener("click", () => {
    if (editComponentsEnabled.checked) {
      addComponentRow(editComponentsEl, null, editStatus);
    }
  });

  document.getElementById("giftPackageEditCancel")?.addEventListener("click", () => {
    editForm.reset();
    editComponentsEl.replaceChildren();
    editSection.hidden = true;
  });

  editForm?.addEventListener("submit", async event => {
    event.preventDefault();
    if (currentRole !== "owner") return;

    const packageId = String(editForm.elements.packageId.value || "");
    const body = {
      packageName: String(editForm.elements.packageName.value || "").trim(),
      description: String(editForm.elements.description.value || "").trim(),
      category: String(editForm.elements.category.value || "").trim(),
      photoUrl: String(editForm.elements.photoUrl.value || "").trim()
    };

    if (editComponentsEnabled.checked) {
      const rows = [...editComponentsEl.querySelectorAll(".gp-component")];
      body.components = rows.map(row => {
        const [type, productSelect, quantity] = row.querySelectorAll("select, input");
        const product = products.find(p =>
          p.itemType === type.value && p.id === productSelect.value
        );
        return {
          itemType: type.value,
          itemId: productSelect.value,
          quantity: Number(quantity.value),
          unit: product ? product.unit : "pcs"
        };
      });

      if (!body.components.length || body.components.some(item =>
        !item.itemId || !Number.isFinite(item.quantity) || item.quantity <= 0
      )) {
        editStatus.textContent = "ትክክለኛ Component Product እና Quantity ያስገቡ።";
        return;
      }
    }

    const submit = editForm.querySelector('button[type="submit"]');
    submit.disabled = true;
    editStatus.textContent = "ለውጦች በማስቀመጥ ላይ…";

    try {
      await requestJSON("/api/gift-packages/" + encodeURIComponent(packageId), {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body)
      });
      editStatus.textContent = "ለውጦቹ ተቀምጠዋል።";
      editSection.hidden = true;
      await loadPage();
    } catch (error) {
      console.error("Gift Package edit:", error);
      editStatus.textContent = "ማሻሻያው አልተሳካም፦ " + error.message;
    } finally {
      submit.disabled = false;
    }
  });

  async function loadPage(context = null) {
    statusEl.textContent = "በማምጣት ላይ…";
    try {
      const access = await requestJSON("/api/security/dashboard-access");
      currentRole = String(access.role || "");

      if (currentRole === "owner") {
        await setupCreateForm(context);
      }

      const catalog = await requestJSON("/api/gift-package-catalog", {}, context);
      if (!Array.isArray(catalog.packages)) throw new Error("Catalog response format invalid");
      renderCatalog(catalog.packages);

      historySection.hidden = currentRole !== "owner";
      assemblyHistorySection.hidden =
        !["owner", "manager"].includes(currentRole);

      if (currentRole === "owner") {
        try {
          const history = await requestJSON("/api/gift-package-history", {}, context);
          if (!Array.isArray(history.events)) throw new Error("History response format invalid");
          renderHistory(history.events, catalog.packages);
        } catch (error) {
          console.error("Gift Package History:", error);
          historyStatus.textContent = "የPackage History ማምጣት አልተቻለም።";
        }
      }

      if (["owner", "manager"].includes(currentRole)) {
        try {
          const history = await requestJSON("/api/gift-package-assembly-history", {}, context);
          if (!Array.isArray(history.assemblies)) {
            throw new Error("Assembly history response format invalid");
          }
          renderAssemblyHistory(history.assemblies);
        } catch (error) {
          console.error("Gift Package Assembly History:", error);
          assemblyHistoryStatus.textContent =
            "የAssembly History ማምጣት አልተቻለም። " + error.message;
        }
      }
    } catch (error) {
      console.error("Gift package catalog:", error);
      grid.replaceChildren();
      statusEl.textContent = "ዝርዝሩን ማምጣት አልተቻለም። ፈቃድንና Backend ያረጋግጡ።";
    }
  }

  window.yamGiftPackagesLoad = context => loadPage(context || null);
})();
