import { checkForUpdates, latestUpdate, updateBusy, updateError, UPDATE_EVENT, RELEASES_URL, maybeCheckForUpdates } from "../updates";
import tpl from "./settings.html?raw";
import { openUrl } from "@tauri-apps/plugin-opener";
import { disable, enable, isEnabled } from "@tauri-apps/plugin-autostart";
import { api } from "../api";
import {
  refreshConfig,
  refreshProfiles,
  refreshSettings,
  state,
} from "../store";
import type { ProfileConfig, Settings } from "../types";
import {
  badge,
  confirmDialog,
  escapeHtml,
  openModal,
  refreshIcons,
  toast,
} from "../ui";
import { updateShell } from "../shell";

function q<T extends Element = HTMLElement>(root: HTMLElement, sel: string): T | null {
  return root.querySelector<T>(sel);
}

function defaultSettings(): Settings {
  return {
    notifications: { desktop: true, sound: true, onSuccess: true, onFailure: true },
    runtime: { autostart: false, tray: true, checkUpdates: true, language: "zh-CN", theme: "dark" },
    failureThreshold: 50,
  };
}

function currentSettings(): Settings {
  return structuredClone(state.settings ?? defaultSettings());
}

function setSwitch(el: Element | null, value: boolean) {
  el?.setAttribute("aria-checked", String(value));
}

let settingsSaving = false;
async function persistSettings(root: HTMLElement, next: Settings, message?: string) {
  if (settingsSaving) return;
  settingsSaving = true;
  root.querySelectorAll<HTMLButtonElement>(".switch").forEach(button => button.disabled = true);
  try {
    state.settings = await api.saveSettings(next);
    void maybeCheckForUpdates();
    if (message) toast(message, "success");
  } catch (error) {
    toast(String(error), "error");
  }
  settingsSaving = false;
  if (root.isConnected) {
    root.querySelectorAll<HTMLButtonElement>(".switch").forEach(button => button.disabled = false);
    syncSwitches(root);
  }
}

function syncSwitches(root: HTMLElement) {
  const settings = currentSettings();
  setSwitch(q(root, "#notify-desktop"), settings.notifications.desktop);
  setSwitch(q(root, "#notify-sound"), settings.notifications.sound);
  setSwitch(q(root, "#notify-success"), settings.notifications.onSuccess);
  setSwitch(q(root, "#notify-failure"), settings.notifications.onFailure);
  setSwitch(q(root, "#auto-start"), settings.runtime.autostart);
  setSwitch(q(root, "#tray-switch"), settings.runtime.tray);
  setSwitch(q(root, "#update-switch"), settings.runtime.checkUpdates);
  const language = q<HTMLSelectElement>(root, "#language");
  if (language) language.value = settings.runtime.language;
}

function renderProfiles(root: HTMLElement) {
  const tbody = q(root, "#profile-tbody");
  if (!tbody) return;
  const active = state.config?.profile;
  if (!state.profiles.length) {
    tbody.innerHTML = `<tr><td colspan="5"><div class="empty-state"><div class="empty-title">还没有 Profile</div><div class="empty-desc">添加一个租户 Profile 后即可切换与保存配置。</div><button class="btn btn-ghost btn-sm" type="button" data-action="add-profile">添加 Profile</button></div></td></tr>`;
    return;
  }
  tbody.innerHTML = state.profiles
    .map((profile) => {
      const isActive = profile.name === active;
      return `<tr class="${isActive ? "is-selected" : ""}">
        <td><span class="strong truncate-line">${escapeHtml(profile.name)}</span></td>
        <td class="cell-mono">${escapeHtml(profile.region || "—")}</td>
        <td>${profile.accountType === "payg" ? "Pay As You Go" : "Always Free"}</td>
        <td>${isActive ? badge("当前使用", "badge-success") : badge("可用", "badge-neutral", false)}</td>
        <td><div class="table-actions">
          <button class="btn btn-ghost btn-sm" type="button" data-action="edit-profile" data-profile="${escapeHtml(profile.name)}">编辑</button>
          ${isActive ? "" : `<button class="btn btn-ghost btn-sm" type="button" data-action="switch-profile" data-profile="${escapeHtml(profile.name)}">切换</button>`}
          ${isActive ? "" : `<button class="btn btn-ghost btn-sm" type="button" data-action="delete-profile" data-profile="${escapeHtml(profile.name)}">删除</button>`}
        </div></td>
      </tr>`;
    })
    .join("");
}

function profileDialog(root: HTMLElement, profile?: ProfileConfig) {
  const editing = Boolean(profile);
  const value = profile ?? {
    name: "",
    region: state.config?.region || "",
    accountType: "always-free",
    configPath: state.config?.ociConfigPath || "~/.oci/config",
    keyFile: state.config?.sshKeyFile || "",
  } as ProfileConfig;
  const handle = openModal(
    `<div class="modal-head"><div class="modal-title">${editing ? "编辑 Profile" : "添加 Profile"}</div></div>
     <div class="modal-body">
       <div class="field"><label class="label">名称 <span class="req">*</span></label>
         <input class="input" data-field="name" value="${escapeHtml(value.name)}" ${editing ? "readonly" : ""} placeholder="personal-free"></div>
       <div class="field"><label class="label">主区域</label>
         <input class="input mono" data-field="region" value="${escapeHtml(value.region)}" placeholder="ap-chuncheon-1"></div>
       <div class="field"><label class="label">账户类型</label>
         <select class="select" data-field="accountType">
           <option value="always-free" ${value.accountType !== "payg" ? "selected" : ""}>Always Free</option>
           <option value="payg" ${value.accountType === "payg" ? "selected" : ""}>Pay As You Go</option>
         </select></div>
       <div class="field"><label class="label">OCI 配置文件</label>
         <input class="input mono" data-field="configPath" value="${escapeHtml(value.configPath)}" placeholder="~/.oci/config"></div>
       <div class="field"><label class="label">SSH 公钥文件</label>
         <input class="input mono" data-field="keyFile" value="${escapeHtml(value.keyFile)}" placeholder="~/.ssh/id_ed25519.pub"></div>
     </div>
     <div class="modal-foot">
       <button class="btn btn-ghost" type="button" data-cancel>取消</button>
       <button class="btn btn-primary" type="button" data-ok>保存</button>
     </div>`,
    480
  );
  const field = (name: string) =>
    (handle.overlay.querySelector(`[data-field="${name}"]`) as HTMLInputElement | HTMLSelectElement)?.value.trim() ?? "";
  handle.overlay.querySelector("[data-cancel]")?.addEventListener("click", handle.close);
  handle.overlay.querySelector("[data-ok]")?.addEventListener("click", async () => {
    const next: ProfileConfig = {
      name: field("name"),
      region: field("region"),
      accountType: field("accountType"),
      configPath: field("configPath") || "~/.oci/config",
      keyFile: field("keyFile"),
    };
    if (!next.name) {
      toast("Profile 名称不能为空", "warning");
      return;
    }
    try {
      await api.saveProfile(next);
      await refreshProfiles();
      await refreshConfig();
      renderProfiles(root);
      updateShell();
      handle.close();
      toast("Profile 已保存", "success");
    } catch (error) {
      toast(String(error), "error");
    }
  });
}

function renderUpdate(root: HTMLElement) {
  if (!root.isConnected) return;
  const button = q<HTMLButtonElement>(root, "#check-update");
  if (button) {
    button.disabled = updateBusy();
    button.innerHTML = updateBusy() ? '<span class="inline-spinner"></span>检查中…' : '<i data-lucide="refresh-cw"></i>检查更新';
  }
  let result = q(root, "#update-result");
  if (!result) {
    result = document.createElement("div"); result.id = "update-result"; result.className = "about-update";
    result.setAttribute("role", "status"); q(root, "#about-actions")?.after(result);
  }
  const info = latestUpdate;
  if (updateBusy()) { result.textContent = "正在连接 GitHub 检查正式版本…"; }
  else if (updateError) {
    result.className = "about-update is-error";
    result.textContent = `检查更新失败：${updateError}。可重试或直接打开 Releases。`;
  } else if (info) {
    result.className = `about-update ${info.updateAvailable ? "is-warn" : "is-good"}`;
    const message = !info.latestVersion ? "仓库暂未发布正式版本" : info.updateAvailable
      ? `发现新版本 v${info.latestVersion}（当前 v${info.currentVersion}）`
      : `当前 v${info.currentVersion}，最新正式版 v${info.latestVersion}，无需更新`;
    result.innerHTML = `<div>${escapeHtml(message)} · <a href="#" data-action="open-release">查看发布与下载</a></div>
      <div class="helper">上次成功检查：${escapeHtml(new Date(info.checkedAt).toLocaleString())}。下载后请手动安装。</div>
      ${info.notes ? `<details><summary>更新说明</summary><div style="white-space:pre-wrap;overflow-wrap:anywhere">${escapeHtml(info.notes)}</div></details>` : ""}`;
  } else { result.textContent = "尚未检查新版本。可手动检查，或直接打开 Releases 下载。"; }
  refreshIcons();
}

async function checkUpdate(root: HTMLElement) {
  try { await checkForUpdates(); }
  catch (error) { if (root.isConnected) toast(String(error), "error"); }
  renderUpdate(root);
}

export async function mount(root: HTMLElement): Promise<() => void> {
  root.innerHTML = tpl;
  const info = state.appInfo;
  const aboutVersion = q(root, "#about-version");
  if (aboutVersion && info) aboutVersion.textContent = `v${info.version}`;
  const aboutBuild = q(root, "#about-build");
  if (aboutBuild && info) aboutBuild.textContent = info.buildDate;

  const language = q<HTMLSelectElement>(root, "#language");
  if (language) {
    language.innerHTML = `
      <option value="zh-CN">简体中文</option>
      <option value="en">English</option>`;
  }
  syncSwitches(root);
  renderProfiles(root);

  // Reflect the real autostart state (the OS is the source of truth).
  try {
    const enabled = await isEnabled();
    if (enabled !== currentSettings().runtime.autostart) {
      const next = currentSettings();
      next.runtime.autostart = enabled;
      state.settings = await api.saveSettings(next);
      syncSwitches(root);
    }
  } catch {
    /* autostart plugin unavailable in this environment */
  }

  const onClick = async (event: MouseEvent) => {
    const target = event.target as HTMLElement;
    const actionEl = target.closest<HTMLElement>("[data-action]");

    if (target.closest("#notify-desktop") || target.closest("#notify-sound") || target.closest("#notify-success") || target.closest("#notify-failure")) {
      const next = currentSettings();
      const mapping: Record<string, keyof Settings["notifications"]> = {
        "notify-desktop": "desktop",
        "notify-sound": "sound",
        "notify-success": "onSuccess",
        "notify-failure": "onFailure",
      };
      const id = target.closest<HTMLElement>("[id]")?.id ?? "";
      const key = mapping[id];
      if (key) next.notifications[key] = !next.notifications[key];
      await persistSettings(root, next, "通知设置已保存");
      return;
    }
    if (target.closest("#auto-start")) {
      const next = currentSettings();
      next.runtime.autostart = !next.runtime.autostart;
      try {
        if (next.runtime.autostart) await enable();
        else await disable();
      } catch (error) {
        toast(`开机自启设置失败：${String(error)}`, "warning");
        syncSwitches(root);
        return;
      }
      await persistSettings(root, next, "运行设置已保存");
      return;
    }
    if (target.closest("#tray-switch")) {
      const next = currentSettings();
      next.runtime.tray = !next.runtime.tray;
      await persistSettings(root, next, "托盘设置已保存（下次启动生效）");
      return;
    }
    if (target.closest("#update-switch")) {
      const next = currentSettings();
      next.runtime.checkUpdates = !next.runtime.checkUpdates;
      await persistSettings(root, next, "更新检查已保存");
      return;
    }
    if (target.closest("#notify-test")) {
      try {
        await api.sendTestNotification();
        toast("测试通知已发送", "success");
      } catch (error) {
        toast(String(error), "error");
      }
      return;
    }
    if (target.closest("#check-update")) {
      await checkUpdate(root);
      return;
    }
    if (actionEl?.dataset.action === "open-release") {
      event.preventDefault();
      try { await openUrl(latestUpdate?.url?.startsWith(RELEASES_URL + "/tag/") ? latestUpdate.url : RELEASES_URL); }
      catch (error) { toast(String(error), "error"); }
      return;
    }
    if (target.closest("#open-repo") || ((actionEl?.dataset.action === "open-repo") && actionEl)) {
      try {
        await openUrl("https://github.com/inlayin/oci-catcher");
      } catch (error) {
        toast(String(error), "error");
      }
      return;
    }
    if (target.closest("#profile-add") || actionEl?.dataset.action === "add-profile") {
      profileDialog(root);
      return;
    }
    if (actionEl?.dataset.action === "edit-profile") {
      const profile = state.profiles.find((p) => p.name === actionEl.dataset.profile);
      if (profile) profileDialog(root, profile);
      return;
    }
    if (actionEl?.dataset.action === "switch-profile") {
      try {
        await api.switchProfile(actionEl.dataset.profile as string);
        await refreshConfig();
        renderProfiles(root);
        updateShell();
        toast(`已切换到 ${actionEl.dataset.profile}`, "success");
        window.dispatchEvent(new CustomEvent("app:refresh"));
      } catch (error) {
        toast(String(error), "error");
      }
      return;
    }
    if (actionEl?.dataset.action === "delete-profile") {
      const name = actionEl.dataset.profile as string;
      const ok = await confirmDialog({
        title: "删除 Profile",
        message: `删除 ${name}？该操作只删除本地记录，不会动 OCI 上的任何资源。`,
        confirmText: "删除",
        danger: true,
      });
      if (!ok) return;
      try {
        await api.deleteProfile(name);
        await refreshProfiles();
        await refreshConfig();
        renderProfiles(root);
        updateShell();
        toast("Profile 已删除", "success");
      } catch (error) {
        toast(String(error), "error");
      }
      return;
    }
    if (target.closest("#set-reset")) {
      const ok = await confirmDialog({
        title: "恢复默认设置",
        message: "将通知与运行设置恢复为默认值，配置与 Profile 不受影响。",
        confirmText: "恢复默认",
      });
      if (!ok) return;
      try {
        await disable();
      } catch {
        /* ignore */
      }
      await persistSettings(root, defaultSettings(), "已恢复默认设置");
      return;
    }
    if (target.closest("#config-reset")) {
      const ok = await confirmDialog({
        title: "删除所有本地配置",
        message: "将删除应用配置、Profile 与本地日志。OCI 上的实例与密钥不受影响，但需要重新填写配置。",
        confirmText: "全部删除",
        danger: true,
      });
      if (!ok) return;
      try {
        await api.resetAll();
        await refreshConfig();
        await refreshProfiles();
        await refreshSettings();
        state.recent = [];
        state.instances = [];
        state.quota = null;
        state.connection = { status: "unknown", info: null, error: null, checkedAt: null };
        syncSwitches(root);
        renderProfiles(root);
        updateShell();
        toast("本地配置已删除", "success");
        window.dispatchEvent(new CustomEvent("app:refresh"));
      } catch (error) {
        toast(String(error), "error");
      }
    }
  };

  const onChange = async (event: Event) => {
    const target = event.target as HTMLElement;
    if (target.id === "language") {
      const next = currentSettings();
      next.runtime.language = (target as HTMLSelectElement).value;
      await persistSettings(root, next, "界面语言已保存");
    }
  };

  const onUpdate = () => renderUpdate(root);
  window.addEventListener(UPDATE_EVENT, onUpdate);
  renderUpdate(root);
  root.addEventListener("click", onClick);
  root.addEventListener("change", onChange);
  refreshIcons();

  return () => {
    window.removeEventListener(UPDATE_EVENT, onUpdate);
    root.removeEventListener("click", onClick);
    root.removeEventListener("change", onChange);
  };
}
