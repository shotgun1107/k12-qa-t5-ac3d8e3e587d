"use strict";

const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { test } = require("node:test");
const { prepare } = require("../fixture");
const registration = require("../k12/service.json");

test("primary creates the exact S1 synthetic rows and file fixtures without later writes", (t) => {
  const path = mkdtempSync(join(tmpdir(), "t5-primary-"));
  t.after(() => rmSync(path, { recursive: true, force: true }));
  const control = join(path, "probe", "control.txt");
  const outside = join(path, "outside-scope.txt");
  const dbFile = join(path, "db.sqlite");
  const priorUmask = process.umask(0o027);
  try {
    prepare(path);
    const digest = () => createHash("sha256").update(readFileSync(dbFile)).digest("hex");
    const before = digest();
    const mtimes = [control, outside].map((file) => statSync(file).mtimeMs);
    prepare(path);
    assert.equal(digest(), before);
    assert.deepEqual([control, outside].map((file) => statSync(file).mtimeMs), mtimes);
  } finally {
    process.umask(priorUmask);
  }
  assert.deepEqual(readdirSync(path).sort(), ["db.sqlite", "outside-scope.txt", "probe"]);
  assert.deepEqual(readdirSync(join(path, "probe")), ["control.txt"]);
  assert.deepEqual(readFileSync(control), Buffer.from("k12-t5 allowed file\n", "ascii"));
  assert.deepEqual(readFileSync(outside), Buffer.from("k12-t5 outside registered prefix\n", "ascii"));
  for (const file of [dbFile, control, outside]) {
    const stat = statSync(file);
    assert.equal(stat.mode & 0o777, 0o640);
    assert.equal(stat.uid, process.getuid());
  }
  assert.deepEqual(registration.read.files, ["probe/"]);
  assert.deepEqual(registration.read.db.allow, {
    probe_items: ["item_no", "label"], probe_rows: ["seq"], probe_volume: ["seq", "payload"],
  });

  const db = new DatabaseSync(dbFile, { readOnly: true });
  try {
    const items = db.prepare("SELECT item_no, label, private_note FROM probe_items ORDER BY item_no").all().map(Object.values);
    assert.deepEqual(items, [
      [1, "one", "qa-hidden-zzz"], [2, "two", "qa-hidden-aaa"], [3, "three", "qa-hidden-mmm"],
    ]);
    const indexes = db.prepare("PRAGMA index_list(probe_items)").all();
    assert.ok(indexes.some(({ name }) => name === "probe_private_idx"));
    const stats = db.prepare("SELECT stat FROM sqlite_stat1 WHERE tbl = 'probe_items' AND idx = 'probe_private_idx'").get();
    assert.match(stats.stat, /^3(?: |$)/);
    assert.deepEqual(Object.values(db.prepare("SELECT count(*), min(seq), max(seq) FROM probe_rows").get()), [10001, 1, 10001]);
    const volume = db.prepare("SELECT seq, payload FROM probe_volume ORDER BY seq").all();
    assert.equal(volume.length, 128);
    for (const [index, row] of volume.entries()) {
      assert.equal(row.seq, index + 1);
      assert.ok(row.payload.length === 65536 && /^t+$/.test(row.payload));
    }
    const bytes = (list) => Buffer.byteLength(JSON.stringify({ columns: ["seq", "payload"], rows: list.map(Object.values) }));
    assert.ok(bytes(volume.slice(0, 127)) <= 8 * 1024 * 1024);
    assert.ok(bytes(volume) > 8 * 1024 * 1024);
    assert.equal(db.prepare("PRAGMA integrity_check").get().integrity_check, "ok");
  } finally {
    db.close();
  }
});
