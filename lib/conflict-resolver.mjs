/**
 * Bitemporal Conflict Detection & Evolution Resolver (lib/conflict-resolver.mjs)
 *
 * Layer: L2 (depends only on engine-utils & tokenizer; zero circular dependency on engine.mjs).
 * Responsibilities:
 * - Zero-LLM deterministic candidate screening (same layer/project + lexical Jaccard overlap)
 * - Rule-based conflict classification fallback: supersedes | contradicts | refines
 * - Transactional application of bitemporal evolution (edges + superseded_by/valid_until + Markdown Frontmatter)
 */
import fs from "node:fs";
import { uncertainReplacement } from "./decision-signals.mjs";
import {
  nowSec,
  safeJsonParse,
  isProjectMatch,
  parseNodeExtra,
  memoryProject,
} from "./engine-utils.mjs";
import { extractQueryTerms } from "./tokenizer.mjs";

const SUPERSEDE_SIGNAL_RE =
  /(?:改为|改用|切换为|切换到|迁移到|替换|取代|弃用|废弃|不再使用|不再采用|升级为|升级到|推翻|switched\s+to|migrated?\s+to|replaced?\s+with|deprecated|superseded|no\s+longer\s+use)/i;

const REFINE_SIGNAL_RE =
  /(?:补充|细化|边界|注意|例外|优化|增强|扩展|修订|v\d+\.\d+|addendum|refines?|clarif|edge\s+case|update:)/i;

const POLARITY_PAIRS = [
  [/\b(?:enable|enabled|true|allow|allowed|must|always|use)\b/i, /\b(?:disable|disabled|false|forbid|forbidden|never|avoid|ban|banned)\b/i],
  [/(?:启用|开启|允许|必须|总是|使用|保留|默认开启)/, /(?:禁用|关闭|禁止|严禁|绝不|不要用|不得|不可|切勿|勿用|不能|无需|不需要|弃用|默认关闭)/],
];

const POLARITY_STOPWORDS = new Set([
  "enable", "enabled", "true", "allow", "allowed", "must", "always", "use",
  "disable", "disabled", "false", "forbid", "forbidden", "never", "avoid", "ban", "banned",
  "启用", "开启", "允许", "必须", "总是", "使用", "保留", "默认",
  "禁用", "关闭", "禁止", "严禁", "绝不", "不要", "不得", "不可", "切勿", "勿用", "不能", "无需", "不需要", "弃用",
]);

function stripCodeBlocks(text) {
  return String(text || "")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`[^`\n]+`/g, " ");
}

// An identical subject can have distinct rules in staging and production.
// Unspecified or mixed scopes must not silently override a named one.
function deploymentScope(text) {
  const scopes = [
    /生产环境|正式环境|线上环境|\b(?:production|prod)\b/iu,
    /预发布环境|预生产环境|\b(?:staging|preprod|pre-production)\b/iu,
    /测试环境|验收环境|\b(?:test|testing|qa|uat) (?:environment|env|cluster)\b/iu,
    /开发环境|本地环境|\b(?:dev|development|local) (?:environment|env|cluster)\b/iu,
  ];
  const labels = text.replace(/预生产环境|pre-production/giu, " staging ");
  return scopes.reduce((mask, pattern, i) => pattern.test(labels) ? mask | (1 << i) : mask, 0);
}

function differentScope(left, right) {
  const scope = deploymentScope(left);
  return (scope & (scope - 1)) !== 0 || scope !== deploymentScope(right);
}

// Bound language checks. For long ambiguous documents prefer explicit
// supersedes. A code example alone is not evidence of a real migration.
export function replacementNeedsReview(node) {
  const body = String(node.body || "");
  const text = String(node.title || "").slice(0,256) + "\n" + body.slice(0,2048);
  if (!SUPERSEDE_SIGNAL_RE.test(text)) return false;
  return body.length > 2048 || !SUPERSEDE_SIGNAL_RE.test(stripCodeBlocks(body)) ||
    uncertainReplacement(text.replace(/`[^`\n]+`/g, " "));
}

function splitClauses(text) {
  return stripCodeBlocks(text)
    .split(/[\r\n。；;！？!?，,：]+|(?:——|—{2,})|(?<!https?|ftp|file):\s+|\s*(?:但是?|而是|改用|改为|\binstead(?:\s+of)?\b|\bbut\b)\s*/i)
    .map((s) => s.trim())
    .filter((s) => s.length >= 4);
}

function clausePolarity(clause) {
  let neg = false;
  let pos = false;
  for (const [posRe, negRe] of POLARITY_PAIRS) {
    if (negRe.test(clause)) neg = true;
    else if (posRe.test(clause)) pos = true;
  }
  if (neg) return -1;
  if (pos) return 1;
  return 0;
}

function clauseSubjectTerms(clause) {
  const terms = extractQueryTerms(clause, { filterStopwords: true, maxTerms: 20 });
  return new Set(terms.filter((t) => !POLARITY_STOPWORDS.has(t.toLowerCase())));
}

function buildTermSet(node) {
  const tags = Array.isArray(node?.tags) ? node.tags.join(" ") : safeJsonParse(node?.tags_json, []).join(" ");
  const text = `${node?.title || ""} ${node?.abstract || ""} ${tags} ${String(node?.body || "").slice(0, 600)}`;
  return new Set(extractQueryTerms(text, { filterStopwords: true, maxTerms: 48 }));
}

export function jaccardOverlap(setA, setB) {
  if (!setA || !setB || setA.size === 0 || setB.size === 0) return 0;
  let inter = 0;
  for (const t of setA) {
    if (setB.has(t)) inter++;
  }
  const union = setA.size + setB.size - inter;
  return union > 0 ? inter / union : 0;
}

function clauseTermOverlap(termsA, termsB) {
  let shared = 0;
  for (const t of termsA) {
    if (termsB.has(t)) shared++;
  }
  const union = termsA.size + termsB.size - shared;
  return { shared, ratio: union > 0 ? shared / union : 0 };
}

function hasSamePolaritySupport(targetClause, candidateClauses) {
  for (const c of candidateClauses) {
    if (c.pol !== targetClause.pol) continue;
    const { shared, ratio } = clauseTermOverlap(targetClause.terms, c.terms);
    if ((shared >= 2 && ratio >= 0.25) || (shared >= 1 && ratio >= 0.45)) {
      return true;
    }
  }
  return false;
}

function hasPolarityFlip(textA, textB) {
  const clausesA = splitClauses(textA)
    .map((c) => ({ pol: clausePolarity(c), terms: clauseSubjectTerms(c) }))
    .filter((c) => c.pol !== 0 && c.terms.size > 0);
  const clausesB = splitClauses(textB)
    .map((c) => ({ pol: clausePolarity(c), terms: clauseSubjectTerms(c) }))
    .filter((c) => c.pol !== 0 && c.terms.size > 0);

  if (clausesA.length === 0 || clausesB.length === 0) return false;

  for (const a of clausesA) {
    for (const b of clausesB) {
      if (a.pol === b.pol) continue;
      const { shared, ratio } = clauseTermOverlap(a.terms, b.terms);
      // Require opposing polarity on clauses actually talking about the same subject
      if ((shared >= 2 && ratio >= 0.25) || (shared >= 1 && ratio >= 0.45)) {
        // If either side already states the same-polarity counterpart in the other doc,
        // both docs agree on the positive & negative rules (e.g. "must wait" + "forbid timer").
        if (hasSamePolaritySupport(a, clausesB) || hasSamePolaritySupport(b, clausesA)) {
          continue;
        }
        return true;
      }
    }
  }
  return false;
}

/**
 * Find up to `limit` active, non-superseded candidate nodes in the same layer/project
 * that share lexical overlap with `newNode`. Zero LLM cost.
 */
export function findConflictCandidates(sqliteStore, newNode, { limit = 5, ts = nowSec() } = {}) {
  if (!sqliteStore?.db || !newNode?.id) return [];
  const targetLayers =
    newNode.layer === "knowledge" || newNode.layer === "structural"
      ? ["knowledge", "structural"]
      : [newNode.layer];
  const placeholders = targetLayers.map(() => "?").join(",");
  const rows = sqliteStore.db
    .prepare(`
      SELECT *
      FROM nodes
      WHERE id != ?
        AND lifecycle_state = 'active'
        AND superseded_by IS NULL
        AND (valid_from IS NULL OR valid_from <= ?)
        AND (valid_until IS NULL OR valid_until > ?)
        AND layer IN (${placeholders})
      ORDER BY importance DESC, updated_at DESC
      LIMIT 120
    `)
    .all(newNode.id, ts, ts, ...targetLayers);

  const newExtra = parseNodeExtra(newNode);
  const newProj = String(newExtra?.project || "").trim();
  const newTerms = buildTermSet(newNode);
  if (newTerms.size === 0) return [];

  // Scope before the top-five cut. Otherwise closely worded rules for
  // unrelated environments can crowd the matching policy out of the list.
  const text = `${newNode.title || ""}\n${newNode.body || ""}`;
  const replacing = SUPERSEDE_SIGNAL_RE.test(text);
  const scope = replacing ? deploymentScope(text.slice(0,2305)) : 0;
  const scored = [];
  for (const row of rows) {
    if (replacing && (memoryProject(newNode) !== memoryProject(row) ||
        scope !== deploymentScope(`${row.title || ""}\n${row.body || ""}`.slice(0,2305)))) continue;
    if (newProj && !isProjectMatch(row, newProj)) {
      const oldProj = String(parseNodeExtra(row)?.project || "").trim();
      if (oldProj && oldProj !== newProj) continue;
    }
    const oldTerms = buildTermSet(row);
    const overlap = jaccardOverlap(newTerms, oldTerms);
    if (overlap >= 0.22) {
      scored.push({ row, overlap });
    }
  }
  scored.sort((a, b) => b.overlap - a.overlap);
  return scored.slice(0, Math.max(1, limit));
}

/**
 * Deterministic rule-based conflict classifier (zero-LLM fallback).
 * Returns { relation: 'supersedes'|'contradicts'|'refines', reason, confidence, overlap } or null.
 */
export function classifyConflictDeterministic(newNode, oldNode, precomputedOverlap = null) {
  if (!newNode || !oldNode || newNode.id === oldNode.id) return null;
  const overlap =
    typeof precomputedOverlap === "number"
      ? precomputedOverlap
      : jaccardOverlap(buildTermSet(newNode), buildTermSet(oldNode));

  const newText = `${newNode.title || ""}\n${newNode.body || ""}`;
  const oldText = `${oldNode.title || ""}\n${oldNode.body || ""}`;

  // 1. Explicit superseding cue + shared subject
  if (overlap >= 0.24 && SUPERSEDE_SIGNAL_RE.test(newText)) {
    // A tentative note must not silently close the old validity window.
    // Explicit supersedes and manually applied resolutions take a different path.
    if (memoryProject(newNode) !== memoryProject(oldNode) ||
        parseNodeExtra(newNode)?.rejection_reason || parseNodeExtra(newNode)?.pending_conflict ||
        parseNodeExtra(oldNode)?.pending_conflict || newNode.verification_state === "doubted" || oldNode.verification_state === "doubted" ||
        (newNode.valid_until != null && newNode.valid_until <= nowSec()) ||
        String(newNode.title || "").length > 256 || String(newNode.body || "").length > 2048 ||
        oldText.length > 2305 || differentScope(newText, oldText) || replacementNeedsReview(newNode)) return null;
    return {
      relation: "supersedes",
      reason: "detected_replacement_signal",
      confidence: Number(Math.min(0.95, 0.65 + overlap * 0.4).toFixed(3)),
      overlap: Number(overlap.toFixed(3)),
    };
  }

  // 2. High topic overlap with opposing polarity -> contradicts
  if (overlap >= 0.30 && hasPolarityFlip(newText, oldText)) {
    return {
      relation: "contradicts",
      reason: "detected_polarity_conflict",
      confidence: Number(Math.min(0.9, 0.6 + overlap * 0.4).toFixed(3)),
      overlap: Number(overlap.toFixed(3)),
    };
  }

  // 3. Topic overlap with refinement/addendum cue -> refines
  if (overlap >= 0.28 && REFINE_SIGNAL_RE.test(newText)) {
    return {
      relation: "refines",
      reason: "detected_refinement_signal",
      confidence: Number(Math.min(0.88, 0.55 + overlap * 0.4).toFixed(3)),
      overlap: Number(overlap.toFixed(3)),
    };
  }

  return null;
}

/**
 * Apply a conflict resolution action atomically across SQLite and Markdown Frontmatter.
 * - supersedes: writes (newNode -> targetNode, 'supersedes') edge, sets targetNode.superseded_by & valid_until = ts, persists Markdown
 * - contradicts: writes bidirectional 'contradicts' edges, marks pending_conflict in extra_json on both sides
 * - refines: writes (newNode -> targetNode, 'refines', weight 1.2) edge; targetNode stays active
 */
export function applyConflictResolution({
  sqliteStore,
  markdownStore,
  journal = null,
  batchId = null,
  rollbackHooks = null,
  newNode,
  targetNode,
  relation,
  reason = "",
  ts = nowSec(),
}) {
  if (!sqliteStore || !newNode?.id || !targetNode?.id || newNode.id === targetNode.id) {
    return { applied: false, reason: "invalid_args" };
  }
  sqliteStore.assertWritable();

  const captureDiskBeforeWrite = (filePath) => {
    if (!Array.isArray(rollbackHooks) || !filePath) return;
    const existed = fs.existsSync(filePath);
    const prevContent = existed ? fs.readFileSync(filePath, "utf8") : null;
    rollbackHooks.push(() => {
      try {
        if (existed && prevContent !== null) {
          markdownStore?.writeFileAtomic(filePath, prevContent);
        } else if (!existed && fs.existsSync(filePath)) {
          fs.unlinkSync(filePath);
        }
      } catch {}
    });
  };

  if (relation === "supersedes") {
    if (targetNode.superseded_by && sqliteStore.getNodeById(targetNode.superseded_by)?.valid_from > ts) {
      throw new Error("目标已有未来排期，请先撤销或按生效时间顺序追加");
    }
    if (targetNode.valid_from > ts && !(newNode.valid_from > targetNode.valid_from)) {
      throw new Error("不能直接取代未来排期，请先预览并撤销该排期");
    }
    if (newNode.valid_from > ts && (newNode.lifecycle_state !== "active" ||
        targetNode.lifecycle_state !== "active" || targetNode.superseded_by ||
        memoryProject(newNode) !== memoryProject(targetNode))) {
      throw new Error("定时替换需要同一项目下更早生效且尚未被替换的目标记忆");
    }
    if (journal && batchId) {
      const prevMd = targetNode.file_path && fs.existsSync(targetNode.file_path)
        ? fs.readFileSync(targetNode.file_path, "utf8")
        : null;
      journal.recordSnapshot(batchId, "supersede", targetNode, prevMd, ts);
    }
    // The journal records the write time. The prior fact ends at the later start
    // of a scheduled successor, without extending a shorter pre-existing interval.
    const validUntil = Math.min(targetNode.valid_until ?? Infinity, Math.max(ts, newNode.valid_from ?? ts));
    const updatedTarget = {
      ...targetNode,
      superseded_by: newNode.id,
      valid_until: validUntil,
      updated_at: ts,
    };
    if (newNode.valid_from > ts) {
      // The old deadline must survive a rebuild, even if the journal is later pruned.
      const scheduled_change = { by: newNode.id, previousUntil: targetNode.valid_until ?? null };
      updatedTarget.extra_json = JSON.stringify({ ...parseNodeExtra(targetNode), scheduled_change });
      sqliteStore.db.prepare("UPDATE nodes SET extra_json = ? WHERE id = ?").run(updatedTarget.extra_json, targetNode.id);
    }
    if (markdownStore) {
      const targetEdges = sqliteStore.getOutgoingEdges(targetNode.id, { forDisk: true });
      const expectedPath = markdownStore.nodeFilePath(
        updatedTarget.lifecycle_state === "archived" ? "archive" : updatedTarget.layer,
        updatedTarget.id
      );
      captureDiskBeforeWrite(expectedPath);
      markdownStore.persistNodeToDisk(updatedTarget, targetEdges, { pruneDuplicates: false });
    }
    sqliteStore.setNodeSuperseded(targetNode.id, newNode.id, validUntil);
    sqliteStore.stmtUpsertEdge.run(newNode.id, targetNode.id, "supersedes", 1.0, ts);
    sqliteStore.logAudit("conflict_supersede", targetNode.id, {
      superseded_by: newNode.id,
      valid_until: validUntil,
      reason,
      ...(batchId ? { batch_id: batchId } : {}),
    });
    return {
      applied: true,
      relation: "supersedes",
      sourceId: newNode.id,
      targetId: targetNode.id,
      validUntil,
      ...(batchId ? { batchId } : {}),
    };
  }

  if (relation === "contradicts") {
    sqliteStore.stmtUpsertEdge.run(newNode.id, targetNode.id, "contradicts", 1.0, ts);
    sqliteStore.stmtUpsertEdge.run(targetNode.id, newNode.id, "contradicts", 1.0, ts);
    // Tag pending_conflict in extra_json for downstream MCP/UI resolution
    const markPending = (nodeRow) => {
      const ex = safeJsonParse(nodeRow.extra_json, {});
      if (ex.pending_conflict) return;
      ex.pending_conflict = true;
      const nextJson = JSON.stringify(ex);
      // Keep in-memory nodeRow synced so multiple contradicts matches in one write do not redundantly rewrite
      nodeRow.extra_json = nextJson;
      nodeRow.updated_at = ts;
      sqliteStore.db.prepare("UPDATE nodes SET extra_json = ?, updated_at = ? WHERE id = ?").run(nextJson, ts, nodeRow.id);
      if (markdownStore) {
        const expectedPath = markdownStore.nodeFilePath(
          nodeRow.lifecycle_state === "archived" ? "archive" : nodeRow.layer,
          nodeRow.id
        );
        captureDiskBeforeWrite(expectedPath);
        markdownStore.persistNodeToDisk(nodeRow, sqliteStore.getOutgoingEdges(nodeRow.id, { forDisk: true }), { pruneDuplicates: false });
      }
    };
    markPending(newNode);
    markPending(targetNode);
    sqliteStore.logAudit("conflict_contradict", targetNode.id, {
      other_id: newNode.id,
      reason,
    });
    return {
      applied: true,
      relation: "contradicts",
      sourceId: newNode.id,
      targetId: targetNode.id,
    };
  }

  if (relation === "refines") {
    sqliteStore.stmtUpsertEdge.run(newNode.id, targetNode.id, "refines", 1.2, ts);
    sqliteStore.logAudit("conflict_refine", targetNode.id, {
      refined_by: newNode.id,
      reason,
    });
    return {
      applied: true,
      relation: "refines",
      sourceId: newNode.id,
      targetId: targetNode.id,
    };
  }

  return { applied: false, reason: `unsupported_relation:${relation}` };
}
