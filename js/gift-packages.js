(() => {
  "use strict";

  const statusEl = document.getElementById("giftPackageCatalogStatus");
  const grid = document.getElementById("giftPackageCatalog");
  const historySection = document.getElementById("giftPackageHistorySection");
  const historyStatus = document.getElementById("giftPackageHistoryStatus");
  const historyGrid = document.getElementById("giftPackageHistory");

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
        makeText("p", "gp-price",
          "ዋጋ: " + (Number.isFinite(Number(pkg.defaultSalePrice))
            ? Number(pkg.defaultSalePrice).toLocaleString("en-US") + " ብር"
            : "አልተረጋገጠም")),
        makeText("p", "gp-status",
          "ሁኔታ: " + (pkg.status === "active" ? "ንቁ" :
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

    if (!confirm(
      "“" + packageName + "” ወደ Universal Trash ማስገባት ይፈልጋሉ?\n\n" +
      "ከTrash ውስጥ Owner Restore ማድረግ ይችላል።"
    )) return;

    button.disabled = true;
    try {
      await requestJSON(
        "/api/gift-packages/" + encodeURIComponent(packageId) + "/trash",
        { method: "POST" }
      );
      alert("ፓኬጁ ወደ Universal Trash ተወስዷል።");
      await loadPage();
    } catch (error) {
      console.error("Gift Package Trash:", error);
      alert("ወደ Trash ማስገባት አልተቻለም።\n" +
        (error.message || error));
      button.disabled = false;
    }
  }

  function renderHistory(events, packages) {
    const activePackages = new Map(
      packages.map(pkg => [String(pkg.id), pkg])
    );
    const actionShown = new Set();

    if (!events.length) {
      historyGrid.replaceChildren();
      historyStatus.textContent = "የHistory መዝገብ የለም።";
      return;
    }

    const cards = events.map(event => {
      const card = makeText("article", "gp-card", "");
      const name = event.packageName || "ስም ያልተገለጸ";
      const eventLabels = {
        created: "ተፈጥሯል",
        restored: "ከTrash ተመልሷል",
        trashed: "ወደ Trash ገብቷል"
      };

      card.append(
        makeText("h2", "", name),
        makeText("p", "", "ድርጊት: " +
          (eventLabels[event.eventType] || event.eventType || "ያልታወቀ")),
        makeText("p", "", "ቀን: " + formatDate(event.eventAt)),
        makeText("p", "", "Package ID: " + (event.packageId || "—"))
      );

      const id = String(event.packageId || "");
      const currentPackage = activePackages.get(id);

      if (
        currentPackage &&
        ["created", "restored"].includes(event.eventType) &&
        !actionShown.has(id)
      ) {
        actionShown.add(id);
        const button = makeText("button", "", "🗑️ ወደ Universal Trash");
        button.type = "button";
        button.addEventListener("click", () =>
          moveToTrash(id, currentPackage.packageName || name, button)
        );
        card.append(button);
      }

      return card;
    });

    historyGrid.replaceChildren(...cards);
    historyStatus.textContent = "የHistory መዝገብ: " + events.length;
  }

  async function loadPage() {
    statusEl.textContent = "በማምጣት ላይ…";

    try {
      const catalog = await requestJSON("/api/gift-package-catalog");
      if (!Array.isArray(catalog.packages)) {
        throw new Error("Catalog response format invalid");
      }
      renderCatalog(catalog.packages);

      historySection.hidden = true;
      try {
        const history = await requestJSON("/api/gift-package-history");
        if (!Array.isArray(history.events)) {
          throw new Error("History response format invalid");
        }

        historySection.hidden = false;
        renderHistory(history.events, catalog.packages);
      } catch (error) {
        if (error.status === 403) {
          historySection.hidden = true;
        } else {
          console.error("Gift Package History:", error);
        }
      }
    } catch (error) {
      console.error("Gift package catalog:", error);
      grid.replaceChildren();
      statusEl.textContent =
        "ዝርዝሩን ማምጣት አልተቻለም። ፈቃድንና Backend ያረጋግጡ።";
    }
  }

  loadPage();
})();
