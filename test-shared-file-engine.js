"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createSharedFileEngine } = require("./shared-file-engine");

function makeHarness({
  seed = {},
  listCacheTtlMs = 15000,
  beforeList = null
} = {}) {
  const documents = new Map(
    Object.entries(seed).map(([id, data]) => [id, { ...data }])
  );
  const historyEvents = [];
  let listReads = 0;

  const db = {
    collection(name) {
      return {
        doc(id) {
          return {
            id,
            async get() {
              const data = documents.get(id);
              return {
                id,
                exists: !!data,
                data: () => data ? { ...data } : undefined
              };
            },
            async set(data) {
              documents.set(id, { ...data });
            },
            async update(patch) {
              const current = documents.get(id);
              if (!current) throw new Error("MOCK_DOCUMENT_NOT_FOUND");
              documents.set(id, { ...current, ...patch });
            },
            async delete() {
              documents.delete(id);
            }
          };
        },
        async add(data) {
          historyEvents.push({ ...data });
          return { id: `history_${historyEvents.length}` };
        },
        orderBy() {
          return {
            limit() {
              return {
                async get() {
                  listReads += 1;
                  if (beforeList) await beforeList();
                  const docs = [...documents.entries()]
                    .map(([id, data]) => ({
                      id,
                      data: () => ({ ...data })
                    }));
                  return { docs };
                }
              };
            }
          };
        }
      };
    }
  };

  const storageBucket = {
    file() {
      return {
        async save() {},
        async delete() {},
        createReadStream() {
          return null;
        }
      };
    }
  };

  const engine = createSharedFileEngine({
    db,
    storageBucket,
    listCacheTtlMs
  });

  return {
    engine,
    documents,
    historyEvents,
    get listReads() {
      return listReads;
    }
  };
}

test("list caches repeated reads and returns independent objects", async () => {
  const h = makeHarness({
    seed: {
      file1: { name: "original.pdf", isDeleted: false }
    }
  });

  const first = await h.engine.list();
  first[0].name = "tampered.pdf";

  const second = await h.engine.list();

  assert.equal(h.listReads, 1);
  assert.equal(second[0].name, "original.pdf");
});

test("concurrent list calls share one Firestore read", async () => {
  let release;
  const gate = new Promise(resolve => {
    release = resolve;
  });

  const h = makeHarness({
    seed: {
      file1: { name: "one.pdf", isDeleted: false }
    },
    beforeList: () => gate
  });

  const first = h.engine.list();
  const second = h.engine.list();

  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.listReads, 1);

  release();

  const [a, b] = await Promise.all([first, second]);
  assert.deepEqual(a, b);
  assert.equal(h.listReads, 1);
});

test("rename invalidates cached list", async () => {
  const h = makeHarness({
    seed: {
      file1: {
        name: "before.pdf",
        isDeleted: false,
        storagePath: "communication/shared-files/12345678-1234-1234-1234-123456789abc"
      }
    }
  });

  await h.engine.list();
  assert.equal(h.listReads, 1);

  await h.engine.rename("file1", "after.pdf", {
    uid: "owner-1",
    role: "owner"
  });

  const refreshed = await h.engine.list();

  assert.equal(h.listReads, 2);
  assert.equal(refreshed[0].name, "after.pdf");
  assert.equal(h.historyEvents.length, 1);
});

test("upload invalidates cached list", async () => {
  const h = makeHarness();

  await h.engine.list();
  assert.equal(h.listReads, 1);

  const buffer = Buffer.from("89504e470d0a1a0a", "hex");

  await h.engine.upload({
    buffer,
    originalName: "new.png",
    mimeType: "image/png",
    size: buffer.length,
    actor: { uid: "owner-1", role: "owner" }
  });

  const refreshed = await h.engine.list();

  assert.equal(h.listReads, 2);
  assert.equal(refreshed.length, 1);
  assert.equal(refreshed[0].name, "new.png");
});

test("zero cache TTL disables caching", async () => {
  const h = makeHarness({ listCacheTtlMs: 0 });

  await h.engine.list();
  await h.engine.list();

  assert.equal(h.listReads, 2);
});

test("deleted files remain excluded from list results", async () => {
  const h = makeHarness({
    seed: {
      active: { name: "active.pdf", isDeleted: false },
      deleted: { name: "deleted.pdf", isDeleted: true }
    }
  });

  const items = await h.engine.list();

  assert.deepEqual(items.map(item => item.id), ["active"]);
});
