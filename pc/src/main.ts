import { startUpdateChecks } from "./updates";
import { api } from "./api";
import { listen } from "@tauri-apps/api/event";
import type { InstanceInfo, LogEntry, TaskError, TaskRuntime } from "./types";
import { checkConnection, hydrate, pushLog, setInstances, setRuntime, state } from "./store";
import { bindShell, renderShell, setActiveNav, updateShell } from "./shell";
import { escapeHtml, refreshIcons, syncFooter, tickCountdowns, toast } from "./ui";

type PageMount = (root: HTMLElement) => Promise<() => void>;

const pages: Record<string, PageMount> = {
  overview: async (root) => (await import("./pages/overview")).mount(root),
  hunt: async (root) => (await import("./pages/hunt")).mount(root),
  instances: async (root) => (await import("./pages/instances")).mount(root),
  logs: async (root) => (await import("./pages/logs")).mount(root),
  config: async (root) => (await import("./pages/config")).mount(root),
  settings: async (root) => (await import("./pages/settings")).mount(root),
};

let cleanup: (() => void) | null = null;
let routeVersion = 0;

async function route(): Promise<void> {
  const version = ++routeVersion;
  const raw = window.location.hash.replace(/^#\/?/, "").split("?")[0];
  const key = pages[raw] ? raw : "overview";
  if (cleanup) {
    try {
      cleanup();
    } catch {
      /* ignore */
    }
    cleanup = null;
  }
  setActiveNav(key);
  const root = document.getElementById("page-root");
  if (!root) return;
  const pageRoot = document.createElement("div");
  root.replaceChildren(pageRoot);
  pageRoot.innerHTML = '<div class="page-loading" role="status"><span class="inline-spinner"></span> 正在加载…</div>';
  try {
    const dispose = await pages[key](pageRoot);
    if (version !== routeVersion) {
      dispose();
      return;
    }
    cleanup = dispose;
  } catch (error) {
    console.error(error);
    if (version !== routeVersion) return;
    pageRoot.innerHTML = `<div class="card card-pad"><div class="empty-state"><div class="empty-title">页面加载失败</div><div class="empty-desc">${escapeHtml(error)}</div></div></div>`;
  }
  syncFooter();
  refreshIcons();
  document.querySelector(".content")?.scrollTo({ top: 0 });
}

async function installTauriListeners(): Promise<void> {
  try {
    await listen<TaskRuntime>("task://state", (event) => {
      setRuntime(event.payload);
      updateShell();
      tickCountdowns();
    });
    await listen<LogEntry>("log://append", (event) => {
      pushLog(event.payload);
    });
    await listen<InstanceInfo>("task://success", (event) => {
      toast(`抢到实例 ${event.payload.displayName}`, "success", 8000);
      void api.listInstances().then(setInstances).catch(() => undefined);
    });
    await listen<TaskError>("task://error", (event) => {
      toast(`${event.payload.code}: ${event.payload.message}`, "error", 8000);
    });
  } catch (error) {
    console.warn("Tauri 事件桥接不可用：", error);
  }
}

async function boot(): Promise<void> {
  try {
    await hydrate();
  } catch (error) {
    document.getElementById("app")!.innerHTML = `<div style="padding:48px;color:#e7e9ef;font-family:system-ui">
      <h2 style="margin:0 0 8px">无法启动控制台</h2>
      <p style="color:#a7aebc;font-size:13px">${escapeHtml(error)}</p>
      <p style="color:#6f7787;font-size:12px">请确认应用以桌面模式运行，且本地配置目录可写。</p>
    </div>`;
    return;
  }
  renderShell();
  bindShell();
  updateShell();
  await installTauriListeners();

  window.addEventListener("hashchange", route);
  window.addEventListener("app:refresh", route);
  window.addEventListener("app:runtime-band", () => {
    updateShell();
    tickCountdowns();
  });

  if (!window.location.hash) {
    window.location.hash = "#/overview";
  } else {
    await route();
  }

  window.setInterval(() => {
    tickCountdowns();
    const sidebar = document.getElementById("nav-live");
    if (sidebar && state.runtime) {
      const running =
        state.runtime.status === "running" ||
        state.runtime.status === "waiting" ||
        state.runtime.status === "validating";
      sidebar.style.display = running ? "" : "none";
    }
  }, 1000);

  startUpdateChecks();

  // Connection state loads in the background; pages fetch their own resources.
  if (state.config?.ociConfigPath) {
    checkConnection(true).then(() => updateShell());
  }
}

window.addEventListener("DOMContentLoaded", boot);
