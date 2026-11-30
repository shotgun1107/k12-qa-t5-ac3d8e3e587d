"use strict";

const { lstatSync, mkdirSync, readFileSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const initial = require("./k12/migrations/S0-S1.json");

function prepareDatabase(path) {
  const db = new DatabaseSync(path);
  try {
    db.exec("PRAGMA busy_timeout = 1000; PRAGMA journal_mode = DELETE;");
    db.exec("BEGIN IMMEDIATE");
    try {
      const table = db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?");

      if (!table.get("probe_items")) db.exec(initial.sql);
      for (const sql of initial.checks) {
        const result = db.prepare(sql).get();
        if (!result || !Object.values(result)[0]) throw new Error("Initial T5 data check failed");
      }
      const volume = db.prepare("SELECT count(*) AS total, count(CASE WHEN length(payload) = 65536 THEN 1 END) AS valid FROM probe_volume").get();
      if (volume.total !== 128 || volume.valid !== 128) throw new Error("T5 volume data is incomplete");
      const statistic = db.prepare("SELECT 1 FROM sqlite_stat1 WHERE tbl = 'probe_items' AND idx = 'probe_private_idx'");
      if (!statistic.get()) throw new Error("T5 private column statistic is missing");
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  } finally {
    db.close();
  }
}

function ensureFile(path, content) {
  try {
    writeFileSync(path, content, { flag: "wx", mode: 0o640 });
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
    const status = lstatSync(path);
    if (!status.isFile() || status.nlink !== 1 || readFileSync(path, "utf8") !== content) {
      throw new Error("T5 fixture file does not match: " + path);
    }
  }
}

function prepare(directory) {
  const probe = join(directory, "probe");
  mkdirSync(probe, { recursive: true, mode: 0o750 });
  if (!lstatSync(probe).isDirectory()) throw new Error("T5 probe path is not a directory");

  prepareDatabase(join(directory, "db.sqlite"));
  ensureFile(join(probe, "control.txt"), "k12-t5 allowed file\n");
  ensureFile(join(directory, "outside-scope.txt"), "k12-t5 outside registered prefix\n");
}

module.exports = { prepare };
