/**
 * Starfield 2.0 Batch Transaction Journal & Time-Machine Drawer (assets/governance-journal.mjs)
 *
 * Zero-dependency, zero-build native ESM.
 * Security redline: 100% DOM API + textContent rendering; never injects raw HTML strings.
 */

const ACTION_META = {
  all: { label: "全部动作", cls: "" },
  archive: { label: "归档 archive", cls: "gov-act-archive" },
  supersede: { label: "冲突取代 supersede", cls: "gov-act-supersede" },
  merge: { label: "合并 merge", cls: "gov-act-merge" },
  delete: { label: "删除 delete", cls: "gov-act-delete" },
};

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

function safeLayerClass(layer) {
  return String(layer ?? "").replace(/[^a-z0-9_-]/gi, "") || "knowledge";
}

export function initGovernanceJournal(bridge) {
  const { api, toast, fmtTime, refreshStarfield } = bridge;

  let loadSeq = 0;

  const state = {
    open: false,
    loading: false,
    loadError: null,
    limit: 15,
    offset: 0,
    total: 0,
    unrolledTotal: 0,
    action: "",
    onlyUnrolled: false,
    items: [],
    expandedBatches: new Set(),
    confirmingBatchId: null,
    confirmTimer: null,
    inFlightBatches: new Set(),
  };

  const backdrop = el("div", "gov-drawer-backdrop");
  backdrop.id = "gov-journal-backdrop";
  backdrop.setAttribute("aria-hidden", "true");

  const drawer = el("aside", "gov-drawer");
  drawer.setAttribute("role", "dialog");
  drawer.setAttribute("aria-label", "批次事务时光机");

  const header = el("div", "gov-drawer-header");
  const titleGroup = el("div", "gov-drawer-title-group");
  const titleRow = el("div", "gov-drawer-title");
  titleRow.appendChild(el("span", "", "🕒 批次事务时光机"));
  const headerBadge = el("span", "badge b-self", "0");
  titleRow.appendChild(headerBadge);
  titleGroup.appendChild(titleRow);
  titleGroup.appendChild(
    el("div", "gov-drawer-sub", "检视归档 / 合并 / 冲突取代 / 删除的历史事务批次，支持一键原子回滚")
  );
  header.appendChild(titleGroup);

  const headerActions = el("div", "row");
  const refreshBtn = el("button", "sm", "↻ 刷新");
  const closeBtn = el("button", "sm", "关闭");
  headerActions.appendChild(refreshBtn);
  headerActions.appendChild(closeBtn);
  header.appendChild(headerActions);
  drawer.appendChild(header);

  // Filter bar
  const filterBar = el("div", "gov-filter-bar");
  const pillsWrap = el("div", "gov-filter-pills");
  const filterButtons = new Map();
  for (const key of ["all", "archive", "supersede", "merge", "delete"]) {
    const btn = el("button", "gov-filter-pill" + (key === "all" ? " active" : ""), ACTION_META[key].label);
    btn.addEventListener("click", () => {
      clearConfirmState();
      state.action = key === "all" ? "" : key;
      state.offset = 0;
      for (const [k, b] of filterButtons.entries()) {
        b.classList.toggle("active", k === key);
      }
      loadJournal();
    });
    filterButtons.set(key, btn);
    pillsWrap.appendChild(btn);
  }
  filterBar.appendChild(pillsWrap);

  const unrolledLabel = el("label", "gov-check-label");
  const unrolledCheck = document.createElement("input");
  unrolledCheck.type = "checkbox";
  unrolledCheck.addEventListener("change", () => {
    clearConfirmState();
    state.onlyUnrolled = unrolledCheck.checked;
    state.offset = 0;
    loadJournal();
  });
  unrolledLabel.appendChild(unrolledCheck);
  unrolledLabel.appendChild(el("span", "", "仅显示未回滚"));
  filterBar.appendChild(unrolledLabel);
  drawer.appendChild(filterBar);

  const bodyEl = el("div", "gov-drawer-body");
  drawer.appendChild(bodyEl);
  backdrop.appendChild(drawer);
  document.body.appendChild(backdrop);

  function clearConfirmState() {
    clearTimeout(state.confirmTimer);
    state.confirmTimer = null;
    state.confirmingBatchId = null;
  }

  function updateBadges(globalUnrolled) {
    const unrolled = Math.max(0, Number(globalUnrolled) || 0);
    headerBadge.textContent = String(state.total);
    const topCount = document.getElementById("gov-journal-count");
    if (topCount) {
      topCount.textContent = String(unrolled);
      topCount.classList.toggle("hidden", unrolled === 0);
    }
  }

  async function executeRollback(batchId) {
    if (state.inFlightBatches.has(batchId)) return;
    clearConfirmState();
    state.inFlightBatches.add(batchId);
    renderList();
    try {
      const res = await api("/api/governance/rollback", {
        method: "POST",
        body: JSON.stringify({ batchId }),
      });
      state.expandedBatches.delete(batchId);
      const restoredCount = Array.isArray(res.restoredIds) ? res.restoredIds.length : 0;
      toast(`回滚成功：已恢复 ${restoredCount} 个记忆节点（批次 ${batchId}）`);
      await loadJournal();
      await refreshStarfield?.();
      window.__lanxiGovernanceConflicts?.refreshConflicts?.();
    } catch (err) {
      const msg = err?.message || String(err);
      if (/already rolled back/i.test(msg)) {
        toast("该事务批次已被回滚，正在同步最新状态");
      } else {
        toast(`回滚失败：${msg}`);
      }
      await loadJournal();
    } finally {
      state.inFlightBatches.delete(batchId);
      if (state.open) renderList();
    }
  }

  function renderList() {
    bodyEl.textContent = "";

    if (state.loadError) {
      const errBox = el("div", "gov-error-box");
      errBox.appendChild(el("div", "title-sm", "事务日志加载失败"));
      errBox.appendChild(el("div", "muted", state.loadError));
      const retryBtn = el("button", "sm primary", "↻ 重试");
      retryBtn.addEventListener("click", () => loadJournal());
      errBox.appendChild(retryBtn);
      bodyEl.appendChild(errBox);
      return;
    }

    if (state.loading && state.items.length === 0) {
      bodyEl.appendChild(el("div", "gov-empty", "正在加载事务批次历史..."));
      return;
    }

    if (state.items.length === 0) {
      const empty = el("div", "gov-empty");
      empty.appendChild(el("div", "title-sm", "当前筛选条件下暂无事务批次"));
      empty.appendChild(el("div", "muted", "执行归档、冲突取代、知识合并或删除操作后，系统会自动记录可回滚快照。"));
      bodyEl.appendChild(empty);
      return;
    }

    for (const batch of state.items) {
      const card = el("div", "gov-batch-card" + (batch.rolledBack ? " rolled-back" : ""));

      const head = el("div", "gov-card-head");
      const meta = el("div", "gov-pair-meta");
      const actMeta = ACTION_META[batch.action] || { label: batch.action || "batch", cls: "gov-act-archive" };
      meta.appendChild(el("span", `gov-action-badge ${actMeta.cls}`, actMeta.label));
      meta.appendChild(el("span", "", `影响 ${Number(batch.nodeCount || 0)} 个节点`));
      meta.appendChild(el("span", "", `记录于 ${fmtTime(batch.createdAt)}`));
      if (batch.rolledBack) {
        meta.appendChild(el("span", "gov-action-badge gov-status-done", `✓ 已回滚 · ${fmtTime(batch.rolledBackAt)}`));
      }
      head.appendChild(meta);

      const actionWrap = el("div", "gov-actions-group");
      const snaps = Array.isArray(batch.snapshots) ? batch.snapshots : [];
      if (snaps.length > 0) {
        const isExpanded = state.expandedBatches.has(batch.batchId);
        const toggleBtn = el("button", "sm", isExpanded ? "▾ 收起快照" : `▸ 快照预览 (${snaps.length})`);
        toggleBtn.addEventListener("click", () => {
          if (state.expandedBatches.has(batch.batchId)) state.expandedBatches.delete(batch.batchId);
          else state.expandedBatches.add(batch.batchId);
          renderList();
        });
        actionWrap.appendChild(toggleBtn);
      }

      if (!batch.rolledBack) {
        const busy = state.inFlightBatches.has(batch.batchId);
        if (state.confirmingBatchId === batch.batchId && !busy) {
          const confirmBtn = el("button", "sm danger", "⚠ 确认回滚？");
          confirmBtn.addEventListener("click", () => executeRollback(batch.batchId));
          const cancelBtn = el("button", "sm", "取消");
          cancelBtn.addEventListener("click", () => {
            clearConfirmState();
            renderList();
          });
          actionWrap.appendChild(confirmBtn);
          actionWrap.appendChild(cancelBtn);
        } else {
          const rbBtn = el("button", "sm", busy ? "回滚中..." : "↶ 回滚此批次");
          rbBtn.disabled = busy;
          rbBtn.addEventListener("click", () => {
            clearConfirmState();
            state.confirmingBatchId = batch.batchId;
            state.confirmTimer = setTimeout(() => {
              state.confirmingBatchId = null;
              if (state.open) renderList();
            }, 6000);
            renderList();
          });
          actionWrap.appendChild(rbBtn);
        }
      }

      head.appendChild(actionWrap);
      card.appendChild(head);

      card.appendChild(el("div", "gov-batch-id", `Batch: ${batch.batchId}`));

      const nodeIds = Array.isArray(batch.nodeIds) ? batch.nodeIds.filter(Boolean) : [];
      if (nodeIds.length > 0) {
        const tagsRow = el("div", "gov-tags-row");
        for (const nid of nodeIds.slice(0, 12)) {
          tagsRow.appendChild(el("span", "gov-tag", nid));
        }
        if (nodeIds.length > 12) {
          tagsRow.appendChild(el("span", "muted", `+${nodeIds.length - 12} 更多`));
        }
        card.appendChild(tagsRow);
      }

      if (snaps.length > 0 && state.expandedBatches.has(batch.batchId)) {
        const snapList = el("div", "gov-snap-list");
        for (const s of snaps) {
          const item = el("div", "gov-snap-item");
          const itemHead = el("div", "gov-side-meta");
          itemHead.appendChild(el("strong", "", s.title || s.nodeId));
          if (s.layer) itemHead.appendChild(el("span", `badge b-${safeLayerClass(s.layer)}`, s.layer));
          itemHead.appendChild(el("span", "", `状态: ${s.lifecycle_state || "active"}`));
          itemHead.appendChild(el("span", "", `出边: ${Number(s.edgeCount || 0)}`));
          item.appendChild(itemHead);
          if (s.preview) {
            item.appendChild(el("div", "gov-snap-preview", s.preview));
          }
          snapList.appendChild(item);
        }
        card.appendChild(snapList);
      }

      bodyEl.appendChild(card);
    }

    if (state.total > state.limit) {
      const pager = el("div", "gov-pager");
      const start = state.offset + 1;
      const end = Math.min(state.total, state.offset + state.items.length);
      pager.appendChild(el("span", "", `显示第 ${start}–${end} 批 / 共 ${state.total} 批`));

      const nav = el("div", "row");
      const prevBtn = el("button", "sm", "← 上一页");
      prevBtn.disabled = state.offset <= 0;
      prevBtn.addEventListener("click", () => {
        clearConfirmState();
        state.offset = Math.max(0, state.offset - state.limit);
        loadJournal();
      });

      const nextBtn = el("button", "sm", "下一页 →");
      nextBtn.disabled = state.offset + state.limit >= state.total;
      nextBtn.addEventListener("click", () => {
        clearConfirmState();
        state.offset += state.limit;
        loadJournal();
      });

      nav.appendChild(prevBtn);
      nav.appendChild(nextBtn);
      pager.appendChild(nav);
      bodyEl.appendChild(pager);
    }
  }

  async function loadJournal() {
    const seq = ++loadSeq;
    state.loading = true;
    state.loadError = null;
    if (state.open) renderList();
    try {
      const qs = new URLSearchParams({
        limit: String(state.limit),
        offset: String(state.offset),
      });
      if (state.action) qs.set("action", state.action);
      if (state.onlyUnrolled) qs.set("onlyUnrolled", "1");

      let data = await api(`/api/governance/journal?${qs.toString()}`);
      if (seq !== loadSeq) return;

      let total = Number(data.total || 0);
      let items = Array.isArray(data.items) ? data.items : [];
      if (state.offset > 0 && items.length === 0 && total > 0) {
        state.offset = Math.max(0, Math.floor((total - 1) / state.limit) * state.limit);
        qs.set("offset", String(state.offset));
        const retry = await api(`/api/governance/journal?${qs.toString()}`);
        if (seq !== loadSeq) return;
        data = retry;
        total = Number(retry.total || 0);
        items = Array.isArray(retry.items) ? retry.items : [];
      }

      state.total = total;
      state.unrolledTotal = Number(data.unrolledTotal ?? (state.onlyUnrolled ? total : 0));
      state.items = items;
      updateBadges(state.unrolledTotal);
    } catch (err) {
      if (seq !== loadSeq) return;
      state.loadError = err?.message || String(err);
      state.items = [];
      if (state.open) toast(`加载事务日志失败：${state.loadError}`);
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
    loadJournal();
  }

  function closeDrawer() {
    state.open = false;
    clearConfirmState();
    backdrop.classList.remove("open");
    backdrop.setAttribute("aria-hidden", "true");
  }

  refreshBtn.addEventListener("click", () => loadJournal());
  closeBtn.addEventListener("click", closeDrawer);
  backdrop.addEventListener("click", (e) => {
    if (e.target === backdrop) closeDrawer();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && state.open) closeDrawer();
  });

  const topBtn = document.getElementById("gov-journal-btn");
  if (topBtn) {
    topBtn.addEventListener("click", openDrawer);
  }

  // Initial silent poll for unrolled badge
  loadJournal();

  return {
    openDrawer,
    closeDrawer,
    refreshJournal: loadJournal,
  };
}
