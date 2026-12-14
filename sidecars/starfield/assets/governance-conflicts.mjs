/**
 * Starfield 2.0 Bidirectional Conflict Resolution Workbench (assets/governance-conflicts.mjs)
 *
 * Zero-dependency, zero-build native ESM.
 * Security redline: 100% DOM API + textContent rendering; never injects raw HTML strings.
 */

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

function formatValidityRange(node, fmtTime) {
  const from = node?.valid_from ? fmtTime(node.valid_from) : "--";
  const until = node?.valid_until ? fmtTime(node.valid_until) : "生效中";
  return `${from} → ${until}`;
}

function buildSidePanel(sideLabel, node, fmtTime) {
  const panel = el("div", "gov-side-panel");

  const head = el("div", "gov-side-head");
  const titleWrap = el("div", "stack");
  titleWrap.style.gap = "2px";
  titleWrap.appendChild(el("div", "gov-side-title", `${sideLabel} · ${node.title || node.id}`));
  titleWrap.appendChild(el("div", "gov-side-id", node.id));
  head.appendChild(titleWrap);

  const safeLayer = String(node.layer ?? "knowledge").replace(/[^a-z0-9_-]/gi, "") || "knowledge";
  const layerBadge = el("span", `badge b-${safeLayer}`, node.layer || "knowledge");
  head.appendChild(layerBadge);
  panel.appendChild(head);

  const meta = el("div", "gov-side-meta");
  const confPct = Math.round(Number(node.confidence ?? 0.6) * 100);
  const impPct = Math.round(Number(node.importance ?? 0.5) * 100);
  meta.appendChild(el("span", "", `置信 ${confPct}%`));
  meta.appendChild(el("span", "", `重要度 ${impPct}%`));
  meta.appendChild(el("span", "", `时态: ${formatValidityRange(node, fmtTime)}`));

  const remCount = Number(node.remainingConflicts || 0);
  if (remCount >= 2) {
    meta.appendChild(
      el("span", "gov-multi-conflict-badge", `⚠ 多重冲突 (${remCount} 条)`)
    );
  }
  panel.appendChild(meta);

  const tags = Array.isArray(node.tags) ? node.tags.filter(Boolean) : [];
  if (tags.length > 0) {
    const tagsRow = el("div", "gov-tags-row");
    for (const t of tags.slice(0, 8)) {
      tagsRow.appendChild(el("span", "gov-tag", `#${t}`));
    }
    panel.appendChild(tagsRow);
  }

  const bodyText = String(node.body || node.abstract || "").trim() || "(无正文内容)";
  panel.appendChild(el("pre", "gov-body-pre", bodyText));

  return panel;
}

export function initGovernanceConflicts(bridge) {
  const {
    api,
    toast,
    fmtTime,
    highlightConflictPair,
    clearConflictHighlight,
    refreshStarfield,
  } = bridge;

  const state = {
    open: false,
    loading: false,
    loadError: null,
    limit: 10,
    offset: 0,
    total: 0,
    items: [],
    focusedPairId: null,
    undoTimer: null,
    lastBatchId: null,
    inFlightPairs: new Set(),
    isRollingBack: false,
  };

  // Mount drawer DOM once via safe DOM API
  const backdrop = el("div", "gov-drawer-backdrop");
  backdrop.id = "gov-conflicts-backdrop";
  backdrop.setAttribute("aria-hidden", "true");

  const drawer = el("aside", "gov-drawer");
  drawer.setAttribute("role", "dialog");
  drawer.setAttribute("aria-label", "双向冲突裁决工作台");

  const header = el("div", "gov-drawer-header");
  const titleGroup = el("div", "gov-drawer-title-group");
  const titleRow = el("div", "gov-drawer-title");
  titleRow.appendChild(el("span", "", "⚖ 双向冲突裁决工作台"));
  const headerBadge = el("span", "badge b-unresolved", "0");
  titleRow.appendChild(headerBadge);
  titleGroup.appendChild(titleRow);
  titleGroup.appendChild(
    el("div", "gov-drawer-sub", "并排对比冲突记忆，选择保留主节点（supersede）或忽略误报（dismiss）")
  );
  header.appendChild(titleGroup);

  const headerActions = el("div", "row");
  const refreshBtn = el("button", "sm", "↻ 刷新");
  const closeBtn = el("button", "sm", "关闭");
  headerActions.appendChild(refreshBtn);
  headerActions.appendChild(closeBtn);
  header.appendChild(headerActions);
  drawer.appendChild(header);

  const bodyEl = el("div", "gov-drawer-body");
  drawer.appendChild(bodyEl);
  backdrop.appendChild(drawer);
  document.body.appendChild(backdrop);

  // Mount quick-undo toast (only shown when journalBatchId is returned)
  const undoToast = el("div", "gov-undo-toast");
  const undoMsg = el("div", "gov-undo-msg", "");
  const undoBtn = el("button", "sm primary", "↶ 快捷撤销");
  const undoCloseBtn = el("button", "sm", "×");
  undoToast.appendChild(undoMsg);
  undoToast.appendChild(undoBtn);
  undoToast.appendChild(undoCloseBtn);
  document.body.appendChild(undoToast);

  function hideUndoToast() {
    clearTimeout(state.undoTimer);
    state.undoTimer = null;
    state.lastBatchId = null;
    undoToast.classList.remove("show");
  }

  function showUndoToast(message, batchId) {
    if (!batchId) {
      toast(message);
      return;
    }
    clearTimeout(state.undoTimer);
    state.lastBatchId = batchId;
    undoMsg.textContent = message;
    undoBtn.disabled = false;
    undoBtn.textContent = "↶ 快捷撤销";
    undoToast.classList.add("show");
    state.undoTimer = setTimeout(() => {
      hideUndoToast();
    }, 9000);
  }

  function updateBadges(total) {
    const count = Math.max(0, Number(total) || 0);
    headerBadge.textContent = String(count);
    const topBtn = document.getElementById("gov-conflict-btn");
    const topCount = document.getElementById("gov-conflict-count");
    if (topCount) {
      topCount.textContent = String(count);
      topCount.classList.toggle("hidden", count === 0);
    }
    if (topBtn) topBtn.classList.toggle("has-conflicts", count > 0);
  }

  async function runResolve(pair, keepId, targetId, action, buttonsToDisable) {
    if (state.inFlightPairs.has(pair.pairId) || state.isRollingBack) return;
    state.inFlightPairs.add(pair.pairId);
    for (const b of buttonsToDisable) b.disabled = true;
    try {
      const res = await api("/api/governance/conflicts/resolve", {
        method: "POST",
        body: JSON.stringify({
          keepId,
          targetId,
          action,
          reason: action === "dismiss" ? "starfield_ui_dismiss" : "starfield_ui_supersede",
        }),
      });
      if (state.focusedPairId === pair.pairId) {
        state.focusedPairId = null;
        clearConflictHighlight?.();
      }
      await loadConflicts();
      await refreshStarfield?.();
      window.__lanxiGovernanceJournal?.refreshJournal?.();

      if (res.journalBatchId) {
        showUndoToast(`已裁决并保留 ${keepId}（已写入事务快照）`, res.journalBatchId);
      } else {
        toast(`已忽略冲突对（${pair.nodeA.id} ↔ ${pair.nodeB.id}）`);
      }
    } catch (err) {
      toast(`裁决失败：${err.message || err}`);
      for (const b of buttonsToDisable) b.disabled = false;
    } finally {
      state.inFlightPairs.delete(pair.pairId);
    }
  }

  function renderList() {
    bodyEl.textContent = "";

    if (state.loadError) {
      const errBox = el("div", "gov-error-box");
      errBox.appendChild(el("div", "title-sm", "冲突列表加载失败"));
      errBox.appendChild(el("div", "muted", state.loadError));
      const retryBtn = el("button", "sm primary", "↻ 重试");
      retryBtn.addEventListener("click", () => loadConflicts());
      errBox.appendChild(retryBtn);
      bodyEl.appendChild(errBox);
      return;
    }

    if (state.loading && state.items.length === 0) {
      bodyEl.appendChild(el("div", "gov-empty", "正在加载待裁决冲突..."));
      return;
    }

    if (state.items.length === 0) {
      const empty = el("div", "gov-empty");
      empty.appendChild(el("div", "title-sm", "当前没有待裁决的记忆冲突"));
      empty.appendChild(el("div", "muted", "记忆星海保持自洽，如有新写入触发 contradicts 关系会自动汇聚在此。"));
      bodyEl.appendChild(empty);
      return;
    }

    for (const pair of state.items) {
      const card = el("div", "gov-conflict-card");
      if (state.focusedPairId === pair.pairId) card.classList.add("focused");

      const cardHead = el("div", "gov-card-head");
      const meta = el("div", "gov-pair-meta");
      meta.appendChild(el("span", "badge b-unresolved", "⚡ contradicts"));
      meta.appendChild(el("span", "", `发现于 ${fmtTime(pair.createdAt)}`));
      const remA = Number(pair.nodeA?.remainingConflicts || 0);
      const remB = Number(pair.nodeB?.remainingConflicts || 0);
      if (remA >= 2 || remB >= 2) {
        meta.appendChild(el("span", "gov-multi-conflict-badge", "含三角/多重冲突节点"));
      }
      cardHead.appendChild(meta);

      const focusBtn = el("button", "sm", "✦ 在星海高亮");
      focusBtn.addEventListener("click", () => {
        state.focusedPairId = pair.pairId;
        highlightConflictPair?.(pair.nodeA.id, pair.nodeB.id);
        renderList();
        toast(`已在星海高亮冲突边：${pair.nodeA.title || pair.nodeA.id} ⚡ ${pair.nodeB.title || pair.nodeB.id}`);
      });
      cardHead.appendChild(focusBtn);
      card.appendChild(cardHead);

      const grid = el("div", "gov-side-grid");
      grid.appendChild(buildSidePanel("左侧 A", pair.nodeA, fmtTime));
      grid.appendChild(buildSidePanel("右侧 B", pair.nodeB, fmtTime));
      card.appendChild(grid);

      const actionsBar = el("div", "gov-actions-bar");
      const leftGroup = el("div", "gov-actions-group");
      const rightGroup = el("div", "gov-actions-group");

      const keepABtn = el("button", "sm primary", "✓ 保留左侧 A（取代 B）");
      const keepBBtn = el("button", "sm primary", "✓ 保留右侧 B（取代 A）");
      const dismissBtn = el("button", "sm", "忽略冲突（Dismiss）");
      const allBtns = [keepABtn, keepBBtn, dismissBtn, focusBtn];

      keepABtn.addEventListener("click", () => runResolve(pair, pair.nodeA.id, pair.nodeB.id, "supersede", allBtns));
      keepBBtn.addEventListener("click", () => runResolve(pair, pair.nodeB.id, pair.nodeA.id, "supersede", allBtns));
      dismissBtn.addEventListener("click", () => runResolve(pair, pair.nodeA.id, pair.nodeB.id, "dismiss", allBtns));

      leftGroup.appendChild(keepABtn);
      leftGroup.appendChild(keepBBtn);
      rightGroup.appendChild(dismissBtn);
      actionsBar.appendChild(leftGroup);
      actionsBar.appendChild(rightGroup);
      card.appendChild(actionsBar);

      bodyEl.appendChild(card);
    }

    if (state.total > state.limit) {
      const pager = el("div", "gov-pager");
      const start = state.offset + 1;
      const end = Math.min(state.total, state.offset + state.items.length);
      pager.appendChild(el("span", "", `显示第 ${start}–${end} 条 / 共 ${state.total} 对冲突`));

      const nav = el("div", "row");
      const prevBtn = el("button", "sm", "← 上一页");
      prevBtn.disabled = state.offset <= 0;
      prevBtn.addEventListener("click", () => {
        state.offset = Math.max(0, state.offset - state.limit);
        loadConflicts();
      });

      const nextBtn = el("button", "sm", "下一页 →");
      nextBtn.disabled = state.offset + state.limit >= state.total;
      nextBtn.addEventListener("click", () => {
        state.offset += state.limit;
        loadConflicts();
      });

      nav.appendChild(prevBtn);
      nav.appendChild(nextBtn);
      pager.appendChild(nav);
      bodyEl.appendChild(pager);
    }
  }

  let loadSeq = 0;

  async function loadConflicts() {
    const seq = ++loadSeq;
    state.loading = true;
    state.loadError = null;
    if (state.open) renderList();
    try {
      const data = await api(`/api/governance/conflicts?limit=${state.limit}&offset=${state.offset}`);
      if (seq !== loadSeq) return;
      let total = Number(data.total || 0);
      let items = Array.isArray(data.items) ? data.items : [];
      if (state.offset > 0 && items.length === 0 && total > 0) {
        state.offset = Math.max(0, Math.floor((total - 1) / state.limit) * state.limit);
        const retry = await api(`/api/governance/conflicts?limit=${state.limit}&offset=${state.offset}`);
        if (seq !== loadSeq) return;
        total = Number(retry.total || 0);
        items = Array.isArray(retry.items) ? retry.items : [];
      }
      state.total = total;
      state.items = items;
      updateBadges(state.total);
    } catch (err) {
      if (seq !== loadSeq) return;
      state.loadError = err?.message || String(err);
      state.items = [];
      if (state.open) toast(`加载冲突列表失败：${state.loadError}`);
    } finally {
      if (seq === loadSeq) {
        state.loading = false;
        if (state.open) renderList();
      }
    }
  }

  function openDrawer() {
    state.open = true;
    backdrop.classList.add("open");
    backdrop.setAttribute("aria-hidden", "false");
    loadConflicts();
  }

  function closeDrawer() {
    state.open = false;
    state.focusedPairId = null;
    clearConflictHighlight?.();
    backdrop.classList.remove("open");
    backdrop.setAttribute("aria-hidden", "true");
  }

  undoBtn.addEventListener("click", async () => {
    const bid = state.lastBatchId;
    if (!bid || state.isRollingBack) return;
    clearTimeout(state.undoTimer);
    state.undoTimer = null;
    state.isRollingBack = true;
    undoBtn.disabled = true;
    undoBtn.textContent = "撤销中...";
    try {
      await api("/api/governance/rollback", {
        method: "POST",
        body: JSON.stringify({ batchId: bid }),
      });
      hideUndoToast();
      await loadConflicts();
      await refreshStarfield?.();
      window.__lanxiGovernanceJournal?.refreshJournal?.();
      toast("已撤销刚才的冲突裁决，双方节点与冲突边已还原");
    } catch (err) {
      hideUndoToast();
      toast(`撤销失败：${err.message || err}`);
      await loadConflicts();
    } finally {
      state.isRollingBack = false;
    }
  });

  undoCloseBtn.addEventListener("click", hideUndoToast);
  refreshBtn.addEventListener("click", () => loadConflicts());
  closeBtn.addEventListener("click", closeDrawer);
  backdrop.addEventListener("click", (e) => {
    if (e.target === backdrop) closeDrawer();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && state.open) closeDrawer();
  });

  const topBtn = document.getElementById("gov-conflict-btn");
  if (topBtn) {
    topBtn.addEventListener("click", openDrawer);
  }

  // Initial silent badge poll
  loadConflicts();

  return {
    openDrawer,
    closeDrawer,
    refreshConflicts: loadConflicts,
  };
}
