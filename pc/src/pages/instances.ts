import tpl from "./instances.html?raw";
import { save as saveFile } from "@tauri-apps/plugin-dialog";
import { openUrl } from "@tauri-apps/plugin-opener";
import { api } from "../api";
import { EVT, on, state, setInstances, setQuota } from "../store";
import type { FreeQuota, IdleRisk, InstanceInfo, InstanceDetails, TaskConfig } from "../types";
import {
  adShort,
  badge,
  confirmDialog,
  copyText,
  emptyBlock,
  escapeHtml,
  fmtDateTime,
  fmtDecimal,
  fmtNumber,
  navigate,
  refreshIcons,
  toast,
} from "../ui";

const pendingActions = new Map<string, string>();
let listVersion = 0;
function syncActionButtons(root: HTMLElement) {
  root.querySelectorAll<HTMLButtonElement>('button[data-id][data-action]').forEach(button => {
    if (!["START", "STOP", "SOFTRESET", "TERMINATE"].includes(button.dataset.action || "")) return;
    const busy = pendingActions.has(button.dataset.id || "");
    button.disabled = busy;
    if (busy) {
      button.dataset.idleLabel ??= button.innerHTML;
      button.innerHTML = '<span class="inline-spinner"></span>处理中…';
    } else if (button.dataset.idleLabel) {
      button.innerHTML = button.dataset.idleLabel;
      delete button.dataset.idleLabel;
    }
    button.setAttribute("aria-busy", String(busy));
    button.title = busy ? "操作已提交或正在处理中，请等待状态刷新" : "";
  });
}

let filter: "all" | "running" | "stopped" = "all";
let selectedId: string | null = null;
let riskyLoading = false;
let details: InstanceDetails | null = null;
let detailsLoading = false;
let detailsError = "";
let detailVersion = 0;
const sshUsers = new Map<string, string>();
let exportingKey = false;

function q<T extends Element = HTMLElement>(root: HTMLElement, sel: string): T | null {
  return root.querySelector<T>(sel);
}

function stateTone(value: string): { label: string; tone: string; dot: boolean } {
  switch (value) {
    case "Running":
      return { label: "Running", tone: "badge-success", dot: true };
    case "Starting":
    case "Provisioning":
      return { label: value, tone: "badge-primary", dot: true };
    case "Stopping":
      return { label: "Stopping", tone: "badge-warning", dot: true };
    case "Stopped":
      return { label: "Stopped", tone: "badge-neutral", dot: true };
    default:
      return { label: value || "未知", tone: "badge-neutral", dot: false };
  }
}

function visibleInstances(): InstanceInfo[] {
  if (filter === "running") return state.instances.filter((i) => i.state === "Running");
  if (filter === "stopped") return state.instances.filter((i) => i.state === "Stopped");
  return state.instances;
}

function selectedInstance(): InstanceInfo | null {
  return state.instances.find((i) => i.id === selectedId) ?? state.instances[0] ?? null;
}

function renderKpis(root: HTMLElement) {
  const quota = state.quota;
  const running = state.instances.filter((i) => i.state === "Running").length;
  const total = state.instances.length;

  const runningEl = q(root, "#inst-kpi-running");
  if (runningEl) runningEl.innerHTML = `${running}<span class="kpi-unit">/ ${total || "—"} 台</span>`;
  const runningMeta = q(root, "#inst-kpi-running-meta");
  if (runningMeta) runningMeta.textContent = total ? `${running} 台运行中 · ${total} 台已创建` : "尚无实例";

  const ocpuEl = q(root, "#inst-kpi-ocpu");
  if (ocpuEl) {
    ocpuEl.innerHTML = quota
      ? `${fmtDecimal(quota.ocpusUsed)}<span class="kpi-unit">/ ${fmtDecimal(quota.ocpusLimit)} OCPU</span>`
      : "—";
  }
  const ocpuMeta = q(root, "#inst-kpi-ocpu-meta");
  if (ocpuMeta && !quota) ocpuMeta.textContent = "尚未读取 ARM 用量";
  if (ocpuMeta && quota) {
    ocpuMeta.textContent = `已用 ${fmtDecimal(quota.ocpusUsed)} OCPU · 剩余 ${fmtDecimal(
      Math.max(0, quota.ocpusLimit - quota.ocpusUsed)
    )}`;
  }

  const storageEl = q(root, "#inst-kpi-storage");
  if (storageEl) {
    storageEl.innerHTML = quota
      ? `${fmtDecimal(quota.storageUsed)}<span class="kpi-unit">/ ${fmtDecimal(quota.storageLimit)} GB</span>`
      : "—";
  }
  const storageMeta = q(root, "#inst-kpi-storage-meta");
  if (storageMeta && !quota) storageMeta.textContent = "尚未读取存储用量";
  if (storageMeta && quota) {
    storageMeta.textContent = `启动卷 ${fmtDecimal(quota.bootStorageUsed)} GB · 数据卷 ${fmtDecimal(quota.blockStorageUsed)} GB`;
  }
}

function renderTable(root: HTMLElement) {
  const tbody = q(root, "#inst-tbody");
  if (!tbody) return;
  const items = visibleInstances();
  q(root, "#inst-table-sub")!.textContent = `${state.instances.length} 台实例 · ${
    state.instances.filter((i) => i.state === "Running").length
  } 台运行中`;
  selectedId = selectedInstance()?.id ?? null;

  if (!items.length) {
    tbody.innerHTML = `<tr><td colspan="8">${emptyBlock(
      "server",
      filter === "all" ? "还没有实例" : "没有符合筛选的实例",
      "实例通过抢机任务创建后会显示在这里。",
      '<button class="btn btn-primary btn-sm" type="button" data-action="create">去启动抢机任务</button>'
    )}</td></tr>`;
    return;
  }
  tbody.innerHTML = items
    .map((instance) => {
      const meta = stateTone(instance.state);
      const ad = adShort(instance.availabilityDomain);
      const shape = instance.shape.replace("VM.Standard.", "");
      return `<tr data-instance-id="${escapeHtml(instance.id)}" class="${instance.id === selectedId ? "is-selected" : ""}">
        <td class="col-name"><span class="strong truncate-line">${escapeHtml(instance.displayName)}</span></td>
        <td>${badge(meta.label, meta.tone, meta.dot)}</td>
        <td class="cell-mono">${escapeHtml(shape)}</td>
        <td class="cell-mono">${fmtDecimal(instance.ocpus)} / ${fmtDecimal(instance.memoryGb)} GB</td>
        <td class="cell-mono">${escapeHtml(ad)}</td>
        <td class="cell-mono col-ip">${escapeHtml(instance.publicIp || "—")}</td>
        <td class="cell-mono col-time">${escapeHtml(fmtDateTime(instance.createdAt))}</td>
        <td class="col-act"><div class="table-actions">
          <button class="btn btn-ghost btn-sm" type="button" data-action="select" data-id="${escapeHtml(instance.id)}">详情</button>
          ${
            instance.state === "Running"
              ? `<button class="btn btn-ghost btn-sm" type="button" data-action="STOP" data-id="${escapeHtml(instance.id)}">停止</button>`
              : instance.state === "Stopped"
                ? `<button class="btn btn-ghost btn-sm" type="button" data-action="START" data-id="${escapeHtml(instance.id)}">启动</button>`
                : ""
          }
        </div></td>
      </tr>`;
    })
    .join("");
}

function detailRow(label: string, value: unknown, copy = false): string {
  const text = value === null || value === undefined || value === "" ? "—" : String(value);
  return `<dt>${escapeHtml(label)}</dt><dd class="detail-value"><span title="${escapeHtml(text)}">${escapeHtml(text)}</span>${copy && text !== "—" ? `<button class="icon-btn detail-copy" type="button" data-action="copy-detail" data-value="${escapeHtml(text)}" aria-label="复制${escapeHtml(label)}"><i data-lucide="copy"></i></button>` : ""}</dd>`;
}

function keyFileName(instance: InstanceInfo, kind: "public" | "private") {
  const stem = instance.displayName.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 60) || "instance-ssh";
  return `${stem}${kind === "public" ? ".pub" : ".key"}`;
}

function sshCommand(instance: InstanceInfo, detail: InstanceDetails | null): string {
  const username = sshUsers.get(instance.id) ?? detail?.defaultUsername ?? "";
  const address = detail?.networks.find(net => net.publicIp)?.publicIp || instance.publicIp || detail?.networks[0]?.privateIp;
  if (!address || !/^[a-z_][a-z0-9_-]*[$]?$/i.test(username)) return "";
  const key = detail?.ssh.localPrivateKeyPath || `./${keyFileName(instance, "private")}`;
  const windows = state.appInfo?.os.toLowerCase().startsWith("windows");
  const quote = (value: string) => windows ? `'${value.replace(/'/g, "''")}'` : `'${value.replace(/'/g, "'\\''")}'`;
  return `ssh -i ${quote(key)} ${quote(`${username}@${address}`)}`;
}

function renderDetail(root: HTMLElement) {
  const card = q(root, "#instance-detail");
  if (!card) return;
  const selected = selectedInstance();
  const sameSelection = card.dataset.selected === selected?.id;
  const scrollTop = sameSelection ? card.querySelector('.instance-detail-body')?.scrollTop ?? 0 : 0;
  const sections = sameSelection ? Array.from(card.querySelectorAll<HTMLDetailsElement>('.instance-section')).map(el => el.open) : [];
  card.dataset.selected = selected?.id || "";

  if (!selected) {
    card.innerHTML = `${cardHead("实例详情", "—", "", false)}${emptyBlock("server", "选择一台实例", "在列表中选择实例查看网络、存储与 SSH 连接信息。")}`;
    return;
  }
  const detail = details?.instance.id === selected.id ? details : null;
  const instance = detail?.instance ?? selected;
  const meta = stateTone(instance.state);
  const command = sshCommand(instance, detail);
  const user = sshUsers.get(instance.id) ?? detail?.defaultUsername ?? "";
  const actions = instance.state === "Running"
    ? `<button class="btn btn-ghost" type="button" data-action="STOP" data-id="${escapeHtml(instance.id)}"><i data-lucide="power"></i>停止</button><button class="btn btn-ghost" type="button" data-action="SOFTRESET" data-id="${escapeHtml(instance.id)}"><i data-lucide="rotate-cw"></i>重启</button>`
    : instance.state === "Stopped" ? `<button class="btn btn-ghost" type="button" data-action="START" data-id="${escapeHtml(instance.id)}"><i data-lucide="play"></i>启动</button>` : "";
  const networkMarkup = detail?.networks.map(net => `<div class="detail-subsection"><b>${escapeHtml(net.name)}${net.primary ? " · 主网卡" : ""}</b><dl class="kv">
    ${detailRow("公网 IP", net.publicIp, true)}${detailRow("私网 IP", net.privateIp, true)}
    ${detailRow("主机名", net.hostname, true)}${detailRow("MAC", net.macAddress, true)}${detailRow("网卡 OCID", net.id, true)}
    ${detailRow("子网", net.subnetName)}${detailRow("CIDR", net.subnetCidr)}${detailRow("子网 OCID", net.subnetId, true)}${detailRow("VCN OCID", net.vcnId, true)}
    </dl></div>`).join("") || '<p class="helper">尚无网卡信息，可能尚未挂载或缺少读取权限。</p>';
  const volumeMarkup = detail?.bootVolumes.map(volume => `<div class="detail-subsection"><b>${escapeHtml(volume.displayName)}</b><dl class="kv">
    ${detailRow("容量", `${volume.sizeInGBs} GB`)}${detailRow("状态", volume.lifecycleState)}${detailRow("卷 OCID", volume.id, true)}
    ${detailRow("VPU / GB", volume.vpusPerGB)}</dl></div>`).join("") || '<p class="helper">未读取到已挂载启动卷，请稍后刷新或检查卷读取权限。</p>';
  card.innerHTML = `
    <div class="card-head"><div><div class="card-title">实例详情</div><div class="card-sub">${escapeHtml(instance.displayName)}</div></div>${badge(meta.label, meta.tone, meta.dot)}</div>
    <div class="card-body instance-detail-body">
      <div class="detail-hero"><span class="server-mark"><i data-lucide="server"></i></span><div class="row-main"><div class="detail-name truncate-line">${escapeHtml(instance.displayName)}</div><div class="helper">${escapeHtml(detail?.operatingSystem || instance.shape)}</div></div>
      <button class="icon-btn" type="button" data-action="refresh-detail" aria-label="刷新实例详情" ${detailsLoading ? "disabled" : ""}><i data-lucide="refresh-cw"></i></button></div>
      ${detailsLoading ? '<p class="helper" role="status"><span class="inline-spinner"></span> 正在读取网络、镜像、启动卷和密钥匹配信息…</p>' : ""}
      ${detailsError ? `<p class="helper is-error" role="alert">详情读取失败：${escapeHtml(detailsError)}。可点击上方刷新重试。</p>` : ""}
      <dl class="kv section-gap">
        ${detailRow("实例 OCID", instance.id, true)}${detailRow("区域", detail?.region || state.config?.region)}
        ${detailRow("创建时间", fmtDateTime(instance.createdAt))}${detailRow("形状", instance.shape)}
        ${detailRow("规格", `${fmtDecimal(instance.ocpus)} OCPU / ${fmtDecimal(instance.memoryGb)} GB`)}
        ${detailRow("公网 IP", instance.publicIp, true)}${detailRow("私网 IP", detail?.networks[0]?.privateIp, true)}
        ${detailRow("启动盘", instance.bootVolumeGb ? `${instance.bootVolumeGb} GB` : null)}
      </dl>
      <details class="instance-section" open><summary>SSH 连接与密钥</summary>
        <label class="label" for="instance-ssh-user">登录用户 <span class="hint">可按系统实际用户修改</span></label>
        <input class="input" id="instance-ssh-user" value="${escapeHtml(user)}" placeholder="Oracle Linux 通常为 opc；Ubuntu 通常为 ubuntu" autocomplete="off">
        <div class="ssh-command"><code id="instance-ssh-command">${escapeHtml(command || "填写登录用户，且需要公网或私网 IP 后生成命令")}</code><button class="icon-btn" type="button" data-action="copy-ssh" aria-label="复制 SSH 命令" ${command ? "" : "disabled"}><i data-lucide="copy"></i></button></div>
        <p class="helper">命令使用匹配的本机私钥路径；若尚未匹配，则引用待保存的 .key 文件。私网 IP 需要已有 VPN、堡垒机或其他私网连通路径。</p>
        <div class="detail-key-actions"><button class="btn btn-soft btn-sm" type="button" data-action="export-public" ${detail?.ssh.publicKeyAvailable && !exportingKey ? "" : "disabled"}><i data-lucide="download"></i>下载公钥</button><button class="btn btn-ghost btn-sm" type="button" data-action="export-private" ${detail?.ssh.privateKeyAvailable && !exportingKey ? "" : "disabled"}><i data-lucide="download"></i>下载私钥</button></div>
        <p class="helper">${escapeHtml(detail?.ssh.note || "读取实例创建时公钥后核对密钥；尚未确认时不开放导出。")}</p>
        ${detail?.ssh.fingerprints.length ? `<dl class="kv">${detailRow("公钥指纹", detail.ssh.fingerprints.join("\n"), true)}${detailRow("本机公钥", detail.ssh.localPublicKeyPath, true)}${detailRow("本机私钥", detail.ssh.localPrivateKeyPath, true)}</dl>` : ""}
        <p class="helper">私钥从本机已匹配文件另存，不显示私钥正文、不发送给前端或 OCI。请妥善保存导出文件，勿提交到 GitHub。</p>
      </details>
      <details class="instance-section"><summary>位置与系统信息</summary><dl class="kv">
        ${detailRow("可用域", instance.availabilityDomain, true)}${detailRow("故障域", detail?.faultDomain)}${detailRow("区间 OCID", instance.compartmentId, true)}
        ${detailRow("镜像名称", detail?.imageName)}${detailRow("镜像 OCID", instance.imageId, true)}${detailRow("启动模式", detail?.launchMode)}
        ${detailRow("创建时间 ISO", instance.createdAt, true)}
      </dl></details>
      <details class="instance-section"><summary>网络详情${detail ? ` · ${detail.networks.length} 张网卡` : ""}</summary>${networkMarkup}</details>
      <details class="instance-section"><summary>启动卷详情${detail ? ` · ${detail.bootVolumes.length} 个` : ""}</summary>${volumeMarkup}</details>
      ${detail?.warnings.length ? `<div class="resource-feedback is-warning">${detail.warnings.map(escapeHtml).join("<br>")}</div>` : ""}
      <div class="detail-actions">${actions}<button class="btn btn-danger" type="button" data-action="TERMINATE" data-id="${escapeHtml(instance.id)}"><i data-lucide="trash-2"></i>终止</button></div>
      <button class="btn btn-soft" type="button" style="width:100%;margin-top:8px" data-action="console"><i data-lucide="external-link"></i>打开此实例的 OCI 页面</button>
    </div>`;
  card.querySelectorAll<HTMLDetailsElement>('.instance-section').forEach((el, index) => { if (sections[index] !== undefined) el.open = sections[index]; });
  const body = card.querySelector('.instance-detail-body'); if (body) body.scrollTop = scrollTop;
  syncActionButtons(root);

}

async function loadDetails(root: HTMLElement, instance: InstanceInfo | null) {
  const version = ++detailVersion;
  details = null; detailsError = ""; detailsLoading = Boolean(instance);
  renderDetail(root); refreshIcons();
  if (!instance) return;
  try {
    const result = await api.getInstanceDetails(instance.id);
    if (version !== detailVersion || !root.isConnected || selectedInstance()?.id !== instance.id) return;
    details = result;
  } catch (error) {
    if (version !== detailVersion || !root.isConnected) return;
    detailsError = String(error);
  } finally {
    if (version === detailVersion && root.isConnected) {
      detailsLoading = false; renderDetail(root); syncActionButtons(root); refreshIcons();
    }
  }
}

async function downloadKey(root: HTMLElement, kind: "public" | "private") {
  const instance = selectedInstance();
  if (!instance || exportingKey || details?.instance.id !== instance.id) return;
  if (!(kind === "public" ? details.ssh.publicKeyAvailable : details.ssh.privateKeyAvailable)) return;
  exportingKey = true; renderDetail(root); refreshIcons();
  try {
    const destination = await saveFile({title: kind === "public" ? "保存实例 SSH 公钥" : "另存本机匹配的 SSH 私钥", defaultPath: keyFileName(instance, kind)});
    if (!destination) return;
    await api.exportInstanceSshKey(instance.id, kind, destination);
    toast(`SSH ${kind === "public" ? "公钥" : "私钥"}已保存到 ${destination}`, "success", 7000);
  } catch (error) { toast(String(error), "error", 7000); }
  finally { exportingKey = false; if (root.isConnected) { renderDetail(root); refreshIcons(); } }
}

function cardHead(title: string, sub: string, badgeHtml: string, withBadge: boolean): string {
  return `<div class="card-head"><div><div class="card-title">${escapeHtml(title)}</div><div class="card-sub">${escapeHtml(
    sub
  )}</div></div>${withBadge ? badgeHtml : ""}</div>`;
}

function riskBadge(risk: IdleRisk | null): string {
  if (!risk) return badge("未知", "badge-neutral", false);
  switch (risk.verdict) {
    case "safe":
      return badge("安全", "badge-success");
    case "near":
      return badge("接近风险", "badge-warning");
    case "risk":
      return badge("有风险", "badge-error");
    default:
      return badge("未知", "badge-neutral", false);
  }
}

function renderRisk(root: HTMLElement, risk: IdleRisk | null) {
  const card = q(root, "#inst-risk-card");
  if (!card) return;
  const instance = selectedInstance();
  if (!instance) {
    card.innerHTML = `${cardHead("空闲回收风险", "Oracle 7 天 CPU / 网络 / 内存均低于 20% 可能被回收", "", false)}
      ${emptyBlock("activity", "尚未选择实例", "选择一台运行中的实例查看空闲回收风险。")}`;
    return;
  }
  const line = (label: string, value: number | null, tone: string) => {
    const pct = value === null ? 0 : Math.max(0, Math.min(100, value));
    return `<div class="metric-line">
      <span class="metric-label">${label}</span>
      <div class="progress"><span class="${tone}" style="width:${pct}%"></span></div>
      <span class="metric-val">${value === null ? "—" : `${fmtDecimal(value)}%`}</span>
    </div>`;
  };
  const tone = (value: number | null) =>
    value === null ? "" : value >= 20 ? "is-success" : value >= 10 ? "is-warning" : "is-warning";
  card.innerHTML = `
    <div class="card-head">
      <div>
        <div class="card-title">空闲回收风险</div>
        <div class="card-sub">Oracle 7 天 CPU / 网络 / 内存均低于 20% 可能被回收</div>
      </div>
      ${riskBadge(risk)}
    </div>
    <div class="card-body">
      ${line("CPU", risk?.cpu ?? null, tone(risk?.cpu ?? null))}
      ${line("网络", risk?.network ?? null, tone(risk?.network ?? null))}
      ${line("内存", risk?.memory ?? null, tone(risk?.memory ?? null))}
      <p class="quota-note">${escapeHtml(
        riskyLoading ? "正在读取最近 7 天监控指标…" : risk?.note || "尚未读取监控指标。"
      )}</p>
    </div>`;
}

function renderQuota(root: HTMLElement) {
  const card = q(root, "#inst-quota-card");
  if (!card) return;
  const quota = state.quota;
  if (!quota) {
    card.innerHTML = `${cardHead("免费额度", "Always Free", "", false)}${emptyBlock(
      "database",
      "尚未读取额度",
      "刷新实例后会自动读取计算与块存储用量。",
      '<button class="btn btn-ghost btn-sm" type="button" data-action="refresh">重新读取</button>'
    )}`;
    return;
  }
  const row = (label: string, used: number, limit: number, unit: string) => {
    const pct = limit > 0 ? Math.min(100, Math.round((used / limit) * 100)) : 0;
    return `<div class="quota-row">
      <div class="quota-head"><span>${label}</span><b>${fmtDecimal(used)} / ${fmtDecimal(limit)} ${unit}</b></div>
      <div class="progress"><span class="${pct >= 100 ? "is-warning" : ""}" style="width:${pct}%"></span></div>
    </div>`;
  };
  card.innerHTML = `
    <div class="card-head">
      <div>
        <div class="card-title">免费额度</div>
        <div class="card-sub">Always Free · ${escapeHtml(state.config?.region || "主区域")} · 计算额度仅统计 Ampere A1</div>
      </div>
    </div>
    <div class="card-body">
      ${row("AMD Micro", quota.amdInstancesUsed, quota.amdInstancesLimit, "台")}
      ${row("ARM OCPU", quota.ocpusUsed, quota.ocpusLimit, "")}
      ${row("ARM 内存", quota.memoryUsed, quota.memoryLimit, "GB")}
      ${row("启动卷 + 数据卷", quota.storageUsed, quota.storageLimit, "GB")}
      <p class="quota-note">启动卷 ${fmtDecimal(quota.bootStorageUsed)} GB · 数据卷 ${fmtDecimal(quota.blockStorageUsed)} GB。包含未挂载及删除实例后保留的卷。</p>
      <p class="quota-note">${
        quota.warning
          ? `<span style="color:var(--state-warning)">${escapeHtml(quota.warning)}</span>`
          : `剩余 ${fmtDecimal(Math.max(0, quota.ocpusLimit - quota.ocpusUsed))} OCPU / ${fmtDecimal(
              Math.max(0, quota.memoryLimit - quota.memoryUsed)
            )} GB。AMD Micro 独立享有两台额度；所有机型共享块存储额度。`
      }</p>
      <p class="quota-note">用量仅覆盖当前区域与所选区间，不含子区间。200 GB 是主区域所有区间共享额度；剩余额度需扣除其他区间用量，最终费用以 OCI 控制台为准。</p>
    </div>
    <div class="card-foot">
      <button class="btn btn-ghost" type="button" data-action="logs"><i data-lucide="scroll-text"></i>查看日志</button>
    </div>`;
}

function render(root: HTMLElement) {
  renderKpis(root);
  renderTable(root);
  renderDetail(root);
  renderRisk(root, currentRisk);
  renderQuota(root);
  syncActionButtons(root);
  refreshIcons();
}

let currentRisk: IdleRisk | null = null;
let riskVersion = 0;

async function loadInstances(root: HTMLElement, quiet = true) {
  const version = ++listVersion;
  try {
    const instances = await api.listInstances();
    if (!root.isConnected || version !== listVersion) return;
    if (details) { const updated = instances.find(item => item.id === details?.instance.id); if (updated) details.instance.state = updated.state; }
    setInstances(instances);
    const quota = await api.getFreeQuota().catch(() => null);
    if (!root.isConnected || version !== listVersion) return;
    setQuota(quota);
    render(root);
    if (!quiet) toast(quota ? "实例与额度已刷新" : "实例已刷新，额度读取失败，请重试", quota ? "success" : "warning");
  } catch (error) {
    if (!quiet) toast(String(error), "error");
  }
}

async function loadRisk(root: HTMLElement, instance: InstanceInfo | null) {
  const version = ++riskVersion;
  currentRisk = null;
  riskyLoading = false;
  if (!instance) {
    render(root);
    return;
  }
  riskyLoading = true;
  render(root);
  try {
    const risk = await api.getIdleRisk(instance.id);
    if (version !== riskVersion || !root.isConnected) return;
    currentRisk = risk;
  } catch (error) {
    if (version !== riskVersion || !root.isConnected) return;
    currentRisk = {
      cpu: null,
      memory: null,
      network: null,
      verdict: "unknown",
      note: String(error),
      checkedAt: new Date().toISOString(),
    };
  } finally {
    if (version !== riskVersion || !root.isConnected) return;
    riskyLoading = false;
    render(root);
  }
}

async function doAction(root: HTMLElement, action: string, id: string) {
  const instance = state.instances.find((i) => i.id === id);
  if (!instance || pendingActions.has(id)) return;
  pendingActions.set(id, action); syncActionButtons(root);
  try {
    if (action === "TERMINATE") {
      const ok = await confirmDialog({
        title: "终止实例",
        message: `将终止 ${instance.displayName} 并删除其启动盘。此操作不可撤销，确认继续？`,
        confirmText: "终止实例",
        danger: true,
      });
      if (!ok) return;
    }
    if (action === "STOP") {
      const ok = await confirmDialog({
        title: "停止实例",
        message: `停止 ${instance.displayName}？启动盘会保留，但仍占用块存储额度。`,
        confirmText: "停止",
      });
      if (!ok) return;
    }
    await api.instanceAction(id, action);
    const labels: Record<string, string> = {
      START: "启动",
      STOP: "停止",
      SOFTRESET: "重启",
      TERMINATE: "终止",
    };
    toast(`${labels[action] ?? action}指令已提交`, "success");
    // Poll reads only. Never retry a power request after an uncertain result.
    const finalState: Record<string, string> = { START: "Running", STOP: "Stopped", SOFTRESET: "Running", TERMINATE: "Terminated" };
    let settled = false;
    for (let attempt = 0; attempt < 10 && root.isConnected; attempt++) {
      await new Promise(resolve => window.setTimeout(resolve, 3000));
      if (!root.isConnected) break;
      await loadInstances(root);
      const updated = state.instances.find(item => item.id === id);
      if ((action === "TERMINATE" && !updated) || (updated?.state === finalState[action] && (action !== "SOFTRESET" || attempt >= 1))) { settled = true; break; }
    }
    if (root.isConnected && !settled) toast("指令已提交，实例尚未到达目标状态，请稍后刷新确认", "info", 7000);
    if (root.isConnected && selectedInstance()?.id === id) await loadDetails(root, selectedInstance());
  } catch (error) {
    toast(String(error), "error", 12000);
  } finally {
    pendingActions.delete(id);
    window.dispatchEvent(new CustomEvent("app:instance-action"));
    if (root.isConnected) { render(root); }
  }
}

export async function mount(root: HTMLElement): Promise<() => void> {
  ++listVersion;
  filter = "all";
  details = null; detailsError = ""; detailsLoading = false;
  root.innerHTML = tpl;
  render(root);

  const offs = [
    on<InstanceInfo[]>(EVT.instances, () => render(root)),
    on("app:instance-action", () => render(root)),
    on<TaskConfig>(EVT.config, () => { render(root); void loadDetails(root, selectedInstance()); }),
  ];

  const onClick = async (event: MouseEvent) => {
    const row = (event.target as HTMLElement).closest<HTMLElement>("tr[data-instance-id]");
    const actionEl = (event.target as HTMLElement).closest<HTMLElement>("[data-action]");
    const filterEl = (event.target as HTMLElement).closest<HTMLElement>("[data-filter], #inst-filter button");

    if (filterEl) {
      const seg = filterEl.closest("#inst-filter");
      if (seg) {
        const buttons = Array.from(seg.querySelectorAll("button"));
        const index = buttons.indexOf(filterEl as HTMLButtonElement);
        filter = index === 1 ? "running" : index === 2 ? "stopped" : "all";
        buttons.forEach((b, i) => b.classList.toggle("is-active", i === index));
        renderTable(root);
        refreshIcons();
      }
      return;
    }
    if (actionEl) {
      const action = actionEl.dataset.action;
      const id = actionEl.dataset.id;
      if (action === "copy-detail") {
        toast(await copyText(actionEl.dataset.value ?? "") ? "已复制" : "复制失败，请手动选择文本", "info"); return;
      }
      if (action === "copy-ssh") {
        const instance = selectedInstance();
        const command = instance ? sshCommand(instance, details) : "";
        if (command) toast(await copyText(command) ? "SSH 命令已复制" : "复制失败", "info");
        return;
      }
      if (action === "export-public" || action === "export-private") { await downloadKey(root, action === "export-public" ? "public" : "private"); return; }
      if (action === "refresh-detail") { await loadDetails(root, selectedInstance()); return; }
      if (action === "create") {
        navigate("hunt");
        return;
      }
      if (action === "refresh") {
        await onRefresh();
        return;
      }
      if (action === "logs") {
        navigate("logs");
        return;
      }
      if (action === "console") {
        const region = state.config?.region;
        try {
          await openUrl(
            region
              ? `https://cloud.oracle.com/compute/instances/${encodeURIComponent(selectedInstance()?.id || "")}?region=${encodeURIComponent(region)}`
              : "https://cloud.oracle.com/compute/instances"
          );
        } catch (error) {
          toast(String(error), "error");
        }
        return;
      }
      if (action === "select" && id) {
        selectedId = id;
        renderTable(root);
        renderDetail(root);
        await Promise.all([loadRisk(root, selectedInstance()), loadDetails(root, selectedInstance())]);
        refreshIcons();
        return;
      }
      if (id && ["START", "STOP", "SOFTRESET", "TERMINATE"].includes(action ?? "")) {
        await doAction(root, action as string, id);
        return;
      }
    }
    if (row) {
      selectedId = row.dataset.instanceId ?? null;
      renderTable(root);
      renderDetail(root);
      await Promise.all([loadRisk(root, selectedInstance()), loadDetails(root, selectedInstance())]);
      refreshIcons();
    }
  };

  let refreshing = false;
  const onRefresh = async () => {
    if (refreshing) return;
    refreshing = true;
    const button = q<HTMLButtonElement>(root, "#inst-refresh");
    if (button) { button.disabled = true; button.setAttribute("aria-busy", "true"); }
    try {
      await loadInstances(root, false);
      if (root.isConnected) await Promise.all([loadRisk(root, selectedInstance()), loadDetails(root, selectedInstance())]);
    } finally {
      refreshing = false;
      if (button) { button.disabled = false; button.removeAttribute("aria-busy"); }
    }
  };
  const onClickRefresh = (event: MouseEvent) => {
    if ((event.target as HTMLElement).closest("#inst-refresh")) onRefresh();
    if ((event.target as HTMLElement).closest("#inst-create")) navigate("hunt");
    if ((event.target as HTMLElement).closest("#inst-view-logs")) navigate("logs");
  };
  const seg = q(root, "#inst-filter");
  seg?.querySelectorAll("button").forEach((button, index) => {
    if (index === 0) button.classList.add("is-active");
    else button.classList.remove("is-active");
  });

  const onInput = (event: Event) => {
    const input = event.target as HTMLInputElement;
    if (input.id !== "instance-ssh-user") return;
    const instance = selectedInstance(); if (!instance) return;
    sshUsers.set(instance.id, input.value.trim());
    const command = sshCommand(instance, details);
    const code = q(root, "#instance-ssh-command"); if (code) code.textContent = command || "请输入有效登录用户名，并确认实例具有 IP 地址";
    const copy = q<HTMLButtonElement>(root, '[data-action="copy-ssh"]'); if (copy) copy.disabled = !command;
  };
  root.addEventListener("input", onInput);
  root.addEventListener("click", onClick);
  root.addEventListener("click", onClickRefresh);

  void (async () => {
    await loadInstances(root, true);
    if (root.isConnected) await Promise.all([loadRisk(root, selectedInstance()), loadDetails(root, selectedInstance())]);
  })();

  return () => {
    offs.forEach((off) => off());
    root.removeEventListener("input", onInput);
    root.removeEventListener("click", onClick);
    ++detailVersion;
    details = null;
    root.removeEventListener("click", onClickRefresh);
    ++listVersion;
    ++riskVersion;
    currentRisk = null;
    riskyLoading = false;
  };
}
