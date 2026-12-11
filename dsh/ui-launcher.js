import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const STARFIELD_SERVER_PATH = path.resolve(__dirname, "..", "sidecars", "starfield", "server.mjs");

function canConnect(host, port, timeoutMs = 600) {
  return new Promise((resolve) => {
    const sock = net.createConnection({ host, port });
    let settled = false;
    const done = (ok) => {
      if (settled) return;
      settled = true;
      sock.destroy();
      resolve(ok);
    };
    sock.setTimeout(timeoutMs);
    sock.on("connect", () => done(true));
    sock.on("timeout", () => done(false));
    sock.on("error", () => done(false));
  });
}

async function isPortFree(host, port) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.unref();
    srv.once("error", () => resolve(false));
    srv.listen(port, host, () => srv.close(() => resolve(true)));
  });
}

async function probeHealth(url) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(1500) });
    return res.ok;
  } catch {
    return false;
  }
}

function openBrowser(url) {
  const cmd = process.platform === "win32" ? "explorer.exe" : process.platform === "darwin" ? "open" : "xdg-open";
  try {
    const child = spawn(cmd, [url], { detached: true, stdio: "ignore" });
    child.on("error", () => {});
    child.unref();
  } catch {}
}

/**
 * 独立星空 2.0 启动器：子进程运行 sidecars/starfield/server.mjs，
 * 注入 LANXI_STANDALONE=1 跳过 Antigravity 宿主注册，数据目录独立。
 */
export function createStarfieldLauncher({ dataDir, port = 39772, host = "127.0.0.1", autoOpenBrowser = true } = {}) {
  if (!dataDir) throw new Error("createStarfieldLauncher: dataDir 必填");
  const resolvedDataDir = path.resolve(dataDir);
  let child = null;
  let info = null;
  let pending = null;
  let stopping = false;
  let generation = 0;

  async function pickPort(startPort) {
    for (let i = 0; i < 20; i++) {
      const candidate = Number(startPort) + i;
      if (await isPortFree(host, candidate)) return candidate;
    }
    throw new Error(`从 ${startPort} 起的 20 个端口均被占用`);
  }

  function spawnServer(chosenPort) {
    fs.mkdirSync(resolvedDataDir, { recursive: true });
    return spawn(process.execPath, [STARFIELD_SERVER_PATH], {
      env: {
        ...process.env,
        LANXI_STANDALONE: "1",
        LANXI_DATA_DIR: resolvedDataDir,
        LANXI_SIDECAR_PORT: String(chosenPort),
        PORT: String(chosenPort),
      },
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
  }

  function waitForListen(proc, chosenPort) {
    return new Promise((resolve, reject) => {
      let stderr = "";
      const timer = setTimeout(() => reject(new Error(`Starfield 启动超时: ${stderr.slice(-400)}`)), 15000);
      proc.stderr?.on("data", (d) => { stderr += d.toString("utf8"); });
      proc.stdout?.on("data", (chunk) => {
        if (/listening on http:\/\//.test(chunk.toString("utf8"))) {
          clearTimeout(timer);
          resolve();
        }
      });
      proc.on("exit", (code) => {
        clearTimeout(timer);
        reject(new Error(`Starfield 提前退出 (${code}): ${stderr.slice(-400)}`));
      });
    });
  }

  async function start() {
    const myGeneration = generation;
    const chosenPort = await pickPort(port);
    const proc = spawnServer(chosenPort);
    child = proc;
    proc.on("exit", () => {
      if (child === proc) {
        child = null;
        info = null;
      }
    });
    try {
      await waitForListen(proc, chosenPort);
    } catch (err) {
      // 启动失败：立即回收子进程并复位状态后再抛出
      try { proc.kill(); } catch {}
      if (child === proc) child = null;
      info = null;
      throw err;
    }
    const url = `http://${host}:${chosenPort}/`;
    const healthy = await probeHealth(`${url}healthz`);
    if (!healthy) {
      try { proc.kill(); } catch {}
      if (child === proc) child = null;
      info = null;
      throw new Error(`Starfield 就绪探活失败: ${url}`);
    }
    // 护卫：等待期间若发生了 stop()，丢弃本次启动结果
    if (stopping || myGeneration !== generation) {
      try { proc.kill(); } catch {}
      if (child === proc) child = null;
      throw new Error("Starfield 启动已被 stop() 中止");
    }
    info = { url, port: chosenPort, dataDir: resolvedDataDir, opened: true };
    return info;
  }

  async function ensureRunning() {
    if (pending) return pending;
    pending = (async () => {
      if (info && child && child.exitCode === null && (await probeHealth(`${info.url}healthz`))) {
        return { ...info, opened: false };
      }
      return start();
    })().finally(() => {
      pending = null;
      if (!child) stopping = false;
    });
    return pending;
  }

  async function openInBrowser() {
    const i = await ensureRunning();
    openBrowser(i.url);
    return i.url;
  }

  function stop() {
    stopping = true;
    generation++;
    return new Promise((resolve) => {
      const proc = child;
      child = null;
      info = null;
      const finish = () => {
        if (pending === null) stopping = false;
        resolve();
      };
      if (!proc || proc.exitCode !== null) return finish();
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        finish();
      };
      const timer = setTimeout(() => {
        try { proc.kill("SIGKILL"); } catch {}
        // 兜底：SIGKILL 后仍确保 Promise 不会永久挂起
        setTimeout(done, 1000).unref?.();
      }, 4000);
      proc.once("exit", () => {
        clearTimeout(timer);
        done();
      });
      try { proc.kill(); } catch { clearTimeout(timer); done(); }
    });
  }

  return {
    dataDir: resolvedDataDir,
    defaultPort: port,
    host,
    autoOpenBrowser,
    ensureRunning,
    openInBrowser,
    stop,
    isRunning: () => Boolean(child && child.exitCode === null),
    childPid: () => (child && child.exitCode === null ? child.pid : null),
    canConnect: (p) => canConnect(host, p),
  };
}

export function defaultDshDataDir(env = process.env) {
  return env.LANXI_DSH_DATA_DIR || path.join(os.homedir(), ".dsh", "lanxi-memory");
}
