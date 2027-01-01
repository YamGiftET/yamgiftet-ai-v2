(function () {
    "use strict";

    let accessGranted = false;
    let loading = false;

    function money(value) {
        const amount = Number(value);
        if (!Number.isFinite(amount)) return "—";
        return new Intl.NumberFormat("en-ET", {
            maximumFractionDigits: 2
        }).format(amount) + " ብር";
    }

    function element(tag, className, text) {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (text !== undefined) node.textContent = String(text);
        return node;
    }

    function reportDate(report, fallback) {
        const period = report.period || {};
        const year = report.ethiopianYear || period.year;
        const month = report.ethiopianMonth || period.month;
        const day = report.ethiopianDay || period.day;
        const monthName =
            report.ethiopianMonthName || period.monthName || "";

        if (year && month && day) return day + " " + monthName + " " + year;
        if (year && month) return monthName + " " + year;
        if (year) return "ዓመተ ምህረት " + year;
        return report.periodStartDate || fallback || "—";
    }

    function expenseDetails(expenses, report) {
        const details = element("details", "yam-report-expense-details");
        const breakdown = expenses.otherExpenseDetails || {};
        const items = Array.isArray(breakdown.items) ? breakdown.items : [];
        const categories = Array.isArray(breakdown.categories)
            ? breakdown.categories
            : [];

        details.appendChild(element(
            "summary",
            "",
            "የወጪ ዝርዝር · " + money(expenses.total)
        ));

        const content = element("div", "yam-report-expense-content");
        content.appendChild(element(
            "h6",
            "",
            "የወጪ ክፍሎች (የተጠቃለለ)"
        ));

        [
            ["የሥራ ወጪ", expenses.workCost],
            ["የጥሬ ዕቃ ግዢ", expenses.materialCost],
            ["ሌሎች የተመዘገቡ ወጪዎች", expenses.otherExpenses],
            ["የራስ ምርት ወጪ", expenses.selfProductCost],
            ["የዳግም ሽያጭ ወጪ", expenses.resaleCost],
            ["የስጦታ ፓኬጅ ወጪ", expenses.giftPackageCost]
        ].forEach(([name, value]) => {
            if (Number(value) !== 0) {
                const row = element("div", "yam-report-expense-row");
                row.append(
                    element("span", "", name),
                    element("strong", "", money(value))
                );
                content.appendChild(row);
            }
        });

        content.appendChild(element("h6", "", "የተመዘገቡ ወጪዎች ዝርዝር"));

        const archivedExpenseRecords =
            report && report.details && report.details.available === true &&
            report.details.collections &&
            Array.isArray(report.details.collections.expenses)
                ? report.details.collections.expenses
                : null;

        if (archivedExpenseRecords !== null) {
            if (!archivedExpenseRecords.length) {
                content.appendChild(element(
                    "p",
                    "yam-report-empty",
                    "በዚህ ወቅት የተመዘገበ ሌላ ወጪ የለም።"
                ));
            } else {
                archivedExpenseRecords.forEach(record => {
                    const row = element("div", "yam-report-expense-item");
                    const info = element("span", "");
                    info.appendChild(element(
                        "strong", "", record.title || "ያልተገለጸ ወጪ"
                    ));

                    if (record.category) {
                        info.appendChild(element(
                            "small", "", "ምድብ፦ " + record.category
                        ));
                    }

                    if (record.expenseDate) {
                        info.appendChild(element(
                            "small", "", "ቀን፦ " + record.expenseDate
                        ));
                    }

                    if (record.description) {
                        info.appendChild(element(
                            "small", "", "መግለጫ፦ " + record.description
                        ));
                    }

                    if (record.paymentMethod) {
                        info.appendChild(element(
                            "small", "", "የክፍያ ዘዴ፦ " + record.paymentMethod
                        ));
                    }

                    row.append(
                        info,
                        element("strong", "", money(record.amount))
                    );
                    content.appendChild(row);
                });
            }
        } else if (!breakdown.items) {
            content.appendChild(element(
                "p",
                "yam-report-empty",
                "ለዚህ የተዘጋ ሪፖርት የወጪ ዝርዝር በወቅቱ አልተመዘገበም።"
            ));
        } else if (!items.length) {
            content.appendChild(element(
                "p",
                "yam-report-empty",
                "በዚህ ወቅት የተመዘገበ ሌላ ወጪ የለም።"
            ));
        } else {
            categories.forEach(category => {
                const heading = element("div", "yam-report-expense-category");
                heading.append(
                    element("strong", "", category.category),
                    element("strong", "", money(category.total))
                );
                content.appendChild(heading);

                items.filter(item => item.category === category.category)
                    .forEach(item => {
                        const row = element("div", "yam-report-expense-item");
                        const description = element("span", "");
                        description.appendChild(element("strong", "", item.title));
                        description.appendChild(element(
                            "small",
                            "",
                            item.expenseDate ? String(item.expenseDate) : "ቀን አልተገለጸም"
                        ));
                        row.append(
                            description,
                            element("strong", "", money(item.amount))
                        );
                        content.appendChild(row);
                    });
            });
        }

        content.appendChild(element(
            "p",
            "yam-report-expense-note",
            "ማስታወሻ፦ የምድብ ድምሮች በጠቅላላ ወጪ ውስጥ ተካትተዋል፤ እንደገና አይደመሩም። የዋጋ መጨመሪያ መቶኛና VAT እዚህ አይቆጠሩም።"
        ));

        details.appendChild(content);
        return details;
    }


    const DETAIL_COLLECTION_LABELS = {
        orders: "የደንበኛ ትዕዛዞች",
        deliveredOrders: "የተረከቡ ትዕዛዞች",
        materialPurchases: "የጥሬ ዕቃ ግዢዎች",
        resalePurchases: "የዳግም ሽያጭ ግዢዎች",
        expenses: "የተመዘገቡ ወጪዎች",
        resaleSales: "የዳግም ሽያጭ መዝገቦች",
        selfProductSales: "የራስ ምርት ሽያጮች",
        giftPackageSales: "የስጦታ ፓኬጅ ሽያጮች",
        paymentReceipts: "የደንበኛ ክፍያ ደረሰኞች",
        supplierPayments: "የአቅራቢ ክፍያዎች"
    };

    const DETAIL_FIELD_LABELS = {
        productName: "የምርት ስም",
        packageName: "የፓኬጅ ስም",
        mode: "የሽያጭ ዓይነት",
        orderInfo: "የትዕዛዝ መረጃ",
        quantity: "ብዛት",
        enteredQuantity: "የተገዛ ብዛት",
        unit: "መለኪያ",
        enteredUnit: "የግዢ መለኪያ",
        materialName: "የጥሬ ዕቃ ስም",
        category: "ምድብ",
        title: "የወጪ ርዕስ",
        description: "መግለጫ",
        supplierName: "የአቅራቢ ስም",
        totalAmount: "ጠቅላላ የትዕዛዝ ዋጋ",
        deposit: "ቅድመ ክፍያ",
        remaining: "ቀሪ ክፍያ",
        workCost: "የሥራ ወጪ",
        profit: "ትርፍ",
        unitCost: "የአንድ ክፍል ወጪ",
        enteredUnitCost: "የግዢ አንድ ክፍል ዋጋ",
        totalCost: "ጠቅላላ ወጪ",
        salePrice: "የሽያጭ ዋጋ",
        totalSales: "ጠቅላላ ሽያጭ",
        totalProfit: "ጠቅላላ ትርፍ",
        received: "የተቀበለ ገንዘብ",
        paidAmount: "የተከፈለ ገንዘብ",
        receivable: "የሚቀበል ቀሪ",
        supplierPaidAmount: "ለአቅራቢ የተከፈለ",
        supplierDueAmount: "ለአቅራቢ ቀሪ",
        purchaseTotal: "ጠቅላላ የግዢ ዋጋ",
        amount: "የገንዘብ መጠን",
        paymentType: "የክፍያ ዓይነት",
        paymentInfo: "የክፍያ መረጃ",
        paymentMethod: "የክፍያ ዘዴ",
        paymentStatus: "የክፍያ ሁኔታ",
        supplierPaymentStatus: "የአቅራቢ ክፍያ ሁኔታ",
        status: "ሁኔታ",
        saleDate: "የሽያጭ ቀን",
        purchaseDate: "የግዢ ቀን",
        expenseDate: "የወጪ ቀን",
        orderDate: "የትዕዛዝ ቀን",
        pickupDate: "የመረከቢያ ቀን",
        deliveredAt: "የተረከቡበት ቀን",
        paymentDate: "የክፍያ ቀን",
        paymentTime: "የክፍያ ሰዓት",
        notes: "ማስታወሻ",
        note: "ማስታወሻ",
        length: "ርዝመት",
        width: "ስፋት",
        thickness: "ውፍረት",
        dimensionUnit: "የመጠን መለኪያ",
        area: "ስፋት",
        areaUnit: "የስፋት መለኪያ",
        createdAt: "የተመዘገበበት ጊዜ",
        updatedAt: "የመጨረሻ ማሻሻያ"
    };

    const DETAIL_MONEY_FIELDS = new Set([
        "totalAmount", "deposit", "remaining", "workCost", "profit",
        "unitCost", "enteredUnitCost", "totalCost", "salePrice",
        "totalSales", "totalProfit", "received", "paidAmount",
        "receivable", "supplierPaidAmount", "supplierDueAmount",
        "purchaseTotal", "amount"
    ]);

    function detailValue(field, value) {
        if (value === null || value === undefined || value === "") return "—";

        if (DETAIL_MONEY_FIELDS.has(field) && typeof value === "number") {
            return money(value);
        }

        if (typeof value === "object") {
            return "—";
        }

        return String(value);
    }

    function collectionDetails(report) {
        const details = element("details", "yam-report-expense-details");
        const archiveDetails = report.details || {};
        const collections = archiveDetails.collections || {};

        details.appendChild(element(
            "summary",
            "",
            "የግብይት እና የመዝገብ ዝርዝሮች"
        ));

        const content = element("div", "yam-report-expense-content");

        if (archiveDetails.available !== true) {
            content.appendChild(element(
                "p",
                "yam-report-empty",
                "ይህ ሪፖርት የዝርዝር መዝገብ አልያዘም።"
            ));
            details.appendChild(content);
            return details;
        }

        const names = Object.keys(DETAIL_COLLECTION_LABELS);
        let totalRecords = 0;

        names.forEach(name => {
            if (name === "expenses") return;

            const records = Array.isArray(collections[name])
                ? collections[name]
                : [];

            if (!records.length) return;

            totalRecords += records.length;

            const section = element("section", "yam-report-detail-section");
            section.appendChild(element(
                "h6",
                "",
                DETAIL_COLLECTION_LABELS[name] + " · " + records.length
            ));

            records.forEach((record, index) => {
                const item = element("div", "yam-report-expense-item");
                const recordContent = element("div", "");

                recordContent.appendChild(element(
                    "strong",
                    "",
                    "መዝገብ " + (index + 1)
                ));

                Object.entries(record || {}).forEach(([field, value]) => {
                    const row = element("div", "yam-report-expense-row");
                    row.append(
                        element(
                            "span",
                            "",
                            DETAIL_FIELD_LABELS[field] || field
                        ),
                        element("strong", "", detailValue(field, value))
                    );
                    recordContent.appendChild(row);
                });

                item.appendChild(recordContent);
                section.appendChild(item);
            });

            content.appendChild(section);
        });

        if (!totalRecords) {
            content.appendChild(element(
                "p",
                "yam-report-empty",
                "በዚህ የሪፖርት ወቅት የተቀመጡ የግብይት መዝገቦች የሉም።"
            ));
        } else {
            content.insertBefore(
                element("p", "yam-report-expense-note",
                    "ጠቅላላ የሚታዩ መዝገቦች፦ " + totalRecords),
                content.firstChild
            );
        }

        details.appendChild(content);
        return details;
    }

    function reportCard(report, label, fallback) {
        const card = element("article", "yam-report-card");
        const title = label + " · " + reportDate(report, fallback);
        const status = report.status === "closed"
            ? "የተዘጋ እና የተመዘገበ"
            : "ክፍት የዛሬ ሪፖርት";

        card.append(
            element("h5", "", title),
            element("span", "yam-report-status", status)
        );

        const totals = report.totals || {};
        const expenses = totals.expenses || {};
        const profit = totals.profit || {};
        const metrics = element("div", "yam-report-metrics");

        [
            ["ሽያጭ", totals.sales],
            ["የተቀበልነው", totals.received],
            ["ጠቅላላ ወጪ", expenses.total],
            ["ትርፍ", profit.net]
        ].forEach(([name, value]) => {
            const metric = element("div", "yam-report-metric");
            metric.append(
                element("small", "", name),
                element("strong", "", money(value))
            );
            metrics.appendChild(metric);
        });

        card.appendChild(metrics);
        card.appendChild(expenseDetails(expenses, report));
        card.appendChild(collectionDetails(report));
        return card;
    }

    function renderGroup(panel, title, reports, label, emptyText, collapsible = false) {
        const group = element(
            collapsible ? "details" : "section",
            "yam-report-group" + (collapsible ? " yam-report-group-collapsible" : "")
        );

        if (collapsible) {
            group.open = false;
            group.appendChild(element("summary", "yam-report-group-summary", title));
        } else {
            group.appendChild(element("h4", "", title));
        }

        const list = element("div", "yam-report-list");

        if (!reports.length) {
            list.appendChild(element("p", "yam-report-empty", emptyText));
        } else {
            reports.forEach(report => {
                list.appendChild(reportCard(report, label));
            });
        }

        group.appendChild(list);
        panel.appendChild(group);
    }

    async function loadReports(context) {
        if (!accessGranted || loading) return;

        const panel = document.getElementById("yamFinancialReports");
        if (!panel) return;

        loading = true;
        panel.replaceChildren();

        const header = element("div", "yam-financial-reports-header");
        header.appendChild(element("h3", "", "📊 የፋይናንስ ሪፖርቶች"));

        const refresh = element("button", "", "እንደገና አምጣ");
        refresh.type = "button";
        refresh.addEventListener("click", event => {
            event.stopPropagation();
            const manager = window.YamSmartDataManager;
            if (manager) void manager.refresh("dashboard-summary");
        });
        header.appendChild(refresh);

        panel.append(
            header,
            element("p", "yam-report-message", "ሪፖርቶችን በማምጣት ላይ…")
        );

        try {
            if (!context || typeof context.fetch !== "function") {
                throw new Error("SMART_DATA_CONTEXT_UNAVAILABLE");
            }

            const response = await context.fetch("/api/finance/reports", {
                method: "GET",
                headers: { "Accept": "application/json" },
                cache: "no-store",
                credentials: "same-origin"
            });

            const data = await response.json();

            if (!response.ok || data.success !== true) {
                throw new Error("REPORTS_UNAVAILABLE");
            }

            if (!accessGranted) return;

            panel.replaceChildren(header);

            if (data.today) {
                const group = element("section", "yam-report-group");
                group.appendChild(element("h4", "", "የዛሬ ሪፖርት"));

                const list = element("div", "yam-report-list");
                list.appendChild(reportCard(data.today, "ዛሬ", data.businessDate));
                group.appendChild(list);
                panel.appendChild(group);
            }

            renderGroup(
                panel,
                "የቀደሙ ዕለታዊ ሪፖርቶች",
                Array.isArray(data.daily) ? data.daily : [],
                "ዕለታዊ",
                "የተዘጋ የቀደመ ዕለታዊ ሪፖርት የለም።",
                true
            );

            renderGroup(
                panel,
                "ወርሃዊ ሪፖርቶች",
                Array.isArray(data.monthly) ? data.monthly : [],
                "ወርሃዊ",
                "የተዘጋ ወርሃዊ ሪፖርት የለም።"
            );

            renderGroup(
                panel,
                "ዓመታዊ ሪፖርቶች",
                Array.isArray(data.yearly) ? data.yearly : [],
                "ዓመታዊ",
                "የተዘጋ ዓመታዊ ሪፖርት የለም።"
            );
        } catch (error) {
            console.error("Dashboard financial reports error:", error);
            if (accessGranted) {
                panel.replaceChildren(
                    element("h3", "", "📊 የፋይናንስ ሪፖርቶች"),
                    element(
                        "p",
                        "yam-report-message",
                        "ሪፖርቶችን ማምጣት አልተቻለም። እባክዎ እንደገና ይሞክሩ።"
                    )
                );
            }
        } finally {
            loading = false;
        }
    }

    window.yamDashboardLoadReports = loadReports;

    window.addEventListener("yam:dashboard-access-ready", event => {
        accessGranted = event.detail?.overview === true;
    });
})();
