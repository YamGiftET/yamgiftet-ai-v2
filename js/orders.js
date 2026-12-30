// =====================================================
// YamGiftET AI v2 — NEW ORDER SYSTEM
// =====================================================

(function () {
    "use strict";

    function el(id) {
        return document.getElementById(id);
    }

    function previewOrderPhoto() {
        const input = el("orderPhoto");
        const preview = el("orderPhotoPreview");

        if (!input || !preview) return;

        const file = input.files?.[0];

        if (!file) {
            preview.src = "";
            preview.style.display = "none";
            return;
        }

        if (!file.type.startsWith("image/")) {
            alert("እባክዎ የምስል ፋይል ብቻ ይምረጡ።");
            input.value = "";
            return;
        }

        const reader = new FileReader();

        reader.onload = function (event) {
            preview.src = event.target.result;
            preview.style.display = "block";
        };

        reader.readAsDataURL(file);
    }

    // -------------------------------------------------
    // 📅 Ethiopian date
    // -------------------------------------------------
    function getDate(prefix) {
        if (typeof getEthiopianDate === "function") {
            return getEthiopianDate(prefix);
        }

        const y = el(prefix + "Year")?.value || "";
        const m = el(prefix + "Month")?.value || "";
        const d = el(prefix + "Day")?.value || "";

        if (!y || !m || !d) return "";

        return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
    }

    function getGregorianDate(prefix) {
        if (typeof ethiopianDateToISO === "function") {
            return ethiopianDateToISO(prefix);
        }

        return "";
    }

    // -------------------------------------------------
    // 📸 Upload + save order
    // -------------------------------------------------
    async function submitOrderForm(event) {
        event.preventDefault();

        const submitButton = event.submitter;

        try {
            if (submitButton) {
                submitButton.disabled = true;
                submitButton.textContent = "⏳ በማስቀመጥ ላይ...";
            }

            const customerName =
                el("orderCustomerName")?.value.trim() || "";

            const phone =
                el("orderPhone")?.value.trim() || "";

              const productSelect = el("orderProductId");
              const productId =
                  el("orderProductId")?.value.trim() || "";

              const productNameInput = el("orderProductName");
              const productName =
                  productNameInput?.value.trim() ||
                  productSelect?.selectedOptions?.[0]?.dataset?.productName?.trim() || "";

        const orderQuantity =
            Number(el("orderQuantity")?.value || 0);

            const orderInfo =
                el("orderInfo")?.value.trim() || "";

            const notes =
                el("orderNotes")?.value.trim() || "";

            if (!customerName || !phone || !productName) {
                throw new Error(
                    "የደንበኛ ስም፣ ስልክ እና ምርት መሙላት አለባቸው።"
                );
            }

            if (!Number.isInteger(orderQuantity) || orderQuantity < 1) {
            throw new Error(
                "የትዕዛዝ ብዛት ከ1 ጀምሮ ሙሉ ቁጥር መሆን አለበት።"
            );
        }
const orderDate = getDate("orderDate");
            const pickupDate = getDate("pickupDate");

            const orderDateGregorian =
                getGregorianDate("orderDate");

            const pickupDateGregorian =
                getGregorianDate("pickupDate");

            const status =
                el("orderStatus")?.value || "አዲስ";

            const photoInput = el("orderPhoto");
            const photoFile = photoInput?.files?.[0] || null;
const formData = new FormData();

            formData.append("customerName", customerName);
            formData.append("phone", phone);
            formData.append(
                "contactId",
                el("orderLinkedCustomer")?.value || ""
            );
            formData.append("productName", productName);
            formData.append("productId", productId);
        formData.append("quantity", String(orderQuantity));
            formData.append("orderInfo", orderInfo);

            formData.append("orderDate", orderDate);
            formData.append(
                "orderDateGregorian",
                orderDateGregorian
            );

            formData.append("pickupDate", pickupDate);
            formData.append(
                "pickupDateGregorian",
                pickupDateGregorian
            );

            formData.append("status", status);
            formData.append("notes", notes);

            if (photoFile) {
                formData.append("photo", photoFile);
            }

            console.log("📦 ትዕዛዝ እየተላከ ነው...");

            const response = await fetch("/api/orders", {
                method: "POST",
                body: formData
            });

            const data = await response.json();

            if (!response.ok || !data.success) {
                throw new Error(
                    data.error ||
                    "ትዕዛዙን ማስቀመጥ አልተቻለም።"
                );
            }

            console.log(
                "✅ Order saved:",
                data.orderId
            );

            const pricingStatus = data.order?.pricingStatus;
            const serverTotal = Number(data.order?.totalAmount);
            const pricingMessage =
                pricingStatus === "priced" && Number.isFinite(serverTotal)
                    ? "\n💰 የተሰላው ዋጋ: " + serverTotal.toFixed(2) + " ብር"
                    : "\n⏳ Pending Quote: ዋጋው እስኪረጋገጥ ድረስ ክፍያ አይቀበልም።";

            alert(
                "✅ ትዕዛዙ በትክክል ተመዝግቧል።\n\n" +
                "🆔 Order ID: " + data.orderId +
                pricingMessage
            );

            loadOrderProducts();


        const form = el("orderForm");

            if (form) {
                form.reset();
            }

            const preview = el("orderPhotoPreview");

            if (preview) {
                preview.src = "";
                preview.style.display = "none";
            }

            // Refresh dashboard if available
            if (typeof window.loadOrders === "function") {
                try {
                    await window.loadOrders();
                } catch (e) {
                    console.warn(
                        "Dashboard refresh skipped:",
                        e
                    );
                }
            }

        } catch (error) {
            console.error(
                "❌ Order Save Error:",
                error
            );

            alert(
                "❌ ትዕዛዙ አልተመዘገበም።\n\n" +
                error.message
            );

        } finally {
            if (submitButton) {
                submitButton.disabled = false;
                submitButton.textContent =
                    "💾 ትዕዛዙን አስቀምጥ";
            }
        }
    }

    // -------------------------------------------------
    // 🔗 Load verified linked customer accounts
    // -------------------------------------------------
    async function loadLinkedCustomers(context) {
        const customerSelect = el("orderLinkedCustomer");
        if (!customerSelect) return;

        try {
            const response = context
                ? await context.fetch("/api/orders/linked-customers")
                : await fetch("/api/orders/linked-customers");
            const data = await response.json();

            if (!response.ok || !data.success) {
                throw new Error(data.error || "Customer Accounts መጫን አልተቻለም።");
            }

            if (context && !context.isActive()) return;

            customerSelect.innerHTML =
                '<option value="">Guest / ያልተያያዘ ደንበኛ</option>';

            (data.customers || []).forEach(customer => {
                const option = document.createElement("option");
                option.value = customer.id;
                option.textContent =
                    `${customer.name || "ስም የለም"} - ${customer.phone || "ስልክ የለም"}`;
                option.dataset.name = customer.name || "";
                option.dataset.phone = customer.phone || "";
                customerSelect.appendChild(option);
            });
        } catch (error) {
            if (
                (context && !context.isActive()) ||
                (error && error.name === "AbortError")
            ) return;

            console.error("Linked Customers Load Error:", error);
        }
    }

    // -------------------------------------------------
    async function loadOrderProducts(context) {
    const productSelect = el("orderProductId");
    if (!productSelect) return;

    try {
        const response = context
            ? await context.fetch("/api/self-products")
            : await fetch("/api/self-products");
        const data = await response.json();

        if (!response.ok || !data.success) {
            throw new Error(data.error || "ምርቶችን መጫን አልተቻለም።");
        }

        if (context && !context.isActive()) return;

        const products = data.products || [];

        productSelect.innerHTML =
            '<option value="">-- ምርት ይምረጡ --</option>';

        products.forEach(product => {
            const option = document.createElement("option");
            option.value = product.id;
            option.textContent = product.productName || "-";
            option.dataset.productName = product.productName || "";
            option.dataset.unit = product.unit || "pcs";
            productSelect.appendChild(option);
        });

        console.log("✅ Order Products Loaded:", products.length);
    } catch (error) {
        if (
            (context && !context.isActive()) ||
            (error && error.name === "AbortError")
        ) return;

        console.error("❌ Order Products Load Error:", error);
        productSelect.innerHTML =
            '<option value="">❌ ምርቶች አልተጫኑም</option>';
    }
}

// Smart Data Manager entry point for Order Form data.
    window.yamOrdersFormLoad = async function (context) {
        await Promise.all([
            loadOrderProducts(context),
            loadLinkedCustomers(context)
        ]);
    };

    // 🚀 Initialize
    // -------------------------------------------------
    document.addEventListener(
        "DOMContentLoaded",
        function () {

            const linkedCustomerSelect = el("orderLinkedCustomer");
            if (linkedCustomerSelect) {
                linkedCustomerSelect.addEventListener("change", function () {
                    const selected = linkedCustomerSelect.selectedOptions?.[0];
                    const nameInput = el("orderCustomerName");
                    const phoneInput = el("orderPhone");

                    if (nameInput) nameInput.value = selected?.dataset?.name || "";
                    if (phoneInput) phoneInput.value = selected?.dataset?.phone || "";
                });
            }

            const productSelect = el("orderProductId");
          const productNameInput = el("orderProductName");

          if (productSelect && productNameInput) {
              productSelect.addEventListener("change", function () {
                  const selected = productSelect.selectedOptions?.[0];
                  const selectedName =
                      selected?.dataset?.productName?.trim() || "";
                  const selectedUnit =
                      selected?.dataset?.unit?.trim() || "pcs";

                  const quantityUnitEl =
                      el("orderQuantityUnit");

                  if (quantityUnitEl) {
                      quantityUnitEl.textContent =
                          selectedUnit;
                  }

                  if (selectedName) {
                      productNameInput.value = selectedName;
                  }
              });

              productNameInput.addEventListener("input", function () {
                  const selected = productSelect.selectedOptions?.[0];
                  const selectedName =
                      selected?.dataset?.productName?.trim() || "";

                  if (
                      productSelect.value &&
                      productNameInput.value.trim() !== selectedName
                  ) {
                      productSelect.value = "";
                  }
              });
          }

          const form = el("orderForm");

            if (form) {
                form.addEventListener(
                    "submit",
                    submitOrderForm
                );
            }

            const photoInput = el("orderPhoto");

            if (photoInput) {
                photoInput.addEventListener(
                    "change",
                    previewOrderPhoto
                );
            }

            console.log(
                "✅ NEW YamGiftET Order System initialized"
            );
        }
    );

    // Make available globally
    window.previewOrderPhoto =
        previewOrderPhoto;

    window.submitOrderForm =
        submitOrderForm;

})();
