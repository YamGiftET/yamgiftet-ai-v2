"use strict";

(() => {
    const API = "/api/suppliers";
    let suppliers = [];
    let rawMaterials = [];
    let smartDataContext = null;

    let selectedSupplierId = null;
    let editingSupplierId = null;

    let pendingSupplierPayment = null;

    function createSupplierPaymentRequestId() {
        return window.crypto?.randomUUID?.() ||
            `supplier-payment-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    }


    const $ = id => document.getElementById(id);

    function clean(value) {
        return String(value ?? "").trim();
    }

    function normalizePurchaseUnit(value) {
        const unit = clean(value).toLowerCase();
        const aliases = {
            "ሚሊሜትር ካሬ": "mm2",
            "square millimeter": "mm2",
            "square millimeters": "mm2",
            "mm²": "mm2",
            "ሴንቲሜትር ካሬ": "cm2",
            "square centimeter": "cm2",
            "square centimeters": "cm2",
            "cm²": "cm2",
            "ሜትር ካሬ": "m2",
            "square meter": "m2",
            "square meters": "m2",
            "m²": "m2"
        };
        return aliases[unit] || unit;
    }

    function escapeHtml(value) {
        return String(value ?? "").replace(/[&<>"']/g, char => ({
            "&": "&amp;",
            "<": "&lt;",
            ">": "&gt;",
            '"': "&quot;",
            "'": "&#39;"
        })[char]);
    }

    function money(value) {
        const amount = Number(value);
        return (Number.isFinite(amount) ? amount : 0)
            .toLocaleString("en-US", {
                minimumFractionDigits: 2,
                maximumFractionDigits: 2
            }) + " ብር";
    }

    function formatTime12(value) {
        const match = /^(?:[01]\\d|2[0-3]):[0-5]\\d$/.exec(clean(value));
        if (!match) return "—";

        const [hourText, minute] = value.split(":");
        const hour = Number(hourText);

        return `${hour % 12 || 12}:${minute} ${hour < 12 ? "AM" : "PM"}`;
    }

    async function request(url, options = {}, context) {
        const method = String(options.method || "GET").toUpperCase();
        const activeContext = context || smartDataContext;
        const fetcher = method === "GET" && activeContext &&
            typeof activeContext.fetch === "function"
            ? activeContext.fetch
            : fetch;
        const response = await fetcher(url, {
            ...options,
            headers: {
                ...(
                    options.body &&
                    !(options.body instanceof FormData)
                        ? { "Content-Type": "application/json" }
                        : {}
                ),
                ...(options.headers || {})
            }
        });

        let data;
        try {
            data = await response.json();
        } catch {
            throw new Error("ከServer ትክክለኛ ምላሽ አልተገኘም።");
        }

        if (!response.ok || data.success === false) {
            throw new Error(data.error || "ጥያቄው አልተሳካም።");
        }

        return data;
    }

    async function loadRawMaterials(context) {
        const data = await request("/api/raw-materials", {}, context);
        rawMaterials = Array.isArray(data.materials)
            ? data.materials
            : [];
        return rawMaterials;
    }

    function showMessage(message, isError = false) {
        const element = $("supplierFormMessage");
        element.textContent = message;
        element.style.color = isError ? "#dc2626" : "#15803d";
    }

    function resetForm() {
        $("supplierForm").reset();
        editingSupplierId = null;
        $("supplierFormTitle").textContent = "➕ አዲስ አቅራቢ መመዝገብ";
        $("supplierSaveBtn").textContent = "💾 አቅራቢ አስቀምጥ";
        $("supplierCancelEdit").hidden = true;
        showMessage("");
    }

    function renderStats() {
        $("supplierTotal").textContent = suppliers.length;

        const purchaseTotal = suppliers.reduce(
            (sum, supplier) => sum + Number(supplier.totalPurchases || 0), 0
        );
        const paidTotal = suppliers.reduce(
            (sum, supplier) => sum + Number(supplier.totalPaid || 0), 0
        );
        const dueTotal = suppliers.reduce(
            (sum, supplier) => sum + Number(supplier.totalDue || 0), 0
        );

        $("supplierPurchaseTotal").textContent = money(purchaseTotal);
        $("supplierPaidTotal").textContent = money(paidTotal);
        $("supplierDueTotal").textContent = money(dueTotal);
    }

    function renderSuppliers() {
        const container = $("supplierDetails");
        const panel = $("supplierDetailsPanel");

        if (container && panel && container.parentElement !== panel) {
            panel.appendChild(container);
        }
        if (panel) panel.hidden = false;

        const query = clean($("supplierSearch").value).toLowerCase();

        const filtered = suppliers.filter(supplier =>
            [supplier.name, supplier.phone, supplier.email, supplier.address]
                .some(value => clean(value).toLowerCase().includes(query))
        );

        if (selectedSupplierId && !filtered.some(item => item.id === selectedSupplierId)) {
            selectedSupplierId = null;
            container.textContent = "ዝርዝሩን ለማየት ከላይ ያለውን አቅራቢ ይምረጡ።";
        }

        if (!filtered.length) {
            $("supplierList").innerHTML =
                '<div class="supplier-empty">የተገኘ አቅራቢ የለም።</div>';
            return;
        }

        $("supplierList").innerHTML = filtered.map(supplier => `
            <article class="supplier-card ${selectedSupplierId === supplier.id ? "expanded" : ""}">
                <h3>
                    <button class="supplier-name-toggle" type="button"
                        data-action="details" data-id="${escapeHtml(supplier.id)}">
                        ${escapeHtml(supplier.name)}
                    </button>
                </h3>
                <div class="supplier-inline-details"
                    data-details-slot="${escapeHtml(supplier.id)}"></div>
                <p>📞 ${escapeHtml(supplier.phone || "ስልክ አልተመዘገበም")}</p>
                <p>✉️ ${escapeHtml(supplier.email || "ኢሜይል የለም")}</p>
                <p>📍 ${escapeHtml(supplier.address || "አድራሻ የለም")}</p>
                <div class="supplier-toolbar">
                    <button class="supplier-btn secondary" type="button"
                        data-action="details" data-id="${escapeHtml(supplier.id)}">
                        📚 ዝርዝር
                    </button>
                    <button class="supplier-btn secondary" type="button"
                        data-action="edit" data-id="${escapeHtml(supplier.id)}">
                        ✏️ አስተካክል
                    </button>
                    <button class="supplier-btn secondary" type="button"
                        data-action="delete" data-id="${escapeHtml(supplier.id)}">
                        🗑️ አጥፋ
                    </button>
                </div>
            </article>
        `).join("");

        if (selectedSupplierId && container) {
            const slot = [...$("supplierList").querySelectorAll("[data-details-slot]")]
                .find(item => item.dataset.detailsSlot === selectedSupplierId);

            if (slot) {
                slot.appendChild(container);
                panel.hidden = true;
            }
        }
    }

    async function loadSuppliers(context) {
        $("supplierList").innerHTML =
            '<div class="supplier-empty">በመጫን ላይ...</div>';

        try {
            const data = await request(API, {}, context);
            suppliers = Array.isArray(data.suppliers) ? data.suppliers : [];
            renderStats();
            renderSuppliers();
        } catch (error) {
            $("supplierList").innerHTML =
                `<div class="supplier-empty">${escapeHtml(error.message)}</div>`;
        }
    }

    async function saveSupplier(event) {
        event.preventDefault();

        const payload = {
            name: clean($("supplierName").value),
            phone: clean($("supplierPhone").value),
            email: clean($("supplierEmail").value),
            address: clean($("supplierAddress").value)
        };

        if (!payload.name) {
            showMessage("የአቅራቢው ስም ያስፈልጋል።", true);
            return;
        }

        $("supplierSaveBtn").disabled = true;

        try {
            const url = editingSupplierId
                ? `${API}/${encodeURIComponent(editingSupplierId)}`
                : API;

            const data = await request(url, {
                method: editingSupplierId ? "PATCH" : "POST",
                body: JSON.stringify(payload)
            });

            resetForm();
            showMessage(data.message || "መረጃው ተቀምጧል።");
            await loadSuppliers();
        } catch (error) {
            showMessage(error.message, true);
        } finally {
            $("supplierSaveBtn").disabled = false;
        }
    }

    function editSupplier(id) {
        const supplier = suppliers.find(item => item.id === id);
        if (!supplier) return;

        editingSupplierId = id;
        $("supplierName").value = supplier.name || "";
        $("supplierPhone").value = supplier.phone || "";
        $("supplierEmail").value = supplier.email || "";
        $("supplierAddress").value = supplier.address || "";
        $("supplierFormTitle").textContent = "✏️ የአቅራቢ መረጃ ማስተካከያ";
        $("supplierSaveBtn").textContent = "💾 ለውጡን አስቀምጥ";
        $("supplierCancelEdit").hidden = false;
        showMessage("");
        $("supplierName").focus();
    }

    async function showSupplierDetails(id, context) {
        const container = $("supplierDetails");
        const panel = $("supplierDetailsPanel");

        if (selectedSupplierId === id) {
            selectedSupplierId = null;
            panel.appendChild(container);
            panel.hidden = false;
            container.textContent = "ዝርዝሩን ለማየት ከላይ ያለውን አቅራቢ ይምረጡ።";
            renderSuppliers();
            return;
        }

        selectedSupplierId = id;
        const supplier = suppliers.find(item => item.id === id);
        if (!supplier) return;

        renderSuppliers();
        container.innerHTML =
            '<div class="supplier-empty">የግዢና የክፍያ ታሪክ በመጫን ላይ...</div>';

        try {
            const [purchaseData, paymentData, materialData] = await Promise.all([
                request(`${API}/${encodeURIComponent(id)}/purchases`, {}, context),
                request(`${API}/${encodeURIComponent(id)}/payments`, {}, context),
                request("/api/raw-materials", {}, context)
            ]);
            rawMaterials = Array.isArray(materialData.materials)
                ? materialData.materials
                : [];

            const purchases = Array.isArray(purchaseData.purchases)
                ? purchaseData.purchases : [];
            const payments = Array.isArray(paymentData.payments)
                ? paymentData.payments : [];

            const statusLabel = status => ({
                unpaid: "ያልተከፈለ",
                partial: "በከፊል ተከፍሏል",
                paid: "ሙሉ በሙሉ ተከፍሏል"
            })[status] || "ያልታወቀ";

            const purchaseOptions = purchases
                .filter(p => Number(p.totalCost) > 0 &&
                    Number(p.supplierDueAmount ?? p.totalCost) > 0)
                .map(p => {
                    const total = Number(p.totalCost) || 0;
                    const paid = Math.max(0, Math.min(
                        total, Number(p.supplierPaidAmount || 0)
                    ));
                    const due = Math.max(0, Number((total - paid).toFixed(2)));

                    return `
                        <option value="${escapeHtml(p.id)}"
                            data-purchase-type="${escapeHtml(p.purchaseType || "MATERIAL")}"
                            data-total="${total}"
                            data-paid="${paid}"
                            data-due="${due}">
                            ${escapeHtml(p.productName || p.materialName || "ግዢ")} —
                            ${money(due)} ቀሪ
                        </option>
                    `;
                }).join("");

            container.innerHTML = `
                <h3>${escapeHtml(supplier.name)}</h3>

                <h3>🛒 አዲስ ግዢ መመዝገቢያ</h3>
                ${""}
                    <form id="supplierPurchaseForm" class="supplier-card">
                        <label for="supplierPurchaseMaterial">📦 ጥሬ ዕቃ</label>
                        <select id="supplierPurchaseMaterial" required>
                            <option value="">ጥሬ ዕቃ ይምረጡ</option>
                                <option value="__new__">➕ አዲስ ጥሬ ዕቃ ፍጠር</option>
                            ${rawMaterials.map(material => `
                                <option value="${escapeHtml(material.id)}"
                                    data-unit="${escapeHtml(material.unit || "pcs")}">
                                    ${escapeHtml(material.materialName || material.name || "ጥሬ ዕቃ")}
                                    (${escapeHtml(material.unit || "pcs")})
                                </option>
                            `).join("")}
                        </select>

                        
                        <div id="supplierPurchaseNewMaterialFields" hidden>
                            <label for="supplierPurchaseNewMaterialName">🆕 የአዲሱ ጥሬ ዕቃ ስም</label>
                            <input id="supplierPurchaseNewMaterialName" type="text" maxlength="150">
                            <label for="supplierPurchaseNewMaterialCategory">🗂️ የጥሬ ዕቃ ምድብ</label>
                            <input id="supplierPurchaseNewMaterialCategory" type="text" maxlength="100">
                            <label for="supplierPurchaseNewMaterialUnit">📏 የመለኪያ ክፍል</label>
                            <select id="supplierPurchaseNewMaterialUnit">
                                <optgroup label="መጠን">
                                    <option value="ml">ml</option>
                                    <option value="l">L</option>
                                </optgroup>
                                <optgroup label="ክብደት">
                                    <option value="mg">mg</option>
                                    <option value="g">g</option>
                                    <option value="kg">kg</option>
                                </optgroup>
                                <optgroup label="ርዝመት">
                                    <option value="mm">mm</option>
                                    <option value="cm">cm</option>
                                    <option value="m">m</option>
                                </optgroup>
                                <optgroup label="ስፋት">
                                    <option value="mm2">mm²</option>
                                    <option value="cm2">cm²</option>
                                    <option value="m2">m²</option>
                                </optgroup>
                                <optgroup label="ብዛት">
                                    <option value="pcs">pcs</option>
                                </optgroup>
                            </select>
                        </div>

                        <label for="supplierPurchaseDate">📅 የግዢ ቀን</label>
                        <input id="supplierPurchaseDate" type="text" readonly required
                            placeholder="የኢትዮጵያ ቀን ይምረጡ">
                        <input id="supplierPurchaseGregorianDate" type="hidden">

                        <div id="supplierPurchaseNormalFields" hidden>
                            <label for="supplierPurchaseQuantity">📦 መጠን</label>
                            <input id="supplierPurchaseQuantity" type="number"
                                min="0.000001" step="any" required>
                            <label for="supplierPurchaseUnitCost">💰 የአንድ መለኪያ ዋጋ</label>
                            <input id="supplierPurchaseUnitCost" type="number"
                                min="0.000001" step="any" required>
                        </div>

                        <div id="supplierPurchaseAreaFields" hidden>
                            <label for="supplierPurchaseLength">📏 ርዝመት</label>
                            <input id="supplierPurchaseLength" type="number" min="0.000001" step="any">
                            <label for="supplierPurchaseWidth">📐 ስፋት</label>
                            <input id="supplierPurchaseWidth" type="number" min="0.000001" step="any">
                            <label for="supplierPurchaseDimensionUnit">📏 የርዝመት መለኪያ</label>
                            <select id="supplierPurchaseDimensionUnit">
                                <option value="mm">mm</option>
                                <option value="cm" selected>cm</option>
                                <option value="m">m</option>
                            </select>
                            <label for="supplierPurchaseAreaUnit">📐 የስፋት መለኪያ</label>
                            <select id="supplierPurchaseAreaUnit">
                                <option value="mm2">mm²</option>
                                <option value="cm2" selected>cm²</option>
                                <option value="m2">m²</option>
                            </select>
                            <label for="supplierPurchasePrice">💵 ጠቅላላ የግዢ ዋጋ</label>
                            <input id="supplierPurchasePrice" type="number" min="0.000001" step="any">
                            <label for="supplierPurchaseThickness">📐 ውፍረት (ካለ)</label>
                            <input id="supplierPurchaseThickness" type="number" min="0" step="any">
                        </div>

                        <label for="supplierPurchaseNotes">📝 ማስታወሻ</label>
                        <textarea id="supplierPurchaseNotes" rows="2"></textarea>
                        <h4>💳 የመነሻ ክፍያ (ካለ)</h4>
                        <label for="supplierPurchaseInitialPaymentAmount">💳 የመነሻ ክፍያ መጠን (ብር)</label>
                        <input id="supplierPurchaseInitialPaymentAmount" type="number" min="0" step="0.01" value="0">
                        <label for="supplierPurchasePaymentDate">📅 የክፍያ ቀን</label>
                        <input id="supplierPurchasePaymentDate" type="text" readonly placeholder="የኢትዮጵያ ቀን ይምረጡ">
                        <input id="supplierPurchasePaymentGregorianDate" type="hidden">
                        <label>🕒 የክፍያ ሰዓት</label>
                        <div class="supplier-payment-time">
                            <select id="supplierPurchasePaymentHour">
                                ${Array.from({length: 12}, (_, i) => `<option value="${i + 1}" ${i === 0 ? "selected" : ""}>${i + 1}</option>`).join("")}
                            </select>
                            <select id="supplierPurchasePaymentMinute">
                                ${Array.from({length: 60}, (_, i) => `<option value="${String(i).padStart(2, "0")}" ${i === 0 ? "selected" : ""}>${String(i).padStart(2, "0")}</option>`).join("")}
                            </select>
                            <select id="supplierPurchasePaymentPeriod">
                                <option value="AM">AM</option>
                                <option value="PM">PM</option>
                            </select>
                        </div>
                        <label for="supplierPurchasePaymentNotes">📝 የክፍያ ማስታወሻ</label>
                        <textarea id="supplierPurchasePaymentNotes" rows="2"></textarea>
                        <label for="supplierPurchaseReceipt">🧾 የክፍያ ደረሰኝ ፎቶ</label>
                        <input id="supplierPurchaseReceipt" type="file" accept="image/*">
                        <button type="submit">💾 ግዢውን መዝግብ</button>
                    </form>

                <details class="supplier-history-section"><summary>🧾 የግዢ ታሪክ</summary><div class="supplier-history-content">
                ${purchases.length ? purchases.map(purchase => {
                    const total = Number(purchase.totalCost) || 0;
                    const paid = Math.max(0, Math.min(
                        total, Number(purchase.supplierPaidAmount || 0)
                    ));
                    const due = Math.max(0, Number(
                        (total - paid).toFixed(2)
                    ));
                    return `
                        <article class="supplier-card">
                            <h3>${escapeHtml(purchase.productName || purchase.materialName || "ግዢ")}</h3>
                            <p>📅 ቀን፦ ${escapeHtml(purchase.purchaseDate || "—")}</p>
                            <p>📦 መጠን፦ ${escapeHtml(purchase.quantity ?? "—")} ${escapeHtml(purchase.unit || "")}</p>
                            <p>💰 ጠቅላላ ዋጋ፦ ${money(total)}</p>
                            <p>✅ የተከፈለ፦ ${money(paid)}</p>
                            <p>⏳ ቀሪ እዳ፦ ${money(due)}</p>
                            <p>📌 ሁኔታ፦ ${statusLabel(purchase.supplierPaymentStatus || (due <= 0 ? "paid" : paid > 0 ? "partial" : "unpaid"))}</p>
                            <p>📝 ${escapeHtml(purchase.notes || "ማስታወሻ የለም")}</p>
                        </article>
                    `;
                }).join("") : `
                    <div class="supplier-empty">ለዚህ አቅራቢ የተመዘገበ ግዢ የለም።</div>
                `}</div></details>
                <h3>💳 አዲስ ክፍያ መመዝገቢያ</h3>
                ${purchaseOptions ? `
                    <form id="supplierPaymentForm" class="supplier-card">
                        <label for="supplierPaymentPurchase">🔗 የግዢ ማጣቀሻ</label>
                        <select id="supplierPaymentPurchase" required>
                            <option value="">ግዢ ይምረጡ</option>
                            ${purchaseOptions}
                        </select>

                        <div id="supplierPaymentPurchaseInfo" class="supplier-card" aria-live="polite">
                            <p>💰 ጠቅላላ ዋጋ፦ —</p>
                            <p>✅ እስካሁን የተከፈለ፦ —</p>
                            <p>⏳ ቀሪ ዕዳ፦ —</p>
                        </div>

                        <label for="supplierPaymentAmount">💵 የክፍያ መጠን (ብር)</label>
                        <input id="supplierPaymentAmount" type="number"
                            min="0.01" step="0.01" required>

                        <label for="supplierPaymentDate">📅 የክፍያ ቀን (የኢትዮጵያ ቀን መቁጠሪያ)</label>
                        <input id="supplierPaymentDate" type="text"
                            placeholder="ቀን ይምረጡ" readonly required>
                        <input id="supplierPaymentGregorianDate" type="hidden">

                        <label>🕒 የክፍያ ሰዓት</label>
                        <div class="supplier-form-grid">
                            <select id="supplierPaymentHour" required>
                                ${Array.from({length: 12}, (_, i) =>
                                    `<option value="${i + 1}">${i + 1}</option>`
                                ).join("")}
                            </select>
                            <select id="supplierPaymentMinute" required>
                                ${Array.from({length: 60}, (_, i) =>
                                    `<option value="${String(i).padStart(2, "0")}">${String(i).padStart(2, "0")}</option>`
                                ).join("")}
                            </select>
                            <select id="supplierPaymentPeriod" required>
                                <option value="AM">AM</option>
                                <option value="PM">PM</option>
                            </select>
                        </div>

                        <label for="supplierPaymentNotes">📝 ማስታወሻ</label>
                        <textarea id="supplierPaymentNotes" rows="2"></textarea>

                        <label for="supplierPaymentReceipt">🧾 የክፍያ ደረሰኝ ፎቶ</label>
                        <input
                            type="file"
                            id="supplierPaymentReceipt"
                            accept="image/*"
                        >

                        <p id="supplierPaymentMessage" role="status"></p>
                        <button type="submit" class="btn-primary">
                            💾 ክፍያውን መዝግብ
                        </button>
                    </form>
                ` : `
                    <div class="supplier-empty">
                        ለክፍያ የሚቀር ዕዳ ያለው ግዢ አልተገኘም።
                    </div>
                `}

                <details class="supplier-history-section"><summary>📚 የክፍያ ታሪክ</summary><div class="supplier-history-content">
                ${payments.length ? payments.map(payment => `
                    <article class="supplier-card">
                        <p>📦 ግዢ፦ ${escapeHtml(payment.productName || payment.materialName || "ግዢ")}</p>
                        <p>💰 የተከፈለ፦ ${money(payment.amount)}</p>
        <p>⏳ ከክፍያው በኋላ የቀረ ዕዳ፦ ${payment.remainingDueAfter !== null && payment.remainingDueAfter !== undefined && Number.isFinite(Number(payment.remainingDueAfter)) ? money(payment.remainingDueAfter) : "መረጃ አልተገኘም"}</p>
        <p>📌 ከክፍያው በኋላ ሁኔታ፦ ${statusLabel(payment.paymentStatusAfter)}</p>
                        <p>📅 ቀን፦ ${escapeHtml(payment.paymentDate || "—")}</p>
                        <p>🕒 ሰዓት፦ ${escapeHtml(formatTime12(payment.paymentTime))}</p>
                        <p>📝 ${escapeHtml(payment.notes || "ማስታወሻ የለም")}</p>
                        ${typeof payment.receiptUrl === "string" &&
                          payment.receiptUrl.startsWith("/uploads/payment-receipts/")
                            ? `<p>🧾 <a href="${escapeHtml(payment.receiptUrl)}" target="_blank" rel="noopener noreferrer">ደረሰኝ ክፈት</a></p>`
                            : ""}
                    </article>
                `).join("") : `
                    <div class="supplier-empty">የክፍያ ታሪክ የለም።</div>
                `}</div></details>
            `;

            const purchaseMaterialSelect = $("supplierPurchaseMaterial");
            if (purchaseMaterialSelect) {
                purchaseMaterialSelect.dispatchEvent(new Event("change", { bubbles: true }));
            }
            const purchaseDateInput = $("supplierPurchaseDate");
            if (purchaseDateInput && typeof EthiopianDatePicker !== "undefined") {
                new EthiopianDatePicker("#supplierPurchaseDate", {
                    locale: "am",
                    darkMode: false,
                    highlightHolidays: true,
                    onChange: date => {
                        const eth = date && date.ethiopian;
                        const hidden = $("supplierPurchaseGregorianDate");
                        if (!hidden || !eth) return;

                        const year = Number(eth.year);
                        const month = Number(eth.month);
                        const day = Number(eth.day);
                        if (
                            !Number.isInteger(year) || year < 1 ||
                            !Number.isInteger(month) || month < 1 || month > 13 ||
                            !Number.isInteger(day) || day < 1 || day > 30
                        ) {
                            hidden.value = "";
                            return;
                        }

                        const jdn = 1724221 + 365 * (year - 1) +
                            Math.floor((year - 1) / 4) +
                            30 * (month - 1) + day - 1;
                        const a = jdn + 32044;
                        const b = Math.floor((4 * a + 3) / 146097);
                        const c = a - Math.floor((146097 * b) / 4);
                        const d = Math.floor((4 * c + 3) / 1461);
                        const e = c - Math.floor((1461 * d) / 4);
                        const m = Math.floor((5 * e + 2) / 153);
                        const gd = e - Math.floor((153 * m + 2) / 5) + 1;
                        const gm = m + 3 - 12 * Math.floor(m / 10);
                        const gy = 100 * b + d - 4800 + Math.floor(m / 10);
                        hidden.value = `${gy}-${String(gm).padStart(2, "0")}-${String(gd).padStart(2, "0")}`;
                    }
                });
            }

            const dateInput = $("supplierPaymentDate");
            if (dateInput && typeof EthiopianDatePicker !== "undefined") {
                new EthiopianDatePicker("#supplierPaymentDate", {
                    locale: "am",
                    darkMode: false,
                    highlightHolidays: true,
                    onChange: date => {
                        const eth = date && date.ethiopian;
                        const hidden = $("supplierPaymentGregorianDate");

                        if (!hidden || !eth) return;

                        const year = Number(eth.year);
                        const month = Number(eth.month);
                        const day = Number(eth.day);

                        if (
                            !Number.isInteger(year) || year < 1 ||
                            !Number.isInteger(month) || month < 1 || month > 13 ||
                            !Number.isInteger(day) || day < 1 || day > 30
                        ) {
                            hidden.value = "";
                            return;
                        }

                        const jdn = 1724221 + 365 * (year - 1) +
                            Math.floor((year - 1) / 4) +
                            30 * (month - 1) + day - 1;
                        const a = jdn + 32044;
                        const b = Math.floor((4 * a + 3) / 146097);
                        const c = a - Math.floor((146097 * b) / 4);
                        const d = Math.floor((4 * c + 3) / 1461);
                        const e = c - Math.floor((1461 * d) / 4);
                        const m = Math.floor((5 * e + 2) / 153);
                        const gd = e - Math.floor((153 * m + 2) / 5) + 1;
                        const gm = m + 3 - 12 * Math.floor(m / 10);
                        const gy = 100 * b + d - 4800 + Math.floor(m / 10);

                        hidden.value = `${gy}-${String(gm).padStart(2, "0")}-${String(gd).padStart(2, "0")}`;
                    }
                });
            }

            const initialPaymentDateInput = $("supplierPurchasePaymentDate");
            if (initialPaymentDateInput && typeof EthiopianDatePicker !== "undefined") {
                new EthiopianDatePicker("#supplierPurchasePaymentDate", {
                    locale: "am",
                    darkMode: false,
                    highlightHolidays: true,
                    onChange: date => {
                        const eth = date && date.ethiopian;
                        const hidden = $("supplierPurchasePaymentGregorianDate");
                        if (!hidden || !eth) return;

                        const year = Number(eth.year);
                        const month = Number(eth.month);
                        const day = Number(eth.day);

                        if (
                            !Number.isInteger(year) || year < 1 ||
                            !Number.isInteger(month) || month < 1 || month > 13 ||
                            !Number.isInteger(day) || day < 1 || day > 30
                        ) {
                            hidden.value = "";
                            return;
                        }

                        const jdn = 1724221 + 365 * (year - 1) +
                            Math.floor((year - 1) / 4) +
                            30 * (month - 1) + day - 1;
                        const a = jdn + 32044;
                        const b = Math.floor((4 * a + 3) / 146097);
                        const c = a - Math.floor((146097 * b) / 4);
                        const d = Math.floor((4 * c + 3) / 1461);
                        const e = c - Math.floor((1461 * d) / 4);
                        const m = Math.floor((5 * e + 2) / 153);
                        const gd = e - Math.floor((153 * m + 2) / 5) + 1;
                        const gm = m + 3 - 12 * Math.floor(m / 10);
                        const gy = 100 * b + d - 4800 + Math.floor(m / 10);

                        hidden.value = `${gy}-${String(gm).padStart(2, "0")}-${String(gd).padStart(2, "0")}`;
                    }
                });
            }
        } catch (error) {
            container.textContent = error.message;
        }
    }

    async function submitSupplierPurchase(event) {
        event.preventDefault();

        const supplierId = selectedSupplierId;
        const materialId = $("supplierPurchaseMaterial").value;
        const createMaterial = materialId === "__new__";
        const material = createMaterial
            ? null
            : rawMaterials.find(item => item.id === materialId);
        const newMaterialName = clean($("supplierPurchaseNewMaterialName")?.value);
        const newMaterialCategory = clean($("supplierPurchaseNewMaterialCategory")?.value);
        const newMaterialUnit = normalizePurchaseUnit(
            $("supplierPurchaseNewMaterialUnit")?.value || ""
        );
        const purchaseDate = $("supplierPurchaseGregorianDate").value;

        if (!supplierId || (!createMaterial && !material) ||
            (createMaterial && (!newMaterialName || !newMaterialUnit))) {
            alert("እባክዎ ጥሬ ዕቃ ይምረጡ ወይም የአዲሱን ጥሬ ዕቃ ስምና መለኪያ ያስገቡ።");
            return;
        }
        if (!/^\d{4}-\d{2}-\d{2}$/.test(purchaseDate)) {
            alert("እባክዎ ትክክለኛ የኢትዮጵያ የግዢ ቀን ይምረጡ።");
            return;
        }

        const unit = createMaterial
            ? newMaterialUnit
            : normalizePurchaseUnit(material.unit || "pcs");
        const isArea = ["mm2", "cm2", "m2"].includes(unit);
        const notes = $("supplierPurchaseNotes").value.trim();
        const body = {
            unit,
            purchaseDate,
            supplierId,
            notes,
            requestId: typeof crypto !== "undefined" && crypto.randomUUID
                ? crypto.randomUUID()
                : `supplier-${Date.now()}-${Math.random().toString(36).slice(2)}`
        };
        if (createMaterial) {
            body.newMaterialName = newMaterialName;
            body.newMaterialCategory = newMaterialCategory;
            body.newMaterialUnit = newMaterialUnit;
        }

        if (isArea) {
            const length = Number($("supplierPurchaseLength").value);
            const width = Number($("supplierPurchaseWidth").value);
            const dimensionUnit = $("supplierPurchaseDimensionUnit").value;
            const areaUnit = $("supplierPurchaseAreaUnit").value;
            const purchasePrice = Number($("supplierPurchasePrice").value);
            const lengthFactors = { mm: 1, cm: 10, m: 1000 };
            const areaFactors = { mm2: 1, cm2: 100, m2: 1000000 };
            const area = length * lengthFactors[dimensionUnit] *
                width * lengthFactors[dimensionUnit] / areaFactors[areaUnit];

            if (!(length > 0) || !(width > 0) || !(purchasePrice > 0) ||
                !Number.isFinite(area) || area <= 0) {
                alert("ርዝመት፣ ስፋትና ጠቅላላ ዋጋ በትክክል ያስገቡ።");
                return;
            }

            body.quantity = area;
            body.unitCost = purchasePrice / area;
            body.length = length;
            body.width = width;
            body.dimensionUnit = dimensionUnit;
            body.areaUnit = areaUnit;
            body.purchasePrice = purchasePrice;

            const thickness = $("supplierPurchaseThickness").value;
            if (thickness !== "") body.thickness = Number(thickness);
        } else {
            const quantity = Number($("supplierPurchaseQuantity").value);
            const unitCost = Number($("supplierPurchaseUnitCost").value);
            if (!(quantity > 0) || !(unitCost > 0) ||
                !Number.isFinite(quantity) || !Number.isFinite(unitCost)) {
                alert("የግዢ መጠንና የአንድ መለኪያ ዋጋ በትክክል ያስገቡ።");
                return;
            }
            body.quantity = quantity;
            body.unitCost = unitCost;
        }

        const initialPaymentAmount = Number($("supplierPurchaseInitialPaymentAmount").value || 0);
        const initialPaymentDate = $("supplierPurchasePaymentGregorianDate").value;
        const paymentHour = Number($("supplierPurchasePaymentHour").value);
        const paymentMinute = clean($("supplierPurchasePaymentMinute").value);
        const paymentPeriod = clean($("supplierPurchasePaymentPeriod").value);
        const initialPaymentNotes = clean($("supplierPurchasePaymentNotes").value);
        const receipt = $("supplierPurchaseReceipt")?.files?.[0];

        if (!Number.isFinite(initialPaymentAmount) || initialPaymentAmount < 0) {
            alert("የመነሻ ክፍያውን በትክክል ያስገቡ።");
            return;
        }

        if (receipt && (!receipt.type.startsWith("image/") || receipt.size > 5 * 1024 * 1024)) {
            alert("የደረሰኝ ፎቶ ብቻ ይፈቀዳል፤ መጠኑም ከ5 MB መብለጥ የለበትም።");
            return;
        }

        if (initialPaymentAmount === 0 && receipt) {
            alert("የመነሻ ክፍያ ሳይኖር ደረሰኝ ማያያዝ አይቻልም።");
            return;
        }

        if (initialPaymentAmount > 0) {
            const purchaseTotal = isArea ? Number(body.purchasePrice) : body.quantity * body.unitCost;

            if (!/^\d{4}-\d{2}-\d{2}$/.test(initialPaymentDate)) {
                alert("እባክዎ የመነሻ ክፍያ ቀን ይምረጡ።");
                return;
            }

            if (
                !Number.isInteger(paymentHour) || paymentHour < 1 || paymentHour > 12 ||
                !/^(?:[0-5]\d)$/.test(paymentMinute) ||
                !["AM", "PM"].includes(paymentPeriod)
            ) {
                alert("የመነሻ ክፍያ ሰዓትን በትክክል ያስገቡ።");
                return;
            }

            if (initialPaymentAmount > purchaseTotal + 0.001) {
                alert("የመነሻ ክፍያው ከግዢው ጠቅላላ ዋጋ መብለጥ አይችልም።");
                return;
            }

            let hour24 = paymentHour % 12;
            if (paymentPeriod === "PM") hour24 += 12;
            body.initialPaymentTime = `${String(hour24).padStart(2, "0")}:${paymentMinute}`;
        }

        body.initialPaymentAmount = initialPaymentAmount;
        body.initialPaymentDate = initialPaymentDate;
        body.initialPaymentNotes = initialPaymentNotes;

        const button = event.target.querySelector('button[type="submit"]');
        if (button) button.disabled = true;

        try {
            const formData = new FormData();
            Object.entries(body).forEach(([key, value]) => formData.append(key, String(value)));
            if (receipt) formData.append("receipt", receipt);

            await request(
                createMaterial
                    ? "/api/raw-materials/purchases/new"
                    : `/api/raw-materials/${encodeURIComponent(materialId)}/purchases`,
                {
                    method: "POST",
                    body: formData
                }
            );
            alert("ግዢው በተሳካ ሁኔታ ተመዝግቧል።");
            await loadSuppliers();
            await showSupplierDetails(supplierId);
        } catch (error) {
            alert(error.message || "ግዢውን መመዝገብ አልተቻለም።");
            if (button) button.disabled = false;
        }
    }

    async function submitSupplierPayment(event) {
        event.preventDefault();

        const message = $("supplierPaymentMessage");
        const purchaseId = clean($("supplierPaymentPurchase").value);
        const amount = Number($("supplierPaymentAmount").value);
        const paymentDate = clean($("supplierPaymentGregorianDate").value);
        const hour = Number($("supplierPaymentHour").value);
        const minute = clean($("supplierPaymentMinute").value);
        const period = clean($("supplierPaymentPeriod").value);
        const notes = clean($("supplierPaymentNotes").value);
        const receipt = $("supplierPaymentReceipt")?.files?.[0];

        if (receipt) {
            if (!receipt.type.startsWith("image/")) {
                message.textContent = "የክፍያ ደረሰኝ ፎቶ ብቻ ይፈቀዳል።";
                return;
            }

            if (receipt.size > 5 * 1024 * 1024) {
                message.textContent = "የደረሰኝ ፎቶው ከ5 MB መብለጥ አይችልም።";
                return;
            }
        }

        if (!selectedSupplierId || !purchaseId) {
            message.textContent = "አቅራቢና ግዢ ይምረጡ።";
            return;
        }

        if (!Number.isFinite(amount) || amount <= 0) {
            message.textContent = "ትክክለኛ የክፍያ መጠን ያስገቡ።";
            return;
        }

        const purchaseSelect = $("supplierPaymentPurchase");
        const selectedOption = purchaseSelect?.selectedOptions?.[0];
        const purchaseType = selectedOption?.dataset?.purchaseType;

        if (!["MATERIAL", "RESALE"].includes(purchaseType)) {
            message.textContent = "የግዢው አይነት መረጃ አልተገኘም።";
            return;
        }

        const remainingDue = Number(selectedOption?.dataset?.due);

        if (!Number.isFinite(remainingDue) || remainingDue <= 0) {
            message.textContent = "የግዢው ቀሪ ዕዳ መረጃ አልተገኘም።";
            return;
        }

        if (amount - remainingDue > 0.001) {
            message.textContent = `ክፍያው ከቀሪ ዕዳ ${money(remainingDue)} ብር መብለጥ አይችልም።`;
            return;
        }

        if (!/^\d{4}-\d{2}-\d{2}$/.test(paymentDate)) {
            message.textContent = "የክፍያ ቀን ይምረጡ።";
            return;
        }

        if (!Number.isInteger(hour) || hour < 1 || hour > 12 ||
            !/^(?:[0-5]\d)$/.test(minute) ||
            !["AM", "PM"].includes(period)) {
            message.textContent = "የክፍያ ሰዓቱን ያረጋግጡ።";
            return;
        }

        let hour24 = hour % 12;
        if (period === "PM") hour24 += 12;
        const paymentTime =
            `${String(hour24).padStart(2, "0")}:${minute}`;

        const submitButton = event.submitter ||
            event.target.querySelector('button[type="submit"]');

        const paymentSignature = JSON.stringify([
            selectedSupplierId,
            purchaseId,
            purchaseType,
            Number(amount.toFixed(2)),
            paymentDate,
            paymentTime,
            notes,
            receipt ? [
                receipt.name,
                receipt.type,
                receipt.size,
                receipt.lastModified
            ] : null
        ]);

        if (
            !pendingSupplierPayment ||
            pendingSupplierPayment.signature !== paymentSignature
        ) {
            pendingSupplierPayment = {
                signature: paymentSignature,
                requestId: createSupplierPaymentRequestId()
            };
        }

        const paymentRequestId = pendingSupplierPayment.requestId;

        try {
            if (submitButton) submitButton.disabled = true;
            message.textContent = "ክፍያው በመመዝገብ ላይ...";

            const formData = new FormData();
        formData.append("requestId", paymentRequestId);
        formData.append("purchaseId", purchaseId);
        formData.append("purchaseType", purchaseType);
        formData.append("amount", String(amount));
        formData.append("paymentDate", paymentDate);
        formData.append("paymentTime", paymentTime);
        formData.append("notes", notes);

        if (receipt) {
            formData.append("receipt", receipt);
        }

        const data = await request(
            `${API}/${encodeURIComponent(selectedSupplierId)}/payments`,
            {
                method: "POST",
                body: formData
            }
        );

            if (pendingSupplierPayment?.signature === paymentSignature) {
                pendingSupplierPayment = null;
            }

            alert(data.message || "ክፍያው ተመዝግቧል።");
            await loadSuppliers();
            await showSupplierDetails(selectedSupplierId);
        } catch (error) {
            message.textContent = error.message;
            message.style.color = "#dc2626";
        } finally {
            if (submitButton) submitButton.disabled = false;
        }
    }

    async function deleteSupplier(id) {
        const supplier = suppliers.find(item => item.id === id);
        if (!supplier) return;

        if (!window.confirm(`"${supplier.name}" ወደ ቆሻሻ መያዣ ይወሰድ?`)) {
            return;
        }

        try {
            const data = await request(`${API}/${encodeURIComponent(id)}`, {
                method: "DELETE"
            });

            if (selectedSupplierId === id) {
                selectedSupplierId = null;
                $("supplierDetails").textContent =
                    "ዝርዝሩን ለማየት ከላይ ያለውን አቅራቢ ይምረጡ።";
            }

            alert(data.message || "አቅራቢው ወደ ቆሻሻ መያዣ ተወስዷል።");
            await loadSuppliers();
        } catch (error) {
            alert(error.message);
        }
    }

    document.addEventListener("DOMContentLoaded", () => {
        $("supplierForm").addEventListener("submit", saveSupplier);
        $("supplierCancelEdit").addEventListener("click", resetForm);
        $("supplierRefresh").addEventListener("click", () => loadSuppliers(smartDataContext));
        $("supplierSearch").addEventListener("input", renderSuppliers);

        $("supplierDetails").addEventListener("submit", event => {
            if (event.target.id === "supplierPurchaseForm") {
                submitSupplierPurchase(event);
                return;
            }
            if (event.target.id === "supplierPaymentForm") {
                submitSupplierPayment(event);
            }
        });

        $("supplierDetails").addEventListener("change", event => {
            if (
                event.target.id === "supplierPurchaseMaterial" ||
                event.target.id === "supplierPurchaseNewMaterialUnit"
            ) {
                const selectedMaterialId = $("supplierPurchaseMaterial").value;
                const createMaterial = selectedMaterialId === "__new__";
                const material = rawMaterials.find(
                    item => item.id === selectedMaterialId
                );
                const hasSelection = createMaterial || !!material;

                const newMaterialFields = $("supplierPurchaseNewMaterialFields");
                const newMaterialName = $("supplierPurchaseNewMaterialName");

                const unit = createMaterial
                    ? normalizePurchaseUnit($("supplierPurchaseNewMaterialUnit").value || "")
                    : material
                        ? normalizePurchaseUnit(material.unit || "pcs")
                        : "";

                const isArea = ["mm2", "cm2", "m2"].includes(unit);
                const normalFields = $("supplierPurchaseNormalFields");
                const areaFields = $("supplierPurchaseAreaFields");

                if (newMaterialFields) {
                    newMaterialFields.hidden = !createMaterial;
                }
                if (newMaterialName) {
                    newMaterialName.required = createMaterial;
                }

                if (normalFields) {
                    normalFields.hidden = !hasSelection || isArea;
                    normalFields.querySelectorAll("input").forEach(input => {
                        input.required = hasSelection && !isArea;
                    });
                }

                if (areaFields) {
                    areaFields.hidden = !hasSelection || !isArea;
                    areaFields.querySelectorAll(
                        'input:not(#supplierPurchaseThickness)'
                    ).forEach(input => {
                        input.required = hasSelection && isArea;
                    });
                }
                return;
            }

            if (event.target.id !== "supplierPaymentPurchase") return;

            const option = event.target.selectedOptions[0];
            const info = $("supplierPaymentPurchaseInfo");
            if (!info) return;

            if (!option || !option.value) {
                info.innerHTML = `
                    <p>💰 ጠቅላላ ዋጋ፦ —</p>
                    <p>✅ እስካሁን የተከፈለ፦ —</p>
                    <p>⏳ ቀሪ ዕዳ፦ —</p>
                `;
                return;
            }

            info.innerHTML = `
                <p>💰 ጠቅላላ ዋጋ፦ ${money(option.dataset.total)}</p>
                <p>✅ እስካሁን የተከፈለ፦ ${money(option.dataset.paid)}</p>
                <p>⏳ ቀሪ ዕዳ፦ ${money(option.dataset.due)}</p>
            `;
        });

        $("supplierList").addEventListener("click", event => {
            const button = event.target.closest("button[data-action]");
            if (!button) return;

            const id = button.dataset.id;
            const action = button.dataset.action;

            if (action === "details") showSupplierDetails(id, smartDataContext);
            if (action === "edit") editSupplier(id);
            if (action === "delete") deleteSupplier(id);
        });

    });

    window.yamSupplierSetContext = context => {
        smartDataContext = context || null;
    };
    window.yamSupplierLoad = context => loadSuppliers(context);
})();
