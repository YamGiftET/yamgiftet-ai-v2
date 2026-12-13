(() => {
  "use strict";

  const API = "https://yamgiftet-ai-v2-backend.onrender.com";
  const grid = document.getElementById("yamgiftRealProducts");

  if (!grid) return;

  const money = value =>
    `${new Intl.NumberFormat("en-ET", {
      maximumFractionDigits: 2
    }).format(Number(value) || 0)} ብር`;

  function showState(message) {
    grid.replaceChildren();
    const state = document.createElement("p");
    state.className = "products-empty-state";
    state.textContent = message;
    grid.appendChild(state);
  }

  function createCard(product) {
    const card = document.createElement("article");
    card.className = "yam-self-product-card";

    const imageBox = document.createElement("div");
    imageBox.className = "yam-self-product-image";

    if (product.photoUrl) {
      const image = document.createElement("img");
      image.src = product.photoUrl;
      image.alt = product.productName || "YAM GIFT Product";
      image.loading = "lazy";
      image.onerror = () => {
        image.remove();
        imageBox.textContent = "🎁";
      };
      imageBox.appendChild(image);
    } else {
      imageBox.textContent = "🎁";
    }

    const details = document.createElement("div");
    details.className = "yam-self-product-details";

    const name = document.createElement("h3");
    name.textContent = product.productName || "YAM GIFT Product";
    details.appendChild(name);

    if (product.brand) {
      const brand = document.createElement("p");
      brand.className = "yam-self-product-brand";
      brand.textContent = `Brand: ${product.brand}`;
      details.appendChild(brand);
    }

    const price = document.createElement("div");
    price.className = "yam-self-product-price";

    const discounted =
      product.discountEnabled === true &&
      Number(product.discountPrice) > 0 &&
      Number(product.discountPrice) < Number(product.sellPrice);

    if (discounted) {
      const oldPrice = document.createElement("span");
      oldPrice.className = "yam-self-product-old-price";
      oldPrice.textContent = money(product.sellPrice);

      const newPrice = document.createElement("strong");
      newPrice.className = "yam-self-product-discount-price";
      newPrice.textContent = money(product.discountPrice);

      price.append(oldPrice, newPrice);
    } else {
      const regularPrice = document.createElement("strong");
      regularPrice.textContent = money(product.sellPrice);
      price.appendChild(regularPrice);
    }

    details.appendChild(price);
    card.append(imageBox, details);
    return card;
  }

  async function loadProducts() {
    grid.setAttribute("aria-busy", "true");

    try {
      const response = await fetch(
        `${API}/api/public/self-products`,
        {
          headers: { Accept: "application/json" },
          cache: "no-store"
        }
      );

      if (!response.ok) throw new Error("PUBLIC_PRODUCTS_LOAD_FAILED");

      const result = await response.json();
      if (!result.success || !Array.isArray(result.products)) {
        throw new Error("INVALID_PUBLIC_PRODUCTS_RESPONSE");
      }

      grid.replaceChildren();

      if (result.products.length === 0) {
        showState("🎁 ልዩ ስጦታዎች በቅርቡ!");
        return;
      }

      result.products.forEach(product => {
        grid.appendChild(createCard(product));
      });
    } catch (error) {
      console.error("Public self products:", error);
      showState("ምርቶችን ማምጣት አልተቻለም። እባክዎ በኋላ ይሞክሩ።");
    } finally {
      grid.setAttribute("aria-busy", "false");
    }
  }

  loadProducts();
})();
