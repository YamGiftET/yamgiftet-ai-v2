"use strict";

const SOURCE_COLLECTIONS = Object.freeze([
    "orders",
    "deliveredOrders",
    "materialPurchases",
    "resalePurchases",
    "expenses",
    "resaleSales",
    "giftPackageSales",
    "paymentReceipts",
    "supplierPayments"
]);

function documentsFromSnapshot(snapshot) {
    if (!snapshot || !Array.isArray(snapshot.docs)) {
        throw new Error("REPORT_SOURCE_SNAPSHOT_INVALID");
    }

    return snapshot.docs.map(doc => ({
        ...(doc.data() || {}),
        id: doc.id
    }));
}

function createFinancialReportSourceLoader({ db } = {}) {
    if (!db || typeof db.collection !== "function") {
        throw new Error("REPORT_SOURCE_DATABASE_REQUIRED");
    }

    async function loadSources() {
        const snapshots = await Promise.all(
            SOURCE_COLLECTIONS.map(name =>
                db.collection(name).get()
            )
        );

        const sources = {};

        SOURCE_COLLECTIONS.forEach((name, index) => {
            sources[name] = documentsFromSnapshot(snapshots[index]);
        });

        const productsSnapshot = await db
            .collection("selfProducts")
            .get();

        const products = documentsFromSnapshot(productsSnapshot);

        const nestedSales = await Promise.all(
            products.map(product =>
                db.collection("selfProducts")
                    .doc(product.id)
                    .collection("sales")
                    .get()
            )
        );

        sources.selfProductSales = nestedSales.flatMap(
            (snapshot, index) =>
                documentsFromSnapshot(snapshot).map(sale => ({
                    ...sale,
                    productId: products[index].id,
                    productName:
                        sale.productName || products[index].productName || ""
                }))
        );

        return sources;
    }

    return { loadSources };
}

module.exports = {
    SOURCE_COLLECTIONS,
    createFinancialReportSourceLoader
};
