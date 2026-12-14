/**
 * Starfield 2.0 4-Way RRF Recall Inspector & asOf Bitemporal Slicer (assets/governance-inspector.mjs)
 *
 * Zero-dependency, zero-build native ESM.
 * Security redline: 100% DOM API + textContent rendering; never injects raw HTML strings.
 * Read-only guarantee: calls POST /api/governance/recall-debug which forces touch=false.
 */

const RRF_K = 60;

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

function safeLayerClass(layer) {
  return String(layer ?? "").replace(/[^a-z0-9_-]/gi, "") || "knowledge";
}

function computeChannelShares(rrfDebug) {
  const w = rrfDebug?.weights || { lexical: 0.35, graph: 0.25, recency: 0.2, vector: 0.2 };
  const ch = rrfDebug?.channels || {};
  const vecUsed = Boolean(rrfDebug?.vectorUsed);

  const cLex = ch.lexical?.rank ? Number(w.lexical || 0) / (RRF_K + Number(ch.lexical.rank)) : 0;
  const cGraph = ch.graph?.rank ? Number(w.graph || 0) / (RRF_K + Number(ch.graph.rank)) : 0;
  const cRec = ch.recency?.rank ? Number(w.recency || 0) / (RRF_K + Number(ch.recency.rank)) : 0;
  const cVec = vecUsed && ch.vector?.rank ? Number(w.vector || 0) / (RRF_K + Number(ch.vector.rank)) : 0;
  const sum = cLex + cGraph + cRec + cVec || 1;

  return {
    lexical: {
      contrib: cLex,
      pct: (cLex / sum) * 100,
      rank: ch.lexical?.rank ?? null,
      detail: ch.lexical?.rank != null ? `BM25 ${Number(ch.lexical?.rawScore ?? 0).toFixed(2)}` : "未入 Top-K",
    },
    graph: {
      contrib: cGraph,
      pct: (cGraph / sum) * 100,
      rank: ch.graph?.rank ?? null,
      detail: ch.graph?.rank != null ? `边权 ${Number(ch.graph?.edgeScore ?? 0).toFixed(2)}` : "未入 Top-K",
    },
    recency: {
      contrib: cRec,
      pct: (cRec / sum) * 100,
      rank: ch.recency?.rank ?? null,
      detail: ch.recency?.rank != null ? `保持 ${Math.round(Number(ch.recency?.retention ?? 0) * 100)}%` : "未入 Top-K",
    },
    vector: {
      contrib: cVec,
      pct: (cVec / sum) * 100,
      rank: ch.vector?.rank ?? null,
      detail: !vecUsed ? "未启用" : (ch.vector?.rank != null ? `余弦 ${Number(ch.vector?.similarity ?? 0).toFixed(3)}` : "未入 Top-K"),
    },
  };
}

export function initGovernanceInspector(bridge) {
  const { api, toast, fmtTime, focusStarNode } = bridge;

  let searchSeq = 0;

  const state = {
    open: false,
    loading: false,
    error: null,
    query: "",
    limit: 10,
    asOfSec: null,
    includeHistorical: false,
    vectorBackend: null,
    items: [],
    hasRun: false,
    elapsedMs: 0,
  };

  const backdrop = el("div", "gov-drawer-backdrop");
  backdrop.id = "gov-inspector-backdrop";
  backdrop.setAttribute("aria-hidden", "true");

  const drawer = el("aside", "gov-drawer");
  drawer.setAttribute("role", "dialog");
  drawer.setAttribute("aria-label", "4 路 RRF 召回透视镜");

  const header = el("div", "gov-drawer-header");
  const titleGroup = el("div", "gov-drawer-title-group");
  const titleRow = el("div", "gov-drawer-title");
  titleRow.appendChild(el("span", "", "🔬 4 路 RRF 召回透视镜"));
  titleRow.appendChild(el("span", "badge b-structural", "touch: false 只读"));
  titleGroup.appendChild(titleRow);
  titleGroup.appendChild(
    el("div", "gov-drawer-sub", "透视 FTS5 BM25 / 图谱 1-Hop / 潮汐时近性 / 向量 4 路打分与 asOf 双时态切片")
  );
  header.appendChild(titleGroup);

  const closeBtn = el("button", "sm", "关闭");
  header.appendChild(closeBtn);
  drawer.appendChild(header);

  // Controls
  const controls = el("div", "gov-inspector-controls");

  const queryRow = el("div", "gov-inspector-query-row");
  const queryInput = document.createElement("input");
  queryInput.type = "text";
  queryInput.placeholder = "输入检索词（支持中文 / 代码标识符，如 SQLite Schema v4）...";
  const limitSelect = document.createElement("select");
  limitSelect.style.width = "88px";
  for (const n of [5, 10, 20, 30]) {
    const opt = document.createElement("option");
    opt.value = String(n);
    opt.textContent = `Top ${n}`;
    if (n === 10) opt.selected = true;
    limitSelect.appendChild(opt);
  }
  const runBtn = el("button", "sm primary", "🔍 透视召回");
  queryRow.appendChild(queryInput);
  queryRow.appendChild(limitSelect);
  queryRow.appendChild(runBtn);
  controls.appendChild(queryRow);

  const temporalRow = el("div", "gov-inspector-temporal-row");
  const asOfGroup = el("div", "row");
  asOfGroup.appendChild(el("span", "muted", "asOf 时态切片:"));
  const asOfInput = document.createElement("input");
  asOfInput.type = "datetime-local";
  asOfInput.title = "选择历史时间点（自动转为 Unix 秒级时间戳过滤有效区间）";
  const clearAsOfBtn = el("button", "sm", "回到当前");
  asOfGroup.appendChild(asOfInput);
  asOfGroup.appendChild(clearAsOfBtn);
  temporalRow.appendChild(asOfGroup);

  const histLabel = el("label", "gov-check-label");
  const histCheck = document.createElement("input");
  histCheck.type = "checkbox";
  histLabel.appendChild(histCheck);
  histLabel.appendChild(el("span", "", "包含已取代/历史节点 (includeHistorical)"));
  temporalRow.appendChild(histLabel);
  controls.appendChild(temporalRow);

  const statusBar = el("div", "gov-inspector-status-bar");
  const backendStatusEl = el("span", "", "向量后端: 待查询");
  const timingEl = el("span", "", "");
  statusBar.appendChild(backendStatusEl);
  statusBar.appendChild(timingEl);
  controls.appendChild(statusBar);

  drawer.appendChild(controls);

  const bodyEl = el("div", "gov-drawer-body");
  drawer.appendChild(bodyEl);
  backdrop.appendChild(drawer);
  document.body.appendChild(backdrop);

  function updateStatusBar() {
    const vb = state.vectorBackend;
    if (!vb) {
      backendStatusEl.textContent = "向量后端: 待查询";
    } else if (vb.degraded) {
      const reason = vb.degradedReason || vb.fallbackReason || "fallback";
      backendStatusEl.textContent = `向量后端: ${vb.backend}（已降级: ${reason}）`;
    } else {
      backendStatusEl.textContent = `向量后端: ${vb.backend}`;
    }

    if (state.hasRun && !state.error && !state.loading) {
      const asOfNote = state.asOfSec ? ` · asOf ${fmtTime(state.asOfSec)}` : " · 当前时刻";
      timingEl.textContent = `命中 ${state.items.length} 条 · ${state.elapsedMs}ms${asOfNote}`;
    } else {
      timingEl.textContent = "";
    }
  }

  function renderResults() {
    updateStatusBar();
    bodyEl.textContent = "";

    if (state.error) {
      const errBox = el("div", "gov-error-box");
      errBox.appendChild(el("div", "title-sm", "召回透视请求失败"));
      errBox.appendChild(el("div", "muted", state.error));
      const retryBtn = el("button", "sm primary", "↻ 重试");
      retryBtn.addEventListener("click", () => runDebugRecall());
      errBox.appendChild(retryBtn);
      bodyEl.appendChild(errBox);
      return;
    }

    if (state.loading) {
      bodyEl.appendChild(el("div", "gov-empty", "正在执行 4 路 RRF 只读透视召回..."));
      return;
    }

    if (!state.hasRun) {
      const empty = el("div", "gov-empty");
      empty.appendChild(el("div", "title-sm", "输入检索词开始 4 路 RRF 透视"));
      empty.appendChild(
        el("div", "muted", "支持同时指定 asOf 历史时间点与 includeHistorical，全程 touch: false 不修改节点访问计数。")
      );
      bodyEl.appendChild(empty);
      return;
    }

    if (state.items.length === 0) {
      const empty = el("div", "gov-empty");
      empty.appendChild(el("div", "title-sm", "当前查询与时态条件下未命中记忆"));
      empty.appendChild(el("div", "muted", "可尝试放宽关键词、清空 asOf 时间切片或勾选包含历史节点。"));
      bodyEl.appendChild(empty);
      return;
    }

    state.items.forEach((item, idx) => {
      const isSuperseded = Boolean(item.superseded_by);
      const card = el("div", "gov-rrf-card" + (isSuperseded ? " gov-ghost-card" : ""));

      const head = el("div", "gov-card-head");
      const leftMeta = el("div", "gov-pair-meta");
      leftMeta.appendChild(el("span", "gov-rrf-rank", `#${idx + 1}`));
      leftMeta.appendChild(el("strong", "", item.title || item.id));
      leftMeta.appendChild(el("span", `badge b-${safeLayerClass(item.layer)}`, item.layer || "knowledge"));
      if (isSuperseded) {
        leftMeta.appendChild(el("span", "gov-multi-conflict-badge", `👻 已取代 → ${item.superseded_by}`));
      }
      if (item.lifecycle_state && item.lifecycle_state !== "active") {
        leftMeta.appendChild(el("span", "badge b-episodic", item.lifecycle_state));
      }
      head.appendChild(leftMeta);

      const rightMeta = el("div", "row");
      const rrfScore = item.rrfDebug?.rrfScore ?? item.score ?? 0;
      rightMeta.appendChild(el("span", "badge b-self", `RRF ${Number(rrfScore).toFixed(4)}`));
      const locateBtn = el("button", "sm", "✦ 定位星点");
      locateBtn.addEventListener("click", () => {
        const focused = Boolean(focusStarNode?.(item.id));
        if (focused) {
          closeDrawer();
          toast(`已在星海定位：${item.title || item.id}`);
        } else {
          toast("该节点当前不在星海画布中（可能为已取代或归档的历史节点）");
        }
      });
      rightMeta.appendChild(locateBtn);
      head.appendChild(rightMeta);
      card.appendChild(head);

      const subMeta = el("div", "gov-side-meta");
      subMeta.appendChild(el("span", "gov-side-id", item.id));
      const vFrom = item.valid_from ? fmtTime(item.valid_from) : "--";
      const vUntil = item.valid_until ? fmtTime(item.valid_until) : "生效中";
      subMeta.appendChild(el("span", "", `时态: ${vFrom} → ${vUntil}`));
      subMeta.appendChild(el("span", "", `访问计数: ${Number(item.access_count || 0)}`));
      if (item.rrfDebug?.projectWeight && item.rrfDebug.projectWeight > 1) {
        subMeta.appendChild(el("span", "", `项目加权 ×${item.rrfDebug.projectWeight}`));
      }
      card.appendChild(subMeta);

      // 4-way RRF stacked bar & channel breakdown
      const shares = computeChannelShares(item.rrfDebug);
      const track = el("div", "gov-rrf-bar-track");
      const segDefs = [
        { key: "lexical", cls: "gov-rrf-seg-lex", title: "FTS5 BM25" },
        { key: "graph", cls: "gov-rrf-seg-graph", title: "图谱 1-Hop" },
        { key: "recency", cls: "gov-rrf-seg-rec", title: "潮汐时近性" },
        { key: "vector", cls: "gov-rrf-seg-vec", title: "语义向量" },
      ];
      for (const sd of segDefs) {
        const seg = el("div", sd.cls);
        const pct = shares[sd.key].pct;
        seg.style.width = `${pct.toFixed(1)}%`;
        seg.title = `${sd.title}: ${pct.toFixed(1)}%`;
        track.appendChild(seg);
      }
      card.appendChild(track);

      const legend = el("div", "gov-rrf-legend");
      const chanMeta = [
        { key: "lexical", label: "BM25 词法", dot: "var(--cyan)" },
        { key: "graph", label: "图谱 1-Hop", dot: "var(--indigo)" },
        { key: "recency", label: "潮汐时近", dot: "var(--amber)" },
        { key: "vector", label: "语义向量", dot: "var(--teal)" },
      ];
      for (const cm of chanMeta) {
        const info = shares[cm.key];
        const box = el("div", "gov-rrf-chan");
        const chHead = el("div", "gov-rrf-chan-head");
        const dot = el("span", "gov-rrf-dot");
        dot.style.background = cm.dot;
        chHead.appendChild(dot);
        chHead.appendChild(el("span", "", cm.label));
        box.appendChild(chHead);
        const rankStr = info.rank ? `Rank #${info.rank}` : "未命中";
        box.appendChild(el("div", "", `${rankStr} (${info.pct.toFixed(0)}%)`));
        box.appendChild(el("div", "muted", info.detail));
        legend.appendChild(box);
      }
      card.appendChild(legend);

      const previewText = String(item.abstract || item.body || "").trim();
      if (previewText) {
        card.appendChild(el("div", "gov-snap-preview", previewText.slice(0, 220)));
      }

      bodyEl.appendChild(card);
    });
  }

  async function runDebugRecall() {
    const query = queryInput.value.trim();
    if (!query) {
      if (state.error) {
        state.error = null;
        renderResults();
      }
      toast("请输入检索词");
      queryInput.focus();
      return;
    }
    const seq = ++searchSeq;
    const limit = Number(limitSelect.value) || 10;
    const rawAsOf = asOfInput.value;
    let asOfSec = null;
    if (rawAsOf) {
      const ms = Date.parse(rawAsOf);
      if (Number.isFinite(ms)) asOfSec = Math.floor(ms / 1000);
    }

    state.query = query;
    state.limit = limit;
    state.asOfSec = asOfSec;
    state.includeHistorical = histCheck.checked;
    state.loading = true;
    state.error = null;
    renderResults();

    const t0 = performance.now();
    try {
      const res = await api("/api/governance/recall-debug", {
        method: "POST",
        body: JSON.stringify({
          query,
          limit,
          includeHistorical: state.includeHistorical,
          ...(asOfSec !== null ? { asOf: asOfSec } : {}),
        }),
      });
      if (seq !== searchSeq) return;
      state.items = Array.isArray(res.items) ? res.items : [];
      state.vectorBackend = res.vectorBackend || null;
      state.elapsedMs = Math.max(1, Math.round(performance.now() - t0));
      state.hasRun = true;
    } catch (err) {
      if (seq !== searchSeq) return;
      state.error = err?.message || String(err);
      state.items = [];
    } finally {
      if (seq === searchSeq) {
        state.loading = false;
        renderResults();
      }
    }
  }

  function openDrawer() {
    state.open = true;
    backdrop.classList.add("open");
    backdrop.setAttribute("aria-hidden", "false");
    renderResults();
    setTimeout(() => queryInput.focus(), 60);
  }

  function closeDrawer() {
    state.open = false;
    backdrop.classList.remove("open");
    backdrop.setAttribute("aria-hidden", "true");
  }

  runBtn.addEventListener("click", runDebugRecall);
  queryInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") runDebugRecall();
  });
  clearAsOfBtn.addEventListener("click", () => {
    asOfInput.value = "";
    state.asOfSec = null;
    if (state.hasRun && queryInput.value.trim()) runDebugRecall();
    else updateStatusBar();
  });
  limitSelect.addEventListener("change", () => {
    if (state.hasRun && queryInput.value.trim()) runDebugRecall();
  });
  histCheck.addEventListener("change", () => {
    if (state.hasRun && queryInput.value.trim()) runDebugRecall();
  });
  asOfInput.addEventListener("change", () => {
    if (state.hasRun && queryInput.value.trim()) runDebugRecall();
  });

  closeBtn.addEventListener("click", closeDrawer);
  backdrop.addEventListener("click", (e) => {
    if (e.target === backdrop) closeDrawer();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && state.open) closeDrawer();
  });

  const topBtn = document.getElementById("gov-inspector-btn");
  if (topBtn) {
    topBtn.addEventListener("click", openDrawer);
  }

  return {
    openDrawer,
    closeDrawer,
    runDebugRecall,
  };
}
