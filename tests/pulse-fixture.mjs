// Use real committed records for focus and budget checks. No file-only text.
import { LanxiEngine } from "../lib/engine.mjs";
import { recordSessionPulse } from "../lib/cross-session-pulse.mjs";

export function pulseSource(dataDir) {
  const store = new LanxiEngine(dataDir);
  const engine = { dataDir, db: store.db };
  function save(cfg, { convId, project, userText, assistantText, nowSec }) {
    const content = assistantText
      ? `**用户问题**：${userText}\n\n**回应摘要**：${assistantText}`
      : `**用户记录**：${userText}`;
    const written = store.writeMemory({
      layer: "episodic",
      source: "auto-ingest",
      role: "user",
      created_at: nowSec,
      session_id: convId,
      project,
      title: userText,
      content,
      detectConflicts: false,
    });
    recordSessionPulse(engine, cfg, { convId, project, userText, assistantText, written });
    return written.id;
  }
  return { store, engine, save };
}
