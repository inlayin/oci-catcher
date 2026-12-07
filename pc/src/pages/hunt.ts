import tpl from "./hunt.html?raw";
import { api } from "../api";
import { EVT, on, saveConfig, state, setRuntime } from "../store";
import type { LogEntry, TaskConfig, TaskRuntime } from "../types";
import {
  adShort,
  badge,
  confirmDialog,
  countdownText,
  escapeHtml,
  fmtDateTime,
  fmtDecimal,
  fmtNumber,
  navigate,
  promptDialog,
  refreshIcons,
  statusMeta,
  timeAgo,
  toast,
  uptimeSince,
} from "../ui";

function q<T extends Element = HTMLElement>(root: HTMLElement, sel: string): T | null {
  return root.querySelector<T>(sel);
}

function isLive(status: string | undefined): boolean {
  return status === "running" || status === "waiting" || status === "validating";
}

let clearedAt = 0;
let taskActionBusy = false;
async function runTaskAction(root: HTMLElement, action: () => Promise<void>) {
  if (taskActionBusy) return;
  taskActionBusy = true; renderActions(root); refreshIcons();
  try { await action(); }
  finally { taskActionBusy = false; if (root.isConnected) { renderActions(root); refreshIcons(); } }
}


function adStatusMeta(status: string): { label: string; tone: string } {
  switch (status) {
    case "capacity":
      return { label: "缺货", tone: "badge-warning" };
    case "trying":
      return { label: "尝试中", tone: "badge-primary" };
    case "available":
      return { label: "有容量", tone: "badge-success" };
    case "error":
      return { label: "失败", tone: "badge-error" };
    default:
      return { label: "待探测", tone: "badge-neutral" };
  }
}

function renderActions(root: HTMLElement) {
  const host = q(root, "#hunt-actions");
  if (!host) return;
  const live = isLive(state.runtime?.status);
  if (live) {
    host.innerHTML = `
      <button class="btn btn-danger" type="button" data-action="stop"><i data-lucide="square"></i>停止任务</button>
      <button class="btn btn-primary" type="button" data-action="retry"><i data-lucide="rotate-cw"></i>立即重试</button>`;
  } else {
    host.innerHTML = `
      <button class="btn btn-ghost" type="button" data-action="edit"><i data-lucide="sliders-horizontal"></i>编辑配置</button>
      <button class="btn btn-primary" type="button" data-action="start"><i data-lucide="play"></i>开始抢机</button>`;
  }
  host.querySelectorAll<HTMLButtonElement>('button[data-action]').forEach(button => {
    button.disabled = taskActionBusy;
    button.setAttribute("aria-busy", String(taskActionBusy));
  });
}

function renderRunCard(root: HTMLElement) {
  const runtime = state.runtime;
  const config = state.config;
  const status = runtime?.status;
  const meta = statusMeta(status);

  const eyebrow = q(root, "#hunt-eyebrow");
  if (eyebrow) {
    eyebrow.innerHTML = `${isLive(status) ? '<span class="pulse"></span>' : ""}${escapeHtml(meta.label)}`;
  }
  const title = q(root, "#hunt-title");
  if (title) {
    title.textContent =
      status === "success"
        ? "已抢到实例"
        : status === "error"
          ? "任务已停止"
          : isLive(status)
            ? "正在抢占 A1 容量"
            : "任务待启动";
  }
  const desc = q(root, "#hunt-run-desc");
  if (desc) {
    if (!config) {
      desc.textContent = "请先在配置页填写凭据与资源信息。";
    } else {
      const ads = config.availabilityDomains.map((ad) => adShort(ad)).join(" → ");
      desc.innerHTML = `每 ${config.retryIntervalSec} 秒尝试一次，按 ${escapeHtml(ads || "—")} 顺序轮换；网络错误时保留同一 <span class="mono">opc-retry-token</span>，避免重复创建。`;
    }
  }
  const uptime = q(root, "#hunt-uptime");
  if (uptime) {
    uptime.textContent = isLive(status)
      ? `已运行 ${uptimeSince(runtime?.startedAt)}`
      : runtime?.startedAt
        ? `上次运行 ${uptimeSince(runtime.startedAt)}`
        : "未运行";
  }
  const cd = q(root, "#hunt-countdown");
  if (cd) {
    if (status === "waiting" && runtime?.nextAttemptAt) {
      cd.dataset.countdown = "1";
      cd.dataset.next = runtime.nextAttemptAt;
      cd.textContent = countdownText(runtime.nextAttemptAt);
    } else {
      cd.removeAttribute("data-countdown");
      cd.removeAttribute("data-next");
      cd.textContent = status === "success" ? "OK" : status === "error" ? "ERR" : "—";
    }
  }
  const next = q(root, "#hunt-next");
  if (next) {
    if (config && status === "waiting") {
      const index = Math.min((runtime?.rotationIndex ?? 0) + 1, config.availabilityDomains.length);
      next.textContent = `下一轮：${adShort(runtime?.currentAd)} · 第 ${fmtNumber((runtime?.attempts ?? 0) + 1)} 次`;
      if (!index) next.textContent = "—";
    } else if (status === "success") {
      next.textContent = runtime?.instanceId ? `实例 ${runtime.instanceId.slice(0, 22)}…` : "实例创建成功";
    } else if (runtime?.lastError) {
      next.textContent = `${runtime.lastError.code} · ${runtime.lastError.message}`;
    } else {
      next.textContent = "尚未开始尝试";
    }
  }

  const chips = q(root, "#hunt-intervals");
  if (chips) {
    const current = config?.retryIntervalSec ?? 300;
    chips.innerHTML = [
      { sec: 60, label: "1 分钟" },
      { sec: 300, label: "5 分钟" },
      { sec: 600, label: "10 分钟" },
    ]
      .map(
        (c) =>
          `<button class="iv-chip ${current === c.sec ? "is-active" : ""}" type="button" data-interval="${c.sec}">${c.label}</button>`
      )
      .join("");
  }
}

function renderAdList(root: HTMLElement) {
  const host = q(root, "#hunt-ad-list");
  const config = state.config;
  if (!host || !config) return;
  if (!config.availabilityDomains.length) {
    host.innerHTML = `<div class="empty-state"><div class="empty-title">还没有可用域</div><div class="empty-desc">添加可用域后任务才能轮换尝试。</div><button class="btn btn-ghost btn-sm" type="button" data-action="add-ad">添加可用域</button></div>`;
    return;
  }
  const stats = new Map((state.runtime?.adStats ?? []).map((s) => [s.name, s]));
  host.innerHTML = config.availabilityDomains
    .map((ad, index) => {
      const disabled = config.disabledAvailabilityDomains.includes(ad);
      const stat = stats.get(ad);
      const meta = adStatusMeta(stat?.status ?? "unknown");
      return `<div class="ad-row" draggable="true" data-ad="${escapeHtml(ad)}" data-index="${index}">
        <span class="ad-grip" data-grip><i data-lucide="grip-vertical"></i></span>
        <button class="switch" type="button" role="switch" aria-checked="${disabled ? "false" : "true"}" aria-label="启用 ${escapeHtml(ad)}" data-toggle-ad="${escapeHtml(ad)}"></button>
        <div class="row-main">
          <div class="row-title truncate-line">${escapeHtml(adShort(ad))}</div>
          <div class="row-sub truncate-line mono">${escapeHtml(ad)}</div>
        </div>
        ${disabled ? badge("已停用", "badge-neutral", false) : badge(meta.label, meta.tone)}
        <span class="ad-order">顺位 ${index + 1}</span>
      </div>`;
    })
    .join("");
}

function renderParams(root: HTMLElement) {
  const config = state.config;
  const kv = q(root, "#hunt-params-kv");
  if (!kv || !config) return;
  const rows: Array<[string, string]> = [
    ["Compartment", config.compartmentId || "未填写"],
    ["Subnet", config.subnetId || "未填写"],
    ["Image", config.imageId || "未选择"],
    ["SSH Key", config.sshKeyFile || "未填写"],
    ["启动盘", `${config.bootVolumeGb} GB`],
    ["显示名称", config.displayName],
    ["最大尝试", config.maxAttempts ? `${config.maxAttempts} 次` : "无限"],
  ];
  kv.innerHTML = rows
    .map(
      ([key, value]) =>
        `<dt>${escapeHtml(key)}</dt><dd class="mono truncate-line">${escapeHtml(value)}</dd>`
    )
    .join("");
  const sub = q(root, "#hunt-params-sub");
  if (sub) sub.textContent = `${config.profile} · ${config.region || "未设置区域"}`;
  const desc = q(root, "#hunt-desc");
  if (desc) {
    desc.textContent = `${config.shape} · ${fmtDecimal(config.ocpus)} OCPU / ${fmtDecimal(config.memoryGb)} GB · ${
      config.region || "未设置区域"
    } · ${config.availabilityDomains.length} 个可用域`;
  }
}

function renderStream(root: HTMLElement) {
  const host = q(root, "#hunt-stream");
  if (!host) return;
  const items = state.recent
    .filter((entry) => (entry.source === "task" || entry.source === "oci") && new Date(entry.ts).getTime() >= clearedAt)
    .slice(0, 10);
  if (!items.length) {
    host.innerHTML = '<div class="log-line"><span class="log-time">--:--:--</span><span class="log-msg">[info] 等待任务启动…</span></div>';
    return;
  }
  const cls = (level: string) =>
    level === "error" ? "is-error" : level === "warn" ? "is-warn" : level === "ok" ? "is-success" : "";
  host.innerHTML = items
    .map((entry) => {
      const time = new Date(entry.ts).toLocaleTimeString("zh-CN", { hour12: false });
      return `<div class="log-line"><span class="log-time">${escapeHtml(time)}</span><span class="log-msg ${cls(entry.level)}">[${escapeHtml(
        entry.level
      )}] ${escapeHtml(entry.message)}</span></div>`;
    })
    .join("");
  const sub = q(root, "#hunt-attempt-sub");
  if (sub) sub.textContent = `最近 ${items.length} 条 · 实时追加`;
}

function render(root: HTMLElement) {
  renderActions(root);
  renderRunCard(root);
  renderAdList(root);
  renderParams(root);
  renderStream(root);
  const foot = q(root, "#hunt-foot");
  if (foot) {
    foot.textContent = isLive(state.runtime?.status)
      ? `任务已运行 ${uptimeSince(state.runtime?.startedAt)}`
      : `最近更新 ${state.runtime?.updatedAt ? timeAgo(state.runtime.updatedAt) : "—"}`;
  }
  refreshIcons();
}

async function persistConfig(root: HTMLElement, next: TaskConfig, message?: string) {
  try {
    await saveConfig(next);
    render(root);
    if (message) toast(message, "success");
  } catch (error) {
    toast(String(error), "error");
  }
}

async function startTask(root: HTMLElement) {
  try {
    const runtime = await api.startTask();
    setRuntime(runtime);
    render(root);
    toast("任务已启动", "success");
  } catch (error) {
    toast(String(error), "error");
    if (!state.config?.compartmentId || !state.config?.imageId) navigate("config");
  }
}

async function stopTask() {
  const ok = await confirmDialog({
    title: "停止抢机任务",
    message: "停止后需要重新等待容量窗口，已创建的实例不受影响。确认停止？",
    confirmText: "停止任务",
    danger: true,
  });
  if (!ok) return;
  try {
    const runtime = await api.stopTask();
    setRuntime(runtime);
    toast("任务已停止", "warning");
  } catch (error) {
    toast(String(error), "error");
  }
}

async function retryNow() {
  try {
    await api.retryNow();
    toast("已跳过等待，立即重试", "success");
  } catch (error) {
    toast(String(error), "error");
  }
}

function reorder(root: HTMLElement, from: number, to: number) {
  const config = state.config;
  if (!config || from === to) return;
  const ads = [...config.availabilityDomains];
  const [moved] = ads.splice(from, 1);
  ads.splice(to, 0, moved);
  persistConfig(root, { ...config, availabilityDomains: ads }, "可用域顺序已更新");
}

export async function mount(root: HTMLElement): Promise<() => void> {
  root.innerHTML = tpl;
  render(root);

  const offs = [
    on<TaskRuntime>(EVT.runtime, () => render(root)),
    on<LogEntry>(EVT.log, () => renderStream(root)),
    on<TaskConfig>(EVT.config, () => render(root)),
  ];

  const onClick = async (event: MouseEvent) => {
    const target = event.target as HTMLElement;
    const actionEl = target.closest<HTMLElement>("[data-action]");
    const intervalEl = target.closest<HTMLElement>("[data-interval]");
    const toggleEl = target.closest<HTMLElement>("[data-toggle-ad]");
    const idEl = target.closest<HTMLElement>("[id]");
    const directId = idEl?.id ?? "";

    if (intervalEl) {
      const sec = Number(intervalEl.dataset.interval);
      if (!state.config || state.config.retryIntervalSec === sec) return;
      await persistConfig(root, { ...state.config, retryIntervalSec: sec }, "重试间隔已更新，下次重试生效");
      return;
    }
    if (toggleEl) {
      const config = state.config;
      if (!config) return;
      const ad = toggleEl.dataset.toggleAd as string;
      const disabled = config.disabledAvailabilityDomains.includes(ad);
      const nextDisabled = disabled
        ? config.disabledAvailabilityDomains.filter((x) => x !== ad)
        : [...config.disabledAvailabilityDomains, ad];
      const enabled = config.availabilityDomains.filter((x) => !nextDisabled.includes(x));
      if (!enabled.length) {
        toast("至少保留一个可用域", "warning");
        return;
      }
      await persistConfig(root, { ...config, disabledAvailabilityDomains: nextDisabled }, "可用域已更新，下次重试生效");
      return;
    }
    if (directId === "hunt-add-ad") {
      await addAd(root);
      return;
    }
    if (directId === "hunt-edit-params") {
      navigate("config");
      return;
    }
    if (directId === "hunt-view-instances") {
      navigate("instances");
      return;
    }
    if (directId === "hunt-clear-stream") {
      clearedAt = Date.now();
      renderStream(root);
      toast("尝试流已清空（本地显示）", "info");
      return;
    }
    if (!actionEl) return;
    switch (actionEl.dataset.action) {
      case "start":
        await runTaskAction(root, () => startTask(root));
        break;
      case "stop":
        await runTaskAction(root, stopTask);
        break;
      case "retry":
        await runTaskAction(root, retryNow);
        break;
      case "edit":
        navigate("config");
        break;
      case "add-ad":
        await addAd(root);
        break;
      case "clear-stream":
        break;
      default:
        break;
    }
  };

  async function addAd(rootEl: HTMLElement) {
    const value = await promptDialog({
      title: "添加可用域",
      label: "可用域名称（多个用逗号分隔）",
      placeholder: "例如 Abcd:AP-CHUNCHEON-1-AD-1",
      confirmText: "添加",
    });
    if (!value || !state.config) return;
    const names = value
      .split(/[,\n]/)
      .map((s) => s.trim())
      .filter(Boolean);
    const merged = [...state.config.availabilityDomains];
    for (const name of names) if (!merged.includes(name)) merged.push(name);
    if (merged.length === state.config.availabilityDomains.length) {
      toast("没有新增可用域", "warning");
      return;
    }
    await persistConfig(rootEl, { ...state.config, availabilityDomains: merged }, "可用域已添加");
  }

  let dragFrom = -1;
  const list = q(root, "#hunt-ad-list");
  const onDragStart = (event: DragEvent) => {
    const row = (event.target as HTMLElement).closest<HTMLElement>(".ad-row");
    if (!row) return;
    dragFrom = Number(row.dataset.index);
    row.classList.add("is-dragging");
    event.dataTransfer?.setData("text/plain", String(dragFrom));
  };
  const onDragOver = (event: DragEvent) => {
    if ((event.target as HTMLElement).closest(".ad-row")) event.preventDefault();
  };
  const onDrop = (event: DragEvent) => {
    event.preventDefault();
    const row = (event.target as HTMLElement).closest<HTMLElement>(".ad-row");
    if (!row) return;
    const to = Number(row.dataset.index);
    reorder(root, dragFrom, to);
    dragFrom = -1;
  };
  const onDragEnd = () => {
    list?.querySelectorAll(".ad-row").forEach((row) => row.classList.remove("is-dragging"));
    dragFrom = -1;
  };
  list?.addEventListener("dragstart", onDragStart);
  list?.addEventListener("dragover", onDragOver);
  list?.addEventListener("drop", onDrop);
  list?.addEventListener("dragend", onDragEnd);

  root.addEventListener("click", onClick);

  return () => {
    offs.forEach((off) => off());
    root.removeEventListener("click", onClick);
    list?.removeEventListener("dragstart", onDragStart);
    list?.removeEventListener("dragover", onDragOver);
    list?.removeEventListener("drop", onDrop);
    list?.removeEventListener("dragend", onDragEnd);
  };
}
