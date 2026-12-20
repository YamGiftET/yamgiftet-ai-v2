(() => {
  "use strict";

  const statusEl = document.getElementById("giftPackageCatalogStatus");
  const grid = document.getElementById("giftPackageCatalog");
  const historySection = document.getElementById("giftPackageHistorySection");
  const historyStatus = document.getElementById("giftPackageHistoryStatus");
  const historyGrid = document.getElementById("giftPackageHistory");
  const createSection = document.getElementById("giftPackageCreateSection");
  const createForm = document.getElementById("giftPackageCreateForm");
  const componentsEl = document.getElementById("giftPackageComponents");
  const createStatus = document.getElementById("giftPackageCreateStatus");
  let products = [];

  function makeText(tag, className, value) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    el.textContent = value == null ? "" : String(value);
    return el;
  }

  async function requestJSON(url, options = {}) {
    const response = await fetch(url, {
      ...options,
      headers: {
        Accept: "application/json",
        ...(options.headers || {})
      },
      cache: "no-store"
    });
    const data = await response.json();
    if (!response.ok || data.success !== true) {
      const error = new Error(data.error || data.message || "Request failed");
      error.status = response.status;
      throw error;
    }
    return data;
  }

  function renderCatalog(packages) {
    if (!packages.length) {
      grid.replaceChildren();
      statusEl.textContent = "የተመዘገቡ ፓኬጆች የሉም።";
      return;
    }
    const cards = packages.map(pkg => {
      const card = makeText("article", "gp-card", "");
      card.append(
        makeText("h2", "", pkg.packageName || "ስም ያልተገለጸ"),
        makeText("p", "", pkg.description || "መግለጫ የለም"),
        makeText("p", "", "ምድብ: " + (pkg.category || "ያልተገለጸ")),
        makeText("p", "gp-price", "ዋጋ: " +
          (Number.isFinite(Number(pkg.defaultSalePrice))
            ? Number(pkg.defaultSalePrice).toLocaleString("en-US") + " ብር"
            : "አልተረጋገጠም")),
        makeText("p", "gp-status", "ሁኔታ: " +
          (pkg.status === "active" ? "ንቁ" :
            pkg.status === "inactive" ? "ዝግ" : "ያልታወቀ"))
      );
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

  function addComponentRow() {
    if (!products.length) {
      createStatus.textContent = "ምርቶች አልተገኙም። መጀመሪያ Resale ወይም Self Product ይመዝግቡ።";
      return;
    }
    const row = document.createElement("div");
    row.className = "gp-component";

    const type = document.createElement("select");
    const resaleOption = new Option("Resale Product", "resaleProduct");
    const selfOption = new Option("Self Product", "selfProduct");
    type.add(resaleOption);
    type.add(selfOption);

    const productSelect = document.createElement("select");
    const quantity = document.createElement("input");
    quantity.type = "number";
    quantity.min = "0.001";
    quantity.step = "any";
    quantity.value = "1";
    quantity.required = true;
    quantity.setAttribute("aria-label", "Quantity");

    function refreshProducts() {
      const matches = products.filter(p => p.itemType === type.value);
      productSelect.replaceChildren();
      matches.forEach(p => productSelect.add(new Option(p.productName, p.id)));
    }
    type.addEventListener("change", refreshProducts);
    refreshProducts();

    const remove = makeText("button", "", "አስወግድ");
    remove.type = "button";
    remove.addEventListener("click", () => row.remove());

    row.append(type, productSelect, quantity, remove);
    componentsEl.append(row);
  }

  async function setupCreateForm() {
    try {
      const access = await requestJSON("/api/security/dashboard-access");
      if (access.role !== "owner") return;
      createSection.hidden = false;

      const [resale, self] = await Promise.all([
        requestJSON("/api/resale-products"),
        requestJSON("/api/self-products")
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
          defaultSalePrice: Number(form.get("defaultSalePrice")),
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

  async function loadPage() {
    statusEl.textContent = "በማምጣት ላይ…";
    try {
      const catalog = await requestJSON("/api/gift-package-catalog");
      if (!Array.isArray(catalog.packages)) throw new Error("Catalog response format invalid");
      renderCatalog(catalog.packages);
      historySection.hidden = true;
      try {
        const history = await requestJSON("/api/gift-package-history");
        if (!Array.isArray(history.events)) throw new Error("History response format invalid");
        historySection.hidden = false;
        renderHistory(history.events, catalog.packages);
      } catch (error) {
        if (error.status !== 403) console.error("Gift Package History:", error);
      }
    } catch (error) {
      console.error("Gift package catalog:", error);
      grid.replaceChildren();
      statusEl.textContent = "ዝርዝሩን ማምጣት አልተቻለም። ፈቃድንና Backend ያረጋግጡ።";
    }
  }

  setupCreateForm();
  loadPage();
})();