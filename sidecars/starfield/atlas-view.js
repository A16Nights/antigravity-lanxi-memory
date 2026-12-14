/* 蓝汐 · Project Atlas 视图（独立脚本，避免膨胀 index.html）
 * 挂载：window.LanxiAtlasView = { load, render }
 * 自动复用页面全局 api() / esc() / toast()，缺失时使用本地兜底实现。
 */
(function () {
  "use strict";

  // ---------- 兼容层：不依赖未定义全局变量 ----------
  function getToken() {
    const meta = document.querySelector('meta[name="lanxi-session-token"]');
    return (meta && meta.content) || window.LANXI_SESSION_TOKEN || "";
  }

  function apiFetch(url, opts) {
    if (typeof window.api === "function") return window.api(url, opts);
    opts = Object.assign({}, opts || {});
    const headers = Object.assign({ "Content-Type": "application/json" }, opts.headers || {});
    const token = getToken();
    if (token) {
      headers["X-Codeium-Sidecar-Token"] = token;
      headers["X-Codebay-Sidecar-Token"] = token;
    }
    return fetch(url, Object.assign({}, opts, { headers })).then(async (r) => {
      const data = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(data.error || "HTTP " + r.status);
      return data;
    });
  }

  function escHtml(s) {
    return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }
  const esc = typeof window.esc === "function" ? window.esc : escHtml;

  function showToast(msg) {
    if (typeof window.toast === "function") return window.toast(msg);
    if (typeof window.showToast === "function") return window.showToast(msg);
    let el = document.getElementById("toast");
    if (!el) {
      el = document.createElement("div");
      el.id = "toast";
      el.style.cssText = "position:fixed;bottom:24px;left:50%;transform:translateX(-50%);background:#0b1a2b;color:#e6f0fa;border:1px solid #2b4a70;border-radius:8px;padding:8px 14px;font-size:13px;z-index:9999;opacity:0;transition:opacity .2s";
      document.body.appendChild(el);
    }
    el.textContent = msg;
    el.style.opacity = "1";
    clearTimeout(el._t);
    el._t = setTimeout(() => (el.style.opacity = "0"), 2200);
  }

  function fmtTime(sec) {
    if (!sec) return "--";
    const d = new Date(sec * 1000);
    const p = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  }

  // ---------- 内联样式（只注入一次） ----------
  const STYLE_ID = "lanxi-atlas-styles";
  function injectStyles() {
    if (document.getElementById(STYLE_ID)) return;
    const st = document.createElement("style");
    st.id = STYLE_ID;
    st.textContent = `
#view-atlas .atlas-overview{display:flex;flex-wrap:wrap;gap:10px 14px;align-items:center;justify-content:space-between}
#view-atlas .atlas-title{font-size:15px;font-weight:600;color:var(--text)}
#view-atlas .atlas-sub{font-size:12px;color:var(--muted);margin-top:2px}
#view-atlas .atlas-badges{display:flex;flex-wrap:wrap;gap:6px}
#view-atlas .atlas-badge{display:inline-flex;align-items:center;gap:4px;padding:3px 10px;border-radius:999px;font-size:11.5px;border:1px solid var(--border);background:rgba(14,165,233,0.08);color:var(--text);transition:transform .18s ease,box-shadow .18s ease,border-color .18s ease}
#view-atlas .atlas-badge:hover{transform:translateY(-1px);border-color:var(--border-hi);box-shadow:0 4px 14px rgba(14,165,233,0.18)}
#view-atlas .atlas-badge.warn{border-color:var(--amber);background:rgba(251,191,36,0.1);color:var(--amber)}
#view-atlas .atlas-badge.plugin{border-color:rgba(52,211,153,0.5);background:rgba(52,211,153,0.08)}
#view-atlas .atlas-badge.repo{border-color:rgba(167,139,250,0.5);background:rgba(167,139,250,0.1)}
#view-atlas .atlas-badge.service{border-color:rgba(251,146,60,0.5);background:rgba(251,146,60,0.1)}
#view-atlas .atlas-badge.res{border-color:rgba(56,189,248,0.5);background:rgba(56,189,248,0.08)}
#view-atlas .atlas-badge.repo-entry{border-color:rgba(52,211,153,0.5);background:rgba(52,211,153,0.08)}
#view-atlas .atlas-badge.third{border-color:rgba(148,163,184,0.4);background:rgba(148,163,184,0.08);color:var(--muted)}
#view-atlas .atlas-form-card{border:1px solid var(--border);border-radius:12px;padding:12px 14px;background:rgba(10,20,34,0.35);display:flex;flex-direction:column;gap:10px}
#view-atlas .atlas-form-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:8px 12px}
#view-atlas .atlas-field{display:flex;flex-direction:column;gap:4px}
#view-atlas .atlas-field > label{font-size:11.5px;color:var(--muted)}
#view-atlas .atlas-collapse-wrap{overflow:hidden;max-height:0;opacity:0;transition:max-height .35s ease,opacity .3s ease,margin .3s ease;margin-top:0}
#view-atlas .atlas-collapse-wrap.open{max-height:600px;opacity:1;margin-top:10px}
#view-atlas .atlas-card-actions{display:flex;flex-shrink:0;flex-wrap:wrap;justify-content:flex-end;gap:6px;margin-left:12px}
#view-atlas .atlas-card-actions .atlas-btn{padding:4px 10px;font-size:12px;white-space:nowrap}
#view-atlas .atlas-btn.danger{border-color:rgba(248,113,113,0.6);background:rgba(248,113,113,0.12);color:#f87171}
#view-atlas .atlas-btn.danger:hover:not(:disabled){border-color:#f87171;background:rgba(248,113,113,0.22);box-shadow:0 4px 14px rgba(248,113,113,0.25)}
#view-atlas .atlas-dot{display:inline-block;width:8px;height:8px;border-radius:50%;margin-right:5px;vertical-align:middle}
#view-atlas .atlas-dot.ok{background:#34d399;box-shadow:0 0 6px rgba(52,211,153,0.7)}
#view-atlas .atlas-dot.miss{background:var(--amber);box-shadow:0 0 6px rgba(251,191,36,0.7)}
#view-atlas .atlas-ignored-list{display:flex;flex-direction:column;gap:6px;padding:8px 10px;border:1px dashed var(--border);border-radius:10px;margin-top:8px}
#view-atlas .atlas-actions{display:flex;gap:8px}
#view-atlas .atlas-btn{padding:6px 12px;border-radius:8px;font-size:12.5px;border:1px solid var(--border);background:var(--glass);color:var(--text);cursor:pointer;transition:transform .18s ease,box-shadow .18s ease,border-color .18s ease,background .18s ease}
#view-atlas .atlas-btn:hover:not(:disabled){transform:translateY(-1px);border-color:var(--border-hi);box-shadow:0 4px 14px rgba(14,165,233,0.22)}
#view-atlas .atlas-btn:active:not(:disabled){transform:translateY(0) scale(0.97);box-shadow:none}
#view-atlas .atlas-btn:disabled{opacity:.55;cursor:not-allowed}
#view-atlas .atlas-btn.primary{background:linear-gradient(135deg,#0ea5e9,#2563eb);border-color:transparent;color:#fff}
#view-atlas .atlas-btn.primary:hover:not(:disabled){box-shadow:0 6px 18px rgba(37,99,235,0.4)}
#view-atlas .atlas-input{flex:1;min-width:220px;padding:7px 10px;border-radius:8px;font-size:12.5px;border:1px solid var(--border);background:rgba(7,13,22,0.5);color:var(--text);outline:none;transition:border-color .18s ease,box-shadow .18s ease}
[data-theme="light"] #view-atlas .atlas-input{background:#fff}
#view-atlas .atlas-input:focus{border-color:var(--border-hi);box-shadow:0 0 0 3px rgba(14,165,233,0.18)}
#view-atlas .atlas-input:hover:not(:focus){border-color:var(--border-hi)}
#view-atlas .atlas-chips{display:flex;flex-wrap:wrap;gap:6px}
#view-atlas .atlas-chip{display:inline-flex;align-items:center;gap:6px;padding:3px 8px 3px 10px;border-radius:999px;font-size:11.5px;border:1px solid var(--border);background:rgba(12,22,36,0.6);color:var(--text);transition:transform .18s ease,box-shadow .18s ease,border-color .18s ease}
[data-theme="light"] #view-atlas .atlas-chip{background:#fff}
#view-atlas .atlas-chip:hover{transform:translateY(-1px);border-color:var(--border-hi);box-shadow:0 4px 12px rgba(14,165,233,0.18)}
#view-atlas .atlas-chip button{background:none;border:none;color:var(--muted);cursor:pointer;font-size:12px;padding:0 2px;line-height:1;transition:color .15s ease,transform .15s ease}
#view-atlas .atlas-chip button:hover{color:#f87171;transform:scale(1.15)}
#view-atlas .atlas-chip button:active{transform:scale(0.9)}
#view-atlas button.atlas-filter,
#view-atlas span.atlas-filter{display:inline-flex;align-items:center;gap:5px;padding:5px 12px;border-radius:999px;font-size:12px;font-weight:500;border:1px solid rgba(148,163,184,0.22);background:rgba(15,23,42,0.48);color:var(--muted);cursor:pointer;transition:transform .18s ease,border-color .18s ease,color .18s ease,background .18s ease,box-shadow .18s ease}
#view-atlas button.atlas-filter:hover,
#view-atlas span.atlas-filter:hover{transform:translateY(-1px);border-color:rgba(56,189,248,0.58);background:rgba(14,165,233,0.14);color:#e0f2fe;box-shadow:0 4px 14px rgba(14,165,233,0.22)}
#view-atlas button.atlas-filter:active,
#view-atlas span.atlas-filter:active{transform:translateY(0) scale(0.96)}
#view-atlas button.atlas-filter.active,
#view-atlas span.atlas-filter.active{background:linear-gradient(135deg,rgba(14,165,233,0.34),rgba(37,99,235,0.42));border-color:#38bdf8;color:#ffffff;font-weight:600;box-shadow:0 0 0 1px rgba(56,189,248,0.35),0 4px 16px rgba(14,165,233,0.42)}
#view-atlas button.atlas-filter.active:hover,
#view-atlas span.atlas-filter.active:hover{background:linear-gradient(135deg,rgba(14,165,233,0.44),rgba(37,99,235,0.52));box-shadow:0 0 0 1px rgba(56,189,248,0.5),0 6px 20px rgba(14,165,233,0.5)}
#view-atlas button.atlas-filter[data-filter="drift"]:hover{border-color:rgba(251,191,36,0.62);background:rgba(251,191,36,0.14);color:#fde68a;box-shadow:0 4px 14px rgba(251,191,36,0.22)}
#view-atlas button.atlas-filter[data-filter="drift"].active{background:linear-gradient(135deg,rgba(245,158,11,0.34),rgba(217,119,6,0.42));border-color:#fbbf24;color:#fffbeb;box-shadow:0 0 0 1px rgba(251,191,36,0.4),0 4px 16px rgba(245,158,11,0.42)}
#view-atlas span.atlas-filter[data-confirm="1"]{border-color:#f87171;background:rgba(248,113,113,0.16);box-shadow:0 0 12px rgba(248,113,113,0.28)}
#view-atlas button.atlas-cat-del{display:inline-flex;align-items:center;justify-content:center;background:transparent;border:none;box-shadow:none;min-height:0;height:auto;padding:1px 4px;margin-left:2px;border-radius:999px;font-size:11px;line-height:1.1;color:rgba(226,232,240,0.72);cursor:pointer;transition:color .15s ease,background .15s ease,transform .15s ease}
#view-atlas button.atlas-cat-del:hover{color:#fecaca;background:rgba(248,113,113,0.26);transform:scale(1.08)}
#view-atlas button.atlas-cat-del:active{transform:scale(0.92)}
[data-theme="light"] #view-atlas button.atlas-filter,
[data-theme="light"] #view-atlas span.atlas-filter{background:#f8fafc;border-color:rgba(15,23,42,0.14);color:#475569}
[data-theme="light"] #view-atlas button.atlas-filter.active,
[data-theme="light"] #view-atlas span.atlas-filter.active{background:linear-gradient(135deg,#0ea5e9,#2563eb);border-color:#0284c7;color:#ffffff}
[data-theme="light"] #view-atlas button.atlas-filter[data-filter="drift"].active{background:linear-gradient(135deg,#f59e0b,#d97706);border-color:#d97706;color:#ffffff}
/* 自定义分类芯片（含删除 ✕ / 原地二次确认）与「＋ 分类」输入条 */
#view-atlas .atlas-filter.cat{display:inline-flex;align-items:center;gap:2px;padding:0 4px 0 12px;cursor:pointer;user-select:none}
#view-atlas .atlas-filter.cat:hover,#view-atlas .atlas-filter.cat.active{transform:translateY(-1px)}
#view-atlas .atlas-filter.cat:focus-visible{outline:2px solid #38bdf8;outline-offset:2px}
#view-atlas .atlas-cat-del{display:inline-flex;align-items:center;justify-content:center;min-width:20px;height:20px;padding:0 6px;border-radius:999px;border:0;background:transparent;color:inherit;opacity:0.6;font-size:11px;line-height:1;cursor:pointer;transition:background .15s ease,opacity .15s ease,color .15s ease}
#view-atlas .atlas-cat-del:hover{opacity:1;background:rgba(248,113,113,0.22);color:#fca5a5}
#view-atlas .atlas-filter.cat[data-confirm] .atlas-cat-del:hover,#view-atlas .atlas-cat-del[title="确认删除该分类"]:hover{background:rgba(248,113,113,0.32);color:#fecaca}
#view-atlas .atlas-filter.add{border-style:dashed}
#view-atlas .atlas-cat-form{display:inline-flex;align-items:center;gap:6px;margin-left:6px;vertical-align:middle}
#view-atlas .atlas-cat-form .atlas-input{height:30px;padding:0 10px;border-radius:8px;border:1px solid rgba(148,163,184,0.3);background:rgba(15,23,42,0.6);color:var(--text);font-size:12.5px;outline:none;min-width:220px}
#view-atlas .atlas-cat-form .atlas-input:focus{border-color:#38bdf8;box-shadow:0 0 0 2px rgba(56,189,248,0.25)}
#view-atlas .atlas-cat-form .atlas-btn{height:30px;padding:0 12px;border-radius:8px;border:1px solid rgba(148,163,184,0.3);background:rgba(15,23,42,0.6);color:var(--text);font-size:12.5px;cursor:pointer}
#view-atlas .atlas-cat-form .atlas-btn.primary{background:linear-gradient(135deg,#0ea5e9,#2563eb);border-color:#0284c7;color:#fff}
[data-theme="light"] #view-atlas .atlas-cat-form .atlas-input,[data-theme="light"] #view-atlas .atlas-cat-form .atlas-btn{background:#f8fafc;border-color:rgba(15,23,42,0.14);color:#334155}
#view-atlas .atlas-switch{display:flex;align-items:center;gap:8px;font-size:12.5px;color:var(--text);cursor:pointer;user-select:none}
#view-atlas .atlas-switch input{accent-color:#0ea5e9;width:15px;height:15px;cursor:pointer}
#view-atlas .atlas-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(340px,1fr));gap:12px}
#view-atlas .atlas-card{display:flex;flex-direction:column;gap:8px;padding:14px;border-radius:12px;border:1px solid var(--border);background:var(--glass);transition:transform .2s ease,box-shadow .2s ease,border-color .2s ease}
#view-atlas .atlas-card:hover{transform:translateY(-3px);border-color:var(--border-hi);box-shadow:0 10px 28px rgba(14,165,233,0.22)}
#view-atlas .atlas-card.drift{border-color:rgba(251,191,36,0.45)}
#view-atlas .atlas-card.drift:hover{box-shadow:0 10px 28px rgba(251,191,36,0.22)}
#view-atlas .atlas-card-head{display:flex;align-items:flex-start;justify-content:space-between;gap:8px}
#view-atlas .atlas-card-head-left{display:flex;flex-wrap:wrap;align-items:center;gap:6px;min-width:0;flex:1}
#view-atlas .atlas-card-name{font-size:14px;font-weight:600;color:var(--text);margin-right:auto}
#view-atlas .atlas-card-id{font-size:11.5px;color:var(--muted)}
#view-atlas .atlas-card-path{font-size:11.5px;color:var(--muted);word-break:break-all;line-height:1.5}
#view-atlas .atlas-card-path b{color:var(--text);font-weight:500;margin-right:4px}
#view-atlas .atlas-card-path a{color:#7dd3fc;text-decoration:none;transition:color .15s ease}
#view-atlas .atlas-card-path a:hover{color:#38bdf8;text-decoration:underline}
#view-atlas .atlas-tag{display:inline-block;padding:1px 7px;border-radius:5px;font-size:11px;border:1px solid var(--border);color:var(--muted);background:rgba(12,22,36,0.5)}
[data-theme="light"] #view-atlas .atlas-tag{background:#fff}
#view-atlas .atlas-note-row{display:flex;gap:6px;margin-top:auto;padding-top:6px;border-top:1px dashed var(--border)}
#view-atlas .atlas-note-row .atlas-input{font-size:12px;padding:5px 9px;min-width:0}
#view-atlas .atlas-empty{padding:36px 12px;text-align:center;color:var(--muted);font-size:13px}
#view-atlas .atlas-hint{font-size:11.5px;color:var(--muted)}
`;
    document.head.appendChild(st);
  }

  // ---------- 状态 ----------
  const state = {
    data: null, // { config, state:{ entries, customResources, ignoredIds, stats, updatedAt, roots } }
    keyword: "",
    filter: "all", // all | plugin | repo | resource | service | drift
    loading: false,
    scanning: false,
    formOpen: false,
    editingResource: null, // null=新建；string=编辑中的资源 id
    ignoredOpen: false,
    confirmRemoveResId: null, // 待确认移除的资源 id
    confirmRemoveRoot: null, // 待确认移除的扫描根目录路径
    catFormOpen: false, // 「＋ 分类」输入条是否展开
    confirmRemoveCatId: null, // 待确认删除的自定义分类 id（原地二次确认）
  };

  function customCategories() {
    const list = state.data?.state?.customCategories;
    return Array.isArray(list) ? list.filter((c) => c && typeof c.id === "string" && c.id) : [];
  }

  function categoryLabel(kind) {
    const cat = customCategories().find((c) => c.id === kind);
    return cat ? cat.label : "";
  }

  function entries() {
    const list = state.data?.state?.entries;
    return Array.isArray(list) ? list : [];
  }

  function customResources() {
    const list = state.data?.state?.customResources;
    return Array.isArray(list) ? list : [];
  }

  function ignoredIds() {
    const list = state.data?.state?.ignoredIds;
    return Array.isArray(list) ? list : [];
  }

  function ignoredEntries() {
    const ids = ignoredIds();
    if (!ids.length) return [];
    const pool = entries().concat(customResources());
    return ids
      .map((id) => pool.find((e) => e.id === id) || { id, name: id })
      .filter(Boolean);
  }

  function config() {
    return state.data?.config || {};
  }

  function filteredEntries() {
    const kw = state.keyword.trim().toLowerCase();
    return entries().filter((e) => {
      if (state.filter === "plugin" && e.kind !== "plugin") return false;
      if (state.filter === "repo" && e.kind !== "repo") return false;
      if (state.filter === "resource" || state.filter === "service") return false;
      if (state.filter === "drift" && !e.versionDrift) return false;
      if (state.filter.startsWith("cat_")) return false;
      if (ignoredIds().includes(e.id)) return false;
      return matchKeyword(e, kw);
    });
  }

  function filteredResources() {
    const kw = state.keyword.trim().toLowerCase();
    return customResources().filter((r) => {
      if (state.filter === "plugin" || state.filter === "repo") {
        // 自定义资源中的 plugin/repo 分类也归入对应筛选
        if (r.kind !== state.filter) return false;
      }
      if (state.filter === "resource" && r.kind !== "resource") return false;
      if (state.filter === "service" && r.kind !== "service") return false;
      if (state.filter === "drift") return false;
      // 自定义分类芯片：精确匹配 kind === cat.id
      if (state.filter.startsWith("cat_") && r.kind !== state.filter) return false;
      if (ignoredIds().includes(r.id)) return false;
      return matchKeyword(r, kw);
    });
  }

  function matchKeyword(item, kw) {
    if (!kw) return true;
    const hay = [item.name, item.id, item.pluginId, item.path, item.url, item.repoPath, item.installedPath, item.note, item.description, item.gitRemote]
      .map((v) => String(v || "").toLowerCase())
      .join("\n");
    return hay.includes(kw);
  }

  // ---------- 加载 ----------
  async function load() {
    if (state.loading) return;
    state.loading = true;
    renderSkeleton();
    try {
      const data = await apiFetch("/api/atlas");
      state.data = data;
      render();
    } catch (e) {
      const root = document.getElementById("view-atlas");
      if (root) root.innerHTML = `<div class="card stack"><div class="atlas-empty">读取项目地图失败：${esc(e.message)}</div></div>`;
    } finally {
      state.loading = false;
    }
  }

  // ---------- 操作（0 延迟乐观刷新） ----------
  async function rescan(btn) {
    if (state.scanning) return;
    state.scanning = true;
    const label = btn ? btn.textContent : "";
    if (btn) {
      btn.disabled = true;
      btn.textContent = "↻ 扫描中…";
    }
    // 乐观：立刻把按钮态与提示刷出来
    renderOverviewActions();
    if (btn) {
      btn.disabled = true;
      btn.textContent = "↻ 扫描中…";
    }
    try {
      const result = await apiFetch("/api/atlas/scan", { method: "POST" });
      const cfg = config();
      state.scanning = false;
      state.data = { config: cfg, state: result };
      render();
      const s = result.stats || {};
      showToast(`扫描完成：${s.total ?? 0} 项 · ${s.plugins ?? 0} 插件 · ${s.repos ?? 0} 代码仓`);
    } catch (e) {
      state.scanning = false;
      renderOverviewActions();
      showToast("扫描失败：" + e.message);
    } finally {
      state.scanning = false;
      renderOverviewActions();
    }
  }

  async function addRoot() {
    const input = document.getElementById("atlas-root-input");
    const btn = document.getElementById("atlas-root-add-btn");
    const p = (input?.value || "").trim();
    if (!p) {
      showToast("请输入代码根目录路径");
      input?.focus();
      return;
    }
    if (input) input.value = "";
    if (btn) {
      btn.disabled = true;
      btn.textContent = "＋ 扫描中…";
    }
    try {
      const result = await apiFetch("/api/atlas/roots", { method: "POST", body: JSON.stringify({ action: "add", path: p }) });
      state.data = { config: config(), state: result };
      render();
      showToast(`已添加扫描目录并完成扫描：共 ${(result.stats || {}).total ?? 0} 个项目`);
    } catch (e) {
      showToast("添加失败：" + e.message);
      if (input) input.value = p;
      if (btn) {
        btn.disabled = false;
        btn.textContent = "＋ 添加并扫描";
      }
    }
  }

  function requestRemoveRoot(p) {
    state.confirmRemoveRoot = p;
    state.confirmRemoveResId = null;
    renderResourceGrid();
    renderScanRootsCard();
  }

  function requestRemoveResource(id) {
    state.confirmRemoveResId = id;
    state.confirmRemoveRoot = null;
    renderScanRootsCard();
    renderResourceGrid();
  }

  function cancelRemove() {
    state.confirmRemoveRoot = null;
    state.confirmRemoveResId = null;
    renderScanRootsCard();
    renderResourceGrid();
  }

  async function removeRoot(p) {
    // 乐观：先从前端 roots 中移除，再请求服务端重新扫描
    state.confirmRemoveRoot = null;
    const st = state.data?.state;
    if (st && Array.isArray(st.roots)) st.roots = st.roots.filter((r) => r !== p);
    renderScanRootsCard();
    try {
      const result = await apiFetch("/api/atlas/roots", { method: "POST", body: JSON.stringify({ action: "remove", path: p }) });
      state.data = { config: config(), state: result };
      render();
      showToast("已移除扫描目录并重新扫描");
    } catch (e) {
      showToast("移除失败：" + e.message);
      load();
    }
  }

  async function toggleFlag(key, checked) {
    // 乐观：配置先翻转，再 0 延迟 POST
    const cfg = config();
    cfg[key] = checked;
    state.data = { config: cfg, state: state.data?.state };
    try {
      const res = await apiFetch("/api/settings", { method: "POST", body: JSON.stringify({ [key]: checked }) });
      if (res && res.config) {
        // 以服务端为准回写 config 部分
        const a = res.config;
        const c = config();
        c.includeDefaultPlugins = a.atlasIncludeDefaultPlugins !== false;
        c.includeThirdPartyPlugins = a.atlasIncludeThirdPartyPlugins === true;
        c.autoScanOnStart = a.atlasAutoScanOnStart !== false;
        c.syncToVault = a.atlasSyncToVault !== false;
        c.scanRoots = Array.isArray(a.atlasScanRoots) ? a.atlasScanRoots : c.scanRoots;
      }
      showToast(key === "atlasIncludeDefaultPlugins" ? "已更新自动扫描插件目录开关" : key === "atlasIncludeThirdPartyPlugins" ? "已更新第三方插件收录开关" : key === "atlasAutoScanOnStart" ? "已更新启动静默保鲜开关" : "已更新同步到活地图节点开关");
      if (key === "atlasIncludeThirdPartyPlugins") {
        // 改动后自动触发一次扫描，立即刷新列表
        setTimeout(() => rescan(), 150);
      }
    } catch (e) {
      // 回滚
      const c = config();
      const revertKey = key === "atlasIncludeDefaultPlugins" ? "includeDefaultPlugins" : key === "atlasIncludeThirdPartyPlugins" ? "includeThirdPartyPlugins" : key === "atlasAutoScanOnStart" ? "autoScanOnStart" : "syncToVault";
      c[revertKey] = !checked;
      renderAutomation();
      showToast("设置失败：" + e.message);
    }
  }

  async function saveNote(id) {
    const input = document.getElementById("atlas-note-" + id);
    const btn = document.getElementById("atlas-note-btn-" + id);
    const note = input?.value ?? "";
    if (btn) {
      btn.disabled = true;
      btn.textContent = "保存中…";
    }
    try {
      const res = await apiFetch("/api/atlas/note", { method: "POST", body: JSON.stringify({ id, note }) });
      // 乐观回写
      const entry = entries().find((e) => e.id === id);
      if (entry) entry.note = res?.entry?.note ?? note;
      if (res?.entry?.note !== undefined) entry.note = res.entry.note;
      renderGrid();
      showToast("备注已保存并同步活地图");
    } catch (e) {
      showToast("备注保存失败：" + e.message);
      if (btn) {
        btn.disabled = false;
        btn.textContent = "保存备注";
      }
    }
  }

  // ---------- 资源登记 / 隐藏恢复 ----------
  function toggleForm(open, editId) {
    state.formOpen = open === undefined ? !state.formOpen : !!open;
    const wrap = document.getElementById("atlas-form-wrap");
    if (!state.formOpen) {
      // 「取消」：无论之前是新建还是编辑，一律收起并清空编辑态
      state.editingResource = null;
      if (wrap) {
        wrap.classList.remove("open");
        wrap._closeStamp = (wrap._closeStamp || 0) + 1;
        const stamp = wrap._closeStamp;
        setTimeout(() => {
          if (!state.formOpen && wrap._closeStamp === stamp) wrap.innerHTML = "";
        }, 260);
      }
      return;
    }
    state.editingResource = editId || null;
    renderForm();
    if (wrap) {
      wrap._closeStamp = (wrap._closeStamp || 0) + 1;
      requestAnimationFrame(() => wrap.classList.add("open"));
    }
    const nameInput = document.getElementById("atlas-res-name");
    if (nameInput) setTimeout(() => nameInput.focus(), 120);
  }

  function renderForm() {
    const wrap = document.getElementById("atlas-form-wrap");
    if (!wrap) return;
    const editing = state.editingResource ? customResources().find((r) => r.id === state.editingResource) : null;
    const v = (k) => esc(editing ? editing[k] || "" : "");
    wrap.innerHTML = `
      <div class="atlas-form-card">
        <div class="title-sm" style="font-weight:600;">${editing ? "✎ 编辑本机常用资源" : "＋ 登记本机常用资源"}</div>
        <div class="atlas-form-grid">
          <div class="atlas-field">
            <label>分类</label>
            <select id="atlas-res-kind" class="atlas-input">
              <option value="resource" ${(!editing || editing.kind === "resource") ? "selected" : ""}>常用资料/目录</option>
              <option value="service" ${editing && editing.kind === "service" ? "selected" : ""}>本地工具/服务</option>
              <option value="repo" ${editing && editing.kind === "repo" ? "selected" : ""}>自有项目</option>
              <option value="plugin" ${editing && editing.kind === "plugin" ? "selected" : ""}>自有插件</option>
              ${customCategories()
                .map(
                  (cat) =>
                    `<option value="${esc(cat.id)}" ${editing && editing.kind === cat.id ? "selected" : ""}>${esc(cat.label)}</option>`
                )
                .join("")}
            </select>
          </div>
          <div class="atlas-field">
            <label>名称</label>
            <input id="atlas-res-name" class="atlas-input" placeholder="如：经验总结库 / 外部 API 目录 / SnowLuma 服务" value="${v("name")}" />
          </div>
          <div class="atlas-field">
            <label>本地路径</label>
            <input id="atlas-res-path" class="atlas-input" placeholder="如：D:\\AI\\各类经验总结" value="${v("path")}" />
          </div>
          <div class="atlas-field">
            <label>地址/端口（可选）</label>
            <input id="atlas-res-url" class="atlas-input" placeholder="如：http://127.0.0.1:8317" value="${v("url")}" />
          </div>
          <div class="atlas-field" style="grid-column:1/-1;">
            <label>用途说明</label>
            <input id="atlas-res-desc" class="atlas-input" placeholder="如：排错和架构沉淀前先查这里" value="${v("description")}" />
          </div>
          <div class="atlas-field" style="grid-column:1/-1;">
            <label>备注</label>
            <input id="atlas-res-note" class="atlas-input" placeholder="可选备注" value="${v("note")}" />
          </div>
        </div>
        <div class="row" style="gap:8px;">
          <button class="atlas-btn primary" onclick="window.LanxiAtlasView.saveResource()">${editing ? "保存修改并同步活地图" : "保存并同步活地图"}</button>
          <button class="atlas-btn" onclick="window.LanxiAtlasView.toggleForm(false)">取消</button>
        </div>
      </div>`;
  }

  async function saveResource() {
    const name = (document.getElementById("atlas-res-name")?.value || "").trim();
    const payload = {
      id: state.editingResource || undefined,
      name,
      kind: document.getElementById("atlas-res-kind")?.value || "resource",
      path: (document.getElementById("atlas-res-path")?.value || "").trim(),
      url: (document.getElementById("atlas-res-url")?.value || "").trim(),
      description: (document.getElementById("atlas-res-desc")?.value || "").trim(),
      note: (document.getElementById("atlas-res-note")?.value || "").trim(),
    };
    if (!name) {
      showToast("请填写资源名称");
      return;
    }
    try {
      const isEdit = !!payload.id;
      const result = await apiFetch("/api/atlas/resource", { method: "POST", body: JSON.stringify(payload) });
      state.formOpen = false;
      state.editingResource = null;
      await refreshResources(result);
      showToast(isEdit ? "已更新资源并同步活地图" : "已保存资源并同步活地图");
    } catch (e) {
      showToast("保存失败：" + e.message);
    }
  }

  async function refreshResources(result) {
    // 资源接口通常只返回变更项，需要重新读取完整地图。
    if (!result?.entries) return load();
    state.data = { config: config(), state: result };
    render();
  }

  async function removeResource(id) {
    if (!id || state.confirmRemoveResId !== id) return;
    state.confirmRemoveResId = null;
    try {
      const result = await apiFetch("/api/atlas/resource", { method: "POST", body: JSON.stringify({ action: "remove", id }) });
      await refreshResources(result);
      showToast("已移除该常用资源");
    } catch (e) {
      renderResourceGrid();
      showToast("移除失败：" + e.message);
    }
  }

  async function ignoreEntry(id) {
    if (!id) return;
    // 乐观：立刻从界面隐藏
    const st = state.data?.state;
    if (st && Array.isArray(st.ignoredIds) && !st.ignoredIds.includes(id)) st.ignoredIds.push(id);
    renderGrid();
    renderFilters();
    showToast("已隐藏，可在「已隐藏」芯片中恢复");
    try {
      const result = await apiFetch("/api/atlas/ignore", { method: "POST", body: JSON.stringify({ action: "ignore", id }) });
      if (result && result.entries) state.data = { config: config(), state: result };
      renderGrid();
      renderFilters();
    } catch (e) {
      showToast("隐藏失败：" + e.message);
      load();
    }
  }

  async function unignoreEntry(id) {
    if (!id) return;
    const st = state.data?.state;
    if (st && Array.isArray(st.ignoredIds)) st.ignoredIds = st.ignoredIds.filter((x) => x !== id);
    renderGrid();
    renderFilters();
    try {
      const result = await apiFetch("/api/atlas/ignore", { method: "POST", body: JSON.stringify({ action: "unignore", id }) });
      if (result && result.entries) state.data = { config: config(), state: result };
      renderGrid();
      renderFilters();
      showToast("已恢复显示");
    } catch (e) {
      showToast("恢复失败：" + e.message);
      load();
    }
  }

  // ---------- 渲染 ----------
  function renderSkeleton() {
    const root = document.getElementById("view-atlas");
    if (!root) return;
    injectStyles();
    root.innerHTML = `<div class="card stack"><div class="atlas-empty">正在读取项目地图…</div></div>`;
  }

  function render() {
    const root = document.getElementById("view-atlas");
    if (!root) return;
    injectStyles();
    const s = state.data?.state?.stats || {};
    const updatedAt = state.data?.state?.updatedAt;
    root.innerHTML = `
      <div class="card stack">
        <div class="atlas-overview">
          <div>
            <div class="atlas-title">🗺️ 本机资源活地图（Local Atlas）</div>
            <div class="atlas-sub">集中管理自有插件、代码项目与本机常用目录/资料/工具服务，换会话 1 秒直达 · 上次扫描：${esc(fmtTime(updatedAt))}</div>
          </div>
          <div class="atlas-badges">
            <span class="atlas-badge">总计 ${(s.total ?? 0) + customResources().length}</span>
            <span class="atlas-badge plugin">自有插件 ${(s.plugins ?? 0) + customResources().filter((r) => r.kind === "plugin").length}</span>
            <span class="atlas-badge repo">代码项目 ${(s.repos ?? 0) + customResources().filter((r) => r.kind === "repo").length}</span>
            <span class="atlas-badge res">常用资源/服务 ${customResources().filter((r) => r.kind === "resource" || r.kind === "service").length}</span>
            <span class="atlas-badge ${s.drifted ? "warn" : ""}">⚠ 版本漂移 ${s.drifted ?? 0}</span>
          </div>
          <div class="atlas-actions" id="atlas-overview-actions"></div>
        </div>
        <div id="atlas-form-wrap" class="atlas-collapse-wrap${state.formOpen ? " open" : ""}"></div>
      </div>

      <div class="card stack">
        <div class="title-sm" style="font-weight:600;">扫描目录与自动化</div>
        <div class="atlas-chips" id="atlas-root-chips"></div>
        <div class="row" style="gap:8px;flex-wrap:wrap;">
          <input id="atlas-root-input" class="atlas-input" placeholder="输入代码根目录路径，例如 D:\\Projects 或 ~/code" />
          <button id="atlas-root-add-btn" class="atlas-btn primary" onclick="window.LanxiAtlasView.addRoot()">＋ 添加并扫描</button>
        </div>
        <div id="atlas-automation" class="stack" style="gap:8px;"></div>
      </div>

      <div class="card row between" style="flex-wrap:wrap;gap:10px;">
        <input id="atlas-search" class="atlas-input" placeholder="搜索名称 / ID / 路径 / 说明 / 备注…" value="${esc(state.keyword)}" oninput="window.LanxiAtlasView.onSearch(this.value)" />
        <div class="row" style="gap:6px;flex-wrap:wrap;align-items:center;">
          <div class="row" style="gap:6px;flex-wrap:wrap;" id="atlas-filters"></div>
          <span id="atlas-ignored-slot"></span>
        </div>
      </div>
      <div id="atlas-ignored-panel"></div>

      <div class="title-sm" style="font-weight:600;margin:4px 2px 0;">自有插件与代码项目</div>
      <div class="atlas-grid" id="atlas-grid"></div>

      <div class="title-sm" style="font-weight:600;margin:4px 2px 0;">本机常用资料与服务</div>
      <div class="atlas-grid" id="atlas-res-grid"></div>
    `;

    renderOverviewActions();
    renderForm();
    renderScanRootsCard();
    renderAutomation();
    renderFilters();
    renderIgnoredChip();
    renderGrid();
    renderResourceGrid();
  }

  function renderOverviewActions() {
    const box = document.getElementById("atlas-overview-actions");
    if (!box) return;
    box.innerHTML = `
      <button id="atlas-scan-btn" class="atlas-btn primary" onclick="window.LanxiAtlasView.rescan(this)">${state.scanning ? "↻ 扫描中…" : "↻ 立即扫描同步"}</button>
      <button class="atlas-btn" onclick="window.LanxiAtlasView.toggleForm()">＋ 登记常用资源</button>`;
    const b = document.getElementById("atlas-scan-btn");
    if (b && state.scanning) b.disabled = true;
  }

  function renderScanRootsCard() {
    const box = document.getElementById("atlas-root-chips");
    if (!box) return;
    const roots = state.data?.state?.roots || config().scanRoots || [];
    box.innerHTML = roots.length
      ? roots.map((r) => (state.confirmRemoveRoot === r
        ? `<span class="atlas-chip" title="${esc(r)}" style="border-color:#f87171;background:rgba(248,113,113,0.12);"><span>${esc(r)}</span><button class="atlas-btn danger" style="padding:2px 8px;" title="确认移除并重新扫描" onclick="window.LanxiAtlasView.removeRoot(${esc(JSON.stringify(r))})">确认移除</button><button title="取消" onclick="window.LanxiAtlasView.cancelRemove()">取消</button></span>`
        : `<span class="atlas-chip" title="${esc(r)}"><span>${esc(r)}</span><button title="移除并重新扫描" onclick="window.LanxiAtlasView.requestRemoveRoot(${esc(JSON.stringify(r))})">✕</button></span>`)).join("")
      : `<span class="atlas-hint">尚未登记代码扫描根目录，在下方添加即可自动发现本地项目与插件。</span>`;
  }

  function renderAutomation() {
    const box = document.getElementById("atlas-automation");
    if (!box) return;
    const c = config();
    box.innerHTML = `
      <label class="atlas-switch"><input type="checkbox" ${c.autoScanOnStart !== false ? "checked" : ""} onchange="window.LanxiAtlasView.toggleFlag('atlasAutoScanOnStart', this.checked)" /> 会话启动时静默保鲜</label>
      <label class="atlas-switch"><input type="checkbox" ${c.syncToVault !== false ? "checked" : ""} onchange="window.LanxiAtlasView.toggleFlag('atlasSyncToVault', this.checked)" /> 变动时自动同步到蓝汐 structural 活地图节点</label>
    `;
  }

  const FILTERS = [
    ["all", "全部"],
    ["plugin", "自有插件"],
    ["repo", "代码项目"],
    ["resource", "常用资料"],
    ["service", "本地服务"],
    ["drift", "⚠ 版本漂移"],
  ];
  function renderFilters() {
    const box = document.getElementById("atlas-filters");
    if (!box) return;
    const cats = customCategories();
    let html = FILTERS.map(
      ([k, label]) => `<button class="atlas-filter ${state.filter === k ? "active" : ""}" data-filter="${k}" aria-pressed="${state.filter === k ? "true" : "false"}" onclick="window.LanxiAtlasView.setFilter('${k}')">${label}</button>`
    ).join("");
    for (const cat of cats) {
      const idJson = esc(JSON.stringify(cat.id));
      const active = state.filter === cat.id ? " active" : "";
      if (state.confirmRemoveCatId === cat.id) {
        // 原地二次确认
        html += `<span class="atlas-filter cat active" data-confirm="1" data-filter="${esc(cat.id)}"><span>${esc(cat.label)}</span>` +
          `<button class="atlas-cat-del" title="确认删除该分类" onclick="window.LanxiAtlasView.confirmRemoveCategory(${idJson})">确认删</button>` +
          `<button class="atlas-cat-del" title="取消" onclick="window.LanxiAtlasView.cancelRemoveCategory()">取消</button></span>`;
      } else {
        html += `<span class="atlas-filter cat${active}" data-filter="${esc(cat.id)}" aria-pressed="${active ? "true" : "false"}" role="button" tabindex="0" onclick="window.LanxiAtlasView.setFilter(${idJson})" onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();window.LanxiAtlasView.setFilter(${idJson})}">` +
          `<span>${esc(cat.label)}</span>` +
          `<button class="atlas-cat-del" title="删除该分类（分类下资源将回退为常用资料）" onclick="event.stopPropagation();window.LanxiAtlasView.requestRemoveCategory(${idJson})">✕</button></span>`;
      }
    }
    html += `<button class="atlas-filter add ${state.catFormOpen ? " active" : ""}" id="atlas-cat-add-btn" aria-expanded="${state.catFormOpen ? "true" : "false"}" onclick="window.LanxiAtlasView.toggleCategoryForm()">＋ 分类</button>`;
    if (state.catFormOpen) {
      html += `<span class="atlas-cat-form" id="atlas-cat-form">` +
        `<input id="atlas-cat-input" class="atlas-input" maxlength="24" placeholder="输入新分类名，如 二游工具" ` +
        `onkeydown="if(event.key==='Enter'){event.preventDefault();window.LanxiAtlasView.submitCategory()}else if(event.key==='Escape'){event.preventDefault();window.LanxiAtlasView.toggleCategoryForm(false)}" />` +
        `<button class="atlas-btn primary" onclick="window.LanxiAtlasView.submitCategory()">添加</button>` +
        `<button class="atlas-btn" onclick="window.LanxiAtlasView.toggleCategoryForm(false)">取消</button></span>`;
    }
    box.innerHTML = html;
    if (state.catFormOpen) {
      const input = document.getElementById("atlas-cat-input");
      if (input) setTimeout(() => input.focus(), 30);
    }
  }

  function toggleCategoryForm(open) {
    state.catFormOpen = open === undefined ? !state.catFormOpen : !!open;
    state.confirmRemoveCatId = null;
    renderFilters();
  }

  function requestRemoveCategory(id) {
    state.confirmRemoveCatId = id;
    state.catFormOpen = false;
    renderFilters();
  }

  function cancelRemoveCategory() {
    state.confirmRemoveCatId = null;
    renderFilters();
  }

  async function confirmRemoveCategory(id) {
    state.confirmRemoveCatId = null;
    try {
      const result = await apiFetch("/api/atlas/category", { method: "POST", body: JSON.stringify({ action: "remove", id }) });
      if (result && result.entries) state.data = { config: config(), state: result };
      else await load();
      if (state.filter === id) state.filter = "all";
      render();
      showToast(result && result.demoted ? `已删除分类，${result.demoted} 项资源已回退为常用资料` : "已删除分类");
    } catch (e) {
      showToast("删除分类失败：" + e.message);
      renderFilters();
    }
  }

  async function submitCategory() {
    const label = (document.getElementById("atlas-cat-input")?.value || "").trim();
    if (!label) {
      showToast("请输入分类名称");
      return;
    }
    try {
      const result = await apiFetch("/api/atlas/category", { method: "POST", body: JSON.stringify({ label }) });
      if (result && result.entries) state.data = { config: config(), state: result };
      else await load();
      state.catFormOpen = false;
      render();
      showToast(result && result.created === false ? "该分类已存在" : "已新增分类");
    } catch (e) {
      showToast("新增分类失败：" + e.message);
    }
  }

  function renderIgnoredChip() {
    const slot = document.getElementById("atlas-ignored-slot");
    const panel = document.getElementById("atlas-ignored-panel");
    if (!slot || !panel) return;
    const list = ignoredEntries();
    if (!ignoredIds().length) {
      slot.innerHTML = "";
      panel.innerHTML = "";
      return;
    }
    slot.innerHTML = `<button class="atlas-filter" style="opacity:.75;" onclick="window.LanxiAtlasView.toggleIgnoredPanel()">已隐藏 ${ignoredIds().length} 项（点击管理/恢复）</button>`;
    if (!state.ignoredOpen) {
      panel.innerHTML = "";
      return;
    }
    panel.innerHTML = `<div class="card stack">
      <div class="atlas-ignored-list">
        ${list.map((e) => `<div class="row between" style="gap:8px;">
          <span style="font-size:12.5px;">${esc(e.name || e.id)} <span class="atlas-hint">${esc(e.id)}</span></span>
          <button class="atlas-btn" onclick="window.LanxiAtlasView.unignoreEntry(${esc(JSON.stringify(e.id))})">恢复</button>
        </div>`).join("")}
      </div>
    </div>`;
  }

  function renderGrid() {
    const grid = document.getElementById("atlas-grid");
    if (!grid) return;
    const list = filteredEntries();
    if (!list.length) {
      grid.innerHTML = `<div class="card atlas-empty" style="grid-column:1/-1;">没有匹配的项目。可调整关键词/筛选，或添加新的扫描根目录后点「立即扫描同步」。</div>`;
      return;
    }
    grid.innerHTML = list.map(cardHtml).join("");
  }

  function cardHtml(e) {
    const isPlugin = e.kind === "plugin";
    const id = e.id || "";
    const domId = "atlas-note-" + id;
    const drift = e.versionDrift
      ? `<span class="atlas-badge warn" title="源码版本与已安装版本不一致">⚠ 源码 v${esc(e.repoVersion || "?")} ≠ 已装 v${esc(e.installedVersion || "?")}</span>`
      : "";
    const entryFiles = Array.isArray(e.entryFiles) && e.entryFiles.length
      ? `<div class="row" style="gap:4px;flex-wrap:wrap;margin-top:2px;">${e.entryFiles.map((f) => `<span class="atlas-tag">${esc(f)}</span>`).join("")}</div>`
      : "";
    const safeRemote = e.gitRemote && /^https?:\/\//i.test(e.gitRemote) ? e.gitRemote : "";
    const remote = safeRemote ? `<a href="${esc(safeRemote)}" target="_blank" rel="noopener">${esc(safeRemote)} ↗</a>` : (e.gitRemote ? esc(e.gitRemote) : "");
    const note = e.note || "";
    return `
      <div class="atlas-card ${e.versionDrift ? "drift" : ""}" data-id="${esc(id)}">
        <div class="atlas-card-head">
          <div class="atlas-card-head-left">
            <span class="atlas-card-name">${esc(e.name || id)}</span>
            ${e.pluginId ? `<span class="atlas-card-id">${esc(e.pluginId)}</span>` : ""}
            <span class="atlas-badge ${isPlugin ? "plugin" : "repo"}">${isPlugin ? "插件" : "代码仓"}</span>
            <span class="atlas-badge">v${esc(e.version || e.repoVersion || "?")}</span>
            ${drift}
          </div>
          <div class="atlas-card-actions">
            <button class="atlas-btn" title="隐藏该条目（可恢复）" onclick="window.LanxiAtlasView.ignoreEntry(${esc(JSON.stringify(id))})">隐藏</button>
          </div>
        </div>
        <div class="atlas-card-path">
          ${e.repoPath ? `<div><b>源码仓</b>${esc(e.repoPath)}</div>` : ""}
          ${e.installedPath ? `<div><b>安装目录</b>${esc(e.installedPath)}</div>` : ""}
          ${remote ? `<div><b>远端</b>${remote}</div>` : ""}
        </div>
        ${entryFiles}
        <div class="atlas-note-row">
          <input id="${esc(domId)}" class="atlas-input" placeholder="给这个项目写点备注（Enter 保存）" value="${esc(note)}" onkeydown="if(event.key==='Enter'){event.preventDefault();window.LanxiAtlasView.saveNote(${esc(JSON.stringify(id))})}" />
          <button id="atlas-note-btn-${esc(id)}" class="atlas-btn" onclick="window.LanxiAtlasView.saveNote(${esc(JSON.stringify(id))})">保存备注</button>
        </div>
      </div>
    `;
  }

  function renderResourceGrid() {
    const grid = document.getElementById("atlas-res-grid");
    if (!grid) return;
    const list = filteredResources();
    if (!list.length) {
      grid.innerHTML = `<div class="card atlas-empty" style="grid-column:1/-1;">还没有登记常用资源。点右上角「＋ 登记常用资源」添加经验库、API 目录或本地服务。</div>`;
      return;
    }
    grid.innerHTML = list.map(resourceCardHtml).join("");
  }

  function resourceCardHtml(r) {
    const id = r.id || "";
    const customLabel = categoryLabel(r.kind);
    const kindLabel = customLabel || (r.kind === "service" ? "本地服务" : r.kind === "repo" ? "自有项目" : r.kind === "plugin" ? "自有插件" : "资料目录");
    const kindClass = r.kind === "service" ? "service" : r.kind === "repo" ? "repo" : r.kind === "plugin" ? "plugin" : "res";
    const exists = r.pathExists !== false;
    const dot = r.path
      ? `<span class="atlas-dot ${exists ? "ok" : "miss"}" title="${exists ? "磁盘路径存在" : "路径不存在"}"></span>`
      : "";
    const idJson = esc(JSON.stringify(id));
    return `
      <div class="atlas-card" data-id="${esc(id)}">
        <div class="atlas-card-head">
          <div class="atlas-card-head-left">
            <span class="atlas-card-name">${esc(r.name || id)}</span>
            <span class="atlas-badge ${kindClass}" title="${esc(r.kind)}">${esc(kindLabel)}</span>
            ${dot}
          </div>
          <div class="atlas-card-actions">
            ${state.confirmRemoveResId === id
              ? `<button class="atlas-btn danger" onclick="window.LanxiAtlasView.removeResource(${idJson})">确认移除</button>
                 <button class="atlas-btn" onclick="window.LanxiAtlasView.cancelRemove()">取消</button>`
              : `<button class="atlas-btn" onclick="window.LanxiAtlasView.editResource(${idJson})">编辑</button>
                 <button class="atlas-btn" onclick="window.LanxiAtlasView.requestRemoveResource(${idJson})">移除</button>`}
          </div>
        </div>
        <div class="atlas-card-path">
          ${r.path ? `<div><b>路径</b>${esc(r.path)}</div>` : ""}
          ${r.url ? `<div><b>地址</b>${/^https?:\/\//i.test(r.url) ? `<a href="${esc(r.url)}" target="_blank" rel="noopener">${esc(r.url)} ↗</a>` : esc(r.url)}</div>` : ""}
        </div>
        ${r.description ? `<div class="atlas-hint" style="margin-top:2px;">${esc(r.description)}</div>` : ""}
        ${r.note ? `<div class="atlas-hint" style="margin-top:2px;">📝 ${esc(r.note)}</div>` : ""}
      </div>
    `;
  }

  // ---------- 对外暴露 ----------
  window.LanxiAtlasView = {
    load,
    render,
    rescan,
    addRoot,
    removeRoot,
    requestRemoveRoot,
    cancelRemove,
    toggleFlag,
    saveNote,
    toggleForm,
    toggleCategoryForm,
    submitCategory,
    requestRemoveCategory,
    cancelRemoveCategory,
    confirmRemoveCategory,
    saveResource,
    removeResource,
    requestRemoveResource,
    ignoreEntry,
    unignoreEntry,
    toggleIgnoredPanel() {
      state.ignoredOpen = !state.ignoredOpen;
      renderIgnoredChip();
    },
    editResource(id) {
      toggleForm(true, id);
    },
    onSearch(v) {
      state.keyword = v;
      renderGrid();
      renderResourceGrid();
    },
    setFilter(k) {
      state.filter = k;
      renderFilters();
      renderGrid();
      renderResourceGrid();
    },
  };
})();
