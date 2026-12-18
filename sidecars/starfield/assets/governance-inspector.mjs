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

  const cLex = rrfDebug?.contributions?.lexical ?? (ch.lexical?.rank ? Number(w.lexical || 0) / (RRF_K + Number(ch.lexical.rank)) : 0);
  const cGraph = rrfDebug?.contributions?.graph ?? (ch.graph?.rank ? Number(w.graph || 0) / (RRF_K + Number(ch.graph.rank)) : 0);
  const cRec = rrfDebug?.contributions?.recency ?? (ch.recency?.rank ? Number(w.recency || 0) / (RRF_K + Number(ch.recency.rank)) : 0);
  const cVec = rrfDebug?.contributions?.vector ?? (vecUsed && ch.vector?.rank ? Number(w.vector || 0) / (RRF_K + Number(ch.vector.rank)) : 0);
  const sum = cLex + cGraph + cRec + cVec || 1;

  return {
    lexical: {
      contrib: cLex,
      pct: (cLex / sum) * 100,
      rank: rrfDebug?.assist?.used ? rrfDebug.assist.rank : ch.lexical?.rank ?? null,
      detail: rrfDebug?.assist?.used ? `本地辅助 ×${rrfDebug.assist.weight}`
        : ch.lexical?.rank != null ? `BM25 ${Number(ch.lexical?.rawScore ?? 0).toFixed(2)}` : "未入 Top-K",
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
    literal: false,
    limit: 10,
    asOfSec: null,
    includeHistorical: false,
    vectorBackend: null,
    evidence: null,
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
  titleRow.appendChild(el("span", "badge b-structural", "只读"));
  titleGroup.appendChild(titleRow);
  titleGroup.appendChild(
    el("div", "gov-drawer-sub", "查看片段、来源和排序依据。检索不会增加记忆的访问次数。")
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
  queryInput.setAttribute("aria-label", "检索词");
  queryInput.placeholder = "输入检索词（支持中文 / 代码标识符，如 SQLite Schema v4）...";
  const limitSelect = document.createElement("select");
  limitSelect.style.width = "88px";
  limitSelect.setAttribute("aria-label", "最多显示条数");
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

  const filterRow = el("div", "gov-inspector-query-row");
  const projectInput = el("input");
  projectInput.type = "text";
  projectInput.maxLength = 80;
  projectInput.placeholder = "留空查全部，填写后精确匹配";
  projectInput.setAttribute("aria-label", "限定项目");
  const projectList = el("datalist");
  projectList.id = "gov-known-projects";
  projectInput.setAttribute("list", projectList.id);
  projectInput.addEventListener("focus", () => {
    const names = [...document.querySelectorAll("#briefing-proj option, #org-audit-project option")]
      .map(o => o.value).filter(Boolean);
    projectList.replaceChildren(...[...new Set(names)].map(name => new Option(name, name)));
  });
  const coverage = el("select");
  coverage.setAttribute("aria-label", "结果排序");
  coverage.style.width = "128px";
  coverage.append(new Option("自动平衡", "auto"), new Option("多来源优先", "diverse"), new Option("仅按相关性", "relevance"));
  filterRow.append(el("span", "muted", "项目"), projectInput, projectList, coverage);
  controls.appendChild(filterRow);

  const modeRow = el("div", "gov-inspector-query-row gov-inspector-options");
  const literalLabel = el("label", "gov-check-label");
  const literalCheck = el("input");
  literalCheck.type = "checkbox";
  literalLabel.append(literalCheck, el("span", "", "精确原文"));
  const otherNames = el("input");
  otherNames.type = "text";
  otherNames.setAttribute("aria-label", "临时别称或译名");
  otherNames.placeholder = "可选别称或译名，最多两个，用逗号分隔";
  const literalHint = el("small", "muted", "区分大小写和内部空格，最多 128 字符。仅查本地记忆。");
  const assistLabel = el("label", "gov-check-label");
  const assistCheck = el("input");
  assistCheck.type = "checkbox";
  assistCheck.checked = true;
  assistLabel.title = "按偏好线索和本地中英词表查找。精确原文或填写临时译名时停用。";
  assistLabel.append(assistCheck, el("span", "", "偏好与中英辅助"));
  const syncAssist = () => {
    assistCheck.disabled = literalCheck.checked || Boolean(otherNames.value.trim());
  };
  otherNames.addEventListener("input", syncAssist);
  modeRow.append(literalLabel, assistLabel, otherNames);
  controls.appendChild(modeRow);

  const temporalRow = el("div", "gov-inspector-temporal-row");
  const asOfGroup = el("div", "row");
  asOfGroup.appendChild(el("span", "muted", "查询时点"));
  const asOfInput = document.createElement("input");
  asOfInput.type = "datetime-local";
  asOfInput.setAttribute("aria-label", "查询时点");
  asOfInput.title = "选择历史时间点（自动转为 Unix 秒级时间戳过滤有效区间）";
  const clearAsOfBtn = el("button", "sm", "回到当前");
  asOfGroup.appendChild(asOfInput);
  asOfGroup.appendChild(clearAsOfBtn);
  temporalRow.appendChild(asOfGroup);

  const histLabel = el("label", "gov-check-label");
  const histCheck = document.createElement("input");
  histCheck.type = "checkbox";
  histLabel.appendChild(histCheck);
  histLabel.appendChild(el("span", "", "包含已被取代的记忆"));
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
    if (literalCheck.checked) {
      backendStatusEl.textContent = "本地原文 · 跳过向量和图谱扩展";
    } else if (!vb) {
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
      bodyEl.appendChild(el("div", "gov-empty", state.literal ? "正在本地查找原文…" : "正在检索记忆…"));
      return;
    }

    if (!state.hasRun) {
      const empty = el("div", "gov-empty");
      empty.appendChild(el("div", "title-sm", literalCheck.checked ? "粘贴要查找的原文" : "输入检索词开始 4 路 RRF 透视"));
      empty.appendChild(
        el("div", "muted", "可限定项目，或选择时间点查看当时有效的记忆。")
      );
      bodyEl.appendChild(empty);
      return;
    }

    if (state.items.length === 0) {
      const empty = el("div", "gov-empty");
      empty.appendChild(el("div", "title-sm", "当前查询与时态条件下未命中记忆"));
      empty.appendChild(el("div", "muted", "可尝试缩短关键词、清空项目或切换查询时点。"));
      bodyEl.appendChild(empty);
      return;
    }

    const ev = state.evidence;
    if (ev) {
      const panel = el("div", "gov-evidence");
      panel.setAttribute("role", "status");
      const labels = { SUFFICIENT: "证据充分", PARTIAL: "证据有限", WEAK: "仅间接线索", NONE: "未命中" };
      panel.appendChild(el("strong", "", labels[ev.level] || ev.level));
      if (ev.level !== "SUFFICIENT") panel.appendChild(el("span", "", ev.reason));
      panel.title = "按返回记录的词项、来源和告警评估，不能替代事实核实。";
      const parts = [`直接命中 ${ev.directHitCount} 条`, `支持来源 ${ev.uniqueOrigins} 组`];
      if (ev.totalSubQueries) parts.push(`主题覆盖 ${ev.coveredSubQueries}/${ev.totalSubQueries}`);
      panel.appendChild(el("span", "muted", parts.join(" · ")));
      for (const q of ev.missingSubQueries || []) {
        const retry = el("button", "sm", `单独检索「${q}」`);
        retry.addEventListener("click", () => {
          queryInput.value = q;
          otherNames.value = "";
          syncAssist();
          runDebugRecall();
        });
        panel.appendChild(retry);
      }
      bodyEl.appendChild(panel);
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
      const vUntil = item.valid_until ? fmtTime(item.valid_until) : "未设截止时间";
      subMeta.appendChild(el("span", "", `${vFrom} → ${vUntil}`));
      subMeta.appendChild(el("span", "", `已访问 ${Number(item.access_count || 0)} 次`));
      if (item.rrfDebug?.projectWeight && item.rrfDebug.projectWeight > 1) {
        subMeta.appendChild(el("span", "", `项目加权 ×${item.rrfDebug.projectWeight}`));
      }
      if (item.project) subMeta.appendChild(el("span", "", item.project));
      if (item.rrfDebug?.roleWeight > 1) {
        const role = item.rrfDebug.speaker === "user" ? "用户" : "助手";
        subMeta.appendChild(el("span", "", `${role}发言 ×${item.rrfDebug.roleWeight}`));
      }
      if (item.rrfDebug?.verbatimWeight) subMeta.appendChild(el("span", "", "原文拼写一致"));
      if (item.matchedAlias) subMeta.appendChild(el("span", "", `命中别名「${item.matchedAlias}」`));
      if (item.matchedAlternative) subMeta.appendChild(el("span", "", `临时说法「${item.matchedAlternative}」`));
      if (item.literalField) {
        const label = { title: "标题", body: "正文", tag: "标签", alias: "别名" };
        subMeta.appendChild(el("span", "", `${label[item.literalField] || "原文"}精确命中`));
      }
      if (item.previewLines) {
        const [first, last] = item.previewLines;
        subMeta.appendChild(el("span", "", `正文第 ${first === last ? first : item.previewLines.join("–")} 行`));
      }
      card.appendChild(subMeta);

      if (item.recallHint) {
        const { kind, terms, translated, related, via, partial, caution } = item.recallHint;
        const warning = { constraint: "含限制或否定", past: "过去的偏好", change: "可能有变更" }[caution];
        const source = { preceding: "同会话的前一句", following: "用户后续补充", profile: "个人档案" }[via];
        const label = source || (kind === "translation" ? "中英词表" : kind === "preference" ? "偏好或限制" : "个人相关线索");
        const hints = el("div", "gov-recall-hints");
        hints.title = "辅助线索需核实，不会自动写入偏好或别名。";
        hints.appendChild(el("span", "gov-hint", label));
        if (related) hints.appendChild(el("span", "gov-hint", "相关话题"));
        if (translated) hints.appendChild(el("span", "gov-hint", "中英词表"));
        if (warning || partial) hints.appendChild(el("span", "gov-hint caution", warning || "部分匹配"));
        if (terms?.length) hints.appendChild(el("span", "muted", terms.join("、")));
        card.appendChild(hints);
      }

      const preview = el("div", "gov-focused-preview");
      const ranges = item.rrfDebug?.previewRanges || [];
      const text = (item.previewLines || ranges.length) ? item.preview : item.abstract || item.preview;
      if (ranges.length && text) {
        let offset = 0;
        for (const [start, end] of ranges) {
          preview.append(text.slice(offset, start), el("mark", "", text.slice(start, end)));
          offset = end;
        }
        preview.append(text.slice(offset));
      } else preview.textContent = text || "";
      if (preview.textContent) card.appendChild(preview);
      if (item.previewRange && item.contentHash) {
        const show = el("button", "sm gov-more-text", "展开前后文");
        const passage = el("div", "gov-context");
        passage.hidden = true;
        passage.tabIndex = 0;
        passage.setAttribute("aria-label", "命中原文和前后文");
        show.setAttribute("aria-expanded", "false");
        show.addEventListener("click", async () => {
          if (!passage.hidden) {
            passage.hidden = true;
            preview.hidden = false;
            show.textContent = "展开前后文";
            show.setAttribute("aria-expanded", "false");
            return;
          }
          const [start, end] = item.previewRange;
          const params = new URLSearchParams({ id: item.id, start, end, padding: 320, ifHash: item.contentHash });
          show.disabled = true;
          try {
            const part = await api("/api/memory?" + params);
            const offset = part.range[0];
            passage.replaceChildren(
              (offset ? "…" : "") + part.body.slice(0, start - offset),
              el("mark", "", part.body.slice(start - offset, end - offset)),
              part.body.slice(end - offset) + (part.range[1] < part.bodyLength ? "…" : "")
            );
            preview.hidden = true;
            passage.hidden = false;
            const target = passage.querySelector("mark");
            passage.scrollTop = target.offsetTop - Math.max(0, (passage.clientHeight - target.offsetHeight) / 2);
            show.textContent = "收起前后文";
            show.setAttribute("aria-expanded", "true");
          } catch (error) {
            toast(error.message || "读取原文失败，请重新检索");
          } finally {
            show.disabled = false;
          }
        });
        card.append(passage, show);
      }
      if (item.alerts?.length) card.appendChild(el("div", "gov-recall-alert", item.alerts[0]));

      // Literal matches use a field match + recency, never BM25 or vectors.
      if (item.literalField) {
        bodyEl.appendChild(card);
        return;
      }

      // 4-way RRF stacked bar & channel breakdown
      const shares = computeChannelShares(item.rrfDebug);
      const track = el("div", "gov-rrf-bar-track");
      const segDefs = [
        { key: "lexical", cls: "gov-rrf-seg-lex", title: item.rrfDebug?.assist?.used ? "本地辅助" : "FTS5 BM25" },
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
        { key: "lexical", label: item.rrfDebug?.assist?.used ? "本地辅助" : "BM25 词法", dot: "var(--cyan)" },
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
    const literal = literalCheck.checked;
    const alternatives = literal ? [] : otherNames.value.split(/[,，]/).map(s => s.trim()).filter(Boolean);
    if (literal && query.length > 128) {
      toast("原文检索词请控制在 128 个字符内");
      queryInput.focus();
      return;
    }
    if (alternatives.length > 2 || alternatives.some(v => v.length < 2 || v.length > 96)) {
      toast("最多两种临时说法，每种 2 至 96 个字符");
      otherNames.focus();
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
    state.literal = literal;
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
          literal, alternatives, assist: assistCheck.checked,
          limit,
          project: projectInput.value.trim(),
          strictProject: Boolean(projectInput.value.trim()),
          coverageMode: coverage.value,
          includeHistorical: state.includeHistorical,
          ...(asOfSec !== null ? { asOf: asOfSec } : {}),
        }),
      });
      if (seq !== searchSeq) return;
      state.items = Array.isArray(res.items) ? res.items : [];
      state.evidence = res.evidence || null;
      bodyEl.scrollTop = 0;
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
  literalCheck.addEventListener("change", () => {
    // Do not send the last literal search to an optional vector provider on a mode switch.
    searchSeq++;
    syncAssist();
    modeRow.lastChild.replaceWith(literalCheck.checked ? literalHint : otherNames);
    state.loading = state.hasRun = false;
    state.error = null;
    state.items = [];
    state.evidence = state.vectorBackend = null;
    renderResults();
    queryInput.focus();
  });
  for (const input of [queryInput, projectInput, otherNames]) {
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.isComposing) runDebugRecall();
    });
  }
  assistCheck.addEventListener("change", () => {
    if (state.hasRun && queryInput.value.trim()) runDebugRecall();
  });
  coverage.addEventListener("change", () => {
    if (state.hasRun && queryInput.value.trim()) runDebugRecall();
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
