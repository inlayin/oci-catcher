import { openUrl } from "@tauri-apps/plugin-opener";
import { api } from "../api";
import type {
  GeneratedOciKey,
  GeneratedSshKey,
  InitOciResult,
  TaskConfig,
} from "../types";
import {
  copyText,
  escapeHtml,
  openModal,
  refreshIcons,
  toast,
} from "../ui";

const OCI_CONSOLE_URL = "https://cloud.oracle.com/";
const OCI_PROFILE_URL = "https://cloud.oracle.com/identity/domains/my-profile";
const OCI_API_KEYS_URL =
  "https://cloud.oracle.com/identity/domains/my-profile/api-keys";

export interface SetupResult {
  config: TaskConfig;
  ssh: GeneratedSshKey;
  init: InitOciResult;
}

export interface SetupHooks {
  onInitialized?: (result: InitOciResult, ssh: GeneratedSshKey) => void;
}

function defaultSshPath(base: TaskConfig): string {
  const configured = (base.sshKeyFile || "").trim();
  if (configured.endsWith(".pub")) return configured.slice(0, -4);
  if (configured) return configured;
  return "~/.ssh/id_ed25519";
}

export function openSetupWizard(
  base: TaskConfig,
  hooks: SetupHooks = {}
): Promise<SetupResult | null> {
  return new Promise((resolve) => {
    const handle = openModal(
      `<div class="modal-head">
        <div class="modal-title">初始化向导</div>
        <div class="wizard-sub">第一次使用？按 1 → 2 → 3 完成 OCI 授权与 SSH 密钥。</div>
      </div>
      <div class="modal-body wizard-body">
        <div class="callout wizard-note">
          <i data-lucide="info"></i>
          <span>第一把 OCI API 密钥必须先上传到网页控制台，这是 Oracle 的要求；向导会帮你生成密钥并写好本地配置。</span>
        </div>

        <section class="wizard-section">
          <span class="wizard-step">1</span>
          <div class="wizard-content">
            <div class="wizard-title">账号身份</div>
            <details class="wizard-snippet" open>
              <summary>从 OCI 控制台粘贴配置片段（推荐，可自动填 OCID）</summary>
              <textarea class="input" id="wiz-snippet" rows="4" placeholder="[DEFAULT]&#10;user=ocid1.user.oc1..xxxx&#10;fingerprint=xx:xx:...&#10;tenancy=ocid1.tenancy.oc1..xxxx&#10;region=ap-chuncheon-1"></textarea>
              <div class="wizard-snippet-row">
                <span class="helper">在 OCI 控制台添加 API 密钥后，会显示 Configuration File Preview；把整段粘贴到这里。</span>
                <button class="btn btn-ghost btn-sm" type="button" id="wiz-parse">
                  <i data-lucide="clipboard-paste"></i>解析并填入
                </button>
              </div>
            </details>
            <div class="form-grid">
              <div class="field">
                <label class="label" for="wiz-profile">Profile</label>
                <input class="input" id="wiz-profile" value="${escapeHtml(base.profile || "DEFAULT")}">
              </div>
              <div class="field">
                <label class="label" for="wiz-region">主区域</label>
                <input class="input mono" id="wiz-region" value="${escapeHtml(base.region)}" placeholder="ap-chuncheon-1">
              </div>
              <div class="field field-full">
                <label class="label" for="wiz-user">User OCID</label>
                <input class="input mono" id="wiz-user" placeholder="ocid1.user.oc1..xxxx">
              </div>
              <div class="field field-full">
                <label class="label" for="wiz-tenancy">Tenancy OCID</label>
                <input class="input mono" id="wiz-tenancy" placeholder="ocid1.tenancy.oc1..xxxx">
              </div>
              <div class="field field-full">
                <label class="label" for="wiz-config-path">OCI 配置文件路径</label>
                <input class="input mono" id="wiz-config-path" value="${escapeHtml(base.ociConfigPath || "~/.oci/config")}">
              </div>
            </div>
            <div class="wizard-help">
              <div>
                <b>User OCID</b>：右上角头像 →「我的概要信息」→ User information。
                <button class="btn btn-ghost btn-sm" type="button" data-open-profile>打开我的概要信息</button>
              </div>
              <div>
                <b>Tenancy OCID</b>：右上角头像 →「Tenancy / 租户: 你的租户名」→ Tenancy Information。
                它<strong>不在</strong>「我的概要信息」页面。
                <button class="btn btn-ghost btn-sm" type="button" data-open-console-home>打开控制台首页</button>
              </div>
            </div>
          </div>
        </section>

        <section class="wizard-section">
          <span class="wizard-step">2</span>
          <div class="wizard-content">
            <div class="wizard-title">OCI API 密钥</div>
            <div class="wizard-field-row">
              <div class="field">
                <label class="label" for="wiz-key-path">API 私钥路径</label>
                <input class="input mono" id="wiz-key-path" placeholder="点击右侧生成，或填写已有私钥路径">
              </div>
              <button class="btn btn-ghost" type="button" id="wiz-gen-key">
                <i data-lucide="key-round"></i>生成新密钥
              </button>
            </div>
            <div class="helper" id="wiz-key-status">尚未生成 OCI 密钥</div>

            <div class="wizard-public" id="wiz-pub-wrap" hidden>
              <label class="label">公钥（复制到 OCI 控制台）</label>
              <pre class="code-block wizard-code" id="wiz-pub"></pre>
              <div class="wizard-row">
                <button class="btn btn-soft btn-sm" type="button" id="wiz-copy-pub">
                  <i data-lucide="copy"></i>复制公钥
                </button>
                <button class="btn btn-ghost btn-sm" type="button" id="wiz-open-console">
                  <i data-lucide="external-link"></i>打开 API 密钥页面
                </button>
              </div>
            </div>

            <div class="field">
              <label class="label" for="wiz-fingerprint">Fingerprint（指纹）</label>
              <input class="input mono" id="wiz-fingerprint" placeholder="上传公钥后控制台会显示，例如 12:34:...">
              <span class="helper">生成密钥后会自动填入本地计算结果，应与控制台显示的指纹一致。</span>
            </div>
          </div>
        </section>

        <section class="wizard-section">
          <span class="wizard-step">3</span>
          <div class="wizard-content">
            <div class="wizard-title">SSH 密钥</div>
            <div class="wizard-field-row">
              <div class="field">
                <label class="label" for="wiz-ssh-path">SSH 私钥路径</label>
                <input class="input mono" id="wiz-ssh-path" value="${escapeHtml(defaultSshPath(base))}">
              </div>
              <button class="btn btn-ghost" type="button" id="wiz-gen-ssh">
                <i data-lucide="terminal"></i>生成 / 检查
              </button>
            </div>
            <div class="helper" id="wiz-ssh-status">尚未生成 SSH 密钥</div>
            <pre class="code-block wizard-code" id="wiz-ssh-pub" hidden></pre>
          </div>
        </section>

        <div class="wizard-error" id="wiz-error" hidden></div>
      </div>
      <div class="modal-foot">
        <button class="btn btn-ghost" type="button" data-cancel>稍后再配</button>
        <button class="btn btn-primary" type="button" id="wiz-save">
          <i data-lucide="shield-check"></i>保存并校验
        </button>
      </div>`,
      660
    );

    const q = <T extends HTMLElement>(sel: string) =>
      handle.overlay.querySelector<T>(sel);
    const value = (sel: string) =>
      (q<HTMLInputElement>(sel)?.value ?? "").trim();

    let ociKey: GeneratedOciKey | null = null;
    let sshKey: GeneratedSshKey | null = null;
    let finished = false;

    const finish = (result: SetupResult | null) => {
      if (finished) return;
      finished = true;
      handle.close();
      resolve(result);
    };

    const showError = (message: string) => {
      const box = q("#wiz-error");
      if (!box) return;
      box.hidden = false;
      box.textContent = message;
    };
    const clearError = () => {
      const box = q("#wiz-error");
      if (box) {
        box.hidden = true;
        box.textContent = "";
      }
    };

    const prefillExisting = async () => {
      try {
        const profiles = await api.listOciProfiles(
          value("#wiz-config-path") || "~/.oci/config"
        );
        const current =
          profiles.find((p) => p.name === value("#wiz-profile")) ?? profiles[0];
        if (!current) return;
        if (!value("#wiz-region")) {
          const region = q<HTMLInputElement>("#wiz-region");
          if (region) region.value = current.region;
        }
        if (!value("#wiz-user")) {
          const user = q<HTMLInputElement>("#wiz-user");
          if (user) user.value = current.user;
        }
        if (!value("#wiz-tenancy")) {
          const tenancy = q<HTMLInputElement>("#wiz-tenancy");
          if (tenancy) tenancy.value = current.tenancy;
        }
        if (!value("#wiz-key-path")) {
          const keyPath = q<HTMLInputElement>("#wiz-key-path");
          if (keyPath) keyPath.value = current.keyFile;
        }
        if (!value("#wiz-fingerprint")) {
          const fingerprint = q<HTMLInputElement>("#wiz-fingerprint");
          if (fingerprint) fingerprint.value = current.fingerprint;
        }
        const status = q("#wiz-key-status");
        if (status && current.keyFile) {
          status.textContent = "已读取现有 OCI 配置，可直接保存或重新生成密钥";
        }
      } catch {
        /* no existing config — expected on first run */
      }
    };

    const parseSnippet = () => {
      const text = q<HTMLTextAreaElement>("#wiz-snippet")?.value ?? "";
      if (!text.trim()) {
        toast("请先粘贴 OCI 控制台显示的配置片段", "warning");
        return;
      }
      const values = new Map<string, string>();
      for (const line of text.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (
          !trimmed ||
          trimmed.startsWith("#") ||
          trimmed.startsWith(";") ||
          trimmed.startsWith("[")
        ) {
          continue;
        }
        const index = trimmed.indexOf("=");
        if (index < 0) continue;
        const key = trimmed.slice(0, index).trim().toLowerCase();
        const value = trimmed
          .slice(index + 1)
          .replace(/\s+#.*$/, "")
          .trim();
        if (key) values.set(key, value);
      }

      const fill = (selector: string, value: string | undefined, prefix?: string) => {
        if (!value) return false;
        if (prefix && !value.startsWith(prefix)) return false;
        const input = q<HTMLInputElement>(selector);
        if (!input) return false;
        input.value = value;
        return true;
      };

      let filled = 0;
      if (fill("#wiz-user", values.get("user"), "ocid1.user.")) filled += 1;
      if (fill("#wiz-tenancy", values.get("tenancy"), "ocid1.tenancy.")) filled += 1;
      if (fill("#wiz-fingerprint", values.get("fingerprint"))) filled += 1;
      if (fill("#wiz-region", values.get("region"))) filled += 1;
      const keyFile = values.get("key_file") ?? "";
      if (
        keyFile &&
        !keyFile.includes("TODO") &&
        !keyFile.includes("<") &&
        /^(~|\/|[A-Za-z]:[\\/])/.test(keyFile) &&
        fill("#wiz-key-path", keyFile)
      ) {
        filled += 1;
        // The snippet points at a different key than the one we generated.
        ociKey = null;
        const pubWrap = q("#wiz-pub-wrap");
        if (pubWrap) pubWrap.hidden = true;
      }

      if (!values.get("user") && !values.get("tenancy")) {
        toast("没有识别到 user / tenancy，请确认为 Configuration File Preview", "warning");
      } else {
        const status = q("#wiz-key-status");
        if (status) {
          status.textContent = `已从配置片段填入 ${filled} 项；可直接使用片段里的私钥，或重新生成密钥`;
        }
        toast(`已填入 ${filled} 项，请检查后继续`, "success");
      }
    };

    const generateOciKey = async () => {
      clearError();
      const button = q<HTMLButtonElement>("#wiz-gen-key");
      if (button) {
        button.disabled = true;
        button.innerHTML = '<span class="inline-spinner"></span>生成中…';
      }
      try {
        ociKey = await api.generateOciApiKey(
          value("#wiz-config-path") || "~/.oci/config",
          value("#wiz-profile") || "DEFAULT"
        );
        const keyPath = q<HTMLInputElement>("#wiz-key-path");
        if (keyPath) keyPath.value = ociKey.privateKeyPath;
        const fingerprint = q<HTMLInputElement>("#wiz-fingerprint");
        if (fingerprint) fingerprint.value = ociKey.fingerprint;
        const pubWrap = q("#wiz-pub-wrap");
        if (pubWrap) pubWrap.hidden = false;
        const pub = q("#wiz-pub");
        if (pub) pub.textContent = ociKey.publicKey;
        const status = q("#wiz-key-status");
        if (status) {
          status.textContent = `密钥已生成 · 私钥 ${ociKey.privateKeyPath} · 公钥 ${ociKey.publicKeyPath}`;
        }
        toast("OCI 密钥已生成，请把公钥粘贴到控制台", "success", 7000);
      } catch (error) {
        showError(String(error));
        toast(String(error), "error");
      } finally {
        if (button) {
          button.disabled = false;
          button.innerHTML = '<i data-lucide="key-round"></i>生成新密钥';
        }
        refreshIcons();
      }
    };

    const ensureSshKey = async (): Promise<GeneratedSshKey> => {
      const raw = value("#wiz-ssh-path") || defaultSshPath(base);
      const privatePath = raw.endsWith(".pub") ? raw.slice(0, -4) : raw;
      if (!sshKey || sshKey.privateKeyPath !== privatePath) {
        sshKey = await api.generateSshKey(privatePath, false);
      }
      const status = q("#wiz-ssh-status");
      if (status) {
        status.className = "helper is-success";
        status.textContent = sshKey.existing
          ? `已存在，将复用现有密钥 · ${sshKey.publicKeyPath}`
          : `已生成 SSH 密钥 · ${sshKey.publicKeyPath}`;
      }
      const pub = q("#wiz-ssh-pub");
      if (pub) {
        pub.hidden = false;
        pub.textContent = sshKey.publicKey;
      }
      return sshKey;
    };

    const save = async () => {
      clearError();
      const profile = value("#wiz-profile") || "DEFAULT";
      const region = value("#wiz-region");
      const user = value("#wiz-user");
      const tenancy = value("#wiz-tenancy");
      const configPath = value("#wiz-config-path") || "~/.oci/config";
      const fingerprint = value("#wiz-fingerprint");
      const privateKeyPath = value("#wiz-key-path");

      const problems: string[] = [];
      if (!region) problems.push("请填写主区域");
      if (!user.startsWith("ocid1.user.")) problems.push("User OCID 格式不正确");
      if (!tenancy.startsWith("ocid1.tenancy.")) problems.push("Tenancy OCID 格式不正确");
      if (!privateKeyPath) problems.push("请生成或填写 API 私钥路径");
      if (!fingerprint) problems.push("请填写 Fingerprint");
      if (problems.length) {
        showError(problems.join("；"));
        return;
      }

      const button = q<HTMLButtonElement>("#wiz-save");
      if (button) {
        button.disabled = true;
        button.innerHTML = '<span class="inline-spinner"></span>保存并校验…';
      }
      try {
        const ssh = await ensureSshKey();
        const init = await api.initOciProfile({
          configPath,
          profile,
          region,
          user,
          tenancy,
          fingerprint,
          privateKeyPath,
          sshKeyFile: ssh.publicKeyPath,
        });
        hooks.onInitialized?.(init, ssh);
        toast(
          init.backupPath
            ? `配置已写入，原文件已备份到 ${init.backupPath}`
            : "配置已写入",
          "success",
          6000
        );
        try {
          await api.checkConnection(init.config);
        } catch (error) {
          const message = String(error);
          if (/NotAuthenticated|HTTP 401/i.test(message)) {
            showError(
              `本地配置已写入，但 OCI 返回 401 鉴权失败。请依次检查：\n` +
                `1. 复制公钥后是否又点过「生成新密钥」？如果点过，控制台里注册的是旧公钥，请重新复制当前公钥并上传。\n` +
                `2. 公钥是否完整粘贴（包含 BEGIN/END PUBLIC KEY），控制台显示的指纹是否与向导中的指纹一致。\n` +
                `3. User OCID 是否为添加这枚 API 密钥的用户；Tenancy OCID 是否为 Tenancy Details 页面里的租户 OCID（不是 User OCID）。\n` +
                `4. 如果使用控制台「Generate API key pair」下载的私钥，请不要在向导里再次生成密钥，私钥路径应指向下载的文件。\n` +
                `5. 系统时间是否准确；时间偏差过大也会导致签名失败。\n\n` +
                `原始错误：${message}`
            );
            return;
          }
          showError(
            `本地配置已写入，但连接校验失败：${message}。修正后再次点击「保存并校验」。`
          );
          return;
        }
        toast("初始化完成", "success");
        finish({ config: init.config, ssh, init });
      } catch (error) {
        showError(String(error));
        toast(String(error), "error");
      } finally {
        if (button) {
          button.disabled = false;
          button.innerHTML = '<i data-lucide="shield-check"></i>保存并校验';
        }
        refreshIcons();
      }
    };

    handle.overlay.querySelector("[data-cancel]")?.addEventListener("click", () =>
      finish(null)
    );
    handle.overlay.querySelector("[data-open-profile]")?.addEventListener("click", () => {
      openUrl(OCI_PROFILE_URL).catch((error) => toast(String(error), "error"));
    });
    handle.overlay
      .querySelector("[data-open-console-home]")
      ?.addEventListener("click", () => {
        openUrl(OCI_CONSOLE_URL).catch((error) => toast(String(error), "error"));
      });
    q("#wiz-parse")?.addEventListener("click", parseSnippet);
    q<HTMLTextAreaElement>("#wiz-snippet")?.addEventListener("paste", () => {
      window.setTimeout(parseSnippet, 80);
    });
    q("#wiz-gen-key")?.addEventListener("click", generateOciKey);
    q("#wiz-open-console")?.addEventListener("click", () => {
      openUrl(OCI_API_KEYS_URL).catch((error) => toast(String(error), "error"));
    });
    q("#wiz-copy-pub")?.addEventListener("click", async () => {
      const pub = ociKey?.publicKey ?? q("#wiz-pub")?.textContent ?? "";
      if (!pub) return;
      const ok = await copyText(pub);
      toast(ok ? "公钥已复制" : "复制失败，请手动选择公钥文本", ok ? "success" : "warning");
    });
    q("#wiz-gen-ssh")?.addEventListener("click", async () => {
      clearError();
      try {
        await ensureSshKey();
      } catch (error) {
        showError(String(error));
        toast(String(error), "error");
      }
    });
    q("#wiz-save")?.addEventListener("click", save);

    refreshIcons();
    prefillExisting();
  });
}
