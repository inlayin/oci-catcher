import { version as appVersion } from "../package.json";
import { createIcons } from "lucide";
import { appIcons } from "./icons";
import type { TaskStatus } from "./types";

export function refreshIcons() {
  try {
    createIcons({ icons: appIcons });
  } catch {
    /* icons are decorative */
  }
}

export function escapeHtml(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function fmtNumber(value: number | null | undefined): string {
  if (value === null || value === undefined || Number.isNaN(value)) return "—";
  return value.toLocaleString("zh-CN");
}

export function fmtDecimal(value: number | null | undefined, digits = 1): string {
  if (value === null || value === undefined || Number.isNaN(value)) return "—";
  return Number(value.toFixed(digits)).toString();
}

export function fmtDateTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function fmtClock(iso: string | null | undefined, millis = true): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const pad = (n: number, len = 2) => String(n).padStart(len, "0");
  const base = `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
  return millis ? `${base}.${pad(date.getMilliseconds(), 3)}` : base;
}

export function timeAgo(iso: string | null | undefined): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  const diff = Date.now() - date.getTime();
  if (diff < 0) return "即将";
  const seconds = Math.floor(diff / 1000);
  if (seconds < 10) return "刚刚";
  if (seconds < 60) return `${seconds} 秒前`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} 分钟前`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} 小时前`;
  return `${Math.floor(hours / 24)} 天前`;
}

export function splitDuration(ms: number): { days: number; hours: number; minutes: number; text: string } {
  const totalMinutes = Math.max(0, Math.floor(ms / 60000));
  const days = Math.floor(totalMinutes / 1440);
  const hours = Math.floor((totalMinutes % 1440) / 60);
  const minutes = totalMinutes % 60;
  let text = "";
  if (days > 0) text += `${days} 天 `;
  if (days > 0 || hours > 0) text += `${hours} 小时 `;
  text += `${minutes} 分`;
  return { days, hours, minutes, text: text.trim() };
}

export function durationMs(value: number | null | undefined): string {
  if (value === null || value === undefined) return "—";
  if (value < 100) return `${value}ms`;
  if (value < 1000) return `${value}ms`;
  if (value < 60000) return `${(value / 1000).toFixed(1)}s`;
  return `${Math.round(value / 60000)}m`;
}

export function countdownText(iso: string | null | undefined): string {
  if (!iso) return "—";
  const target = new Date(iso).getTime();
  if (Number.isNaN(target)) return "—";
  const remaining = Math.max(0, Math.floor((target - Date.now()) / 1000));
  const hours = Math.floor(remaining / 3600);
  const minutes = Math.floor((remaining % 3600) / 60);
  const seconds = remaining % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  if (hours > 0) return `${hours}:${pad(minutes)}:${pad(seconds)}`;
  return `${pad(minutes)}:${pad(seconds)}`;
}

export function uptimeSince(iso: string | null | undefined): string {
  if (!iso) return "未运行";
  const start = new Date(iso).getTime();
  if (Number.isNaN(start)) return "未运行";
  return splitDuration(Date.now() - start).text;
}

export interface StatusMeta {
  label: string;
  badge: string;
  dot: boolean;
  isRunning: boolean;
}

export function statusMeta(status: TaskStatus | string | null | undefined): StatusMeta {
  switch (status) {
    case "validating":
      return { label: "校验中", badge: "badge-primary", dot: true, isRunning: true };
    case "running":
      return { label: "RUNNING · 抢占中", badge: "badge-primary", dot: true, isRunning: true };
    case "waiting":
      return { label: "RUNNING · 等待重试", badge: "badge-primary", dot: true, isRunning: true };
    case "stopping":
      return { label: "停止中", badge: "badge-warning", dot: true, isRunning: true };
    case "success":
      return { label: "已抢到实例", badge: "badge-success", dot: true, isRunning: false };
    case "stopped":
      return { label: "已停止", badge: "badge-neutral", dot: false, isRunning: false };
    case "error":
      return { label: "出错", badge: "badge-error", dot: true, isRunning: false };
    default:
      return { label: "IDLE · 未启动", badge: "badge-neutral", dot: false, isRunning: false };
  }
}

/** `Abcd:AP-CHUNCHEON-1-AD-2` → `AD-2` for dense UI cells. */
export function adShort(name: string | null | undefined): string {
  if (!name) return "—";
  const match = /AD-(\d+)$/i.exec(name);
  if (match) return `AD-${match[1]}`;
  const tail = name.split(":").pop() ?? name;
  return tail.trim() || name;
}

export function badge(label: string, tone: string, dot = true): string {
  return `<span class="badge ${tone}">${dot ? '<span class="badge-dot"></span>' : ""}${escapeHtml(label)}</span>`;
}

export function timelineClass(level: string): string {
  switch (level) {
    case "ok":
      return "is-success";
    case "warn":
      return "is-warning";
    case "error":
      return "is-error";
    default:
      return "is-primary";
  }
}

let toastHost: HTMLElement | null = null;

export function toast(message: string, level: "info" | "success" | "warning" | "error" = "info", timeout = 4200) {
  if (!toastHost) {
    toastHost = document.createElement("div");
    toastHost.className = "toast-host";
    toastHost.id = "toast-host";
    toastHost.setAttribute("aria-live", "polite");
    toastHost.setAttribute("aria-relevant", "additions");
    document.body.appendChild(toastHost);
  }
  const el = document.createElement("div");
  el.className = `toast toast-${level}`;
  el.setAttribute("role", level === "error" ? "alert" : "status");
  el.innerHTML = `<span>${escapeHtml(message)}</span>`;
  toastHost.appendChild(el);
  requestAnimationFrame(() => el.classList.add("is-visible"));
  window.setTimeout(() => {
    el.classList.remove("is-visible");
    window.setTimeout(() => el.remove(), 200);
  }, timeout);
}

export interface ModalHandle {
  overlay: HTMLElement;
  body: HTMLElement;
  close: () => void;
}

let modalId = 0;

export function openModal(contentHtml: string, width = 440): ModalHandle {
  const previousFocus = document.activeElement as HTMLElement | null;
  const overlay = document.createElement("div");
  overlay.className = "modal-overlay";
  overlay.innerHTML = `<div class="modal" role="dialog" aria-modal="true" tabindex="-1" style="width:${width}px">${contentHtml}</div>`;
  const body = overlay.querySelector<HTMLElement>(".modal")!;
  const title = body.querySelector<HTMLElement>(".modal-title");
  if (title) {
    title.id = `modal-title-${++modalId}`;
    body.setAttribute("aria-labelledby", title.id);
  }
  document.body.appendChild(overlay);
  let closed = false;
  const focusable = () => Array.from(body.querySelectorAll<HTMLElement>(
    'button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), a[href], [tabindex="0"]'
  )).filter((el) => el.getClientRects().length > 0);
  const onKey = (event: KeyboardEvent) => {
    if (Array.from(document.querySelectorAll(".modal-overlay")).slice(-1)[0] !== overlay) return;
    if (event.key === "Escape") {
      event.preventDefault();
      close();
    }
    if (event.key === "Tab") {
      const items = focusable();
      const first = items[0] ?? body;
      const last = items[items.length - 1] ?? body;
      if (event.shiftKey && (document.activeElement === first || document.activeElement === body)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (document.activeElement === last || document.activeElement === body)) {
        event.preventDefault();
        first.focus();
      }
    }
  };
  const close = () => {
    if (closed) return;
    closed = true;
    window.removeEventListener("keydown", onKey);
    overlay.dispatchEvent(new Event("modal:close"));
    overlay.classList.remove("is-visible");
    overlay.style.pointerEvents = "none";
    if (previousFocus?.isConnected) previousFocus.focus();
    window.setTimeout(() => overlay.remove(), 160);
  };
  overlay.addEventListener("mousedown", (event) => {
    if (event.target === overlay) close();
  });
  window.addEventListener("keydown", onKey);
  requestAnimationFrame(() => {
    if (closed) return;
    overlay.classList.add("is-visible");
    (body.querySelector<HTMLElement>("[data-input], [data-cancel]") ?? focusable()[0] ?? body).focus();
  });
  refreshIcons();
  return { overlay, body, close };
}

export function confirmDialog(options: {
  title: string;
  message: string;
  confirmText?: string;
  cancelText?: string;
  danger?: boolean;
}): Promise<boolean> {
  return new Promise((resolve) => {
    const handle = openModal(
      `<div class="modal-head"><div class="modal-title">${escapeHtml(options.title)}</div></div>
       <div class="modal-body">${escapeHtml(options.message)}</div>
       <div class="modal-foot">
         <button class="btn btn-ghost" type="button" data-cancel>${escapeHtml(options.cancelText ?? "取消")}</button>
         <button class="btn ${options.danger ? "btn-danger" : "btn-primary"}" type="button" data-ok>${escapeHtml(options.confirmText ?? "确认")}</button>
       </div>`
    );
    let done = false;
    const finish = (value: boolean) => {
      if (done) return;
      done = true;
      handle.close();
      resolve(value);
    };
    handle.overlay.addEventListener("modal:close", () => finish(false), { once: true });
    handle.overlay.querySelector("[data-ok]")?.addEventListener("click", () => finish(true));
    handle.overlay.querySelector("[data-cancel]")?.addEventListener("click", () => finish(false));
    handle.overlay.addEventListener("mousedown", (event) => {
      if (event.target === handle.overlay) finish(false);
    });
  });
}

export function promptDialog(options: {
  title: string;
  label: string;
  value?: string;
  placeholder?: string;
  multiline?: boolean;
  confirmText?: string;
}): Promise<string | null> {
  return new Promise((resolve) => {
    const input = options.multiline
      ? `<textarea class="input" rows="4" data-input placeholder="${escapeHtml(options.placeholder ?? "")}">${escapeHtml(options.value ?? "")}</textarea>`
      : `<input class="input" data-input value="${escapeHtml(options.value ?? "")}" placeholder="${escapeHtml(options.placeholder ?? "")}">`;
    const handle = openModal(
      `<div class="modal-head"><div class="modal-title">${escapeHtml(options.title)}</div></div>
       <div class="modal-body"><label class="label">${escapeHtml(options.label)}</label>${input}</div>
       <div class="modal-foot">
         <button class="btn btn-ghost" type="button" data-cancel>取消</button>
         <button class="btn btn-primary" type="button" data-ok>${escapeHtml(options.confirmText ?? "确定")}</button>
       </div>`
    );
    let done = false;
    const finish = (value: string | null) => {
      if (done) return;
      done = true;
      handle.close();
      resolve(value);
    };
    const field = handle.overlay.querySelector("[data-input]") as HTMLInputElement | HTMLTextAreaElement;
    handle.overlay.addEventListener("modal:close", () => finish(null), { once: true });
    handle.overlay.querySelector("[data-ok]")?.addEventListener("click", () => finish(field.value));
    handle.overlay.querySelector("[data-cancel]")?.addEventListener("click", () => finish(null));
    handle.overlay.addEventListener("mousedown", (event) => {
      if (event.target === handle.overlay) finish(null);
    });
    field?.addEventListener("keydown", (event) => {
      if ((event as KeyboardEvent).key === "Enter" && !options.multiline) finish(field.value);
    });
  });
}

export function cardBody(anchor: Element | null): HTMLElement | null {
  return (anchor?.closest(".card")?.querySelector(".card-body") as HTMLElement) ?? null;
}

export function navigate(page: string) {
  window.location.hash = `#/${page}`;
}

export function emptyBlock(icon: string, title: string, desc: string, actionHtml = ""): string {
  return `<div class="empty-state">
    <i data-lucide="${icon}"></i>
    <div class="empty-title">${escapeHtml(title)}</div>
    <div class="empty-desc">${escapeHtml(desc)}</div>
    ${actionHtml}
  </div>`;
}

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const area = document.createElement("textarea");
      area.value = text;
      area.style.position = "fixed";
      area.style.opacity = "0";
      document.body.appendChild(area);
      area.select();
      const ok = document.execCommand("copy");
      area.remove();
      return ok;
    } catch {
      return false;
    }
  }
}

export function errorMessage(error: unknown): string {
  if (typeof error === "string") return error;
  if (error instanceof Error) return error.message;
  return String(error);
}

/** Update every `[data-countdown]` element from its `data-next` timestamp. */
export function tickCountdowns() {
  document.querySelectorAll<HTMLElement>("[data-countdown]").forEach((el) => {
    const next = el.dataset.next;
    const value = next ? countdownText(next) : "—";
    if (el.textContent !== value) el.textContent = value;
    const radar = el.closest(".radar");
    if (radar) radar.setAttribute("aria-label", next ? `距下次尝试 ${value}` : "等待任务启动");
  });
  document.querySelectorAll<HTMLElement>("[data-uptime]").forEach((el) => {
    const text = uptimeSince(el.dataset.uptime);
    if (el.textContent !== text) el.textContent = text;
  });
}

export function syncFooter() {
  const version = `v${appVersion}`;
  document.querySelectorAll<HTMLElement>(".app-foot span:first-child").forEach((el) => {
    el.textContent = `OCI Arm Catcher ${version} · MIT 协议`;
  });
}
