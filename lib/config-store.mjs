import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import {
  DEFAULT_CONFIG,
  VALID_WRITE_GATES,
  VALID_RECALL_STRICTNESS,
  VALID_ADAPTER_MODES,
  VALID_VECTOR_BACKENDS,
  VALID_CONTEXT_BOUNDARY_MODES,
  ensureDir,
} from "./engine-utils.mjs";
import { maskKey, isMaskedPlaceholder, resolveAiCredentials, redactSecrets } from "./ai-client.mjs";
import { normalizeSuiteMode } from "./suite-adapter.mjs";

export { redactSecrets };

/**
 * Redact all sensitive fields in a Lanxi config object before exposing to
 * MCP tools (cg_status), Sidecar HTTP responses, audit logs, or error dumps.
 */
export function redactConfig(cfg = {}, env = process.env) {
  const ai = cfg?.ai && typeof cfg.ai === "object" ? cfg.ai : {};
  const creds = resolveAiCredentials(ai, env);
  const formatDisplayKey = (source, rawDiskKey) => {
    if (source.startsWith("env:")) return `[ENV:${source.slice(4)}]`;
    return maskKey(rawDiskKey);
  };
  return {
    ...cfg,
    ai: {
      ...ai,
      llmApiKey: formatDisplayKey(creds.llmKeySource, ai.llmApiKey),
      embeddingApiKey: formatDisplayKey(creds.embeddingKeySource, ai.embeddingApiKey),
      hasLlmKey: Boolean(creds.llmApiKey),
      hasEmbeddingKey: Boolean(creds.embeddingApiKey),
      llmKeySource: creds.llmKeySource,
      embeddingKeySource: creds.embeddingKeySource,
    },
  };
}

export class ConfigStore {
  constructor(dataDir, configPath) {
    this.dataDir = dataDir;
    this.configPath = configPath;
    this._corruptBackedUp = false;
    this._permChecked = false;
    this.config = this.loadConfig();
  }

  _ensureStrictPermissionsOnPosix() {
    if (process.platform === "win32" || this._permChecked) return;
    this._permChecked = true;
    try {
      const st = fs.statSync(this.configPath);
      const permBits = st.mode & 0o777;
      if ((permBits & 0o077) !== 0) {
        fs.chmodSync(this.configPath, 0o600);
        console.warn(
          `[lanxi-memory] Notice: tightened ${this.configPath} permissions from 0${permBits.toString(8)} to 0600.`
        );
      }
    } catch {}
  }

  loadConfig() {
    if (!fs.existsSync(this.configPath)) {
      const cfg = structuredClone(DEFAULT_CONFIG);
      this.saveConfig(cfg);
      return cfg;
    }
    this._ensureStrictPermissionsOnPosix();
    try {
      const raw = JSON.parse(fs.readFileSync(this.configPath, "utf8"));
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
        throw new Error("config.json must be a JSON object");
      }
      const rawAdapters =
        raw.adapters && typeof raw.adapters === "object" && !Array.isArray(raw.adapters) ? raw.adapters : {};
      const rawAzureMode = rawAdapters?.azureSuite?.mode;
      const merged = {
        ...DEFAULT_CONFIG,
        ...raw,
        adapters: {
          ...rawAdapters,
          azureSuite: {
            ...(rawAdapters.azureSuite && typeof rawAdapters.azureSuite === "object" && !Array.isArray(rawAdapters.azureSuite)
              ? rawAdapters.azureSuite
              : {}),
            mode: normalizeSuiteMode(rawAzureMode, DEFAULT_CONFIG.adapters.azureSuite.mode),
          },
        },
        ai: { ...DEFAULT_CONFIG.ai, ...(raw.ai && typeof raw.ai === "object" && !Array.isArray(raw.ai) ? raw.ai : {}) },
      };
      // Preserve legacy autoRecallMaxChars for users upgrading before maxInjectChars existed
      if (
        raw.maxInjectChars === undefined &&
        typeof raw.autoRecallMaxChars === "number" &&
        Number.isFinite(raw.autoRecallMaxChars) &&
        raw.autoRecallMaxChars > 0
      ) {
        merged.maxInjectChars = Math.floor(Math.min(12000, Math.max(200, raw.autoRecallMaxChars)));
      }
      this._corruptBackedUp = false;
      this.config = merged;
      return merged;
    } catch {
      // Never overwrite a corrupt config file silently; cap corrupt backups to latest 3
      if (!this._corruptBackedUp) {
        try {
          const cfgDir = path.dirname(this.configPath);
          const cfgBase = path.basename(this.configPath);
          const baseName = `${cfgBase}.corrupt.`;
          const corruptBackup = `${this.configPath}.corrupt.${Date.now()}`;
          if (!fs.existsSync(corruptBackup)) {
            fs.copyFileSync(this.configPath, corruptBackup);
          }
          const allCorrupt = fs
            .readdirSync(cfgDir)
            .filter((f) => f.startsWith(baseName))
            .sort();
          while (allCorrupt.length > 3) {
            const oldest = allCorrupt.shift();
            try { fs.unlinkSync(path.join(cfgDir, oldest)); } catch {}
          }
          this._corruptBackedUp = true;
        } catch {}
      }
      const fallback = structuredClone(DEFAULT_CONFIG);
      this.config = fallback;
      return fallback;
    }
  }

  getPublicConfig(env = process.env) {
    return redactConfig(this.loadConfig(), env);
  }

  saveConfig(cfg) {
    ensureDir(this.dataDir);
    const payload = JSON.stringify(cfg, null, 2) + "\n";
    const tmpPath = `${this.configPath}.tmp.${process.pid}.${Date.now()}.${crypto.randomBytes(2).toString("hex")}`;
    try {
      if (process.platform !== "win32") {
        fs.writeFileSync(tmpPath, payload, { encoding: "utf8", mode: 0o600 });
        try {
          fs.chmodSync(tmpPath, 0o600);
        } catch {}
      } else {
        fs.writeFileSync(tmpPath, payload, "utf8");
      }
      fs.renameSync(tmpPath, this.configPath);
    } catch (err) {
      try {
        if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      } catch {}
      throw err;
    }
    this.config = cfg;
    return cfg;
  }

  updateSettings(patch = {}) {
    const cfg = this.loadConfig();
    if (typeof patch.brainName === "string" && patch.brainName.trim()) cfg.brainName = patch.brainName.trim();
    if (typeof patch.autoSessionStart === "boolean") cfg.autoSessionStart = patch.autoSessionStart;
    if (typeof patch.projectBriefing === "boolean") cfg.projectBriefing = patch.projectBriefing;
    if (typeof patch.autoRecall === "boolean") cfg.autoRecall = patch.autoRecall;
    if (VALID_RECALL_STRICTNESS.includes(patch.recallStrictness)) cfg.recallStrictness = patch.recallStrictness;
    if (typeof patch.autoIngest === "boolean") cfg.autoIngest = patch.autoIngest;
    if (typeof patch.autoIngestMaxChars === "number" && Number.isFinite(patch.autoIngestMaxChars)) {
      const n = Math.floor(patch.autoIngestMaxChars);
      cfg.autoIngestMaxChars = n <= 0 ? 0 : Math.min(60000, Math.max(200, n));
    }
    if (typeof patch.ownerLabel === "string") {
      cfg.ownerLabel = patch.ownerLabel.replace(/[\x00-\x1f\x7f*:：\r\n]+/g, "").trim().slice(0, 24);
    }
    if (typeof patch.captureShortDecisions === "boolean") cfg.captureShortDecisions = patch.captureShortDecisions;
    if (typeof patch.captureShortContext === "boolean") cfg.captureShortContext = patch.captureShortContext;
    if (typeof patch.autoOrganize === "boolean") cfg.autoOrganize = patch.autoOrganize;
    if (typeof patch.autoOrganizeThreshold === "number" && Number.isFinite(patch.autoOrganizeThreshold)) {
      cfg.autoOrganizeThreshold = Math.floor(Math.min(100, Math.max(4, patch.autoOrganizeThreshold)));
    }
    if (typeof patch.autoOrganizeArchiveSources === "boolean") cfg.autoOrganizeArchiveSources = patch.autoOrganizeArchiveSources;
    const sanitizeProjectList = (arr) => {
      const seen = new Set();
      const out = [];
      for (const raw of arr) {
        if (typeof raw !== "string") continue;
        const name = raw.trim();
        if (!name) continue;
        const key = name.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(name);
      }
      return out;
    };
    if (Array.isArray(patch.autoOrganizeProjects)) {
      cfg.autoOrganizeProjects = sanitizeProjectList(patch.autoOrganizeProjects);
    }
    if (typeof patch.autoKnowledgeAudit === "boolean") cfg.autoKnowledgeAudit = patch.autoKnowledgeAudit;
    if (typeof patch.autoKnowledgeAuditIntervalHours === "number" && Number.isFinite(patch.autoKnowledgeAuditIntervalHours)) {
      cfg.autoKnowledgeAuditIntervalHours = Math.floor(Math.min(720, Math.max(1, patch.autoKnowledgeAuditIntervalHours)));
    }
    if (typeof patch.autoKnowledgeAuditMaxClusters === "number" && Number.isFinite(patch.autoKnowledgeAuditMaxClusters)) {
      cfg.autoKnowledgeAuditMaxClusters = Math.floor(Math.min(24, Math.max(1, patch.autoKnowledgeAuditMaxClusters)));
    }
    if (typeof patch.autoKnowledgeAuditDryRun === "boolean") cfg.autoKnowledgeAuditDryRun = patch.autoKnowledgeAuditDryRun;
    if (Array.isArray(patch.autoKnowledgeAuditProjects)) {
      cfg.autoKnowledgeAuditProjects = sanitizeProjectList(patch.autoKnowledgeAuditProjects);
    }
    if (typeof patch.turnReminderInterval === "number" && Number.isFinite(patch.turnReminderInterval) && patch.turnReminderInterval >= 0) {
      cfg.turnReminderInterval = Math.floor(patch.turnReminderInterval);
    }
    if (typeof patch.crossSessionPulse === "boolean") cfg.crossSessionPulse = patch.crossSessionPulse;
    for (const [key, min, max] of [
      ["crossSessionPulseWindowHours", 1, 72],
      ["crossSessionPulseMaxSessions", 1, 6],
      ["crossSessionPulseMaxChars", 160, 1200],
    ]) {
      if (Number.isFinite(patch[key])) cfg[key] = Math.max(min, Math.min(max, Math.floor(patch[key])));
    }
    if (typeof patch.recallWindow === "number" && Number.isFinite(patch.recallWindow) && patch.recallWindow >= 1 && patch.recallWindow <= 30) {
      cfg.recallWindow = Math.floor(patch.recallWindow);
    }
    if (typeof patch.recallMaxChars === "number" && Number.isFinite(patch.recallMaxChars) && patch.recallMaxChars >= 400 && patch.recallMaxChars <= 16000) {
      cfg.recallMaxChars = Math.floor(patch.recallMaxChars);
    }
    if (typeof patch.maxInjectChars === "number" && Number.isFinite(patch.maxInjectChars) && patch.maxInjectChars >= 200 && patch.maxInjectChars <= 12000) {
      cfg.maxInjectChars = Math.floor(patch.maxInjectChars);
    }
    if (typeof patch.autoRecallMinScore === "number" && Number.isFinite(patch.autoRecallMinScore)) {
      cfg.autoRecallMinScore = Math.min(1, Math.max(0, patch.autoRecallMinScore));
    }
    if (typeof patch.autoRecallMaxChars === "number" && Number.isFinite(patch.autoRecallMaxChars)) {
      cfg.autoRecallMaxChars = Math.floor(Math.min(8000, Math.max(200, patch.autoRecallMaxChars)));
    }
    if (typeof patch.pollutionGuardEnabled === "boolean") {
      cfg.pollutionGuardEnabled = patch.pollutionGuardEnabled;
    }
    if (VALID_CONTEXT_BOUNDARY_MODES.includes(patch.contextBoundaryMode)) {
      cfg.contextBoundaryMode = patch.contextBoundaryMode;
    }
    if (typeof patch.verbatimProtectionEnabled === "boolean") {
      cfg.verbatimProtectionEnabled = patch.verbatimProtectionEnabled;
    }
    const sanitizeVerbatimList = (rawList, { maxItems, maxChars }) => {
      const seen = new Set();
      const out = [];
      for (const raw of Array.isArray(rawList) ? rawList : []) {
        if (typeof raw !== "string") continue;
        const val = raw.trim().slice(0, maxChars);
        if (!val || seen.has(val)) continue;
        seen.add(val);
        out.push(val);
        if (out.length >= maxItems) break;
      }
      return out;
    };
    if (Array.isArray(patch.verbatimTags)) {
      cfg.verbatimTags = sanitizeVerbatimList(patch.verbatimTags, { maxItems: 30, maxChars: 60 });
    }
    if (Array.isArray(patch.verbatimPatterns)) {
      cfg.verbatimPatterns = sanitizeVerbatimList(patch.verbatimPatterns, { maxItems: 50, maxChars: 240 });
    }
    if (typeof patch.intimateFeatureEnabled === "boolean") {
      cfg.intimateFeatureEnabled = patch.intimateFeatureEnabled;
    }
    if (typeof patch.intimateGuardEnabled === "boolean") {
      cfg.intimateGuardEnabled = patch.intimateGuardEnabled;
    }
    if (Array.isArray(patch.intimateTags)) {
      cfg.intimateTags = sanitizeVerbatimList(patch.intimateTags, { maxItems: 30, maxChars: 60 });
    }
    if (Array.isArray(patch.intimatePatterns)) {
      cfg.intimatePatterns = sanitizeVerbatimList(patch.intimatePatterns, { maxItems: 50, maxChars: 240 });
    }
    const sanitizeVerbatimLabel = (raw) => {
      if (typeof raw !== "string") return null;
      const val = raw.trim().slice(0, 60);
      return val || null;
    };
    for (const key of ["verbatimUserLabel", "verbatimAssistantLabel", "verbatimTitlePrefix"]) {
      const val = sanitizeVerbatimLabel(patch[key]);
      if (val) cfg[key] = val;
    }
    if (typeof patch.recallDedupTurns === "number" && Number.isFinite(patch.recallDedupTurns)) {
      cfg.recallDedupTurns = Math.floor(Math.min(50, Math.max(0, patch.recallDedupTurns)));
    }
    if (Array.isArray(patch.quarantinedSessions)) {
      const seen = new Set();
      const qList = [];
      for (const raw of patch.quarantinedSessions) {
        if (typeof raw !== "string") continue;
        const sid = raw.trim();
        if (!sid || sid === "default" || seen.has(sid)) continue;
        seen.add(sid);
        qList.push(sid);
      }
      cfg.quarantinedSessions = qList;
    }
    if (typeof patch.ingestTemplateFilterEnabled === "boolean") {
      cfg.ingestTemplateFilterEnabled = patch.ingestTemplateFilterEnabled;
    }
    for (const flag of ["atlasEnabled", "atlasAutoScanOnStart", "atlasIncludeDefaultPlugins", "atlasIncludeThirdPartyPlugins", "atlasSyncToVault"]) {
      if (typeof patch[flag] === "boolean") cfg[flag] = patch[flag];
    }
    if (Array.isArray(patch.atlasScanRoots)) {
      const seen = new Set();
      const roots = [];
      for (const raw of patch.atlasScanRoots) {
        if (typeof raw !== "string") continue;
        const p = raw.trim().slice(0, 400);
        if (!p || seen.has(p)) continue;
        seen.add(p);
        roots.push(p);
        if (roots.length >= 20) break;
      }
      cfg.atlasScanRoots = roots;
    }
    if (Array.isArray(patch.ingestIgnoreTemplates)) {
      const seen = new Set();
      const tList = [];
      for (const raw of patch.ingestIgnoreTemplates) {
        if (typeof raw !== "string") continue;
        const tpl = raw.trim().slice(0, 200);
        if (!tpl || seen.has(tpl)) continue;
        seen.add(tpl);
        tList.push(tpl);
        if (tList.length >= 100) break;
      }
      cfg.ingestIgnoreTemplates = tList;
    }
    if (Array.isArray(patch.memoryDisabledPersonas)) {
      const seen = new Set();
      const list = [];
      for (const raw of patch.memoryDisabledPersonas) {
        if (typeof raw !== "string") continue;
        const name = raw.trim();
        if (!name) continue;
        const key = name.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        list.push(name);
      }
      cfg.memoryDisabledPersonas = list;
    }
    if (patch.decayModel === "power_law" || patch.decayModel === "exponential") cfg.decayModel = patch.decayModel;
    if (typeof patch.halfLifeDays === "number" && Number.isFinite(patch.halfLifeDays) && patch.halfLifeDays >= 0.5) {
      cfg.halfLifeDays = patch.halfLifeDays;
    }
    if (
      typeof patch.autoProtectImportance === "number" &&
      Number.isFinite(patch.autoProtectImportance) &&
      patch.autoProtectImportance >= 0.1 &&
      patch.autoProtectImportance <= 1.0
    ) {
      cfg.autoProtectImportance = patch.autoProtectImportance;
    }
    if (VALID_WRITE_GATES.includes(patch.writeGate)) cfg.writeGate = patch.writeGate;
    if (VALID_VECTOR_BACKENDS.includes(patch.vectorBackend)) cfg.vectorBackend = patch.vectorBackend;
    if (patch.adapters && typeof patch.adapters === "object") {
      const nextSuiteMode = patch.adapters?.azureSuite?.mode;
      if (VALID_ADAPTER_MODES.includes(nextSuiteMode)) {
        cfg.adapters = {
          ...(cfg.adapters || {}),
          azureSuite: { ...(cfg.adapters?.azureSuite || {}), mode: nextSuiteMode },
        };
      }
    }
    if (patch.ai && typeof patch.ai === "object") {
      const nextAi = { ...DEFAULT_CONFIG.ai, ...(cfg.ai || {}) };
      if (typeof patch.ai.apiKeyEnv === "string") {
        const trimmedEnv = patch.ai.apiKeyEnv.trim();
        if (!trimmedEnv || /^[A-Za-z_][A-Za-z0-9_]*$/.test(trimmedEnv)) {
          nextAi.apiKeyEnv = trimmedEnv;
        }
      }
      if (typeof patch.ai.llmEnabled === "boolean") nextAi.llmEnabled = patch.ai.llmEnabled;
      if (typeof patch.ai.llmBaseUrl === "string" && patch.ai.llmBaseUrl.trim()) nextAi.llmBaseUrl = patch.ai.llmBaseUrl.trim();
      if (typeof patch.ai.llmModel === "string" && patch.ai.llmModel.trim()) nextAi.llmModel = patch.ai.llmModel.trim();
      if (patch.ai.clearLlmKey) nextAi.llmApiKey = "";
      else if (typeof patch.ai.llmApiKey === "string" && patch.ai.llmApiKey.trim() && !isMaskedPlaceholder(patch.ai.llmApiKey)) {
        nextAi.llmApiKey = patch.ai.llmApiKey.trim();
      }
      if (typeof patch.ai.embeddingEnabled === "boolean") nextAi.embeddingEnabled = patch.ai.embeddingEnabled;
      if (typeof patch.ai.embeddingBaseUrl === "string" && patch.ai.embeddingBaseUrl.trim()) {
        nextAi.embeddingBaseUrl = patch.ai.embeddingBaseUrl.trim();
      }
      if (typeof patch.ai.embeddingModel === "string" && patch.ai.embeddingModel.trim()) {
        nextAi.embeddingModel = patch.ai.embeddingModel.trim();
      }
      if (patch.ai.clearEmbeddingKey) nextAi.embeddingApiKey = "";
      else if (
        typeof patch.ai.embeddingApiKey === "string" &&
        patch.ai.embeddingApiKey.trim() &&
        !isMaskedPlaceholder(patch.ai.embeddingApiKey)
      ) {
        nextAi.embeddingApiKey = patch.ai.embeddingApiKey.trim();
      }
      cfg.ai = nextAi;
    }
    this.saveConfig(cfg);
    return this.getPublicConfig();
  }
}
