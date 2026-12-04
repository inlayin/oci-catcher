import tpl from "./overview.html?raw";
import { openUrl } from "@tauri-apps/plugin-opener";
import { api } from "../api";
import { EVT, on, state, setQuota, setInstances } from "../store";
import type { ConnectionInfo, InstanceInfo, LogEntry, TaskConfig, TaskRuntime } from "../types";
import {
  adShort,
  cardBody,
  countdownText,
  emptyBlock,
  escapeHtml,
  fmtDateTime,
  fmtDecimal,
  fmtNumber,
  navigate,
  refreshIcons,
  splitDuration,
  statusMeta,
  timelineClass,
  timeAgo,
  toast,
} from "../ui";

function q<T extends Element = HTMLElement>(root: HTMLElement, sel: string): T | null {
  return root.querySelector<T>(sel);
}

function text(root: HTMLElement, sel: string, value: string) {
  const el = q(root, sel);
  if (el) el.textContent = value;
}

function statusDescription(status: string | undefined): string {
  switch (status) {
    case "running":
      return "任务运行中 · 每次尝试后按顺位轮换可用域";
    case "waiting":
      return "等待下一次尝试 · 容量窗口不可预测，请保持挂机";
    case "validating":
      return "正在校验参数与凭据…";
    case "success":
      return "已捕获实例 · 正在等待实例进入运行状态";
    case "error":
      return "任务因配置或额度问题停止 · 请查看日志";
    case "stopped":
      return "任务已停止 · 可随时重新开始";
    case "stopping":
      return "正在停止任务…";
    default:
      return "尚未启动任务 · 先完成配置再开始抢占";
  }
}

function renderHero(root: HTMLElement) {
  const runtime = state.runtime;
  const config = state.config;
  const status = runtime?.status ?? "idle";
  const meta = statusMeta(status);

  const eyebrow = q(root, "#ov-eyebrow");
  if (eyebrow) {
    const pulse = status === "running" || status === "waiting" || status === "validating";
    eyebrow.innerHTML = `${pulse ? '<span class="pulse"></span>' : ""}${escapeHtml(meta.label)}`;
  }

  const title = q(root, "#ov-hero-title");
  const desc = q(root, "#ov-hero-desc");
  const radar = q(root, "#ov-radar");
  const cd = q(root, "#ov-countdown");
  const cdLabel = q(root, "#ov-countdown-label");
  const adEl = q(root, "#ov-ad");
  const orderEl = q(root, "#ov-order");
  const tokenEl = q(root, "#ov-token");
  if (!title || !desc) return;

  if (!config) {
    title.textContent = "还没有可用配置";
    desc.textContent = "前往配置页填写 OCI 凭据与资源信息。";
    if (cd) {
      cd.textContent = "—";
      cd.removeAttribute("data-countdown");
    }
    return;
  }

  if (status === "running" || status === "waiting" || status === "validating") {
    const region = config.region || "当前区域";
    title.innerHTML = `正在等待 <span>${escapeHtml(region)}</span> 的 A1 容量`;
    desc.textContent = `当前轮询 ${config.availabilityDomains.length} 个可用域，间隔 ${Math.round(
      (runtime?.intervalSec || config.retryIntervalSec) / 60
    )} 分钟。出现容量时会立即创建 ${config.displayName} 并发送通知。`;
    if (cd && runtime?.nextAttemptAt) {
      cd.dataset.countdown = "1";
      cd.dataset.next = runtime.nextAttemptAt;
      cd.textContent = countdownText(runtime.nextAttemptAt);
    } else if (cd) {
      cd.textContent = "—";
      cd.removeAttribute("data-countdown");
      cd.removeAttribute("data-next");
    }
    if (cdLabel) cdLabel.textContent = "距下次尝试";
    if (adEl) adEl.textContent = adShort(runtime?.currentAd);
    if (orderEl) {
      const total = config.availabilityDomains.length || 1;
      orderEl.textContent = `${(runtime?.rotationIndex ?? 0) + 1} / ${total}`;
    }
    if (tokenEl) tokenEl.textContent = runtime?.retryToken || "—";
    if (radar) radar.style.display = "";
  } else if (status === "success") {
    title.innerHTML = `已成功创建 <span>${escapeHtml(config.displayName)}</span>`;
    desc.textContent = "实例正在初始化，稍后可在实例页刷新查看公网 IP 与运行状态。";
    if (cd) {
      cd.textContent = "OK";
      cd.removeAttribute("data-countdown");
      cd.removeAttribute("data-next");
    }
    if (cdLabel) cdLabel.textContent = "已创建";
    if (adEl) adEl.textContent = adShort(runtime?.currentAd);
    if (orderEl) orderEl.textContent = "完成";
    if (tokenEl) tokenEl.textContent = runtime?.instanceId ? `${runtime.instanceId.slice(0, 18)}…` : "—";
    if (radar) radar.style.display = "";
  } else if (status === "error") {
    title.innerHTML = `任务已停止 · <span>${escapeHtml(runtime?.lastError?.code || "配置错误")}</span>`;
    desc.textContent = runtime?.lastError?.message || "请检查凭据、OCID 与免费额度。";
    if (cd) {
      cd.textContent = "ERR";
      cd.removeAttribute("data-countdown");
      cd.removeAttribute("data-next");
    }
    if (cdLabel) cdLabel.textContent = "已停止";
    if (radar) radar.style.display = "";
  } else {
    title.textContent = status === "stopped" ? "任务已停止" : "尚未启动任务";
    desc.textContent =
      status === "stopped"
        ? "可重新开始任务，继续等待容量窗口。"
        : "先完成配置，然后点击「管理任务」启动抢占。";
    if (cd) {
      cd.textContent = "—";
      cd.removeAttribute("data-countdown");
      cd.removeAttribute("data-next");
    }
    if (cdLabel) cdLabel.textContent = status === "stopped" ? "已停止" : "未启动";
    if (adEl) adEl.textContent = config.availabilityDomains[0] || "—";
    if (orderEl) orderEl.textContent = `0 / ${config.availabilityDomains.length}`;
    if (tokenEl) tokenEl.textContent = "—";
    if (radar) radar.style.display = "";
  }
}

function renderKpis(root: HTMLElement) {
  const runtime = state.runtime;
  const quota = state.quota;

  text(root, "#ov-desc", statusDescription(runtime?.status));

  const attempts = q(root, "#ov-attempts");
  if (attempts) attempts.textContent = runtime ? fmtNumber(runtime.attempts) : "—";
  text(
    root,
    "#ov-attempts-meta",
    runtime?.updatedAt ? `最近更新 ${timeAgo(runtime.updatedAt)}` : "任务尚未运行"
  );

  const uptime = q(root, "#ov-uptime");
  if (uptime) {
    if (runtime?.startedAt && (runtime.status === "running" || runtime.status === "waiting" || runtime.status === "validating")) {
      const parts = splitDuration(Date.now() - new Date(runtime.startedAt).getTime());
      uptime.innerHTML = `${parts.days > 0 ? `${parts.days}<span class="kpi-unit">天</span> ` : ""}${parts.hours}<span class="kpi-unit">时</span> ${parts.minutes}<span class="kpi-unit">分</span>`;
    } else {
      uptime.textContent = "—";
    }
  }
  text(root, "#ov-uptime-meta", runtime?.startedAt ? `自 ${fmtDateTime(runtime.startedAt)} 起` : "任务未启动");

  const windowEl = q(root, "#ov-window");
  if (windowEl) windowEl.textContent = "—";
  text(root, "#ov-window-meta", "容量窗口不可预测");

  const quotaEl = q(root, "#ov-quota");
  if (quotaEl) {
    quotaEl.innerHTML = quota
      ? `${fmtDecimal(quota.ocpusUsed)}<span class="kpi-unit">/ ${fmtDecimal(quota.ocpusLimit)}</span> OCPU`
      : "—";
  }
  const quotaMeta = q(root, "#ov-quota-meta");
  if (quotaMeta) {
    if (quota) {
      const remaining = Math.max(0, quota.ocpusLimit - quota.ocpusUsed);
      quotaMeta.textContent = `已用 ${fmtDecimal(quota.ocpusUsed)} OCPU · 剩余 ${fmtDecimal(remaining)}`;
      quotaMeta.className = quota.warning ? "kpi-meta is-warn" : "kpi-meta is-good";
    } else {
      quotaMeta.textContent = "尚未读取免费额度";
      quotaMeta.className = "kpi-meta";
    }
  }
}

function renderCapacity(root: HTMLElement) {
  const config = state.config;
  const runtime = state.runtime;
  const anchor = q(root, "#ov-radar-sub");
  const body = cardBody(anchor);
  if (!body) return;
  const stats = runtime?.adStats?.length
    ? runtime.adStats
    : (config?.availabilityDomains ?? []).map((name) => ({ name, status: "unknown", attempts: 0, lastProbeAt: null }));

  if (!anchor) return;
  anchor.textContent = runtime?.updatedAt ? `最近更新 ${timeAgo(runtime.updatedAt)} · 按顺位轮换` : "按顺位轮换";
  const badgeEl = q(root, "#ov-radar-badge");
  if (badgeEl) {
    const running = runtime?.status === "running" || runtime?.status === "waiting";
    badgeEl.className = `badge ${running ? "badge-primary" : "badge-neutral"}`;
    badgeEl.innerHTML = `${running ? '<span class="badge-dot"></span>' : ""}${running ? "轮换中" : "未运行"}`;
  }
  if (!stats.length) {
    body.innerHTML = emptyBlock("radar", "暂无可用域", "在配置页选择可用域后，这里会显示每个区域的探测结果。");
    return;
  }
  const maxAttempts = Math.max(1, ...stats.map((s) => s.attempts));
  body.innerHTML = stats
    .map((stat) => {
      const meta =
        stat.status === "capacity"
          ? { label: "缺货", tone: "badge-warning", bar: "is-warn" }
          : stat.status === "trying"
            ? { label: "尝试中", tone: "badge-primary", bar: "" }
            : stat.status === "available"
              ? { label: "有容量", tone: "badge-success", bar: "" }
              : stat.status === "error"
                ? { label: "失败", tone: "badge-error", bar: "is-warn" }
                : { label: "待探测", tone: "badge-neutral", bar: "is-idle" };
      const width = Math.max(6, Math.round((stat.attempts / maxAttempts) * 100));
      const shortName = adShort(stat.name);
      return `<div class="capacity-row">
        <div class="cap-main">
          <div class="row-title truncate-line">${escapeHtml(shortName)}</div>
          <div class="row-sub truncate-line mono">${escapeHtml(stat.name)}</div>
          <div class="cap-bar"><span class="${meta.bar}" style="width:${width}%"></span></div>
        </div>
        <span class="badge ${meta.tone}">${meta.label}</span>
        <div class="cap-attempts">${fmtNumber(stat.attempts)} 次</div>
        <div class="cap-time">${stat.lastProbeAt ? timeAgo(stat.lastProbeAt) : "—"}</div>
      </div>`;
    })
    .join("");
}

function kvRows(rows: Array<[string, string, boolean?]>): string {
  return rows
    .map(([key, value, mono]) => `<dt>${escapeHtml(key)}</dt><dd class="${mono ? "mono " : ""}truncate-line">${escapeHtml(value)}</dd>`)
    .join("");
}

function renderTask(root: HTMLElement) {
  const config = state.config;
  const runtime = state.runtime;
  if (!config) return;
  text(root, "#ov-task-name", config.displayName);
  const badgeEl = q(root, "#ov-task-badge");
  if (badgeEl) {
    const meta = statusMeta(runtime?.status);
    badgeEl.className = `badge ${meta.badge}`;
    badgeEl.innerHTML = `${meta.dot ? '<span class="badge-dot"></span>' : ""}${escapeHtml(meta.label)}`;
  }
  const anchor = q(root, "#ov-task-name");
  const body = cardBody(anchor);
  const dl = body?.querySelector(".kv");
  if (dl) {
    dl.innerHTML = kvRows([
      ["形状", config.shape],
      ["规格", `${fmtDecimal(config.ocpus)} OCPU / ${fmtDecimal(config.memoryGb)} GB`],
      ["启动盘", `${config.bootVolumeGb} GB`],
      ["可用域", `${config.availabilityDomains.length} 个 · ${config.rotateAvailabilityDomains ? "轮换" : "单域"}`],
      ["重试间隔", `${config.retryIntervalSec} 秒`],
      ["最大尝试", config.maxAttempts ? `${config.maxAttempts} 次` : "无限"],
    ]);
  }
}

function renderEvents(root: HTMLElement) {
  const anchor = q(root, "#ov-events-sub");
  const body = cardBody(anchor);
  if (!body) return;
  const items = state.recent.slice(0, 6);
  if (!items.length) {
    body.innerHTML = emptyBlock("history", "暂无事件", "任务启动、失败和配置变更会显示在这里。");
    return;
  }
  body.innerHTML = `<div class="timeline">${items
    .map(
      (entry) => `<div class="tl-item ${timelineClass(entry.level)}">
        <div class="tl-time">${escapeHtml(fmtDateTime(entry.ts))}</div>
        <div class="tl-text">${escapeHtml(entry.message)}</div>
      </div>`
    )
    .join("")}</div>`;
}

function renderInstance(root: HTMLElement) {
  const anchor = q(root, "#ov-inst-sub");
  const body = cardBody(anchor);
  if (!body) return;
  const instance = state.instances.find((i) => i.state === "Running") ?? state.instances[0];
  const badgeEl = q(root, "#ov-inst-badge");
  if (!instance) {
    if (badgeEl) {
      badgeEl.className = "badge badge-neutral";
      badgeEl.textContent = "暂无实例";
    }
    if (anchor) anchor.textContent = "Always Free";
    body.innerHTML = emptyBlock(
      "server",
      "还没有捕获实例",
      "任务抢到实例后会自动出现在这里，也可以在实例页刷新。",
      '<button class="btn btn-ghost btn-sm" type="button" data-action="view-instances">查看实例页</button>'
    );
    return;
  }
  if (badgeEl) {
    const running = instance.state === "Running";
    badgeEl.className = `badge ${running ? "badge-success" : "badge-neutral"}`;
    badgeEl.innerHTML = `${running ? '<span class="badge-dot"></span>' : ""}${escapeHtml(instance.state)}`;
  }
  if (anchor) anchor.textContent = `Always Free · ${instance.state}`;
  body.innerHTML = `
    <div class="detail-hero">
      <span class="server-mark"><i data-lucide="server"></i></span>
      <div class="row-main">
        <div class="detail-name truncate-line">${escapeHtml(instance.displayName)}</div>
        <div class="detail-ocid truncate-line mono">${escapeHtml(instance.id)}</div>
      </div>
    </div>
    <dl class="kv section-gap">
      <dt>公网 IP</dt><dd class="mono">${escapeHtml(instance.publicIp || "—")}</dd>
      <dt>规格</dt><dd>${fmtDecimal(instance.ocpus)} OCPU / ${fmtDecimal(instance.memoryGb)} GB</dd>
      <dt>可用域</dt><dd>${escapeHtml(adShort(instance.availabilityDomain))}</dd>
      <dt>创建时间</dt><dd>${escapeHtml(fmtDateTime(instance.createdAt))}</dd>
    </dl>
    <div class="inst-actions">
      <button class="btn btn-soft" type="button" data-action="open-console"><i data-lucide="external-link"></i>打开控制台</button>
      <button class="btn btn-ghost" type="button" data-action="view-instances">查看详情</button>
    </div>`;
}

function render(root: HTMLElement) {
  renderKpis(root);
  renderHero(root);
  renderCapacity(root);
  renderTask(root);
  renderEvents(root);
  renderInstance(root);
  refreshIcons();
}

function consoleUrl(): string {
  const region = state.config?.region;
  return region
    ? `https://cloud.oracle.com/compute/instances?region=${encodeURIComponent(region)}`
    : "https://cloud.oracle.com/compute/instances";
}

async function reload(root: HTMLElement, quiet = false) {
  const button = q<HTMLButtonElement>(root, "#ov-refresh");
  if (button?.disabled) return;
  if (button) { button.disabled = true; button.setAttribute("aria-busy", "true"); }
  try {
    const results = await Promise.allSettled([
      api.recentLogs(12), api.listInstances(), api.getFreeQuota(),
    ]);
    if (!root.isConnected) return;
    const [logs, instances, quota] = results;
    if (logs.status === "fulfilled") state.recent = logs.value;
    if (instances.status === "fulfilled") setInstances(instances.value);
    setQuota(quota.status === "fulfilled" ? quota.value : null);
    render(root);
    const failures = results.filter((result) => result.status === "rejected");
    if (!quiet) {
      toast(failures.length ? "部分数据刷新失败，已保留上次实例与日志，请检查 API 连接后重试" : "状态已刷新",
        failures.length ? "warning" : "success");
    }
  } finally {
    if (button) { button.disabled = false; button.removeAttribute("aria-busy"); }
  }
}

export async function mount(root: HTMLElement): Promise<() => void> {
  root.innerHTML = tpl;
  render(root);

  const offs = [
    on<TaskRuntime>(EVT.runtime, () => render(root)),
    on<LogEntry>(EVT.log, () => renderEvents(root)),
    on<InstanceInfo[]>(EVT.instances, () => renderInstance(root)),
    on<ConnectionInfo>(EVT.connection, () => render(root)),
  ];

  const onClick = async (event: MouseEvent) => {
    const target = (event.target as HTMLElement).closest<HTMLElement>("[data-action], #ov-refresh, #ov-manage, #ov-all-logs, #ov-edit-config");
    if (!target) return;
    if (target.id === "ov-refresh") {
      await reload(root);
      return;
    }
    if (target.id === "ov-manage") {
      navigate("hunt");
      return;
    }
    if (target.id === "ov-all-logs") {
      navigate("logs");
      return;
    }
    if (target.id === "ov-edit-config") {
      navigate("config");
      return;
    }
    const action = target.dataset.action;
    if (action === "view-instances") navigate("instances");
    if (action === "open-console") {
      try {
        await openUrl(consoleUrl());
      } catch (error) {
        toast(String(error), "error");
      }
    }
  };
  root.addEventListener("click", onClick);

  // Background load, without blocking first paint.
  reload(root, true);
  return () => {
    offs.forEach((off) => off());
    root.removeEventListener("click", onClick);
  };
}
