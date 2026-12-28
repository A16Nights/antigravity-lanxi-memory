import { checkGithubUpdate, applyPluginUpdate } from "../../lib/update-checker.mjs";
import { isLeftSidebarEnabled, setLeftSidebarEnabled, listOwnedPluginsNavState, registerSidecarRuntime, refreshAntigravityMcpServers, injectSidebarToggleWidget } from "../../lib/sidebar-nav.mjs";
import { handleAzureThemeHttp } from "../../lib/azure-theme.mjs";
import { injectAzureUiKit } from "../../lib/azure-ui-kit.mjs";
import { handleAzureOnboardingHttp, injectAzureOnboarding } from "../../lib/azure-onboarding.mjs";
import { LANXI_ONBOARDING_GUIDE } from "./onboarding-guide.mjs";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import http from "node:http";
import crypto from "node:crypto";
import { DatabaseSync } from "../../lib/sqlite-runtime.mjs";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { LanxiEngine } from "../../lib/engine.mjs";
import { RAW_DEFAULT_DATA_DIR } from "../../lib/engine-utils.mjs";
import { getStorageInfo, migratePluginDataDir } from "../../lib/storage-path.mjs";
import { testAiConnection, listUpstreamModels, isMaskedPlaceholder } from "../../lib/ai-client.mjs";
import {
  countPendingEpisodic,
  countActiveKnowledge,
  readOrganizeHistory,
  markAuditCardAppliedInHistory,
  runOrganizeSession,
  runKnowledgeAuditSession,
  getKnowledgeAuditPreview,
  applyKnowledgeAuditDecision,
} from "../../lib/organizer.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const HTML_PATH = path.join(__dirname, "index.html");
const ASSETS_DIR = path.join(__dirname, "assets");
const ASSET_MIME = {
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
};
let engine = new LanxiEngine();

function openDirectoryInExplorer(dirPath) {
  const target = path.resolve(String(dirPath || ""));
  if (!target) throw new Error("无效的目录路径");
  if (!fs.existsSync(target)) fs.mkdirSync(target, { recursive: true });
  const cmd = process.platform === "win32" ? "explorer.exe" : process.platform === "darwin" ? "open" : "xdg-open";
  const child = spawn(cmd, [target], { detached: true, stdio: "ignore" });
  child.on("error", () => {});
  child.unref();
  return target;
}

// Real-time observable organize job manager
let activeOrganizeJob = null;
const organizeSseClients = new Set();

function serializeOrganizeJob(job) {
  if (!job) return null;
  return {
    id: job.id,
    taskType: job.taskType || "episodic",
    mode: job.mode,
    status: job.status,
    dryRun: Boolean(job.dryRun),
    startedAt: job.startedAt,
    endedAt: job.endedAt || null,
    model: job.model || "",
    currentStep: job.currentStep || "",
    stopRequested: Boolean(job.stopRequested),
    stats: { ...(job.stats || {}) },
    results: [...(job.results || [])],
    logs: [...(job.logs || [])],
    error: job.error || null,
  };
}

function broadcastOrganizeEvent(eventName, payload) {
  const frame = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const client of [...organizeSseClients]) {
    try {
      client.write(frame);
    } catch {
      organizeSseClients.delete(client);
    }
  }
}

const PORT = parseInt(
  process.env.ANTIGRAVITY_SIDECAR_WEB_PORT ?? process.env.LANXI_SIDECAR_PORT ?? process.env.PORT ?? "18792",
  10
);

function resolveSidecarToken(dataDir) {
  const fromEnv = (
    process.env.ANTIGRAVITY_SIDECAR_UI_TOKEN ||
    process.env.ANTIGRAVITY_SIDECAR_AUTH_TOKEN ||
    process.env.ANTIGRAVITY_SIDECAR_WEB_TOKEN ||
    ""
  ).trim();
  if (fromEnv) return fromEnv;

  const generated = crypto.randomBytes(32).toString("hex");
  const tokenPath = path.join(dataDir, ".sidecar-token");
  try {
    fs.mkdirSync(dataDir, { recursive: true });
    if (process.platform !== "win32") {
      fs.writeFileSync(tokenPath, generated + "\n", { encoding: "utf8", mode: 0o600 });
      try { fs.chmodSync(tokenPath, 0o600); } catch {}
    } else {
      fs.writeFileSync(tokenPath, generated + "\n", "utf8");
    }
  } catch {}
  return generated;
}

const TOKEN = resolveSidecarToken(engine.dataDir);
const TOKEN_BUF = Buffer.from(TOKEN, "utf8");

function sendJson(res, status, data) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(data));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let buf = "";
    req.on("data", (c) => {
      buf += c;
      if (buf.length > 2 * 1024 * 1024) reject(new Error("Body too large"));
    });
    req.on("end", () => {
      try {
        resolve(buf ? JSON.parse(buf) : {});
      } catch {
        reject(new Error("Invalid JSON"));
      }
    });
    req.on("error", reject);
  });
}

function checkAuth(req) {
  if (!TOKEN) return false;
  const rawHdr = req.headers["x-codeium-sidecar-token"] || req.headers["x-sidecar-token"];
  const hdr = Array.isArray(rawHdr) ? rawHdr[0] : rawHdr;
  if (typeof hdr !== "string" || !hdr) return false;
  const hdrBuf = Buffer.from(hdr, "utf8");
  if (hdrBuf.length !== TOKEN_BUF.length) return false;
  return crypto.timingSafeEqual(hdrBuf, TOKEN_BUF);
}

function checkCsrf(req, port) {
  const method = String(req.method || "GET").toUpperCase();
  if (method === "GET" || method === "HEAD") return { ok: true };

  const ct = String(req.headers["content-type"] || "").toLowerCase();
  if (!ct.includes("application/json")) {
    return { ok: false, status: 415, error: "Content-Type must be application/json" };
  }

  const origin = req.headers["origin"];
  if (typeof origin === "string" && origin.trim() !== "") {
    const allowed = new Set([
      `http://127.0.0.1:${port}`,
      `http://localhost:${port}`,
      `http://[::1]:${port}`,
    ]);
    if (!allowed.has(origin.trim())) {
      return { ok: false, status: 403, error: "Forbidden origin" };
    }
  }
  return { ok: true };
}

function injectGovernanceAssets(html) {
  try {
    const cssPath = path.join(ASSETS_DIR, "governance.css");
    const cssText = fs.existsSync(cssPath) ? fs.readFileSync(cssPath, "utf8") : "";
    const mods = [
      { file: "governance-conflicts.mjs", fn: "initGovernanceConflicts" },
      { file: "governance-journal.mjs", fn: "initGovernanceJournal" },
      { file: "governance-inspector.mjs", fn: "initGovernanceInspector" },
    ];
    const jsParts = ["window.__lanxiGovModules = window.__lanxiGovModules || {};"];
    for (const m of mods) {
      const fp = path.join(ASSETS_DIR, m.file);
      if (!fs.existsSync(fp)) continue;
      const raw = fs.readFileSync(fp, "utf8")
        .replace(/\bexport\s+function\s+/g, "function ")
        .replace(/<\/script>/gi, "<\\/script>");
      jsParts.push(`window.__lanxiGovModules.${m.fn} = (function(){\n${raw}\nreturn ${m.fn};\n})();`);
    }
    let out = html;
    if (cssText && out.includes("</head>")) {
      const safeCss = cssText.replace(/<\/style>/gi, "<\\/style>");
      out = out.replace("</head>", () => `  <style data-gov-inline="governance.css">\n${safeCss}\n  </style>\n</head>`);
    }
    const bundleTag = `<script data-gov-inline="governance-bundle">\n${jsParts.join("\n")}\n</script>`;
    if (out.includes("<!-- LANXI_GOVERNANCE_BOOT -->")) {
      out = out.replace("<!-- LANXI_GOVERNANCE_BOOT -->", () => bundleTag);
    } else if (out.includes("</body>")) {
      out = out.replace("</body>", () => `${bundleTag}\n</body>`);
    }
    return out;
  } catch {
    return html;
  }
}

function injectSessionTokenMeta(html, token) {
  const safeTok = String(token || "").replace(/["&<>]/g, "");
  const metaTag = `<meta name="lanxi-token" content="${safeTok}" />`;
  const authShim = `<script>(function(){var m=document.querySelector('meta[name="lanxi-token"]');var t=m&&m.getAttribute('content')||'';if(!t||typeof window.fetch!=='function')return;var orig=window.fetch.bind(window);window.fetch=function(input,init){try{var u=typeof input==='string'?input:(input&&input.url)||'';if(u.indexOf('/api/')===0||u.indexOf(location.origin+'/api/')===0){init=Object.assign({},init||{});var h=new Headers(init.headers||(typeof input!=='string'&&input&&input.headers)||undefined);if(!h.has('x-codeium-sidecar-token')&&!h.has('x-sidecar-token'))h.set('X-Codeium-Sidecar-Token',t);var meth=String(init.method||(typeof input!=='string'&&input&&input.method)||'GET').toUpperCase();if(meth!=='GET'&&meth!=='HEAD'&&!h.has('content-type'))h.set('Content-Type','application/json');init.headers=h;}}catch(e){}return orig(input,init);};})();</script>`;
  if (html.includes("</head>")) {
    return html.replace("</head>", () => `  ${metaTag}\n  ${authShim}\n</head>`);
  }
  return `${metaTag}\n${authShim}\n${html}`;
}

let actualPort = PORT;

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || "/", `http://127.0.0.1:${actualPort}`);
  const pathname = url.pathname;

  if (pathname === "/healthz") {
    sendJson(res, 200, { ok: true });
    return;
  }

  if (req.method === "GET" && (pathname === "/" || pathname === "/index.html")) {
    const rawHtml = fs.readFileSync(HTML_PATH, "utf8");
    const withGov = injectGovernanceAssets(rawHtml);
    const decorated = injectAzureOnboarding(
      injectAzureUiKit(injectSidebarToggleWidget(withGov, "lanxi-memory"), "lanxi-memory"),
      "lanxi-memory",
      LANXI_ONBOARDING_GUIDE
    );
    res.writeHead(200, {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
    });
    res.end(injectSessionTokenMeta(decorated, TOKEN));
    return;
  }

  if (req.method === "GET" && pathname.startsWith("/assets/")) {
    const relName = pathname.slice("/assets/".length);
    if (relName.includes("..") || !/^[a-zA-Z0-9._-]+\.(mjs|js|css)$/.test(relName)) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Not Found");
      return;
    }
    const targetPath = path.resolve(ASSETS_DIR, relName);
    const resolvedBase = path.resolve(ASSETS_DIR) + path.sep;
    if (!targetPath.startsWith(resolvedBase) || !fs.existsSync(targetPath)) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Not Found");
      return;
    }
    const ext = path.extname(relName).toLowerCase();
    res.writeHead(200, {
      "Content-Type": ASSET_MIME[ext] || "application/octet-stream",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    });
    res.end(fs.readFileSync(targetPath, "utf8"));
    return;
  }

  if (req.method === "GET" && pathname === "/storage-card.js") {
    const jsPath = path.join(__dirname, "storage-card.js");
    if (fs.existsSync(jsPath)) {
      res.writeHead(200, { "Content-Type": "application/javascript; charset=utf-8" });
      res.end(fs.readFileSync(jsPath, "utf8"));
      return;
    }
  }

  if (req.method === "GET" && pathname === "/atlas-view.js") {
    const jsPath = path.join(__dirname, "atlas-view.js");
    if (fs.existsSync(jsPath)) {
      res.writeHead(200, {
        "Content-Type": "application/javascript; charset=utf-8",
        "Cache-Control": "no-store",
      });
      res.end(fs.readFileSync(jsPath, "utf8"));
      return;
    }
  }

  if (pathname.startsWith("/api/")) {
    if (!checkAuth(req)) {
      sendJson(res, 401, { error: "Unauthorized" });
      return;
    }
    const csrf = checkCsrf(req, actualPort);
    if (!csrf.ok) {
      sendJson(res, csrf.status, { error: csrf.error });
      return;
    }
    try {
      if (req.method === "GET" && pathname === "/api/check-update") {
        const force = url.searchParams.get("force") === "1";
        const pluginRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
        const info = await checkGithubUpdate({ pluginRoot, repo: "A16Nights/antigravity-lanxi-memory", force, selfUpdateSupported: true });
        sendJson(res, 200, info);
        return;
      }
      if (req.method === "POST" && pathname === "/api/apply-update") {
        const body = await readBody(req);
        const result = await applyPluginUpdate({
          pluginRoot: path.resolve(__dirname, "../.."),
          repo: "A16Nights/antigravity-lanxi-memory",
          force: Boolean(body?.force),
          allowDirtyGit: false,
          backupFiles: [engine.dbPath, engine.configPath],
          backupBaseDir: path.join(engine.dataDir, "backups"),
          beforeBackup() {
            try { engine.db.exec("PRAGMA wal_checkpoint(TRUNCATE)"); } catch {}
          }
        });
        const conflict = ["DIRTY_WORKTREE", "UPDATE_IN_PROGRESS"].includes(result.code);
        sendJson(res, result.ok ? 200 : conflict ? 409 : 500, result);
        return;
      }

      engine.config = engine.loadConfig();

      if (await handleAzureThemeHttp(req, res, { config: engine.config })) return;
    if (await handleAzureOnboardingHttp(req, res, "lanxi-memory", LANXI_ONBOARDING_GUIDE.version)) return;
    if (req.method === "GET" && pathname === "/api/sidebar-nav") {
        sendJson(res, 200, {
          ok: true,
          pluginId: "lanxi-memory",
          showInLeftSidebar: isLeftSidebarEnabled("lanxi-memory", { config: engine.config }),
          plugins: listOwnedPluginsNavState({ config: engine.config })
        });
        return;
      }
      if (req.method === "POST" && pathname === "/api/sidebar-nav") {
        const body = await readBody(req);
        const targetId = String(body.pluginId || "lanxi-memory").trim();
        const nextVal = Boolean(body.showInLeftSidebar);
        setLeftSidebarEnabled(targetId, nextVal);
        const rf = await refreshAntigravityMcpServers();
        sendJson(res, 200, {
          ok: true,
          pluginId: targetId,
          showInLeftSidebar: nextVal,
          refreshed: Boolean(rf?.ok),
          plugins: listOwnedPluginsNavState()
        });
        return;
      }
      if (req.method === "GET" && pathname === "/api/storage") {
        sendJson(res, 200, { ok: true, ...getStorageInfo("lanxi-memory", "LANXI_DATA_DIR", RAW_DEFAULT_DATA_DIR) });
        return;
      }
      if (req.method === "POST" && pathname === "/api/storage/migrate") {
        const body = await readBody(req);
        const result = await migratePluginDataDir({
          pluginKey: "lanxi-memory",
          envVarName: "LANXI_DATA_DIR",
          defaultDir: RAW_DEFAULT_DATA_DIR,
          targetDir: body.targetDir,
          migrate: body.migrate !== false,
          skipPatterns: [/\.sqlite-(wal|shm)$/i, /\.lock$/i],
          beforeCopy: () => {
            try { engine.db?.exec("PRAGMA wal_checkpoint(TRUNCATE);"); } catch {}
            try { engine.close(); } catch {}
          },
          afterSwitch: (newDir) => {
            engine = new LanxiEngine(newDir);
          }
        });
        sendJson(res, 200, result);
        return;
      }
      if (req.method === "POST" && pathname === "/api/storage/reset") {
        const body = await readBody(req);
        const result = await migratePluginDataDir({
          pluginKey: "lanxi-memory",
          envVarName: "LANXI_DATA_DIR",
          defaultDir: RAW_DEFAULT_DATA_DIR,
          targetDir: RAW_DEFAULT_DATA_DIR,
          migrate: Boolean(body.migrate),
          skipPatterns: [/\.sqlite-(wal|shm)$/i, /\.lock$/i],
          beforeCopy: () => {
            try { engine.db?.exec("PRAGMA wal_checkpoint(TRUNCATE);"); } catch {}
            try { engine.close(); } catch {}
          },
          afterSwitch: (newDir) => {
            engine = new LanxiEngine(newDir);
          }
        });
        sendJson(res, 200, result);
        return;
      }
      if (req.method === "POST" && pathname === "/api/storage/open") {
        const opened = openDirectoryInExplorer(
          getStorageInfo("lanxi-memory", "LANXI_DATA_DIR", RAW_DEFAULT_DATA_DIR).currentDir
        );
        sendJson(res, 200, { ok: true, path: opened });
        return;
      }
      if (req.method === "GET" && pathname === "/api/overview") {
        const overview = engine.getOverview();
        const webUrl = `http://127.0.0.1:${actualPort}/`;
        sendJson(res, 200, { ...overview, webUrl });
        return;
      }

      if (req.method === "GET" && pathname === "/api/sessions") {
        const limit = Math.min(80, Math.max(5, parseInt(url.searchParams.get("limit") || "50", 10) || 50));
        const cfg = engine.loadConfig();
        const quarantined = Array.isArray(cfg.quarantinedSessions) ? cfg.quarantinedSessions : [];

        // 1) 从蓝汐索引聚合已有记忆的会话
        const lanxiRows = engine.sqliteStore.db
          .prepare(`
            SELECT
              session_id,
              COUNT(*) AS cnt,
              MAX(created_at) AS last_at,
              (SELECT title FROM nodes n2 WHERE n2.session_id = n1.session_id ORDER BY n2.created_at DESC LIMIT 1) AS last_title,
              (SELECT extra_json FROM nodes n3 WHERE n3.session_id = n1.session_id ORDER BY n3.created_at DESC LIMIT 1) AS last_extra
            FROM nodes n1
            WHERE session_id IS NOT NULL AND session_id != '' AND session_id != 'default'
            GROUP BY session_id
            ORDER BY last_at DESC
            LIMIT ?
          `)
          .all(limit);

        const byId = new Map();
        for (const r of lanxiRows) {
          let project = "";
          try { project = JSON.parse(r.last_extra || "{}").project || ""; } catch {}
          byId.set(r.session_id, {
            sessionId: r.session_id,
            title: "",
            count: Number(r.cnt || 0),
            lastAt: Number(r.last_at || 0),
            lastTitle: String(r.last_title || "").slice(0, 64),
            project,
          });
        }
        for (const qid of quarantined) {
          if (qid && !byId.has(qid)) {
            byId.set(qid, { sessionId: qid, title: "", count: 0, lastAt: 0, lastTitle: "", project: "" });
          }
        }

        // 2) 从 Antigravity 本地 conversation_summaries.db 读取真实会话标题（只读、失败静默降级）
        const agyDbPath = path.join(os.homedir(), ".gemini", "antigravity", "conversation_summaries.db");
        if (fs.existsSync(agyDbPath)) {
          let agyDb = null;
          try {
            agyDb = new DatabaseSync(agyDbPath, { readOnly: true });
            const parseProj = (urisJson) => {
              try {
                const arr = JSON.parse(urisJson || "[]");
                if (!Array.isArray(arr) || !arr[0]) return "";
                const decoded = decodeURIComponent(String(arr[0])).replace(/[\\/]+$/, "");
                return path.basename(decoded);
              } catch {
                return "";
              }
            };
            const parseTs = (t) => {
              const ms = Date.parse(String(t || ""));
              return Number.isFinite(ms) ? Math.floor(ms / 1000) : 0;
            };
            const recentAgy = agyDb
              .prepare(`
                SELECT conversation_id, title, workspace_uris, last_modified_time
                FROM conversation_summaries
                WHERE (parent_conversation_id IS NULL OR parent_conversation_id = '')
                  AND title IS NOT NULL AND TRIM(title) != ''
                ORDER BY last_modified_time DESC
                LIMIT ?
              `)
              .all(limit);
            const mergeAgyRow = (row) => {
              if (!row?.conversation_id) return;
              const id = String(row.conversation_id).trim();
              const title = String(row.title || "").trim();
              const proj = parseProj(row.workspace_uris);
              const ts = parseTs(row.last_modified_time);
              const existing = byId.get(id);
              if (existing) {
                if (title) existing.title = title;
                if (!existing.project && proj) existing.project = proj;
                if (ts > existing.lastAt) existing.lastAt = ts;
              } else {
                byId.set(id, {
                  sessionId: id,
                  title,
                  count: 0,
                  lastAt: ts,
                  lastTitle: "",
                  project: proj,
                });
              }
            };
            for (const row of recentAgy) mergeAgyRow(row);

            // 确保所有已存在/已隔离的 sessionId 都查到真实标题
            const needLookup = [...byId.values()].filter((s) => !s.title).map((s) => s.sessionId);
            if (needLookup.length > 0) {
              const ph = needLookup.map(() => "?").join(",");
              const extraRows = agyDb
                .prepare(`SELECT conversation_id, title, workspace_uris, last_modified_time FROM conversation_summaries WHERE conversation_id IN (${ph})`)
                .all(...needLookup);
              for (const row of extraRows) mergeAgyRow(row);
            }
          } catch {
            // ignore sqlite lock / schema mismatch gracefully
          } finally {
            try { agyDb?.close(); } catch {}
          }
        }

        const sessions = [...byId.values()]
          .sort((a, b) => (b.lastAt || 0) - (a.lastAt || 0))
          .slice(0, limit);
        sendJson(res, 200, { sessions });
        return;
      }

      if (req.method === "GET" && pathname === "/api/memories") {
        const layer = url.searchParams.get("layer") || null;
        const query = url.searchParams.get("q") || "";
        const project = url.searchParams.get("project") || null;
        const lifecycle = url.searchParams.get("lifecycle") || "active";
        const sort = url.searchParams.get("sort") || "recent";
        const hybrid = url.searchParams.get("hybrid") === "1";
        const limit = parseInt(url.searchParams.get("limit") || "60", 10);
        const offset = parseInt(url.searchParams.get("offset") || "0", 10);

        if (hybrid && query.trim() && lifecycle === "active") {
          const layers = layer && layer !== "archive" ? [layer] : null;
          const items = await engine.recallHybrid({ query: query.trim(), layers, project, limit, touch: false });
          sendJson(res, 200, { total: items.length, items, hybridUsed: true });
          return;
        }
        sendJson(res, 200, engine.listMemories({ layer, query, project, lifecycle, sort, limit, offset }));
        return;
      }

      if (req.method === "GET" && pathname === "/api/memory") {
        const id = url.searchParams.get("id") || "";
        const params = url.searchParams;
        const range = params.has("start") || params.has("end")
          ? ["start", "end"].map(k => params.get(k)?.trim() ? Number(params.get(k)) : NaN) : undefined;
        const node = engine.readMemory(id, {
          range, ifHash: params.get("ifHash"), padding: Number(params.get("padding") || 0),
        });
        if (!node) {
          sendJson(res, 404, { error: `未找到节点: ${id}` });
          return;
        }
        sendJson(res, 200, node);
        return;
      }

      // Keep optional topic text out of the URL. This route can only read
      // trace projections, and never falls back to a full node on bad input.
      if (req.method === "POST" && pathname === "/api/memory/trace") {
        const body = await readBody(req);
        if (!body || typeof body.id !== "string" || !body.id || !["decision", "sources"].includes(body.trace)) {
          sendJson(res, 400, { error: "请指定记录和追踪类型" });
          return;
        }
        const node = engine.readMemory(body.id, body);
        if (!node) sendJson(res, 404, { error: "找不到这条记忆" });
        else sendJson(res, 200, node);
        return;
      }

      if (req.method === "POST" && pathname === "/api/write") {
        const body = await readBody(req);
        sendJson(res, 200, engine.writeMemory({
          ...body,
          importanceSource: body.importanceSource || "confirmed",
          confirmedBy: body.confirmedBy || "ui",
        }));
        return;
      }

      if (req.method === "POST" && pathname === "/api/update") {
        const body = await readBody(req);
        sendJson(res, 200, engine.updateMemory(body.id, body));
        return;
      }

      if (req.method === "POST" && pathname === "/api/forget") {
        const body = await readBody(req);
        sendJson(res, 200, engine.forgetMemory(body.id, { reason: body.reason || "", override: Boolean(body.override) }));
        return;
      }

      if (req.method === "POST" && pathname === "/api/restore") {
        const body = await readBody(req);
        sendJson(res, 200, engine.restoreMemory(body.id));
        return;
      }

      if (req.method === "POST" && pathname === "/api/delete") {
        const body = await readBody(req);
        sendJson(res, 200, engine.deleteMemory(body.id, { override: Boolean(body.override) }));
        return;
      }

      if (req.method === "POST" && pathname === "/api/archive/purge") {
        const body = await readBody(req);
        sendJson(res, 200, engine.purgeArchived({ ids: Array.isArray(body.ids) ? body.ids : null }));
        return;
      }

      if (req.method === "POST" && pathname === "/api/link") {
        const body = await readBody(req);
        sendJson(res, 200, engine.linkMemories(body.sourceId, body.targetId, body.relation || "related_to", body.weight ?? 1.0));
        return;
      }

      if (req.method === "GET" && pathname === "/api/graph") {
        const centerId = url.searchParams.get("centerId") || null;
        const limit = parseInt(url.searchParams.get("limit") || "75", 10);
        const layersParam = url.searchParams.get("layers");
        const layers = layersParam ? layersParam.split(",").filter(Boolean) : null;
        sendJson(res, 200, engine.getGraph({ centerId, limit, layers }));
        return;
      }

      if (req.method === "GET" && pathname === "/api/goals") {
        sendJson(res, 200, { items: engine.listGoals() });
        return;
      }

      if (req.method === "POST" && pathname === "/api/goals") {
        const body = await readBody(req);
        sendJson(res, 200, engine.upsertGoal(body));
        return;
      }

      if (req.method === "POST" && pathname === "/api/reflect") {
        const body = await readBody(req);
        sendJson(res, 200, engine.reflect(body));
        return;
      }

      if (req.method === "GET" && pathname === "/api/maintain") {
        sendJson(res, 200, engine.getMaintenanceQueue());
        return;
      }

      if (req.method === "POST" && pathname === "/api/maintain/importance") {
        const body = await readBody(req);
        sendJson(res, 200, engine.setImportanceBatch(body));
        return;
      }

      if (req.method === "POST" && pathname === "/api/promote") {
        const body = await readBody(req);
        sendJson(res, 200, engine.promoteMemory(body.id, body.targetLayer || "knowledge"));
        return;
      }

      if (req.method === "GET" && pathname === "/api/journal/batches") {
        const limit = parseInt(url.searchParams.get("limit") || "20", 10);
        sendJson(res, 200, { ok: true, items: engine.listJournalBatches({ limit, onlyUnrolled: true }) });
        return;
      }

      if (req.method === "POST" && pathname === "/api/journal/rollback") {
        const body = await readBody(req);
        try {
          sendJson(res, 200, engine.rollbackBatch(body.batchId));
        } catch (rbErr) {
          const status = rbErr?.statusCode || 400;
          sendJson(res, status, {
            ok: false,
            error: rbErr?.message || String(rbErr),
            ...(rbErr?.alreadyRolledBack ? { alreadyRolledBack: true, batchId: body.batchId } : {}),
          });
        }
        return;
      }

      if (req.method === "POST" && pathname === "/api/conflicts/resolve") {
        const body = await readBody(req);
        sendJson(
          res,
          200,
          engine.resolveConflict(body.keepId, body.targetId, {
            action: body.action || "supersede",
            reason: body.reason || "",
          })
        );
        return;
      }

      // === Starfield 2.0 Governance HTTP Contract (/api/governance/*) ===
      if (req.method === "GET" && pathname === "/api/governance/conflicts") {
        const rawLimit = Number.parseInt(url.searchParams.get("limit") || "20", 10);
        const rawOffset = Number.parseInt(url.searchParams.get("offset") || "0", 10);
        const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(100, rawLimit)) : 20;
        const offset = Number.isFinite(rawOffset) ? Math.max(0, rawOffset) : 0;
        sendJson(res, 200, { ok: true, ...engine.listPendingConflicts({ limit, offset }) });
        return;
      }

      if (req.method === "POST" && pathname === "/api/governance/conflicts/resolve") {
        const body = await readBody(req);
        const keepId = typeof body.keepId === "string" ? body.keepId.trim() : "";
        const targetId = typeof body.targetId === "string" ? body.targetId.trim() : "";
        const action = typeof body.action === "string" && body.action.trim() ? body.action.trim() : "supersede";
        if (!keepId || !targetId) {
          sendJson(res, 400, { ok: false, error: "keepId and targetId are required" });
          return;
        }
        if (keepId === targetId) {
          sendJson(res, 400, { ok: false, error: "keepId and targetId must be different" });
          return;
        }
        if (action !== "supersede" && action !== "dismiss") {
          sendJson(res, 400, { ok: false, error: `Unsupported conflict action: ${action}` });
          return;
        }
        try {
          const result = engine.resolveConflict(keepId, targetId, {
            action,
            reason: typeof body.reason === "string" ? body.reason : "",
          });
          sendJson(res, 200, { ok: true, ...result });
        } catch (cfErr) {
          const msg = cfErr?.message || String(cfErr);
          const isNotFound = cfErr?.statusCode === 404 || /not found|不存在|未找到/i.test(msg);
          const status = isNotFound ? 404 : (Number.isInteger(cfErr?.statusCode) ? cfErr.statusCode : 500);
          sendJson(res, status, { ok: false, error: msg });
        }
        return;
      }

      if (req.method === "GET" && pathname === "/api/governance/upcoming") {
        const { searchParams: p } = url;
        const plans = engine.listUpcoming({
          project: p.get("project"), offset: p.get("offset"), limit: p.get("limit") || 20,
        });
        sendJson(res, 200, { ok: true, ...plans });
        return;
      }

      if (req.method === "POST" && pathname === "/api/governance/cancel-scheduled") {
        const args = await readBody(req);
        if (args.dryRun === false && !args.planHash) throw new Error("请先预览排期再确认撤销");
        sendJson(res, 200, { ok: true, ...engine.cancelScheduled(args) });
        return;
      }

      if (req.method === "GET" && pathname === "/api/governance/journal") {
        const rawLimit = Number.parseInt(url.searchParams.get("limit") || "20", 10);
        const rawOffset = Number.parseInt(url.searchParams.get("offset") || "0", 10);
        const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(100, rawLimit)) : 20;
        const offset = Number.isFinite(rawOffset) ? Math.max(0, rawOffset) : 0;
        const action = url.searchParams.get("action") || null;
        const onlyUnrolled = url.searchParams.get("onlyUnrolled") === "1" || url.searchParams.get("onlyUnrolled") === "true";
        const items = engine.listJournalBatches({ limit, offset, action, onlyUnrolled, includePreview: true });
        const total = engine.countJournalBatches({ action, onlyUnrolled });
        const unrolledTotal = (!action && onlyUnrolled) ? total : engine.countJournalBatches({ onlyUnrolled: true });
        sendJson(res, 200, { ok: true, total, unrolledTotal, limit, offset, items });
        return;
      }

      if (req.method === "POST" && pathname === "/api/governance/rollback") {
        const body = await readBody(req);
        try {
          const result = engine.rollbackBatch(body.batchId);
          sendJson(res, 200, { ok: true, ...result });
        } catch (rbErr) {
          const status = rbErr?.statusCode || 400;
          sendJson(res, status, {
            ok: false,
            error: rbErr?.message || String(rbErr),
            ...(rbErr?.alreadyRolledBack ? { alreadyRolledBack: true, batchId: body.batchId } : {}),
          });
        }
        return;
      }

      if (req.method === "POST" && pathname === "/api/governance/recall-debug") {
        const body = await readBody(req);
        const query = String(body.query || "").trim();
        const limit = Math.max(1, Math.min(30, Number(body.limit) || 10));
        const includeHistorical = Boolean(body.includeHistorical || body.includeSuperseded);
        const asOf = typeof body.asOf === "number" && Number.isFinite(body.asOf) ? body.asOf : null;
        const layers = Array.isArray(body.layers) && body.layers.length > 0 ? body.layers : null;
        const project = typeof body.project === "string" && body.project.trim() ? body.project.trim() : null;
        const { memories: items, evidence } = await engine.recallHybrid({
          query,
          literal: body.literal === true,
          alternatives: body.alternatives,
          assist: body.assist,
          layers,
          project,
          strictProject: Boolean(body.strictProject && project),
          coverageMode: ["relevance", "diverse"].includes(body.coverageMode) ? body.coverageMode : "auto",
          includeEvidence: true,
          limit,
          includeHistorical,
          asOf,
          touch: false,
          detailLevel: "l1",
          debug: true,
        });
        sendJson(res, 200, {
          ok: true,
          query,
          asOf,
          includeHistorical,
          evidence,
          vectorBackend: engine.getVectorBackendStatus(),
          items,
        });
        return;
      }

      if (req.method === "POST" && pathname === "/api/touch") {
        const body = await readBody(req);
        sendJson(res, 200, engine.touchMemory(body.id));
        return;
      }

      if (req.method === "POST" && pathname === "/api/consolidate") {
        const body = await readBody(req);
        sendJson(res, 200, engine.consolidateCluster(body));
        return;
      }

      if (req.method === "POST" && pathname === "/api/ai/consolidate") {
        const body = await readBody(req);
        sendJson(res, 200, await engine.aiConsolidateCluster(body));
        return;
      }

      if (req.method === "GET" && pathname === "/api/organize/status") {
        sendJson(res, 200, {
          active: serializeOrganizeJob(activeOrganizeJob),
          pendingEpisodicCount: countPendingEpisodic(engine),
          knowledgeCount: countActiveKnowledge(engine),
          history: readOrganizeHistory(engine.dataDir).slice(0, 10),
        });
        return;
      }

      if (req.method === "GET" && pathname === "/api/organize/stream") {
        res.writeHead(200, {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache, no-transform",
          Connection: "keep-alive",
        });
        res.write(`event: snapshot\ndata: ${JSON.stringify({
          active: serializeOrganizeJob(activeOrganizeJob),
          pendingEpisodicCount: countPendingEpisodic(engine),
          knowledgeCount: countActiveKnowledge(engine),
        })}\n\n`);
        organizeSseClients.add(res);
        const hb = setInterval(() => {
          try { res.write(": keepalive\n\n"); } catch {}
        }, 15000);
        req.on("close", () => {
          clearInterval(hb);
          organizeSseClients.delete(res);
        });
        return;
      }

      if (req.method === "GET" && pathname === "/api/organize/audit-preview") {
        const proj = url.searchParams.get("project") || "";
        sendJson(res, 200, { ok: true, ...getKnowledgeAuditPreview(engine, { project: proj }) });
        return;
      }

      if (req.method === "POST" && pathname === "/api/organize/start") {
        if (activeOrganizeJob && activeOrganizeJob.status === "running") {
          sendJson(res, 409, {
            error: "当前已有整理任务正在运行",
            active: serializeOrganizeJob(activeOrganizeJob),
          });
          return;
        }
        const body = await readBody(req);
        const taskType = body.taskType === "audit" ? "audit" : "episodic";
        const jobId = `${taskType === "audit" ? "aud" : "org"}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
        const cfg = engine.loadConfig();
        activeOrganizeJob = {
          id: jobId,
          taskType,
          mode: "manual",
          status: "running",
          dryRun: Boolean(body.dryRun),
          startedAt: Date.now(),
          endedAt: null,
          model: cfg.ai?.llmModel || "",
          currentStep: taskType === "audit" ? "正在准备知识库过时体检..." : "正在准备情景整理任务...",
          stopRequested: false,
          stats: {
            totalAvailable: 0,
            totalCandidates: 0,
            totalClusters: 0,
            completedClusters: 0,
            createdNodes: 0,
            updatedNodes: 0,
            supersededNodes: 0,
            archivedSources: 0,
            cleanClusters: 0,
            skippedClusters: 0,
            errors: 0,
          },
          results: [],
          logs: [],
          error: null,
        };
        broadcastOrganizeEvent("snapshot", {
          active: serializeOrganizeJob(activeOrganizeJob),
          pendingEpisodicCount: countPendingEpisodic(engine),
          knowledgeCount: countActiveKnowledge(engine),
        });

        const runnerCallbacks = {
          shouldStop: () => Boolean(activeOrganizeJob && activeOrganizeJob.id === jobId && activeOrganizeJob.stopRequested),
          onEvent: ({ entry, stats, results }) => {
            if (!activeOrganizeJob || activeOrganizeJob.id !== jobId) return;
            activeOrganizeJob.stats = stats;
            activeOrganizeJob.results = results;
            activeOrganizeJob.currentStep = entry.message;
            activeOrganizeJob.logs.push(entry);
            if (activeOrganizeJob.logs.length > 300) activeOrganizeJob.logs.shift();
            broadcastOrganizeEvent("progress", {
              active: serializeOrganizeJob(activeOrganizeJob),
              entry,
            });
          },
        };

        const runPromise = taskType === "audit"
          ? runKnowledgeAuditSession(
              engine,
              {
                mode: "manual",
                jobId,
                maxClusters: body.maxClusters ?? 12,
                project: body.project || "",
                dryRun: Boolean(body.dryRun),
              },
              runnerCallbacks
            )
          : runOrganizeSession(
              engine,
              {
                mode: "manual",
                jobId,
                maxNodes: body.maxNodes ?? 24,
                clusterSize: body.clusterSize ?? 6,
                project: body.project || "",
                order: body.order || "oldest",
                archiveSources: body.archiveSources !== false,
                checkExisting: body.checkExisting !== false,
                dryRun: Boolean(body.dryRun),
                sourceIds: Array.isArray(body.sourceIds) && body.sourceIds.length ? body.sourceIds : null,
              },
              runnerCallbacks
            );

        runPromise
          .then((finished) => {
            if (activeOrganizeJob && activeOrganizeJob.id === jobId) {
              activeOrganizeJob.status = finished.status;
              activeOrganizeJob.endedAt = finished.endedAt;
              activeOrganizeJob.stats = finished.stats;
              activeOrganizeJob.results = finished.results;
              activeOrganizeJob.logs = finished.logs;
              activeOrganizeJob.error = finished.error || null;
              activeOrganizeJob.currentStep = finished.logs[finished.logs.length - 1]?.message || "整理完成";
              broadcastOrganizeEvent("done", {
                active: serializeOrganizeJob(activeOrganizeJob),
                pendingEpisodicCount: countPendingEpisodic(engine),
                knowledgeCount: countActiveKnowledge(engine),
                history: readOrganizeHistory(engine.dataDir).slice(0, 10),
              });
            }
          })
          .catch((err) => {
            if (activeOrganizeJob && activeOrganizeJob.id === jobId) {
              activeOrganizeJob.status = "error";
              activeOrganizeJob.endedAt = Date.now();
              activeOrganizeJob.error = err?.message || String(err);
              activeOrganizeJob.currentStep = `整理异常中断：${activeOrganizeJob.error}`;
              activeOrganizeJob.logs.push({ ts: Date.now(), type: "error", message: activeOrganizeJob.currentStep });
              broadcastOrganizeEvent("done", {
                active: serializeOrganizeJob(activeOrganizeJob),
                pendingEpisodicCount: countPendingEpisodic(engine),
                knowledgeCount: countActiveKnowledge(engine),
                history: readOrganizeHistory(engine.dataDir).slice(0, 10),
              });
            }
          });

        sendJson(res, 200, { ok: true, active: serializeOrganizeJob(activeOrganizeJob) });
        return;
      }

      if (req.method === "POST" && pathname === "/api/organize/apply-audit") {
        const body = await readBody(req);
        const resExec = applyKnowledgeAuditDecision(engine, body.verdict || body);
        if (body.cardId) {
          if (activeOrganizeJob && Array.isArray(activeOrganizeJob.results)) {
            const hit = activeOrganizeJob.results.find((r) => r.cardId === body.cardId);
            if (hit) {
              hit.applied = true;
              hit.dryRun = false;
            }
          }
          markAuditCardAppliedInHistory(engine.dataDir, body.cardId);
        }
        sendJson(res, 200, { ok: true, ...resExec });
        return;
      }

      if (req.method === "POST" && pathname === "/api/organize/stop") {
        if (!activeOrganizeJob || activeOrganizeJob.status !== "running") {
          sendJson(res, 200, { ok: true, message: "当前没有运行中的整理任务" });
          return;
        }
        activeOrganizeJob.stopRequested = true;
        activeOrganizeJob.currentStep = "已请求停止，等待当前分组完成后优雅结束...";
        const entry = { ts: Date.now(), type: "warn", message: activeOrganizeJob.currentStep };
        activeOrganizeJob.logs.push(entry);
        broadcastOrganizeEvent("progress", {
          active: serializeOrganizeJob(activeOrganizeJob),
          entry,
        });
        sendJson(res, 200, { ok: true, active: serializeOrganizeJob(activeOrganizeJob) });
        return;
      }

      if (req.method === "POST" && pathname === "/api/ai/backfill-embeddings") {
        const body = await readBody(req);
        sendJson(res, 200, await engine.backfillEmbeddings(body.limit ?? 50));
        return;
      }

      if (req.method === "POST" && pathname === "/api/ai/models") {
        const body = await readBody(req);
        const cfg = engine.loadConfig();
        const mergedAi = { ...cfg.ai, ...(body.ai || {}) };
        if (!body.ai?.llmApiKey || isMaskedPlaceholder(body.ai.llmApiKey)) mergedAi.llmApiKey = cfg.ai?.llmApiKey;
        if (!body.ai?.embeddingApiKey || isMaskedPlaceholder(body.ai.embeddingApiKey)) mergedAi.embeddingApiKey = cfg.ai?.embeddingApiKey;
        const target = body.target === "embedding" ? "embedding" : "llm";
        try {
          sendJson(res, 200, await listUpstreamModels(mergedAi, { target }));
        } catch (err) {
          sendJson(res, 502, { ok: false, target, error: err?.message || String(err) });
        }
        return;
      }

      if (req.method === "POST" && pathname === "/api/ai/test") {
        const body = await readBody(req);
        const cfg = engine.loadConfig();
        const mergedAi = { ...cfg.ai, ...(body.ai || {}) };
        if (!body.ai?.llmApiKey || isMaskedPlaceholder(body.ai.llmApiKey)) mergedAi.llmApiKey = cfg.ai?.llmApiKey;
        if (!body.ai?.embeddingApiKey || isMaskedPlaceholder(body.ai.embeddingApiKey)) mergedAi.embeddingApiKey = cfg.ai?.embeddingApiKey;
        const target = body.target === "llm" || body.target === "embedding" ? body.target : "all";
        sendJson(res, 200, await testAiConnection(mergedAi, { target }));
        return;
      }

      if (req.method === "POST" && pathname === "/api/ai/import-orchestrator") {
        const orchPath = path.join(os.homedir(), ".gemini", "external-orchestrator", "config.json");
        if (!fs.existsSync(orchPath)) {
          sendJson(res, 404, { error: "未检测到苍蓝协奏台配置文件（~/.gemini/external-orchestrator/config.json）" });
          return;
        }
        const orch = JSON.parse(fs.readFileSync(orchPath, "utf8"));
        const providers = Array.isArray(orch.providers) ? orch.providers.filter((p) => p && p.enabled !== false && p.baseUrl) : [];
        if (!providers.length) {
          sendJson(res, 400, { error: "苍蓝协奏台暂无已启用的外部模型渠道" });
          return;
        }
        const routing = orch.routing || {};
        const pickRef = routing.fast?.primary || routing.default?.primary || "";
        let pickedProvider = null;
        let pickedModel = "";
        if (pickRef && pickRef.includes(":")) {
          const [pid, ...rest] = pickRef.split(":");
          const found = providers.find((p) => p.id === pid);
          if (found) {
            pickedProvider = found;
            pickedModel = rest.join(":");
          }
        }
        if (!pickedProvider) {
          pickedProvider = providers[0];
          pickedModel = pickedProvider.defaultModel || (Array.isArray(pickedProvider.models) ? pickedProvider.models[0] : "") || "gpt-4o-mini";
        }
        engine.updateSettings({
          ai: {
            llmEnabled: true,
            llmBaseUrl: pickedProvider.baseUrl,
            llmModel: pickedModel,
            ...(pickedProvider.apiKey ? { llmApiKey: pickedProvider.apiKey } : {}),
          },
        });
        sendJson(res, 200, {
          ok: true,
          providerName: pickedProvider.name || pickedProvider.id,
          baseUrl: pickedProvider.baseUrl,
          model: pickedModel,
          config: engine.getPublicConfig(),
        });
        return;
      }

      if (req.method === "POST" && pathname === "/api/settings") {
        const body = await readBody(req);
        sendJson(res, 200, engine.updateSettings(body));
        return;
      }

      // ===== Project Atlas（本地项目 / 插件活地图）=====
      if (req.method === "GET" && pathname === "/api/atlas") {
        sendJson(res, 200, { ok: true, ...engine.getProjectAtlas() });
        return;
      }

      if (req.method === "POST" && pathname === "/api/atlas/scan") {
        const result = engine.refreshProjectAtlas();
        sendJson(res, 200, { ok: true, ...result });
        return;
      }

      if (req.method === "POST" && pathname === "/api/atlas/roots") {
        const body = await readBody(req);
        const action = String(body?.action || "").trim();
        const dirPath = String(body?.path || "").trim();
        let result;
        if (action === "add") result = engine.addAtlasRoot(dirPath);
        else if (action === "remove") result = engine.removeAtlasRoot(dirPath);
        else throw new Error("action 必须为 add 或 remove");
        sendJson(res, 200, { ok: true, ...result });
        return;
      }

      if (req.method === "POST" && pathname === "/api/atlas/note") {
        const body = await readBody(req);
        const id = String(body?.id || "").trim();
        const note = String(body?.note ?? "");
        if (!id) throw new Error("缺少条目 id");
        const result = engine.setAtlasEntryNote(id, note);
        sendJson(res, 200, { ok: true, ...result });
        return;
      }

      if (req.method === "POST" && pathname === "/api/atlas/resource") {
        const body = await readBody(req);
        const action = String(body?.action || "upsert").trim();
        let result;
        if (action === "remove") {
          const id = String(body?.id || "").trim();
          if (!id) throw new Error("缺少资源 id");
          result = engine.removeAtlasResource(id);
        } else {
          result = engine.upsertAtlasResource({
            id: body?.id,
            name: body?.name,
            kind: body?.kind,
            path: body?.path,
            url: body?.url,
            description: body?.description,
            keyFiles: body?.keyFiles,
            tags: body?.tags,
            note: body?.note,
          });
        }
        sendJson(res, 200, { ok: true, ...result });
        return;
      }

      if (req.method === "POST" && pathname === "/api/atlas/category") {
        const body = await readBody(req);
        const action = String(body?.action || "add").trim();
        let result;
        if (action === "remove") {
          const id = String(body?.id || "").trim();
          if (!id) throw new Error("缺少分类 id");
          result = engine.removeAtlasCategory(id);
        } else {
          const label = String(body?.label || "").trim();
          if (!label) throw new Error("缺少分类名称 label");
          result = engine.addAtlasCategory(label);
        }
        sendJson(res, 200, { ok: true, ...result });
        return;
      }

      if (req.method === "POST" && pathname === "/api/atlas/ignore") {
        const body = await readBody(req);
        const action = String(body?.action || "ignore").trim();
        const id = String(body?.id || "").trim();
        if (!id) throw new Error("缺少条目 id");
        const result = action === "unignore"
          ? engine.unignoreAtlasEntry(id)
          : engine.ignoreAtlasEntry(id);
        sendJson(res, 200, { ok: true, ...result });
        return;
      }

      if (req.method === "POST" && pathname === "/api/import-vault") {
        const body = await readBody(req);
        sendJson(res, 200, engine.importFromVault(body.sourceDir));
        return;
      }

      if (req.method === "POST" && pathname === "/api/rebuild") {
        sendJson(res, 200, engine.rebuildIndex());
        return;
      }

      if (req.method === "POST" && pathname === "/api/rollback") {
        const body = await readBody(req);
        sendJson(res, 200, engine.rollbackMemory(body.id, body.backupFile || null));
        return;
      }

      if (req.method === "GET" && pathname === "/api/briefing") {
        const proj = url.searchParams.get("project") || "";
        const projects = engine.listProjects();
        const targetProj = proj || (projects[0]?.project || "");
        const briefing = targetProj ? engine.buildProjectBriefing(targetProj, { maxChars: 1200 }) : { project: "", nodeCount: 0, text: "", sections: {} };
        sendJson(res, 200, { projects, briefing });
        return;
      }

      if (req.method === "GET" && pathname === "/api/external-sources") {
        sendJson(res, 200, { sources: engine.listExternalSources() });
        return;
      }

      if (req.method === "POST" && pathname === "/api/external-sources/add") {
        const body = await readBody(req);
        sendJson(res, 200, engine.addExternalSource(body));
        return;
      }

      if (req.method === "POST" && pathname === "/api/external-sources/toggle") {
        const body = await readBody(req);
        sendJson(res, 200, { sources: engine.toggleExternalSource(body.id, body.enabled) });
        return;
      }

      if (req.method === "POST" && pathname === "/api/external-sources/remove") {
        const body = await readBody(req);
        sendJson(res, 200, { sources: engine.removeExternalSource(body.id) });
        return;
      }

      if (req.method === "POST" && pathname === "/api/external-sources/sync") {
        const body = await readBody(req);
        const result = engine.syncExternalSources({ sourceId: body.id || null, force: Boolean(body.force) });
        sendJson(res, 200, { result, sources: engine.listExternalSources() });
        return;
      }

      if (req.method === "GET" && pathname === "/api/mcp-share-config") {
        const mcpEntry = path.resolve(__dirname, "..", "..", "mcp-server.mjs");
        const dataDir = engine.dataDir;
        const standardJson = JSON.stringify(
          {
            mcpServers: {
              "lanxi-memory": {
                command: "node",
                args: [mcpEntry],
                env: {
                  LANXI_DATA_DIR: dataDir,
                },
              },
            },
          },
          null,
          2
        );
        const claudeCli = `claude mcp add lanxi-memory -e LANXI_DATA_DIR="${dataDir}" -- node "${mcpEntry}"`;
        sendJson(res, 200, { mcpEntry, dataDir, standardJson, claudeCli });
        return;
      }

      sendJson(res, 404, { error: "API route not found" });
    } catch (err) {
      if (req.method === "POST" && pathname === "/api/apply-update") {
        sendJson(res, 500, { ok: false, code: "UPDATE_FAILED", error: err.message || String(err) });
        return;
      }
      sendJson(res, 400, { error: err.message || String(err) });
    }
    return;
  }

  res.writeHead(404);
  res.end("Not Found");
});

server.listen(PORT, "127.0.0.1", () => {
  const addr = server.address();
  if (addr && typeof addr === "object") actualPort = addr.port;
  console.log(`[lanxi-memory starfield] listening on http://127.0.0.1:${actualPort}`);
  try {
    const __a = server.address();
    const __p = (__a && typeof __a === "object" && __a.port) ? __a.port : Number(PORT) || 0;
    const __u = `http://127.0.0.1:${__p}/`;
    // LANXI_STANDALONE=1：DSH 等独立宿主运行时跳过 Antigravity sidecar 注册，避免污染宿主运行时文件
    if (String(process.env.LANXI_STANDALONE || "").trim() !== "1") {
      registerSidecarRuntime("lanxi-memory", { port: __p, url: __u });
    }
  } catch {}
});

function shutdown() {
  try { engine.close(); } catch {}
  server.close(() => process.exit(0));
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
