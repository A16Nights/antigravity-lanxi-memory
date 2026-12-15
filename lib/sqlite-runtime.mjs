// Test the host's actual build before opening or changing a vault. Some Node
// distributions expose node:sqlite but ship SQLite without the FTS5 module.
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

function loadSqlite() {
  let db;
  try {
    const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite");
    db = new DatabaseSync(":memory:");
    db.exec("CREATE VIRTUAL TABLE probe USING fts5(value)");
    if (typeof db.prepare("SELECT 1").iterate !== "function") throw new Error("StatementSync.iterate unavailable");
    return DatabaseSync;
  } catch (cause) {
    throw new Error(`蓝汐需要支持 node:sqlite 和 FTS5 的 Node.js（官方 22.16+ 的 22.x 或 24+）。` +
      `当前为 ${process.version}，请检查宿主运行时。${cause.message}`, { cause });
  } finally {
    db?.close();
  }
}

export const DatabaseSync = loadSqlite();

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(JSON.stringify({ node: process.version, sqlite: process.versions.sqlite, fts5: true }));
}
