"use strict";

const COLLECTION = "communicationRooms";

const DEFAULT_ROOMS = Object.freeze([
    { id: "private", name: "Private Chat", type: "private" },
    { id: "sales", name: "Sales", type: "shared" },
    { id: "stock", name: "Stock", type: "shared" },
    { id: "finance", name: "Finance", type: "shared" },
    { id: "orders", name: "Orders", type: "shared" },
    { id: "delivery", name: "Delivery", type: "shared" },
    { id: "management", name: "Management", type: "shared" }
]);

module.exports = { COLLECTION, DEFAULT_ROOMS };
