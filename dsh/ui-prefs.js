import fs from "node:fs";
import path from "node:path";

export const UI_PREFS_FILE = "dsh-ui-prefs.json";
export const DEFAULT_UI_PREFS = Object.freeze({ showInSidebar: true, showInRightSidebar: true, showTopLeft: true });

function coerce(raw) {
  const out = { ...DEFAULT_UI_PREFS };
  if (raw && typeof raw === "object") {
    if (typeof raw.showInSidebar === "boolean") out.showInSidebar = raw.showInSidebar;
    if (typeof raw.showInRightSidebar === "boolean") out.showInRightSidebar = raw.showInRightSidebar;
    if (typeof raw.showTopLeft === "boolean") out.showTopLeft = raw.showTopLeft;
  }
  return out;
}

/**
 * 轻量 UI 偏好持久化：读写 <dataDir>/dsh-ui-prefs.json。
 * 原子写（临时文件 + rename），损坏时回退默认值。
 */
export function createUiPrefsStore(dataDir) {
  const file = path.join(path.resolve(dataDir), UI_PREFS_FILE);
  let cache = null;

  function read() {
    if (cache) return { ...cache };
    let raw = null;
    try {
      raw = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch {
      raw = null; // 不存在或损坏 → 默认值
    }
    cache = coerce(raw);
    return { ...cache };
  }

  function write(next) {
    cache = coerce(next);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(cache, null, 2) + "\n", "utf8");
    fs.renameSync(tmp, file);
    return { ...cache };
  }

  /** 仅接受布尔字段，忽略非法值；返回最新状态。 */
  function update(patch) {
    const cur = read();
    const next = { ...cur };
    if (patch && typeof patch === "object") {
      if (typeof patch.showInSidebar === "boolean") next.showInSidebar = patch.showInSidebar;
      if (typeof patch.showInRightSidebar === "boolean") next.showInRightSidebar = patch.showInRightSidebar;
      if (typeof patch.showTopLeft === "boolean") next.showTopLeft = patch.showTopLeft;
    }
    return write(next);
  }

  return { file, read, update, reset: () => write({ ...DEFAULT_UI_PREFS }) };
}

/** 解析 ui-state 请求（纯 Node，便于单测）：GET 返回状态；POST 持久化开关。 */
export async function handleUiStateRequest(runtime, prefs, req, res, url = new URL(req.url || "/", "http://localhost")) {
  const send = (code, body) => {
    if (!res) return body;
    res.statusCode = code;
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    res.end(JSON.stringify(body));
    return body;
  };

  if (req.method === "GET") {
    let urlOut = null;
    let running = runtime.launcher.isRunning();
    let error = null;
    if (url.searchParams.get("ensure") === "1") {
      try {
        const info = await runtime.launcher.ensureRunning();
        urlOut = info.url;
        running = true;
      } catch (e) {
        error = e?.message || String(e);
      }
    } else if (running) {
      urlOut = `http://127.0.0.1:${runtime.launcher.defaultPort}/`;
    }
    const curPrefs = prefs.read();
    return send(200, {
      ok: true,
      showInSidebar: curPrefs.showInSidebar,
      showInRightSidebar: curPrefs.showInRightSidebar,
      showTopLeft: curPrefs.showTopLeft,
      running,
      url: urlOut,
      port: runtime.launcher.defaultPort,
      dataDir: runtime.dataDir,
      ...(error ? { error } : {}),
    });
  }

  if (req.method === "POST") {
    let body = {};
    try {
      const text = await readBody(req, 16384);
      body = JSON.parse(text || "{}");
    } catch {
      body = {};
    }
    if (!body || typeof body !== "object") return send(400, { ok: false, error: "invalid json body" });
    const hasSidebar = typeof body.showInSidebar === "boolean";
    const hasRight = typeof body.showInRightSidebar === "boolean";
    const hasTop = typeof body.showTopLeft === "boolean";
    const hasKeys = "showInSidebar" in body || "showInRightSidebar" in body || "showTopLeft" in body;
    if (hasKeys && !hasSidebar && !hasRight && !hasTop) {
      return send(400, { ok: false, error: "showInSidebar / showInRightSidebar / showTopLeft must be boolean" });
    }
    const saved = prefs.update(body);
    return send(200, { ok: true, ...saved });
  }

  return send(405, { ok: false, error: "method not allowed" });
}

function readBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (c) => {
      size += c.length;
      if (size > maxBytes) {
        reject(new Error("body too large"));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}
