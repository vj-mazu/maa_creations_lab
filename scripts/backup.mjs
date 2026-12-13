/**
 * Database backup (a real, restorable PostgreSQL dump).
 *   node scripts/backup.mjs
 * Writes backups/smc-YYYY-MM-DD_HHMM.dump and keeps the newest 30 automatic backups.
 * Restore (replaces current data!):  scripts\restore.bat backups\<file>.dump
 */
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const KEEP = 30;

const env = Object.fromEntries(
  fs.readFileSync(path.join(root, ".env"), "utf8").split(/\r?\n/).filter((l) => l.includes("=") && !l.trim().startsWith("#")).map((l) => {
    const i = l.indexOf("=");
    return [l.slice(0, i).trim(), l.slice(i + 1).trim().replace(/^"|"$/g, "")];
  })
);
const url = new URL(env.DATABASE_URL);
const db = decodeURIComponent(url.pathname.slice(1));

function findPgDump() {
  if (process.env.PG_DUMP && fs.existsSync(process.env.PG_DUMP)) return process.env.PG_DUMP;
  const base = "C:/Program Files/PostgreSQL";
  if (fs.existsSync(base)) {
    const versions = fs.readdirSync(base).sort((a, b) => Number(b) - Number(a));
    for (const v of versions) {
      const p = path.join(base, v, "bin", "pg_dump.exe");
      if (fs.existsSync(p)) return p;
    }
  }
  return "pg_dump"; // hope it is on PATH
}

const dir = path.join(root, "backups");
fs.mkdirSync(dir, { recursive: true });
const now = new Date();
const p2 = (n) => String(n).padStart(2, "0");
const file = path.join(dir, `smc-${now.getFullYear()}-${p2(now.getMonth() + 1)}-${p2(now.getDate())}_${p2(now.getHours())}${p2(now.getMinutes())}.dump`);

const r = spawnSync(
  findPgDump(),
  ["-h", url.hostname || "localhost", "-p", url.port || "5432", "-U", decodeURIComponent(url.username), "-Fc", "-f", file, db],
  { env: { ...process.env, PGPASSWORD: decodeURIComponent(url.password) }, encoding: "utf8" }
);
if (r.status !== 0) {
  try { fs.rmSync(file, { force: true }); } catch {}
  console.error("BACKUP FAILED:", (r.stderr || r.error?.message || "unknown error").trim());
  process.exit(1);
}
const kb = Math.round(fs.statSync(file).size / 1024);
console.log(`Backup saved: backups/${path.basename(file)} (${kb} KB)`);

// keep only the newest KEEP automatic backups (manual / other files are never touched)
const auto = fs.readdirSync(dir).filter((f) => /^smc-\d{4}-\d{2}-\d{2}_\d{4}\.dump$/.test(f)).sort();
for (const old of auto.slice(0, Math.max(0, auto.length - KEEP))) fs.rmSync(path.join(dir, old), { force: true });
