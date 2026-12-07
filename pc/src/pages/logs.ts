import tpl from "./logs.html?raw";
import { api } from "../api";
import { EVT, on, state } from "../store";
import type { LogEntry, LogFilter, PagedLogs } from "../types";
import {
  confirmDialog,
  durationMs,
  escapeHtml,
  fmtClock,
  fmtNumber,
  openModal,
  refreshIcons,
  toast,
} from "../ui";

const SOURCE_LABELS: Record<string, string> = {
  task: "抢机任务",
  oci: "OCI API",
  notify: "通知",
  config: "配置",
  instance: "实例",
};

const LEVEL_LABELS: Record<string, string> = {
  info: "INFO",
  warn: "WARN",
  error: "ERROR",
  ok: "OK",
};

let filter: LogFilter = {
  search: "",
  level: "all",
  source: "all",
  sinceHours: 0,
  page: 1,
  pageSize: 100,
};
let follow = true;
let lastPage: PagedLogs | null = null;
let reloadTimer = 0;

function q<T extends Element = HTMLElement>(root: HTMLElement, sel: string): T | null {
  return root.querySelector<T>(sel);
}

function levelClass(level: string): string {
  return `lvl lvl-${level}`;
}

function renderRows(root: HTMLElement) {
  const host = q(root, "#logs-rows");
  if (!host) return;
  if (!lastPage) {
    host.innerHTML = '<div class="page-loading">正在加载日志…</div>';
    return;
  }
  if (!lastPage.items.length) {
    host.innerHTML = '<div class="empty-state"><i data-lucide="scroll-text"></i><div class="empty-title">没有匹配的日志</div><div class="empty-desc">调整搜索或筛选条件后再试。</div></div>';
    return;
  }
  host.innerHTML = lastPage.items
    .map((entry) => {
      const source = SOURCE_LABELS[entry.source] ?? entry.source;
      const requestId = entry.requestId
        ? ` · request ${escapeHtml(entry.requestId.slice(0, 8))}…${escapeHtml(entry.requestId.slice(-4))}`
        : "";
      return `<div class="logrow">
        <span class="log-time">${escapeHtml(fmtClock(entry.ts))}</span>
        <span class="${levelClass(entry.level)}">${escapeHtml(LEVEL_LABELS[entry.level] ?? entry.level.toUpperCase())}</span>
        <span class="logsrc">${escapeHtml(source)}</span>
        <span class="logtext">${escapeHtml(entry.message)}${requestId}</span>
        <span class="log-dur">${durationMs(entry.durationMs ?? null)}</span>
      </div>`;
    })
    .join("");
}

function renderFooter(root: HTMLElement) {
  const page = lastPage;
  const total = page?.total ?? 0;
  const pageSize = filter.pageSize;
  const start = total === 0 ? 0 : (filter.page - 1) * pageSize + 1;
  const end = Math.min(total, filter.page * pageSize);
  const note = q(root, "#logs-note");
  if (note) note.textContent = `共 ${fmtNumber(total)} 条`;
  const range = q(root, "#logs-range");
  if (range) range.textContent = `显示 ${start}–${end} 条，共 ${fmtNumber(total)} 条`;
  const prev = q<HTMLButtonElement>(root, "#logs-prev");
  if (prev) prev.disabled = filter.page <= 1;
  const next = q<HTMLButtonElement>(root, "#logs-next");
  if (next) next.disabled = total === 0 || filter.page * pageSize >= total;
  const followEl = q(root, "#logs-follow");
  if (followEl) followEl.classList.toggle("is-off", !follow);
  const followText = q(root, "#logs-follow-text");
  if (followText) followText.textContent = follow ? "实时跟随已开启" : "实时跟随已暂停";
}

let loadVersion = 0;
async function load(root: HTMLElement, flash = false) {
  const version = ++loadVersion;
  const request = { ...filter };
  try {
    const result = await api.readLogs(request);
    if (version !== loadVersion || !root.isConnected) return;
    lastPage = result;
    renderRows(root);
    renderFooter(root);
    refreshIcons();
    if (flash) toast("日志已刷新", "success");
  } catch (error) {
    if (version === loadVersion && root.isConnected) toast(String(error), "error");
  }
}

function scheduleFollow(root: HTMLElement) {
  if (!follow || filter.page !== 1) return;
  window.clearTimeout(reloadTimer);
  reloadTimer = window.setTimeout(() => {
    // Live entries are already in the local store; reload to apply filters.
    load(root).catch(() => undefined);
  }, 700);
}

function exportDialog(root: HTMLElement) {
  const handle = openModal(
    `<div class="modal-head"><div class="modal-title">导出日志</div></div>
     <div class="modal-body">将导出当前筛选结果（${fmtNumber(lastPage?.total ?? 0)} 条）。</div>
     <div class="modal-foot">
       <button class="btn btn-ghost" type="button" data-format="txt"><i data-lucide="file-text"></i>文本</button>
       <button class="btn btn-primary" type="button" data-format="json"><i data-lucide="braces"></i>JSON</button>
     </div>`,
    420
  );
  handle.overlay.querySelectorAll<HTMLElement>("[data-format]").forEach((button) => {
    button.addEventListener("click", async () => {
      const format = button.dataset.format as "txt" | "json";
      if (handle.overlay.getAttribute("aria-busy") === "true") return;
      handle.overlay.setAttribute("aria-busy", "true");
      handle.overlay.querySelectorAll<HTMLButtonElement>("[data-format]").forEach(el => el.disabled = true);
      const request = { ...filter };
      try {
        const path = await api.exportLogs(request, format);
        handle.close();
        toast(`日志已导出：${path}`, "success", 7000);
        load(root).catch(() => undefined);
      } catch (error) {
        toast(String(error), "error");
      } finally {
        handle.overlay.removeAttribute("aria-busy");
        handle.overlay.querySelectorAll<HTMLButtonElement>("[data-format]").forEach(el => el.disabled = false);
      }
    });
  });
}

export async function mount(root: HTMLElement): Promise<() => void> {
  ++loadVersion;
  root.innerHTML = tpl;
  lastPage = null;
  filter = { search: "", level: "all", source: "all", sinceHours: null, page: 1, pageSize: 100 };

  // Normalize the toolbar selects produced by the design.
  const source = q<HTMLSelectElement>(root, "#logs-source");
  if (source) {
    source.innerHTML = `
      <option value="all">全部来源</option>
      <option value="task">抢机任务</option>
      <option value="oci">OCI API</option>
      <option value="notify">通知</option>
      <option value="config">配置</option>
      <option value="instance">实例</option>`;
  }
  const time = q<HTMLSelectElement>(root, "#logs-time");
  if (time) {
    time.innerHTML = `
      <option value="0">全部时间</option>
      <option value="1">最近 1 小时</option>
      <option value="24">最近 24 小时</option>
      <option value="168">最近 7 天</option>`;
  }

  const search = q<HTMLInputElement>(root, "#logs-search");
  let searchTimer = 0;
  const onSearch = () => {
    window.clearTimeout(searchTimer);
    searchTimer = window.setTimeout(() => {
      filter.search = search?.value.trim() ?? "";
      filter.page = 1;
      load(root);
    }, 260);
  };
  search?.addEventListener("input", onSearch);

  const onLevel = (event: MouseEvent) => {
    const button = (event.target as HTMLElement).closest<HTMLElement>("#logs-level button");
    if (!button) return;
    const buttons = Array.from(root.querySelectorAll<HTMLElement>("#logs-level button"));
    buttons.forEach((b) => b.classList.toggle("is-active", b === button));
    const index = buttons.indexOf(button);
    filter.level = ["all", "info", "warn", "error"][index] ?? "all";
    filter.page = 1;
    load(root);
  };
  const onSource = () => {
    filter.source = source?.value ?? "all";
    filter.page = 1;
    load(root);
  };
  const onTime = () => {
    const value = Number(time?.value ?? "0");
    filter.sinceHours = value > 0 ? value : null;
    filter.page = 1;
    load(root);
  };
  source?.addEventListener("change", onSource);
  time?.addEventListener("change", onTime);
  q(root, "#logs-level")?.addEventListener("click", onLevel);

  const onClick = async (event: MouseEvent) => {
    const target = event.target as HTMLElement;
    if (target.closest("#logs-prev")) {
      if (filter.page > 1) {
        filter.page -= 1;
        await load(root);
      }
      return;
    }
    if (target.closest("#logs-next")) {
      filter.page += 1;
      await load(root);
      return;
    }
    if (target.closest("#logs-follow")) {
      follow = !follow;
      renderFooter(root);
      if (follow) {
        filter.page = 1;
        await load(root);
        toast("实时跟随已开启", "success");
      } else {
        toast("实时跟随已暂停", "info");
      }
      return;
    }
    if (target.closest("#logs-export")) {
      exportDialog(root);
      return;
    }
    if (target.closest("#logs-clear")) {
      const ok = await confirmDialog({
        title: "清空日志",
        message: "将删除本机保存的全部日志，且不可恢复。确认清空？",
        confirmText: "清空日志",
        danger: true,
      });
      if (!ok) return;
      try {
        await api.clearLogs();
        state.recent = [];
        lastPage = null;
        await load(root);
        toast("日志已清空", "success");
      } catch (error) {
        toast(String(error), "error");
      }
    }
  };
  root.addEventListener("click", onClick);

  const off = on<LogEntry>(EVT.log, () => scheduleFollow(root));

  await load(root);
  return () => {
    ++loadVersion;
    off();
    root.removeEventListener("click", onClick);
    source?.removeEventListener("change", onSource);
    time?.removeEventListener("change", onTime);
    search?.removeEventListener("input", onSearch);
    q(root, "#logs-level")?.removeEventListener("click", onLevel);
    window.clearTimeout(searchTimer);
    window.clearTimeout(reloadTimer);
  };
}
