import { openUrl } from "@tauri-apps/plugin-opener";
import { resourceProblems } from "./resource-validation";
import tpl from "./config.html?raw";
import { api } from "../api";
import { saveConfig, state } from "../store";
import type { DiscoverResult, OciProfileSummary, TaskConfig } from "../types";
import {
  adShort,
  escapeHtml,
  fmtDecimal,
  navigate,
  promptDialog,
  refreshIcons,
  toast,
} from "../ui";
import { updateShell } from "../shell";
import { openSetupWizard } from "./setup-wizard";

let draft: TaskConfig;
let ociProfiles: OciProfileSummary[] = [];
let discoverResult: DiscoverResult | null = null;
let discovering = false;

function q<T extends Element = HTMLElement>(root: HTMLElement, sel: string): T | null {
  return root.querySelector<T>(sel);
}

function cloneConfig(config: TaskConfig): TaskConfig {
  return {
    ...config,
    availabilityDomains: [...config.availabilityDomains],
    disabledAvailabilityDomains: [...config.disabledAvailabilityDomains],
  };
}

function setStatus(root: HTMLElement, kind: "idle" | "ok" | "error" | "checking", text: string) {
  const el = q(root, "#cfg-status");
  if (!el) return;
  el.className = "field-status";
  el.style.color =
    kind === "ok" ? "var(--state-success)" : kind === "error" ? "var(--state-error)" : "var(--oci-ink-3)";
  const icon = kind === "ok" ? "check-circle" : kind === "error" ? "alert-circle" : "shield";
  el.innerHTML = `<i data-lucide="${icon}"></i>${escapeHtml(text)}`;
  refreshIcons();
}

function accountAllowance() {
  const profile = state.profiles.find(p => p.name === draft.profile && p.configPath === draft.ociConfigPath);
  const paid = profile?.accountType === "payg";
  return { paid, known: Boolean(profile), ocpus: paid ? 4 : 2, memory: paid ? 24 : 12 };
}

function renderSpecifications(root: HTMLElement) {
  const allowance = accountAllowance();
  const text = (id: string, value: string) => { const el = q(root, id); if (el) el.textContent = value; };
  text("#spec-quota-summary", `${allowance.paid ? "PAYG 付费账户" : "免费账户"} · A1 参考规格 ${allowance.ocpus} OCPU / ${allowance.memory} GB`);
  text("#spec-account-note", allowance.known
    ? `账户类型来自「设置 → 租户 Profile」中的本地记录，并未向 Oracle 自动识别。${allowance.paid ? "PAYG 每月前 3,000 OCPU·小时、18,000 GB·小时免费，约相当于 4 OCPU / 24 GB 持续运行。" : "Always Free 每月前 1,500 OCPU·小时、9,000 GB·小时免费，约相当于 2 OCPU / 12 GB 持续运行。"} 仅供规划，实际用量和费用请在 OCI 控制台核对。`
    : "当前 OCI Profile 尚未设置账户类型，暂按免费账户的 2 OCPU / 12 GB 提示。若已升级 PAYG，请到「设置 → 租户 Profile」添加或编辑对应账户，配置文件路径和 Profile 名称需一致。");
  text("#spec-cpu-hint", `该账户参考上限 ${allowance.ocpus} OCPU；已有实例会占用共享额度。`);
  text("#spec-memory-hint", `该账户参考上限 ${allowance.memory} GB；同时留意其他 A1 实例的内存用量。`);
  const warning = q(root, "#spec-warning");
  if (warning) {
    warning.hidden = draft.ocpus <= allowance.ocpus && draft.memoryGb <= allowance.memory;
    warning.textContent = `当前填写 ${fmtDecimal(draft.ocpus)} OCPU / ${fmtDecimal(draft.memoryGb)} GB，超过此账户的参考免费规格。已有值已保留；请调整规格或核对账户类型。`;
  }
  for (const [id, value, limit] of [["stepper-ocpu", draft.ocpus, allowance.ocpus], ["stepper-memory", draft.memoryGb, allowance.memory]] as const) {
    const minus = q<HTMLButtonElement>(root, `#${id} [data-step="-1"]`);
    const plus = q<HTMLButtonElement>(root, `#${id} [data-step="1"]`);
    if (minus) minus.disabled = value <= 1;
    if (plus) plus.disabled = value >= limit;
  }
  text("#spec-use-allowance", `填入 ${allowance.ocpus} OCPU / ${allowance.memory} GB`);
  text("#val-ocpu", fmtDecimal(draft.ocpus));
  text("#val-memory", `${fmtDecimal(draft.memoryGb)} GB`);
}

function syncForm(root: HTMLElement) {
  const setValue = (id: string, value: string) => {
    const input = q<HTMLInputElement | HTMLSelectElement>(root, id);
    if (input) input.value = value;
  };
  setValue("#config-path", draft.ociConfigPath);
  setValue("#region", draft.region);
  setValue("#compartment", draft.compartmentId);
  setValue("#subnet", draft.subnetId);
  setValue("#image", draft.imageId);
  setValue("#ssh-key", draft.sshKeyFile);
  setValue("#display-name", draft.displayName);
  setValue("#max-attempts", draft.maxAttempts ? String(draft.maxAttempts) : "");
  const intervalSelect = q<HTMLSelectElement>(root, "#interval");
  if (intervalSelect) {
    if (![60, 300, 600].includes(draft.retryIntervalSec)) {
      const custom = document.createElement("option");
      custom.value = String(draft.retryIntervalSec);
      custom.textContent = `${draft.retryIntervalSec} 秒`;
      intervalSelect.appendChild(custom);
    }
    intervalSelect.value = String(draft.retryIntervalSec);
  }

  const ocpu = q(root, "#val-ocpu");
  if (ocpu) ocpu.textContent = `${fmtDecimal(draft.ocpus)}`;
  const memory = q(root, "#val-memory");
  if (memory) memory.textContent = `${fmtDecimal(draft.memoryGb)} GB`;
  const boot = q(root, "#val-boot");
  if (boot) boot.textContent = `${draft.bootVolumeGb} GB`;

  const rotate = q(root, "#rotate-switch");
  if (rotate) rotate.setAttribute("aria-checked", String(draft.rotateAvailabilityDomains));

  const profileSelect = q<HTMLSelectElement>(root, "#profile");
  if (profileSelect) {
    const names = ociProfiles.length
      ? ociProfiles.map((p) => p.name)
      : draft.profile
        ? [draft.profile]
        : ["DEFAULT"];
    profileSelect.innerHTML = names
      .map((name) => `<option value="${escapeHtml(name)}" ${name === draft.profile ? "selected" : ""}>${escapeHtml(name)}</option>`)
      .join("");
  }
  const keyFile = q<HTMLInputElement>(root, "#key-file");
  if (keyFile) {
    const profile = ociProfiles.find((p) => p.name === draft.profile);
    keyFile.value = profile?.keyFile || "由 ~/.oci/config 提供";
    keyFile.classList.toggle("is-success", Boolean(profile));
  }
  renderAdTags(root);
  renderResourceChoices(root);
  renderSpecifications(root);
}

function renderAdTags(root: HTMLElement) {
  const host = q(root, "#ad-tags");
  if (!host) return;
  const tags = draft.availabilityDomains.map(ad => {
    const enabled = !draft.disabledAvailabilityDomains.includes(ad);
    return `<span class="tag ${enabled ? "is-active" : ""}">
      <button type="button" class="ad-toggle" data-toggle-ad="${escapeHtml(ad)}" aria-pressed="${enabled}" title="${escapeHtml(ad)}">${escapeHtml(adShort(ad))}</button>
      <button type="button" class="ad-remove" data-remove-ad="${escapeHtml(ad)}" aria-label="移除 ${escapeHtml(ad)}"><i data-lucide="x"></i></button></span>`;
  }).join("");
  host.innerHTML = `${tags || '<span class="helper">尚未读取可用域，请点击「自动填写」。</span>'}<button class="btn btn-ghost btn-sm" type="button" data-action="add-ad"><i data-lucide="plus"></i>手动添加</button>`;
  refreshIcons();
}

function readForm(root: HTMLElement): TaskConfig {
  const value = (id: string) => q<HTMLInputElement>(root, id)?.value.trim() ?? "";
  const max = value("#max-attempts");
  return {
    ...draft,
    ociConfigPath: value("#config-path") || draft.ociConfigPath,
    region: value("#region") || draft.region,
    compartmentId: value("#compartment"),
    subnetId: value("#subnet"),
    imageId: value("#image"),
    sshKeyFile: value("#ssh-key"),
    displayName: value("#display-name") || "arm-free-1",
    retryIntervalSec: Number(q<HTMLSelectElement>(root, "#interval")?.value ?? draft.retryIntervalSec),
    maxAttempts: max ? Number(max) || null : null,
    rotateAvailabilityDomains: q(root, "#rotate-switch")?.getAttribute("aria-checked") === "true",
    ocpus: draft.ocpus,
    memoryGb: draft.memoryGb,
    bootVolumeGb: draft.bootVolumeGb,
    availabilityDomains: [...draft.availabilityDomains],
    disabledAvailabilityDomains: draft.disabledAvailabilityDomains.filter((ad) =>
      draft.availabilityDomains.includes(ad)
    ),
  };
}

function feedback(root: HTMLElement, message: string, warning = false) {
  const box = q(root, "#resource-feedback");
  if (!box) return;
  box.hidden = !message;
  box.classList.toggle("is-warning", warning);
  box.textContent = message;
}

function showResourceProblems(root: HTMLElement, requireAll = false, focus = false): boolean {
  const errors = resourceProblems(readForm(root), requireAll);
  for (const field of ["compartment", "subnet", "image", "ad", "ssh"]) {
    const message = q(root, `#${field}-error`);
    const input = q(root, field === "ssh" ? "#ssh-key" : field === "ad" ? "#ad-tags" : `#${field}`);
    if (message) { message.hidden = !errors[field]; message.textContent = errors[field] ?? ""; }
    input?.classList.toggle("is-error", Boolean(errors[field]));
    if (errors[field]) input?.setAttribute("aria-invalid", "true");
    else input?.removeAttribute("aria-invalid");
  }
  if (focus && Object.keys(errors).length) {
    const field = Object.keys(errors)[0];
    const input = q(root, field === "ssh" ? "#ssh-key" : field === "ad" ? "#ad-tags button" : `#${field}`);
    input?.focus();
    input?.scrollIntoView({ block: "center", behavior: "smooth" });
  }
  return Object.keys(errors).length === 0;
}

function renderResourceChoices(root: HTMLElement) {
  for (const field of ["subnet", "image"] as const) {
    const select = q<HTMLSelectElement>(root, `#${field}-choice`);
    if (!select) continue;
    const items = field === "subnet" ? discoverResult?.subnets : discoverResult?.images;
    select.hidden = !items?.length;
    if (!items?.length) { select.innerHTML = ""; continue; }
    select.innerHTML = '<option value="">选择已发现的资源，或在下方手动填写</option>' + items.map(item =>
      `<option value="${escapeHtml(item.id)}">${escapeHtml(item.displayName)}${"cidrBlock" in item && item.cidrBlock ? ` · ${escapeHtml(item.cidrBlock)}` : ""}</option>`
    ).join("");
    select.value = field === "subnet" ? draft.subnetId : draft.imageId;
  }
}

async function loadOciProfiles(root: HTMLElement, quiet = false) {
  const hint = q(root, "#cfg-wizard-hint");
  try {
    ociProfiles = await api.listOciProfiles(draft.ociConfigPath || "~/.oci/config");
    if (hint) hint.hidden = ociProfiles.length > 0;
    if (ociProfiles.length && !ociProfiles.some((p) => p.name === draft.profile)) {
      draft.profile = ociProfiles[0].name;
    }
    const current = ociProfiles.find((p) => p.name === draft.profile);
    if (current) {
      if (!draft.region) draft.region = current.region;
    }
    syncForm(root);
  } catch (error) {
    ociProfiles = [];
    if (hint) hint.hidden = false;
    syncForm(root);
    if (!quiet) toast(String(error), "error");
  }
}

function updateRegionHint(root: HTMLElement) {
  const regionInput = q<HTMLInputElement>(root, "#region");
  if (!regionInput) return;
  regionInput.classList.toggle("is-success", Boolean(draft.region));
  const helper = regionInput.parentElement?.querySelector(".helper");
  if (helper) {
    helper.className = draft.region ? "helper is-success" : "helper";
    helper.textContent = draft.region ? "读取自 OCI 配置 · 请确认这是账号主区域" : "请先选择可用的 Profile";
  }
}

async function runDiscover(root: HTMLElement): Promise<boolean> {
  if (discovering) return false;
  const config = readForm(root);
  if (!config.region) {
    feedback(root, "请先通过「初始化向导」配置 OCI 凭据与区域，再自动填写资源。", true);
    return false;
  }
  const compartmentError = resourceProblems(config).compartment;
  if (compartmentError) {
    showResourceProblems(root, false, true);
    feedback(root, compartmentError, true);
    return false;
  }
  discovering = true;
  const resourceButton = q<HTMLButtonElement>(root, "#resource-discover");
  if (resourceButton) { resourceButton.disabled = true; resourceButton.setAttribute("aria-busy", "true"); }
  feedback(root, "正在查找可用域、公网子网和 ARM 镜像，请稍候…");
  const button = q<HTMLButtonElement>(root, "#discover-run");
  const osSelect = q<HTMLSelectElement>(root, "#discover-os");
  if (osSelect) osSelect.disabled = true;
  if (button) {
    button.disabled = true;
    button.innerHTML = '<span class="inline-spinner"></span>运行自动发现…';
  }
  try {
    draft = config;
    const result = await api.runDiscover({
      ociConfigPath: config.ociConfigPath,
      profile: config.profile,
      region: config.region,
      compartmentId: config.compartmentId,
      operatingSystem: osSelect?.value ?? "Oracle Linux",
    });
    if (!root.isConnected) return false;
    // Keep the requested compartment: tenancy is the account ID, not the
    // compartment that was scanned. Never replace a child compartment with it.
    if (JSON.stringify(readForm(root)) !== JSON.stringify(config)) {
      feedback(root, "查找期间配置发生变化，未覆盖当前填写内容，请重新自动填写。", true);
      return false;
    }
    discoverResult = result;
    const code = q(root, "#discover-code");
    if (code) {
      code.classList.remove("is-error");
      code.textContent = result.envSnippet;
    }
    const callout = q(root, "#discover-callout");
    if (callout) {
      callout.classList.toggle("is-warning", result.warnings.length > 0);
      const icon = callout.querySelector("svg, i");
      const span = callout.querySelector("span");
      if (icon) icon.outerHTML = `<i data-lucide="${result.warnings.length ? "alert-triangle" : "info"}"></i>`;
      if (span) {
        span.innerHTML = result.warnings.length
          ? result.warnings.map((w) => escapeHtml(w)).join("<br>")
          : "自动发现不会创建或删除任何资源；结果已回填下方表单。";
      }
    }

    // Fill the form with what the API returned.
    if (result.region) draft.region = result.region;
    draft.compartmentId = config.compartmentId || result.tenancy;
    if (result.availabilityDomains.length) {
      draft.availabilityDomains = [...result.availabilityDomains];
      draft.disabledAvailabilityDomains = [];
    }
    if (result.subnets.length && !result.subnets.some(subnet => subnet.id === config.subnetId)) draft.subnetId = result.subnets[0].id;
    if (result.images.length) {
      const wanted = osSelect?.selectedOptions[0]?.textContent ?? "";
      const preferred = result.images.find((image) => {
        if (wanted.includes("Ubuntu")) return /ubuntu/i.test(image.displayName);
        if (wanted.includes("8")) return /(^|\D)8(\.|\D|$)/.test(image.displayName);
        return /(^|\D)9(\.|\D|$)/.test(image.displayName);
      });
      draft.imageId = (preferred ?? result.images[0]).id;
    }
    syncForm(root);
    updateRegionHint(root);
    showResourceProblems(root);
    refreshIcons();
    const missing = [!result.availabilityDomains.length && "可用域", !result.subnets.length && "公网子网", !result.images.length && "ARM 镜像"].filter(Boolean);
    const warnings = [...result.warnings];
    if (!result.subnets.length) {
      warnings.push("没有公网子网：展开下方「没有公网子网怎么办？」准备网络后重试；也请确认资源区间是否选对。");
      q<HTMLDetailsElement>(root, "#network-help")?.setAttribute("open", "");
    }
    if (!result.images.length) warnings.push("没有匹配的 ARM 镜像：尝试更换左侧系统，并检查当前区域与读取权限。");
    feedback(root, `${missing.length ? `已完成查找，仍缺少：${missing.join("、")}。` : "已自动填写，请核对选中的子网和镜像，再点击「保存配置」。"}${warnings.length ? `\n${warnings.join("\n")}` : ""}`, Boolean(warnings.length || missing.length));
    toast(missing.length ? "部分资源未找到，请查看资源定位中的提示" : "资源已填写，核对后保存配置", missing.length || warnings.length ? "warning" : "success");
    return missing.length === 0;
  } catch (error) {
    const code = q(root, "#discover-code");
    if (code) {
      code.classList.add("is-error");
      code.textContent = String(error);
    }
    feedback(root, `自动填写失败：${String(error)}\n请先校验 OCI 连接，再检查区间 ID 与资源读取权限。现有填写内容已保留。`, true);
    toast("自动填写失败，请查看页面提示", "error");
    return false;
  } finally {
    discovering = false;
    if (osSelect) osSelect.disabled = false;
    if (resourceButton) { resourceButton.disabled = false; resourceButton.removeAttribute("aria-busy"); }
    if (button) {
      button.disabled = false;
      button.innerHTML = '<i data-lucide="terminal"></i>运行自动发现';
      refreshIcons();
    }
  }
}

async function generateSshInline(root: HTMLElement) {
  const input = q<HTMLInputElement>(root, "#ssh-key");
  const raw = input?.value.trim() || draft.sshKeyFile || "~/.ssh/id_ed25519";
  const privatePath = raw.endsWith(".pub") ? raw.slice(0, -4) : raw;
  try {
    const key = await api.generateSshKey(privatePath, false);
    draft.sshKeyFile = key.publicKeyPath;
    if (input) input.value = key.publicKeyPath;
    showResourceProblems(root);
    toast(
      key.existing
        ? `已使用现有 SSH 公钥：${key.publicKeyPath}`
        : `已生成 SSH 密钥：${key.publicKeyPath}`,
      "success",
      6000
    );
  } catch (error) {
    toast(String(error), "error");
  }
}

async function openWizard(root: HTMLElement) {
  if (state.runtime && ["running", "waiting", "validating"].includes(state.runtime.status)) {
    toast("任务运行中，请先停止任务再修改凭据", "warning");
    return;
  }
  const result = await openSetupWizard(draft, {
    onInitialized: (init) => {
      draft = cloneConfig(init.config);
      syncForm(root);
      updateRegionHint(root);
      setStatus(root, "ok", "凭据已初始化");
      updateShell();
    },
  });
  if (!result) {
    if (draft.profile && draft.region) {
      updateShell();
    }
    return;
  }
  draft = cloneConfig(result.config);
  syncForm(root);
  updateRegionHint(root);
  setStatus(root, "ok", "凭据已初始化");
  updateShell();
  await loadOciProfiles(root, true);
  toast("正在自动发现账号下的可用域与资源…", "info");
  await runDiscover(root);
}

async function save(root: HTMLElement) {
  if (!showResourceProblems(root, true, true)) {
    feedback(root, "还有资源信息需要补充或修正，请查看标红字段。自动填写可以帮你完成大部分内容。", true);
    toast("请先补全资源定位中的字段", "warning");
    return;
  }
  const button = q<HTMLButtonElement>(root, "#cfg-save");
  if (button) button.disabled = true;
  try {
    draft = readForm(root);
    const saved = await saveConfig(draft);
    draft = cloneConfig(saved);
    setStatus(root, "ok", "配置已保存");
    feedback(root, "配置已保存。可以前往「抢机任务」启动；资源权限与实际可用性会在启动时进一步检查。");
    updateShell();
    toast("配置已保存", "success");
  } catch (error) {
    setStatus(root, "error", "保存失败");
    toast(String(error), "error");
  } finally {
    if (button) button.disabled = false;
  }
}

async function validate(root: HTMLElement) {
  const button = q<HTMLButtonElement>(root, "#cfg-check");
  if (button) button.disabled = true;
  setStatus(root, "checking", "正在校验…");
  try {
    draft = readForm(root);
    const info = await api.checkConnection(draft);
    setStatus(root, "ok", `校验通过 · ${info.region}`);
    toast(`API 凭据连接正常 · ${info.region}。子网、镜像与 SSH 公钥会在创建实例前进一步检查。`, "success", 7000);
    updateShell();
  } catch (error) {
    setStatus(root, "error", "校验失败");
    toast(String(error), "error", 7000);
  } finally {
    if (button) button.disabled = false;
    refreshIcons();
  }
}

export async function mount(root: HTMLElement): Promise<() => void> {
  const base = state.config ?? ({
    profile: "DEFAULT",
    ociConfigPath: "~/.oci/config",
    region: "",
    compartmentId: "",
    availabilityDomains: [],
    disabledAvailabilityDomains: [],
    subnetId: "",
    imageId: "",
    sshKeyFile: "~/.ssh/id_ed25519.pub",
    shape: "VM.Standard.A1.Flex",
    ocpus: 2,
    memoryGb: 12,
    bootVolumeGb: 50,
    displayName: "arm-free-1",
    retryIntervalSec: 300,
    maxAttempts: null,
    rotateAvailabilityDomains: true,
  } as TaskConfig);
  draft = cloneConfig(base);
  discoverResult = null;
  root.innerHTML = tpl;
  const osSelect = q<HTMLSelectElement>(root, "#discover-os");
  if (osSelect) {
    osSelect.innerHTML = `
      <option value="Oracle Linux">Oracle Linux 9（aarch64）</option>
      <option value="Canonical Ubuntu">Ubuntu 24.04（aarch64）</option>
      <option value="Oracle Linux">Oracle Linux 8（aarch64）</option>`;
  }
  syncForm(root);
  updateRegionHint(root);
  setStatus(root, "idle", "未校验");
  await loadOciProfiles(root, true);
  updateRegionHint(root);

  const onClick = async (event: MouseEvent) => {
    const target = event.target as HTMLElement;
    if (target.closest("#spec-account-settings")) { navigate("settings"); return; }
    if (target.closest("#spec-use-allowance")) {
      const allowance = accountAllowance();
      draft.ocpus = allowance.ocpus;
      draft.memoryGb = allowance.memory;
      renderSpecifications(root);
      toast("已填写参考规格，保存后生效；请先核对账号内已有 A1 用量", "info");
      return;
    }
    const consoleLink = target.closest<HTMLElement>("[data-console]");
    if (consoleLink) {
      const region = q<HTMLInputElement>(root, "#region")?.value ?? "";
      try { await openUrl(`https://cloud.oracle.com/${consoleLink.dataset.console}${region ? `?region=${encodeURIComponent(region)}` : ""}`); }
      catch (error) { toast(String(error), "error"); }
      return;
    }
    if (target.closest("#resource-discover")) { await runDiscover(root); return; }
    if (target.closest("#use-root")) {
      const profile = ociProfiles.find(p => p.name === draft.profile);
      if (!profile) { feedback(root, "尚未读取到当前 Profile，请先运行「初始化向导」，或手动填写 Tenancy OCID。", true); return; }
      draft = readForm(root);
      draft.compartmentId = profile.tenancy;
      discoverResult = null;
      renderResourceChoices(root);
      q<HTMLInputElement>(root, "#compartment")!.value = profile.tenancy;
      feedback(root, "已选择根区间。点击「自动填写」查找该区间中的资源。");
      showResourceProblems(root);
      return;
    }
    const toggle = target.closest<HTMLElement>("[data-toggle-ad]");
    if (toggle) {
      const ad = toggle.dataset.toggleAd!;
      draft.disabledAvailabilityDomains = draft.disabledAvailabilityDomains.includes(ad)
        ? draft.disabledAvailabilityDomains.filter(x => x !== ad) : [...draft.disabledAvailabilityDomains, ad];
      renderAdTags(root);
      showResourceProblems(root);
      return;
    }
    const remove = target.closest<HTMLElement>("[data-remove-ad]");
    if (remove) {
      const ad = remove.dataset.removeAd as string;
      draft.availabilityDomains = draft.availabilityDomains.filter((x) => x !== ad);
      draft.disabledAvailabilityDomains = draft.disabledAvailabilityDomains.filter((x) => x !== ad);
      renderAdTags(root);
      showResourceProblems(root);
      return;
    }
    const stepButton = target.closest<HTMLElement>("[data-step]");
    if (stepButton) {
      const step = Number(stepButton.dataset.step);
      const container = stepButton.closest<HTMLElement>(".stepper");
      if (!container) return;
      if (container.id === "stepper-ocpu") {
        draft.ocpus = step > 0 ? Math.min(accountAllowance().ocpus, draft.ocpus + step) : Math.max(1, draft.ocpus + step);
        q(root, "#val-ocpu")!.textContent = fmtDecimal(draft.ocpus);
      } else if (container.id === "stepper-memory") {
        draft.memoryGb = step > 0 ? Math.min(accountAllowance().memory, draft.memoryGb + step) : Math.max(1, draft.memoryGb + step);
        q(root, "#val-memory")!.textContent = `${fmtDecimal(draft.memoryGb)} GB`;
      } else if (container.id === "stepper-boot") {
        draft.bootVolumeGb = Math.min(200, Math.max(10, draft.bootVolumeGb + step * 10));
        q(root, "#val-boot")!.textContent = `${draft.bootVolumeGb} GB`;
      }
      renderSpecifications(root);
      return;
    }
    if (target.closest("#rotate-switch")) {
      draft.rotateAvailabilityDomains = !draft.rotateAvailabilityDomains;
      q(root, "#rotate-switch")?.setAttribute("aria-checked", String(draft.rotateAvailabilityDomains));
      return;
    }
    if (target.closest("[data-action='add-ad']")) {
      const value = await promptDialog({
        title: "添加可用域",
        label: "可用域名称",
        placeholder: "例如 Abcd:AP-CHUNCHEON-1-AD-1",
        confirmText: "添加",
      });
      if (!value) return;
      const name = value.trim();
      if (name && !draft.availabilityDomains.includes(name)) {
        draft.availabilityDomains.push(name);
        renderAdTags(root);
        showResourceProblems(root);
      }
      return;
    }
    if (target.closest("#cfg-wizard")) {
      await openWizard(root);
      return;
    }
    if (target.closest("#cfg-gen-ssh")) {
      await generateSshInline(root);
      return;
    }
    if (target.closest("#cfg-save")) {
      await save(root);
      return;
    }
    if (target.closest("#cfg-check")) {
      await validate(root);
      return;
    }
    if (target.closest("#discover-run")) {
      await runDiscover(root);
      return;
    }
  };

  root.addEventListener("click", onClick);

  const onChange = async (event: Event) => {
    const target = event.target as HTMLElement;
    if (target.id === "subnet-choice" || target.id === "image-choice") {
      const value = (target as HTMLSelectElement).value;
      if (value) {
        const field = target.id === "subnet-choice" ? "subnet" : "image";
        q<HTMLInputElement>(root, `#${field}`)!.value = value;
        draft = readForm(root);
        showResourceProblems(root);
      }
      return;
    }
    if (["compartment", "subnet", "image", "ssh-key"].includes(target.id)) {
      draft = readForm(root);
      if (target.id === "compartment") { discoverResult = null; renderResourceChoices(root); }
      showResourceProblems(root);
      return;
    }
    if (target.id === "profile") {
      draft = readForm(root);
      discoverResult = null;
      renderResourceChoices(root);
      const select = target as HTMLSelectElement;
      draft.profile = select.value;
      const profile = ociProfiles.find((p) => p.name === draft.profile);
      if (profile) {
        draft.region = profile.region;
        const regionInput = q<HTMLInputElement>(root, "#region");
        if (regionInput) regionInput.value = profile.region;
        const keyFile = q<HTMLInputElement>(root, "#key-file");
        if (keyFile) keyFile.value = profile.keyFile;
      }
      updateRegionHint(root);
      renderSpecifications(root);
      return;
    }
    if (target.id === "config-path") {
      draft.ociConfigPath = (target as HTMLInputElement).value.trim();
      await loadOciProfiles(root, true);
      return;
    }
    if (target.id === "discover-os") {
      if (discoverResult) await runDiscover(root);
    }
  };
  root.addEventListener("change", onChange);

  return () => {
    root.removeEventListener("click", onClick);
    root.removeEventListener("change", onChange);
  };
}
