/**
 * Optional Azure Suite Adapter (lib/suite-adapter.mjs)
 *
 * Centralizes all external Azure Suite file probes behind a 3-state mode:
 * - "auto" (default): probe ~/.gemini suite configs when present; silently skip on clean/empty HOME
 * - "on": explicitly enabled
 * - "off": strictly isolated standalone mode — zero disk probes to external suite files
 *
 * Environment override: LANXI_AZURE_SUITE = "auto" | "on" | "off" (also accepts "1"/"0"/"true"/"false").
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolvePluginDataDir } from "./storage-path.mjs";

const warnedPaths = new Set();

export function normalizeSuiteMode(rawMode, fallback = "auto") {
  const s = String(rawMode ?? "").trim().toLowerCase();
  if (s === "off" || s === "0" || s === "false" || s === "disabled") return "off";
  if (s === "on" || s === "1" || s === "true" || s === "enabled") return "on";
  if (s === "auto") return "auto";
  return fallback;
}

export function resolveAzureSuiteMode(config = null, env = process.env) {
  const safeEnv = env && typeof env === "object" ? env : {};
  if (safeEnv.LANXI_AZURE_SUITE !== undefined && String(safeEnv.LANXI_AZURE_SUITE).trim() !== "") {
    return normalizeSuiteMode(safeEnv.LANXI_AZURE_SUITE, "auto");
  }
  const cfgMode = config?.adapters?.azureSuite?.mode;
  if (cfgMode !== undefined && String(cfgMode).trim() !== "") {
    return normalizeSuiteMode(cfgMode, "auto");
  }
  return "auto";
}

export function getAzureSuitePaths({ homeDir, soulConfigPath, env = process.env } = {}) {
  const safeEnv = env && typeof env === "object" ? env : {};
  const home = String(homeDir || safeEnv.USERPROFILE || safeEnv.HOME || os.homedir()).trim();
  const geminiDir = path.join(home, ".gemini");
  return {
    homeDir: home,
    themePath: path.join(geminiDir, "azure-theme.json"),
    sidebarNavPath: path.join(geminiDir, "azure-sidebar-nav.json"),
    sidebarRuntimeDir: path.join(geminiDir, "azure-sidebar-runtime"),
    soulConfigPath: String(
      soulConfigPath ||
        safeEnv.SOUL_MD_CONFIG ||
        path.join(
          safeEnv.SOUL_MD_DATA_DIR
            ? path.resolve(String(safeEnv.SOUL_MD_DATA_DIR))
            : resolvePluginDataDir("soul-md", "SOUL_MD_DATA_DIR", path.join(geminiDir, "soul-md"), path.join(geminiDir, "azure-storage.json")),
          "config.json"
        )
    ).trim(),
  };
}

export function isAzureSuiteEnabled({ config = null, mode, homeDir, soulConfigPath, env = process.env } = {}) {
  const effectiveMode = mode ? normalizeSuiteMode(mode, "auto") : resolveAzureSuiteMode(config, env);
  if (effectiveMode === "off") return false;
  if (effectiveMode === "on") return true;
  const paths = getAzureSuitePaths({ homeDir, soulConfigPath, env });
  try {
    return (
      fs.existsSync(paths.themePath) ||
      fs.existsSync(paths.sidebarNavPath) ||
      fs.existsSync(paths.soulConfigPath)
    );
  } catch {
    return false;
  }
}

export function readSuiteJsonSafe(filePath, { label = "azure-suite", mode = undefined, config = null, env = process.env } = {}) {
  const effectiveMode = mode !== undefined ? normalizeSuiteMode(mode, "auto") : resolveAzureSuiteMode(config, env);
  if (effectiveMode === "off") return null;
  if (!filePath) return null;
  try {
    if (!fs.existsSync(filePath)) return null;
    const raw = JSON.parse(fs.readFileSync(filePath, "utf8"));
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      throw new Error("expected JSON object");
    }
    return raw;
  } catch (err) {
    const warnKey = `${label}:${filePath}`;
    if (!warnedPaths.has(warnKey)) {
      warnedPaths.add(warnKey);
      console.warn(`[lanxi-memory] Warning: failed to read ${label} (${filePath}); falling back to standalone defaults: ${err?.message || err}`);
    }
    return null;
  }
}

export function readAzureThemeFile(opts = {}) {
  const mode = opts.mode ? normalizeSuiteMode(opts.mode, "auto") : resolveAzureSuiteMode(opts.config, opts.env);
  if (mode === "off") return null;
  const paths = getAzureSuitePaths(opts);
  return readSuiteJsonSafe(opts.themePath || paths.themePath, { label: "azure-theme", mode, env: opts.env });
}

export function readSidebarNavFile(opts = {}) {
  const mode = opts.mode ? normalizeSuiteMode(opts.mode, "auto") : resolveAzureSuiteMode(opts.config, opts.env);
  if (mode === "off") return null;
  const paths = getAzureSuitePaths(opts);
  return readSuiteJsonSafe(opts.sidebarNavPath || paths.sidebarNavPath, { label: "azure-sidebar-nav", mode, env: opts.env });
}

export function readSoulConfigFile(opts = {}) {
  const mode = opts.mode ? normalizeSuiteMode(opts.mode, "auto") : resolveAzureSuiteMode(opts.config, opts.env);
  if (mode === "off" && !opts.explicitPath) return null;
  const paths = getAzureSuitePaths(opts);
  return readSuiteJsonSafe(opts.soulConfigPath || paths.soulConfigPath, { label: "soul-md", mode: opts.explicitPath ? "on" : mode, env: opts.env });
}

export function resetSuiteAdapterWarningsForTest() {
  warnedPaths.clear();
}
