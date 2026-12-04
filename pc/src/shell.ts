import { version as appVersion } from "../package.json";
import { api } from "./api";
import { checkConnection, refreshConfig, setInstances, setQuota, state } from "./store";
import { escapeHtml, navigate, refreshIcons, toast, openModal } from "./ui";

const NAV = [
  { key: "overview", label: "总览", icon: "layout-dashboard" },
  { key: "hunt", label: "抢机任务", icon: "radar", live: true },
  { key: "instances", label: "实例", icon: "server" },
  { key: "logs", label: "日志", icon: "scroll-text" },
  { key: "config", label: "配置", icon: "sliders-horizontal", group: "system" },
  { key: "settings", label: "设置", icon: "settings", group: "system" },
];

function navHtml(): string {
  let html = '<div class="nav-label-text">工作台</div>';
  for (const [index, item] of NAV.entries()) {
    if (item.group === "system" && NAV[index - 1]?.group !== "system") html += '<div class="nav-label-text">系统</div>';
    html += `<a class="nav-item" href="#/${item.key}" data-nav-key="${item.key}" title="${item.label}">
      <i data-lucide="${item.icon}"></i><span>${item.label}</span>
      ${item.live ? '<span class="live-dot" id="nav-live" style="display:none"></span>' : ""}
    </a>`;
  }
  return html;
}

export function renderShell(): void {
  const root = document.getElementById("app");
  if (!root) return;
  root.innerHTML = `
  <div class="app-shell" data-viewport-mode="app-shell">
    <aside class="sidebar">
      <div class="brand">
        <svg class="brand-mark" viewBox="0 0 40 40" fill="none" aria-hidden="true">
          <circle cx="20" cy="20" r="16" stroke="currentColor" stroke-opacity="0.35" stroke-width="1.5"></circle>
          <circle cx="20" cy="20" r="9" stroke="currentColor" stroke-opacity="0.6" stroke-width="1.5"></circle>
          <circle cx="20" cy="20" r="2.6" fill="currentColor"></circle>
          <path d="M20 20 L33 8" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"></path>
        </svg>
        <div class="brand-text">
          <div class="brand-name">Arm Catcher</div>
          <div class="brand-sub">OCI 免费实例抢占</div>
        </div>
      </div>
      <nav class="nav-group" aria-label="主导航">${navHtml()}</nav>
      <div class="sidebar-foot">
        <div class="tenant-card" role="button" tabindex="0" id="tenant-card" aria-label="切换租户">
          <span class="tenant-avatar" id="tenant-avatar">P</span>
          <div class="tenant-text">
            <div class="tenant-name truncate-line" id="tenant-name">未配置</div>
            <div class="tenant-region truncate-line" id="tenant-region">尚未选择 Profile</div>
          </div>
          <i data-lucide="chevrons-up-down"></i>
        </div>
        <div class="side-status"><span class="status-dot is-idle" id="side-dot"></span><span id="side-status-text">API 待校验</span></div>
      </div>
    </aside>
    <div class="workspace">
      <header class="topbar">
        <div class="crumb">
          <span>控制台</span>
          <i data-lucide="chevron-right"></i>
          <span class="crumb-current" id="crumb-current">总览</span>
        </div>
        <div class="topbar-right">
          <span class="status-pill"><span class="status-dot is-idle" id="top-dot"></span><span id="top-status-text">API 待校验</span></span>
          <span class="chip"><i data-lucide="globe-2"></i><span id="top-region">未设置区域</span></span>
          <button class="icon-btn" type="button" id="top-bell" aria-label="通知"><i data-lucide="bell"></i><span class="notice-dot"></span></button>
          <div class="profile-chip" role="button" tabindex="0" id="top-profile" aria-label="租户菜单">
            <span class="avatar" id="top-avatar">P</span><span id="top-profile-name">未配置</span><i data-lucide="chevrons-up-down"></i>
          </div>
        </div>
      </header>
      <div class="content" data-scroll-region="primary">
        <div class="page-inner" id="page-root"></div>
      </div>
    </div>
  </div>`;
  refreshIcons();
}

export function bindShell(): void {
  ["tenant-card", "top-profile"].forEach((id) => {
    document.getElementById(id)?.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        openProfileMenu();
      }
    });
  });
  document.getElementById("tenant-card")?.addEventListener("click", openProfileMenu);
  document.getElementById("top-profile")?.addEventListener("click", openProfileMenu);
  document.getElementById("top-bell")?.addEventListener("click", () => navigate("logs"));
  document.getElementById("top-region")?.addEventListener("click", () => navigate("config"));
  document.getElementById("nav-live")?.addEventListener("click", () => navigate("hunt"));
}

export function setActiveNav(key: string): void {
  state.page = key;
  document.querySelectorAll<HTMLElement>(".nav-item").forEach((item) => {
    const active = item.dataset.navKey === key;
    item.classList.toggle("is-active", active);
    if (active) item.setAttribute("aria-current", "page");
    else item.removeAttribute("aria-current");
  });
  const crumb = document.getElementById("crumb-current");
  const nav = NAV.find((n) => n.key === key);
  if (crumb && nav) crumb.textContent = nav.label;
}

export function updateShell(): void {
  const config = state.config;
  const profileName = config?.profile || "未配置";
  const region = config?.region || "未设置区域";
  const letter = (profileName[0] || "?").toUpperCase();

  const setText = (id: string, text: string) => {
    const el = document.getElementById(id);
    if (el) el.textContent = text;
  };
  setText("tenant-name", profileName);
  setText("tenant-region", config?.region ? region : "尚未设置主区域");
  setText("tenant-avatar", letter);
  setText("top-profile-name", profileName);
  setText("top-avatar", letter);
  setText("top-region", region);

  const conn = state.connection;
  let statusText = "API 待校验";
  let dotClass = "is-idle";
  if (conn.status === "checking") {
    statusText = "API 校验中…";
    dotClass = "is-warning";
  } else if (conn.status === "ok") {
    statusText = `OCI API 已连接 · v${state.appInfo?.version ?? appVersion}`;
    dotClass = "";
  } else if (conn.status === "error") {
    statusText = "OCI API 未连接";
    dotClass = "is-error";
  }
  setText("side-status-text", statusText);
  setText("top-status-text", conn.status === "ok" ? "API 正常" : conn.status === "error" ? "API 异常" : conn.status === "checking" ? "API 校验中…" : "API 待校验");
  ["side-dot", "top-dot"].forEach((id) => {
    const dot = document.getElementById(id);
    if (!dot) return;
    dot.className = `status-dot ${dotClass}`.trim();
  });

  const live = document.getElementById("nav-live");
  if (live) {
    const running = state.runtime?.status === "running" || state.runtime?.status === "waiting" || state.runtime?.status === "validating";
    live.style.display = running ? "" : "none";
  }
}

function openProfileMenu(): void {
  const profiles = state.profiles;
  const active = state.config?.profile;
  const rows = profiles.length
    ? profiles
        .map(
          (p) => `<button class="profile-menu-row ${p.name === active ? "is-active" : ""}" data-profile="${escapeHtml(p.name)}" type="button">
            <span class="profile-menu-name">${escapeHtml(p.name)}</span>
            <span class="profile-menu-region">${escapeHtml(p.region || "未设置区域")}</span>
            ${p.name === active ? '<span class="badge badge-success">当前</span>' : '<span class="badge badge-neutral">切换</span>'}
          </button>`
        )
        .join("")
    : `<div class="empty-state" style="padding:26px 10px"><div class="empty-title">还没有 Profile</div><div class="empty-desc">先在设置页添加一个租户 Profile。</div></div>`;

  const handle = openModal(
    `<div class="modal-head"><div class="modal-title">切换租户 Profile</div></div>
     <div class="modal-body profile-menu">${rows}</div>
     <div class="modal-foot">
       <button class="btn btn-ghost" type="button" data-manage>管理 Profile</button>
     </div>`,
    420
  );
  handle.overlay.querySelector("[data-manage]")?.addEventListener("click", () => {
    handle.close();
    navigate("settings");
  });
  handle.overlay.querySelectorAll<HTMLElement>("[data-profile]").forEach((row) => {
    row.addEventListener("click", async () => {
      const name = row.dataset.profile as string;
      try {
        await api.switchProfile(name);
        await refreshConfig();
        setInstances([]);
        setQuota(null);
        state.connection = { status: "unknown", info: null, error: null, checkedAt: null };
        updateShell();
        void checkConnection(true).then(updateShell);
        handle.close();
        toast(`已切换到 ${name}`, "success");
        window.dispatchEvent(new CustomEvent("app:refresh"));
      } catch (error) {
        toast(String(error), "error");
      }
    });
  });
  refreshIcons();
}
