(() => {
  "use strict";

  const API_ORIGIN = "https://yamgiftet-ai-v2-backend.onrender.com";
  const grid = document.getElementById("yamPublicGiftPackages");
  if (!grid) return;

  function textElement(tag, className, value) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    el.textContent = value == null ? "" : String(value);
    return el;
  }

  async function loadPackages() {
    try {
      const response = await fetch(API_ORIGIN + "/api/public/gift-packages", {
        headers: { Accept: "application/json" },
        cache: "no-store"
      });
      const data = await response.json();

      if (!response.ok || data.success !== true || !Array.isArray(data.packages)) {
        throw new Error("Public catalog request failed");
      }

      if (data.packages.length === 0) {
        grid.replaceChildren(textElement("p", "gift-package-public-state",
          "በአሁኑ ጊዜ የሚታዩ የስጦታ ፓኬጆች የሉም።"));
        return;
      }

      const cards = data.packages.map(pkg => {
        const card = textElement("article", "gift-package-public-card", "");
        card.append(
          textElement("h3", "", pkg.packageName || "የስጦታ ፓኬጅ"),
          textElement("span", "gift-package-public-category", pkg.category || "ሌላ"),
          textElement("p", "", pkg.description || ""),
          textElement("p", "gift-package-public-price",
            Number.isFinite(Number(pkg.defaultSalePrice))
              ? Number(pkg.defaultSalePrice).toLocaleString("en-US") + " ብር"
              : "ዋጋ አልተገለጸም")
        );
        return card;
      });

      grid.replaceChildren(...cards);
    } catch (error) {
      console.error("Public gift packages:", error);
      grid.replaceChildren(textElement("p", "gift-package-public-state",
        "የስጦታ ፓኬጆችን ማምጣት አልተቻለም።"));
    } finally {
      grid.setAttribute("aria-busy", "false");
    }
  }

  loadPackages();
})();
