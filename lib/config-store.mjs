import fs from "node:fs";
import {
  DEFAULT_CONFIG,
  VALID_WRITE_GATES,
  VALID_RECALL_STRICTNESS,
  ensureDir,
} from "./engine-utils.mjs";
import { maskKey, isMaskedPlaceholder, resolveAiCredentials } from "./ai-client.mjs";

export class ConfigStore {
  constructor(dataDir, configPath) {
    this.dataDir = dataDir;
    this.configPath = configPath;
    this.config = this.loadConfig();
  }

  loadConfig() {
    try {
      if (fs.existsSync(this.configPath)) {
        const raw = JSON.parse(fs.readFileSync(this.configPath, "utf8"));
        const merged = {
          ...DEFAULT_CONFIG,
          ...raw,
          ai: { ...DEFAULT_CONFIG.ai, ...(raw.ai || {}) },
        };
        this.config = merged;
        return merged;
      }
    } catch {}
    const cfg = structuredClone(DEFAULT_CONFIG);
    this.saveConfig(cfg);
    return cfg;
  }

  getPublicConfig() {
    const cfg = this.loadConfig();
    const creds = resolveAiCredentials(cfg.ai);
    return {
      ...cfg,
      ai: {
        ...cfg.ai,
        llmApiKey: maskKey(cfg.ai?.llmApiKey),
        embeddingApiKey: maskKey(cfg.ai?.embeddingApiKey),
        hasLlmKey: Boolean(creds.llmApiKey),
        hasEmbeddingKey: Boolean(creds.embeddingApiKey),
      },
    };
  }

  saveConfig(cfg) {
    ensureDir(this.dataDir);
    const payload = JSON.stringify(cfg, null, 2) + "\n";
    if (process.platform !== "win32") {
      fs.writeFileSync(this.configPath, payload, { encoding: "utf8", mode: 0o600 });
      try {
        fs.chmodSync(this.configPath, 0o600);
      } catch {}
    } else {
      fs.writeFileSync(this.configPath, payload, "utf8");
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
    if (typeof patch.autoOrganize === "boolean") cfg.autoOrganize = patch.autoOrganize;
    if (typeof patch.autoOrganizeThreshold === "number" && Number.isFinite(patch.autoOrganizeThreshold)) {
      cfg.autoOrganizeThreshold = Math.floor(Math.min(100, Math.max(4, patch.autoOrganizeThreshold)));
    }
    if (typeof patch.autoOrganizeArchiveSources === "boolean") cfg.autoOrganizeArchiveSources = patch.autoOrganizeArchiveSources;
    if (typeof patch.turnReminderInterval === "number" && patch.turnReminderInterval >= 0) {
      cfg.turnReminderInterval = Math.floor(patch.turnReminderInterval);
    }
    if (typeof patch.recallWindow === "number" && patch.recallWindow >= 1 && patch.recallWindow <= 30) {
      cfg.recallWindow = Math.floor(patch.recallWindow);
    }
    if (typeof patch.recallMaxChars === "number" && patch.recallMaxChars >= 400 && patch.recallMaxChars <= 16000) {
      cfg.recallMaxChars = Math.floor(patch.recallMaxChars);
    }
    if (typeof patch.autoRecallMinScore === "number" && Number.isFinite(patch.autoRecallMinScore)) {
      cfg.autoRecallMinScore = Math.min(1, Math.max(0, patch.autoRecallMinScore));
    }
    if (typeof patch.autoRecallMaxChars === "number" && Number.isFinite(patch.autoRecallMaxChars)) {
      cfg.autoRecallMaxChars = Math.floor(Math.min(8000, Math.max(200, patch.autoRecallMaxChars)));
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
    if (typeof patch.halfLifeDays === "number" && patch.halfLifeDays >= 0.5) cfg.halfLifeDays = patch.halfLifeDays;
    if (typeof patch.autoProtectImportance === "number" && patch.autoProtectImportance >= 0.1 && patch.autoProtectImportance <= 1.0) {
      cfg.autoProtectImportance = patch.autoProtectImportance;
    }
    if (VALID_WRITE_GATES.includes(patch.writeGate)) cfg.writeGate = patch.writeGate;
    if (patch.ai && typeof patch.ai === "object") {
      const nextAi = { ...DEFAULT_CONFIG.ai, ...(cfg.ai || {}) };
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
