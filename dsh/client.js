/**
 * dsh-lanxi-memory — browser half (DSH web client plugin).
 *
 * 独立蓝汐星空 2.0 治理台页面 + 左侧边栏入口 + 顶栏/左上角快捷入口 + 插件配置页。
 * 采用与 dsh-soul-md/client.js 一致的 window.__ModuleLoader__ 手写 bundle 写法，无构建步骤。
 */
window.__ModuleLoader__.load({
  id: "dsh-lanxi-memory",
  factory: (require) => {
    const module = { exports: {} };
    const exports = module.exports;
    Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
    const React = require("react");
    const h = React.createElement;
    const { useState, useEffect, useCallback } = React;

    const NS = "dsh-lanxi-memory";
    const PANEL_KEY = "lanxi-memory-starfield";
    const API = "/api/lanxi-memory/ui-state";
    const DEFAULT_URL = "http://127.0.0.1:39772/";

    const inject = ["slots"];

    // ── CSS ───────────────────────────────────────────────────────────────
    const CSS = `
.__lxm_entry{display:inline-flex;align-items:center;gap:6px;padding:4px 10px;border-radius:8px;border:1px solid rgba(120,150,255,.25);background:rgba(30,40,80,.45);color:#cfe0ff;font-size:13px;cursor:pointer;transition:transform .15s ease,box-shadow .15s ease,background .15s ease}
.__lxm_entry:hover{transform:translateY(-1px);box-shadow:0 0 12px rgba(120,160,255,.45);background:rgba(50,70,140,.6)}
.__lxm_entry:active{transform:translateY(0)}
.__lxm_icon{display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;border-radius:6px;color:#9fc0ff;transition:box-shadow .15s ease,transform .15s ease}
.__lxm_icon:hover{box-shadow:0 0 10px rgba(120,160,255,.5);transform:translateY(-1px)}
.__lxm_root{display:flex;flex-direction:column;width:100%;height:100%;min-height:0;background:#060914;color:#dfe8ff}
.__lxm_bar{display:flex;align-items:center;gap:8px;padding:6px 12px;border-bottom:1px solid rgba(120,150,255,.18);background:rgba(10,16,34,.9);font-size:13px}
.__lxm_title{display:flex;align-items:center;gap:6px;font-weight:600;color:#bcd2ff}
.__lxm_spacer{flex:1}
.__lxm_btn{padding:3px 10px;border-radius:6px;border:1px solid rgba(120,150,255,.25);background:rgba(30,40,80,.5);color:#cfe0ff;font-size:12px;cursor:pointer;transition:transform .15s ease,box-shadow .15s ease,background .15s ease}
.__lxm_btn:hover{transform:translateY(-1px);box-shadow:0 0 10px rgba(120,160,255,.4);background:rgba(50,70,140,.6)}
.__lxm_toggle{display:inline-flex;align-items:center;gap:6px;font-size:12px;color:#cfe0ff;cursor:pointer;user-select:none;transition:color .15s ease}
.__lxm_toggle:hover{color:#fff}
.__lxm_frame{flex:1;width:100%;border:0;min-height:0;background:#060914}
.__lxm_status{padding:24px;font-size:13px;color:#8fa3c8}
.__lxm_card{padding:16px 20px;border:1px solid rgba(120,150,255,.2);border-radius:12px;background:rgba(18,26,50,.6);margin-bottom:12px;max-width:640px}
.__lxm_card h3{margin:0 0 10px;font-size:15px;color:#bcd2ff}
.__lxm_row{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:8px 0;font-size:13px}
.__lxm_muted{font-size:12px;color:#8fa3c8;word-break:break-all}
.__lxm_config{padding:20px;max-width:720px}
.__lxm_switch{position:relative;width:38px;height:20px;border-radius:10px;border:1px solid rgba(120,150,255,.3);background:rgba(40,50,90,.6);cursor:pointer;transition:background .15s ease,box-shadow .15s ease}
.__lxm_switch::after{content:"";position:absolute;top:2px;left:2px;width:14px;height:14px;border-radius:50%;background:#8fa3c8;transition:left .15s ease,background .15s ease}
.__lxm_switch.on{background:rgba(80,120,255,.6);box-shadow:0 0 8px rgba(120,160,255,.4)}
.__lxm_switch.on::after{left:20px;background:#fff}
.__lxm_err{font-size:12px;color:#ff9a9a}
`;

    function Icon({ size = 16 }) {
      return h("svg", { width: size, height: size, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.5, "aria-hidden": true },
        h("path", { d: "M12 3l2.2 5.8L20 11l-5.8 2.2L12 19l-2.2-5.8L4 11l5.8-2.2z" }),
        h("circle", { cx: 19, cy: 5, r: 1 }));
    }

    // ── API helpers ───────────────────────────────────────────────────────
    async function fetchState(ensure = false) {
      const res = await fetch(`${API}${ensure ? "?ensure=1" : ""}`, { cache: "no-store" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json();
    }

    async function postState(patch) {
      const res = await fetch(API, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json();
    }

    // ── 独立星空 2.0 主页面 ───────────────────────────────────────────────
    function StarfieldPage({ prefs, onToggleSidebar }) {
      const [state, setState] = useState(null);
      const [error, setError] = useState(null);
      const [loading, setLoading] = useState(true);
      const [reloadKey, setReloadKey] = useState(0);

      useEffect(() => {
        let alive = true;
        setLoading(true);
        setError(null);
        fetchState(true)
          .then((s) => { if (alive) setState(s); })
          .catch((e) => { if (alive) setError(e.message); })
          .finally(() => { if (alive) setLoading(false); });
        return () => { alive = false; };
      }, [reloadKey]);

      const url = state?.url || (error ? DEFAULT_URL : null);
      return h("div", { className: "__lxm_root" },
        h("div", { className: "__lxm_bar" },
          h("span", { className: "__lxm_title" }, h(Icon, { size: 15 }), " 蓝汐星空 2.0"),
          state?.running && h("span", { className: "__lxm_muted" }, "● 运行中"),
          h("span", { className: "__lxm_spacer" }),
          prefs && h("label", { className: "__lxm_toggle", onClick: onToggleSidebar },
            h("span", { className: `__lxm_switch${prefs.showInSidebar ? " on" : ""}` }),
            "侧边栏显示"),
          h("button", { type: "button", className: "__lxm_btn", onClick: () => setReloadKey((k) => k + 1) }, "刷新"),
          url && h("button", {
            type: "button", className: "__lxm_btn",
            onClick: () => window.open(url, "_blank", "noopener"),
          }, "新窗口打开"),
        ),
        loading && h("div", { className: "__lxm_status" }, "正在拉起独立星空 2.0 服务…"),
        error && !loading && h("div", { className: "__lxm_status" },
          h("div", { className: "__lxm_err" }, `启动失败：${error}`),
          h("button", { type: "button", className: "__lxm_btn", onClick: () => setReloadKey((k) => k + 1) }, "重试"),
        ),
        url && h("iframe", { key: reloadKey, className: "__lxm_frame", src: url, title: "蓝汐星空 2.0", allow: "clipboard-write" }),
      );
    }

    // ── 顶栏 / 左上角快捷入口 ─────────────────────────────────────────────
    function QuickEntry({ onOpen }) {
      return h("button", {
        type: "button", className: "__lxm_entry", title: "打开蓝汐星空 2.0", onClick: onOpen,
      }, h(Icon, { size: 14 }), " 蓝汐");
    }

    function SidebarEntry(props) {
      return h(Icon, { size: (props && props.size) || 18 });
    }

    function RightSidebarTitle() {
      return h("span", { style: { display: "inline-flex", alignItems: "center", gap: "6px" } }, h(Icon, { size: 15 }), "蓝汐记忆");
    }

    // ── 插件配置页 ────────────────────────────────────────────────────────
    function ConfigPage({ prefs, onChange, dataDir }) {
      const [openErr, setOpenErr] = useState(null);
      const [, force] = useState(0);
      const toggle = (field) => { onChange({ [field]: !prefs[field] }); force((n) => n + 1); };
      const openStarfield = useCallback(() => {
        setOpenErr(null);
        fetchState(true)
          .then((s) => { if (s.url) window.open(s.url, "_blank", "noopener"); else throw new Error(s.error || "无可用地址"); })
          .catch((e) => setOpenErr(e.message));
      }, []);

      const Row = ({ title, desc, field }) =>
        h("div", { className: "__lxm_row" },
          h("div", null, h("div", null, title), h("div", { className: "__lxm_muted" }, desc)),
          h("span", {
            className: `__lxm_switch${prefs[field] ? " on" : ""}`, role: "switch", "aria-checked": prefs[field],
            onClick: () => toggle(field),
          }));

      return h("div", { className: "__lxm_config" },
        h("div", { className: "__lxm_card" },
          h("h3", null, "蓝汐记忆 · 入口设置"),
          h(Row, { title: "在左侧边栏显示蓝汐", desc: "关闭后立即从左侧边栏移除，无需重启 DSH", field: "showInSidebar" }),
          h(Row, { title: "在右侧边栏显示蓝汐", desc: "在右侧工具栏注册「蓝汐记忆」标签页，关闭后立即移除", field: "showInRightSidebar" }),
          h(Row, { title: "在顶栏 / 左上角显示快捷入口", desc: "在会话头部显示「✦ 蓝汐」按钮，一键进入星空 2.0", field: "showTopLeft" })),
        h("div", { className: "__lxm_card" },
          h("h3", null, "蓝汐星空 2.0 治理台"),
          h("div", { className: "__lxm_row" },
            h("span", { className: "__lxm_muted" }, "独立的星标网页服务，数据与苍蓝琉璃完全隔离"),
            h("button", { type: "button", className: "__lxm_btn", onClick: openStarfield }, "打开蓝汐星空 2.0")),
          openErr && h("div", { className: "__lxm_err" }, `启动失败：${openErr}`),
          h("div", { className: "__lxm_muted", style: { marginTop: 8 } }, `独立数据目录：${dataDir || "（未获取）"}`)),
      );
    }

    // ── 插件入口 ─────────────────────────────────────────────────────────
    function apply(ctx) {
      injectStyle();
      const prefsRef = { current: { showInSidebar: true, showInRightSidebar: true, showTopLeft: true } };
      const dataDirRef = { current: null };
      let rightTabsSvc = null;

      // 0 延迟乐观刷新：先更新本地状态并即时注册/移除，再静默 POST 持久化
      const applyPrefs = (next) => {
        prefsRef.current = { ...prefsRef.current, ...next };
        syncSidebar();
        syncRightSidebar();
        syncHeader();
        postState(next).catch(() => {});
      };

      let sidebarDisposer = null;
      const syncSidebar = () => {
        if (prefsRef.current.showInSidebar && !sidebarDisposer) {
          sidebarDisposer = ctx.slots.inject("sidebar.panellist", () =>
            ctx.slots.register({ name: "sidebar.panellist", id: PANEL_KEY, order: 36, label: () => "蓝汐记忆" }, SidebarEntry));
        } else if (!prefsRef.current.showInSidebar && sidebarDisposer) {
          try { sidebarDisposer(); } catch {}
          sidebarDisposer = null;
        }
      };

      const renderStarfield = () =>
        h(StarfieldPage, { prefs: prefsRef.current, onToggleSidebar: () => applyPrefs({ showInSidebar: !prefsRef.current.showInSidebar }) });

      let rightTabDisposer = null;
      let rightPaneDisposer = null;
      let rightTitleDisposer = null;
      const disposeRight = () => {
        for (const fn of [rightTabDisposer, rightPaneDisposer, rightTitleDisposer]) {
          try { fn?.(); } catch {}
        }
        rightTabDisposer = rightPaneDisposer = rightTitleDisposer = null;
      };
      const syncRightSidebar = () => {
        if (prefsRef.current.showInRightSidebar) {
          if (!rightPaneDisposer) {
            rightPaneDisposer = ctx.slots.inject("sidebar.right.pane.tab", () =>
              ctx.slots.register({ name: "sidebar.right.pane.tab", key: PANEL_KEY }, renderStarfield));
          }
          if (!rightTitleDisposer) {
            rightTitleDisposer = ctx.slots.inject("sidebar.right.pane.tab.title", () =>
              ctx.slots.register({ name: "sidebar.right.pane.tab.title", key: PANEL_KEY }, RightSidebarTitle));
          }
          if (!rightTabDisposer && rightTabsSvc && typeof rightTabsSvc.register === "function") {
            try {
              const d = rightTabsSvc.register({
                id: PANEL_KEY,
                kind: "lanxi-memory",
                priority: "extension",
                title: () => "蓝汐记忆",
                guide: [{
                  id: PANEL_KEY,
                  order: 45,
                  title: () => "蓝汐记忆",
                  description: () => "蓝汐星空 2.0 长期记忆与认知图谱治理台（与苍蓝琉璃独立隔离）",
                  icon: SidebarEntry,
                }],
              });
              rightTabDisposer = typeof d === "function" ? d : () => {};
            } catch {}
          }
        } else {
          disposeRight();
        }
      };

      if (typeof ctx.inject === "function") {
        try {
          ctx.inject(["sidebarRightTabs"], (subCtx) => {
            rightTabsSvc = typeof subCtx?.get === "function" ? subCtx.get("sidebarRightTabs") : subCtx?.sidebarRightTabs;
            syncRightSidebar();
            if (typeof subCtx?.effect === "function") subCtx.effect(() => () => { rightTabsSvc = null; disposeRight(); });
          });
        } catch {}
      }

      const navigateTo = () => {
        const nav = ctx.navigator || ctx.nav || ctx.navigation;
        if (nav && typeof nav.open === "function") { try { nav.open(PANEL_KEY); return; } catch {} }
        if (nav && typeof nav.setActive === "function") { try { nav.setActive(PANEL_KEY); return; } catch {} }
        fetchState(true)
          .then((s) => { if (s.url) window.open(s.url, "_blank", "noopener"); })
          .catch(() => {});
      };

      ctx.slots.inject("main", () =>
        ctx.slots.register({ name: "main", key: PANEL_KEY }, renderStarfield));

      ctx.slots.inject("plugins.bundle.config", () =>
        ctx.slots.register({ name: "plugins.bundle.config", key: "dsh-lanxi-memory" }, () =>
          h(ConfigPage, { prefs: prefsRef.current, onChange: applyPrefs, dataDir: dataDirRef.current })));

      let headerDisposer = null;
      const syncHeader = () => {
        if (prefsRef.current.showTopLeft && !headerDisposer) {
          headerDisposer = ctx.slots.inject("conversation.session.header.utilities", () =>
            ctx.slots.register({ name: "conversation.session.header.utilities", id: "lanxi-memory-quick", order: 30, label: "蓝汐记忆" },
              () => h(QuickEntry, { onOpen: navigateTo })));
        } else if (!prefsRef.current.showTopLeft && headerDisposer) {
          try { headerDisposer(); } catch {}
          headerDisposer = null;
        }
      };

      // 先按默认配置立即挂载入口（0 延迟可见），再异步拉取持久化偏好同步
      syncSidebar();
      syncRightSidebar();
      syncHeader();

      fetchState(false)
        .then((s) => {
          prefsRef.current = {
            showInSidebar: s.showInSidebar !== false,
            showInRightSidebar: s.showInRightSidebar !== false,
            showTopLeft: s.showTopLeft !== false,
          };
          dataDirRef.current = s.dataDir || null;
          syncSidebar();
          syncRightSidebar();
          syncHeader();
        })
        .catch(() => {});

      return () => {
        try { sidebarDisposer?.(); } catch {}
        disposeRight();
        try { headerDisposer?.(); } catch {}
      };
    }

    function injectStyle() {
      if (typeof document === "undefined" || document.getElementById("__lxm_style")) return;
      const el = document.createElement("style");
      el.id = "__lxm_style";
      el.textContent = CSS;
      document.head.appendChild(el);
    }

    exports.apply = apply;
    exports.inject = inject;
    exports.name = NS;
    return module.exports;
  },
});
