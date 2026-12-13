"use strict";

(function () {
  const card = document.getElementById("yamPricingConfigCard");
  const panel = document.getElementById("yamPricingConfigPanel");
  const form = document.getElementById("yamPricingConfigForm");
  const status = document.getElementById("yamPricingConfigStatus");
  const categoriesRoot = document.getElementById("yamPricingExpenseCategories");
  const addButton = document.getElementById("yamPricingAddCategory");
  const saveButton = document.getElementById("yamPricingSave");

  if (!card || !panel || !form || !status || !categoriesRoot || !addButton || !saveButton) return;

  let loaded = false;
  let config = null;

  function message(text, type) {
    status.textContent = text;
    status.className = type ? "yam-pricing-message-" + type : "";
  }

  function makeInput(labelText, value, type, attrs) {
    const label = document.createElement("label");
    label.textContent = labelText;
    const input = document.createElement("input");
    input.type = type || "text";
    input.value = value == null ? "" : String(value);
    Object.entries(attrs || {}).forEach(([key, val]) => input.setAttribute(key, String(val)));
    label.appendChild(input);
    return { label, input };
  }

  function renderCategories() {
    categoriesRoot.replaceChildren();

    config.expenseCategories.forEach((category, index) => {
      const row = document.createElement("div");
      row.className = "yam-pricing-category";

      const key = makeInput("የምድብ መለያ (Key)", category.key, "text", {
        maxlength: 40, pattern: "[a-zA-Z][a-zA-Z0-9_-]{0,39}", required: true
      });
      const label = makeInput("የወጪ ስም", category.label, "text", {
        maxlength: 100, required: true
      });
      const percent = makeInput("መቶኛ (%)", category.percent, "number", {
        min: 0, max: 100, step: "0.01", required: true
      });

      key.input.addEventListener("input", () => { category.key = key.input.value; });
      label.input.addEventListener("input", () => { category.label = label.input.value; });
      percent.input.addEventListener("input", () => { category.percent = percent.input.value; });

      row.append(key.label, label.label, percent.label);

      const remove = document.createElement("button");
      remove.type = "button";
      remove.textContent = "አስወግድ";
      remove.setAttribute("aria-label", "ይህን የወጪ ምድብ አስወግድ");
      remove.addEventListener("click", () => {
        config.expenseCategories.splice(index, 1);
        renderCategories();
      });
      row.appendChild(remove);
      categoriesRoot.appendChild(row);
    });
  }

  function fillForm() {
    document.getElementById("yamPricingProfit").value = config.profitPercent;
    document.getElementById("yamPricingVat").value = config.vatPercent;
    document.getElementById("yamPricingTithe").value = config.tithePercent;
    document.getElementById("yamPricingBoxSmall").value = config.boxPrices.small;
    document.getElementById("yamPricingBoxMedium").value = config.boxPrices.medium;
    document.getElementById("yamPricingBoxLarge").value = config.boxPrices.large;
    renderCategories();
  }

  async function loadConfig() {
    message("የዋጋ መቼቶችን በማምጣት ላይ...");
    try {
      const response = await fetch("/api/pricing-config", {
        method: "GET",
        headers: { Accept: "application/json" },
        cache: "no-store"
      });
      const result = await response.json();
      if (!response.ok || result.success !== true || !result.config) {
        throw new Error(result.error || "የዋጋ መቼቶች ማምጣት አልተሳካም");
      }
      config = result.config;
      fillForm();
      loaded = true;
      message(result.configured
        ? "የተቀመጡት የዋጋ መቼቶች ተጭነዋል።"
        : "ነባሪ የዋጋ መቼቶች ተጭነዋል። ካስፈለገ አስተካክለው ያስቀምጡ።");
    } catch (error) {
      message("ስህተት፦ " + error.message, "error");
    }
  }

  card.addEventListener("click", () => {
    const open = panel.hidden;
    panel.hidden = !open;
    card.setAttribute("aria-expanded", String(open));
    if (open && !loaded) loadConfig();
    if (open) panel.scrollIntoView({ behavior: "smooth", block: "nearest" });
  });

  addButton.addEventListener("click", () => {
    if (!config || config.expenseCategories.length >= 50) {
      message("ከ50 በላይ የወጪ ምድቦች መጨመር አይቻልም።", "error");
      return;
    }
    config.expenseCategories.push({ key: "", label: "", percent: 0 });
    renderCategories();
  });

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!config) return;

    config.profitPercent = document.getElementById("yamPricingProfit").value;
    config.vatPercent = document.getElementById("yamPricingVat").value;
    config.tithePercent = document.getElementById("yamPricingTithe").value;
    config.boxPrices = {
      small: document.getElementById("yamPricingBoxSmall").value,
      medium: document.getElementById("yamPricingBoxMedium").value,
      large: document.getElementById("yamPricingBoxLarge").value
    };

    if (config.expenseCategories.some(item =>
      !String(item.key).trim() || !String(item.label).trim() ||
      !Number.isFinite(Number(item.percent)) || Number(item.percent) < 0 || Number(item.percent) > 100
    )) {
      message("የወጪ ምድቦችን መለያ፣ ስምና መቶኛ በትክክል ያስገቡ።", "error");
      return;
    }

    saveButton.disabled = true;
    message("መቼቶቹን በማስቀመጥ ላይ...");
    try {
      const response = await fetch("/api/pricing-config", {
        method: "PUT",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json"
        },
        cache: "no-store",
        body: JSON.stringify(config)
      });
      const result = await response.json();
      if (!response.ok || result.success !== true || !result.config) {
        throw new Error(result.error || "መቼቶቹን ማስቀመጥ አልተሳካም");
      }
      config = result.config;
      fillForm();
      message("የዋጋ መቼቶቹ በተሳካ ሁኔታ ተቀምጠዋል።", "success");
    } catch (error) {
      message("ማስቀመጥ አልተሳካም፦ " + error.message, "error");
    } finally {
      saveButton.disabled = false;
    }
  });
})();
