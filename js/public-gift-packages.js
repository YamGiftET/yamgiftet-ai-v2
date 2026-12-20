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

  function safePhotoUrl(value) {
    try {
      const url = new URL(String(value || ""));
      return url.protocol === "https:" && !url.username && !url.password
        ? url.href
        : "";
    } catch {
      return "";
    }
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
        const photoUrl = safePhotoUrl(pkg.photoUrl);
        if (photoUrl) {
          const photo = document.createElement("img");
          photo.className = "gift-package-public-photo";
          photo.src = photoUrl;
          photo.alt = pkg.packageName || "የስጦታ ፓኬጅ";
          photo.loading = "lazy";
          photo.referrerPolicy = "no-referrer";
          card.append(photo);
        }

        card.append(
          textElement("h3", "", pkg.packageName || "የስጦታ ፓኬጅ"),
          textElement("span", "gift-package-public-category", pkg.category || "ሌላ"),
          textElement("p", "", pkg.description || ""),
          textElement("p", "gift-package-public-price",
            pkg.priceStage === "assembled" && pkg.finalPrice != null &&
            Number.isFinite(Number(pkg.finalPrice))
              ? "የመጨረሻ ዋጋ: " + Number(pkg.finalPrice).toLocaleString("en-US") + " ብር"
              : pkg.priceStage === "pre-assembly" && pkg.temporaryPrice != null &&
                Number.isFinite(Number(pkg.temporaryPrice))
                ? "የጊዜያዊ ዋጋ: " + Number(pkg.temporaryPrice).toLocaleString("en-US") + " ብር"
                : "ዋጋ አልተረጋገጠም")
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
