# OCI Catcher · Oracle Cloud 免费 ARM 实例抢占桌面客户端

[![Desktop CI & Release](https://github.com/inlayin/oci-catcher/actions/workflows/desktop.yml/badge.svg)](https://github.com/inlayin/oci-catcher/actions/workflows/desktop.yml)
[![GitHub Release](https://img.shields.io/github/v/release/inlayin/oci-catcher)](https://github.com/inlayin/oci-catcher/releases/latest)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Tauri 2](https://img.shields.io/badge/Tauri-2-24C8D8)](https://v2.tauri.app/)
[![Platform](https://img.shields.io/badge/Desktop-Windows%20%7C%20Linux%20%7C%20macOS-5865F2)](#下载与安装)

**OCI Catcher（OCI Arm Catcher）是一个面向 Oracle Cloud Infrastructure 的 Windows / Linux / macOS 桌面工具，帮助用户配置甲骨文云 API 凭据、自动发现 ARM 资源，并在 Ampere A1 容量不足时持续重试创建实例。** 项目支持 `VM.Standard.A1.Flex`、多可用域轮换、实例管理、日志查询、Always Free / PAYG 参考额度展示，以及 Windows 免安装 ZIP。

OCI Catcher is a local-first Oracle Cloud ARM instance launcher built with **Tauri 2, Rust and TypeScript**. It retries OCI Ampere A1 instance creation when capacity is unavailable, with a graphical setup wizard, availability-domain rotation, instance controls and readable logs. The build workflow produces packages for **Windows x64, Linux x64, macOS Intel x64 and Apple Silicon ARM64**; the cloud instances it creates use the ARM architecture.

[下载安装包](https://github.com/inlayin/oci-catcher/releases/latest) · [首次配置](#首次配置与快速开始) · [常见问题](#常见问题-faq) · [构建与发布](#github-actions-构建与发布) · [提交问题](https://github.com/inlayin/oci-catcher/issues)

> 本项目不是 Oracle 官方产品，也不保证抢到实例或保证账户不产生费用。软件使用你自己的 OCI API 凭据调用官方接口，不绕过容量限制、IAM 权限、服务限制或计费规则。可用额度和收费以 Oracle 控制台、官方政策及你的实际账户为准。

## 目录

- [项目适合什么场景](#项目适合什么场景)
- [主要功能](#主要功能)
- [界面预览](#界面预览)
- [下载与安装](#下载与安装)
- [首次配置与快速开始](#首次配置与快速开始)
- [资源定位字段怎么填写](#资源定位字段怎么填写)
- [Always Free 与 PAYG 免费额度](#always-free-与-payg-免费额度)
- [任务重试与实例管理](#任务重试与实例管理)
- [本地配置、日志与凭据](#本地配置日志与凭据)
- [常见问题 FAQ](#常见问题-faq)
- [源码开发与本地构建](#源码开发与本地构建)
- [GitHub Actions 构建与发布](#github-actions-构建与发布)
- [项目结构](#项目结构)
- [参考项目与技术依赖](#参考项目与技术依赖)
- [参与贡献](#参与贡献)
- [项目发现与搜索收录](#项目发现与搜索收录)
- [许可证](#许可证)

## 项目适合什么场景

- Oracle Cloud 创建 Ampere A1 实例时出现 `Out of host capacity`，希望通过桌面界面持续重试。
- 想使用甲骨文云免费 ARM 服务器，但不熟悉 OCI 的 OCID、Profile、子网和镜像配置。
- 已升级 Pay As You Go，希望按付费账户的参考免费额度规划 A1 规格。
- 希望在一个本地客户端里查看实例、启动 / 停止任务、筛选日志和排查鉴权错误。
- 管理多个 OCI Profile，希望分别保存各个账户的任务参数。

软件是本机运行的桌面客户端，不是云端托管服务。持续抢机需要电脑保持运行、网络可用，且应用进程没有退出。当前操作界面以简体中文为主。

## 主要功能

| 模块 | 已实现的能力 |
| --- | --- |
| 总览 | 任务状态、尝试次数、运行时长、重试倒计时、近期事件与实例摘要 |
| 初始化向导 | 本地生成 OCI RSA API 密钥、导入已有配置、写入 OCI Profile、连接检查和 SSH 密钥生成 / 复用 |
| 资源自动发现 | 按配置区域和区间读取可用域、公网子网、兼容 A1 的 Oracle Linux / Ubuntu 镜像，并回填表单 |
| 友好配置 | 根区间快捷填写、字段用途和获取位置说明、子网 / 镜像选择、OCID 类型与区域格式提示 |
| 抢机任务 | A1.Flex 创建重试、可用域轮换、开始 / 停止 / 立即重试、尝试次数限制与实时状态 |
| 实例管理 | 实例列表、状态筛选、网络 / 镜像 / 启动卷详情、SSH 命令与公私钥导出、生命周期管理 |
| 免费额度 | A1 CPU / 内存估算、AMD Micro 独立台数、启动卷与数据卷容量分项展示 |
| 空闲风险 | 尝试读取 OCI 监控指标并给出参考提示；不是自动保活或 Oracle 官方回收判定 |
| 日志 | 关键字、级别、来源、时间筛选，实时显示，分页及 TXT / JSON 导出 |
| 多账户 | 本地 Profile 配置、账户类型标记、各 Profile 的任务参数保存与切换 |
| 桌面能力 | 托盘驻留、桌面通知、开机自启动设置及 GitHub Release 版本检查，具体行为取决于操作系统支持 |
| 构建发布 | Windows EXE / MSI / 免安装 ZIP，Linux DEB / RPM / AppImage，GitHub Actions 和 SHA-256 校验清单 |

**自动发现只读取现有资源，不会自动创建 VCN、子网或实例。** 只有启动抢机任务或执行实例操作时，才会调用相应的资源变更接口。

## 界面预览

以下截图来自当前桌面界面，使用统一尺寸的示例数据。账户名称、OCID、IP 地址、实例和监控指标均为演示值，不代表真实账户资源或当前可用容量。点击图片可查看原图。

### 总览

集中查看抢机状态、重试倒计时、资源用量和最近事件。

![OCI Catcher 总览：Oracle Cloud ARM 抢机状态、容量重试与免费资源用量](docs/images/overview.png)

### 抢机任务

查看 A1.Flex 任务参数、可用域状态、尝试记录，并控制停止和立即重试。

![OCI Catcher 抢机任务：Ampere A1 自动重试、可用域管理和实时日志](docs/images/hunt.png)

### 实例管理

查看 ARM 与 AMD 实例、网络与系统详情、SSH 登录命令、公私钥下载、空闲监控和分项免费额度。

![OCI Catcher 实例管理：云服务器列表、实例详情、AMD 与 ARM 免费额度及存储统计](docs/images/instances.png)

### 日志

按来源、级别和关键字查看记录，定位容量不足、鉴权或配置问题。

![OCI Catcher 日志页：OCI API 请求记录、错误码、筛选与导出](docs/images/logs.png)

### 配置

通过初始化向导和自动发现填写资源，查看字段帮助，并按账户类型调整 A1 规格。

![OCI Catcher 配置页：OCI Profile、资源自动发现、公网子网、ARM 镜像与实例规格](docs/images/config.png)

### 设置

管理多个 Profile、免费 / PAYG 账户类型、通知、托盘和运行设置。

![OCI Catcher 设置页：多账户 Profile 管理、桌面通知和本地运行设置](docs/images/settings.png)

## 下载与安装

进入 [GitHub Releases](https://github.com/inlayin/oci-catcher/releases)，选择适合系统的文件。首次构建发布前，Releases 页面可能尚无安装包。

| 系统 | 文件名示例 | 使用方式 |
| --- | --- | --- |
| Windows x64 | `OCI-Arm-Catcher_1.0.2_windows-x64-setup.exe` | NSIS 安装向导，适合常规安装 |
| Windows x64 | `OCI-Arm-Catcher_1.0.2_windows-x64-setup.msi` | MSI 安装包，适合需要 MSI 的环境 |
| Windows x64 | `OCI-Arm-Catcher_1.0.2_windows-x64-portable.zip` | 解压后运行 `OCI-Arm-Catcher.exe`，无需安装本应用 |
| Debian / Ubuntu x64 | `OCI-Arm-Catcher_1.0.2_linux-x64.deb` | 使用 APT / 图形化包管理器安装 |
| Fedora 等 RPM 系统 x64 | `OCI-Arm-Catcher_1.0.2_linux-x64.rpm` | 使用 DNF / 图形化包管理器安装，需满足发行版依赖 |
| Linux x64 | `OCI-Arm-Catcher_1.0.2_linux-x64.AppImage` | 赋予执行权限后运行；不是任意发行版都兼容 |
| macOS Intel | `OCI-Arm-Catcher_1.0.2_macos-x64.dmg` | 打开磁盘映像，将应用拖入 Applications |
| macOS Apple Silicon | `OCI-Arm-Catcher_1.0.2_macos-arm64.dmg` | M 系列芯片使用 ARM64 原生版本 |

文件中的版本号以实际 Release 为准。流水线提供 Windows / Linux x64 和 macOS Intel / Apple Silicon 两种架构；暂未提供 Windows / Linux ARM64 包。新增格式须在包含相关构建改动的提交上运行流水线后才会出现在下载页。

### Windows 安装与免安装版

建议使用 Windows 10 / 11 的 64 位系统。应用依赖 [Microsoft Edge WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/)。安装包可按 Tauri 默认机制尝试引导安装 WebView2；**免安装 ZIP 不包含完整 WebView2 运行时**，目标电脑需要已安装它。

免安装版步骤：

1. 下载 `windows-x64-portable.zip` 并完整解压。
2. 阅读压缩包内的 `START-HERE.txt` 和 `README.md`。
3. 双击 `OCI-Arm-Catcher.exe`。
4. 如果无法显示窗口或出现运行时错误，先确认 WebView2 已安装。

“免安装”是指无需安装本应用，不表示无需运行时，也不表示所有配置都保存在解压目录。账户配置和日志仍位于当前用户的数据目录。默认流水线没有配置 Windows 代码签名，系统可能显示未知发布者提示；请核对下载来源和校验值。

### macOS 安装（Intel / Apple Silicon）

最低系统版本配置为 **macOS 11.0**；这是构建目标下限，实际兼容性仍需在目标系统上测试。在「关于本机」查看芯片：Intel 下载 `macos-x64.dmg`，Apple M 系列下载 `macos-arm64.dmg`，无需 Rosetta 转译。

1. 从本仓库 Releases 下载对应架构的 DMG，并核对 SHA-256。
2. 打开 DMG，将 **OCI Arm Catcher.app** 拖到 **Applications（应用程序）**。
3. 从应用程序文件夹启动，再配置 OCI Profile 和 SSH 公钥路径，例如 `/Users/yourname/.ssh/id_ed25519.pub`。
4. 启用关闭窗口后驻留时，可通过菜单栏图标的「显示主窗口」或点击 Dock 图标恢复；完整退出请选择菜单栏的「退出」。开机启动使用当前用户的 LaunchAgent，应先将应用安装到固定位置再开启。

默认 CI 使用 **ad-hoc 临时签名**，没有 Developer ID 证书或 Apple 公证，不代表已获 Apple 信任。首次打开可能被 Gatekeeper 拦截；确认来源及校验值后，可按系统的「隐私与安全性 → 仍要打开」流程处理，不建议关闭系统安全保护。企业或正式可信分发需配置 Apple Developer ID 签名与公证，参见 [Tauri macOS 签名说明](https://v2.tauri.app/distribute/sign/macos/)。

当前开发环境为 Linux，尚未进行真实 Mac 安装与运行验证；CI 会在原生 Intel / ARM64 macOS runner 上构建、运行 Rust 测试并校验应用签名和二进制架构。DMG 构建成功不等同于所有 macOS 版本均已通过兼容性测试。

### Linux 安装

Ubuntu / Debian 安装示例，请把文件名替换为实际下载版本：

```bash
sudo apt install ./OCI-Arm-Catcher_1.0.2_linux-x64.deb
```

RPM 系统示例：

```bash
sudo dnf install ./OCI-Arm-Catcher_1.0.2_linux-x64.rpm
```

AppImage 示例：

```bash
chmod +x OCI-Arm-Catcher_1.0.2_linux-x64.AppImage
./OCI-Arm-Catcher_1.0.2_linux-x64.AppImage
```

Linux CI 使用 Ubuntu 22.04 构建，以兼顾较老系统的兼容性；运行环境需要图形桌面及适用的 WebKitGTK 4.1 等依赖。AppImage 也依赖宿主内核、glibc、图形环境和部分系统库，不能视为通用静态二进制。若系统缺少 FUSE，可尝试该格式支持的解压运行方式：

```bash
./OCI-Arm-Catcher_1.0.2_linux-x64.AppImage --appimage-extract-and-run
```

托盘是否显示取决于桌面环境的 AppIndicator 支持。不要把桌面客户端直接当作无图形环境的 Linux 服务运行。

### 校验下载文件

每个平台包含单独的 `SHA256SUMS-*-x64.txt`；完整发布还会附带合并的 `SHA256SUMS.txt`。清单记录文件名和 SHA-256，用于检查下载是否完整。

在包含所有发行文件的目录中，Linux 可运行：

```bash
sha256sum -c SHA256SUMS.txt
```

如果只下载一个文件，可以计算该文件摘要，与清单中的对应行比较：

```bash
sha256sum OCI-Arm-Catcher_1.0.2_linux-x64.deb
```

Windows PowerShell：

```powershell
Get-FileHash .\OCI-Arm-Catcher_1.0.2_windows-x64-portable.zip -Algorithm SHA256
```

## 首次配置与快速开始

### 1. 准备 OCI 账户

需要一个能够访问 OCI 控制台的 Oracle Cloud 账户，以及对目标资源足够的 IAM 权限。资源发现涉及身份、子网、镜像等读取；创建实例需要对应 Compute / 网络 / 卷资源权限；空闲监控还需要指标读取权限。

操作前确认账号的主区域和资源所在区间。Always Free 资源的区域条件请以 [Oracle 官方免费资源说明](https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm) 为准。应用的 API 连接检查不代表所有后续资源操作都已获得授权。

### 2. 运行初始化向导

打开「配置 → 初始化向导」：

1. 填写或粘贴控制台生成的配置片段，包括 User OCID、Tenancy OCID、区域和密钥指纹。
2. 二选一配置 API 私钥：使用已有的 OCI API 私钥文件，或在向导内生成新的 RSA 密钥对。
3. 如果生成新密钥，将对应的 **PEM 公钥** 上传到该用户的 OCI API Keys 页面；确认控制台指纹与本机密钥一致。
4. 如果使用 OCI 控制台下载的私钥，直接选中该文件，不要再生成另一套密钥。
5. 生成 / 复用 SSH 密钥，并保存、校验连接。

OCI API 签名使用 RSA 密钥；登录云主机的 SSH 密钥是另一套用途。不要把 `ssh-ed25519 ...` 公钥放到 OCI API Keys 中，也不要把 OCI API 私钥路径填进 SSH 公钥字段。参考 [Oracle API 签名密钥要求](https://docs.oracle.com/en-us/iaas/Content/API/Concepts/apisigningkey.htm)。

### 3. 自动填写资源定位

1. 选择 Profile，确认配置中的区域是你计划使用的主区域。
2. 在「资源定位」填写区间，或点击「使用根区间」。
3. 在左侧选择系统，点击「运行自动发现」或资源卡片上的「自动填写」。
4. 核对可用域，并从发现结果中选择公网子网、ARM 镜像。
5. 确认 SSH 公钥文件存在，调整 CPU / 内存 / 启动盘规格，点击「保存配置」。

发现过程不会创建资源。如果没有公网子网，页面会展开网络准备说明；需要先在 OCI 控制台准备 VCN、子网、Internet Gateway、路由和安全规则，再重新发现。

### 4. 设置账户类型

在「设置 → 租户 Profile」添加或编辑本地账户记录，选择 **Always Free** 或 **Pay As You Go**。记录的 Profile 名称和配置文件路径应与配置页一致。

账户类型是本地记录，**不是自动向 Oracle 查询得到的付费状态**。未匹配到账户记录时按免费账户给出保守提示；在本地选择 PAYG 不会升级你的 Oracle 账户，也不会获得额外权限。

### 5. 启动抢机任务

进入「抢机任务」或总览，点击开始。软件会尝试创建 `VM.Standard.A1.Flex` 实例；遇到可重试错误时按设置等待下一次尝试。可以查看实时日志、停止任务或立即重试。创建成功后显示实例信息，并按通知设置提醒。

建议从默认 300 秒重试间隔开始。频繁重试不会凭空增加可用容量，并可能触发 OCI API 限流。

## 资源定位字段怎么填写

| 字段 | 填写方法 | 常见错误 |
| --- | --- | --- |
| 资源区间 / Compartment ID | 根区间填 `ocid1.tenancy...`；自建区间填 `ocid1.compartment...` | 填成 User OCID，或填写了资源实际不在的区间 |
| 可用域 / Availability Domain | 使用自动发现返回的完整名称，例如带账号前缀的 `xxxx:REGION-AD-1` | 凭空填写该区域不存在的 AD-2 / AD-3，或省略必要前缀 |
| 公网子网 ID | 填 `ocid1.subnet...`，允许分配公网 IP，并具有所需的网络连通性 | 填成 VCN ID、使用其他区域子网，或缺少互联网路由 |
| ARM 镜像 ID | 填当前区域兼容 A1 的 `ocid1.image...`，优先从自动发现列表选择 | x86 镜像、其他区域镜像、复制了带省略号的缩略 ID |
| SSH 公钥文件 | 本机公钥文件路径，通常以 `.pub` 结尾 | 填入私钥、粘贴公钥正文，或指向不存在的文件 |

**子网、镜像需要匹配配置的区域；Tenancy / Compartment 本身不是区域专属资源。** 子网与实例可以涉及不同区间及跨区间授权，实际可用性仍取决于 OCI 权限和资源状态；表单的格式检查不能代替 OCI 的最终校验。

可用域高亮表示启用，点击名称可停用或重新启用，也可以移除。保存配置时至少保留一个启用的可用域。

## Always Free 与 PAYG 免费额度

以下为项目当前采用的参考口径，政策核对日期：**2026-12-04**。Oracle 可能调整政策，请同时查看 [Always Free 官方说明](https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm) 与 [OCI 官方价格表](https://www.oracle.com/cloud/price-list/)。

| 资源 | Always Free 免费账户 | PAYG 付费账户参考口径 |
| --- | --- | --- |
| Ampere A1 计算 | 每月 1,500 OCPU·小时、9,000 GB·小时，约 2 OCPU / 12 GB 持续运行 | 每月 3,000 OCPU·小时、18,000 GB·小时，约 4 OCPU / 24 GB 持续运行 |
| AMD Micro | 最多两台 `VM.Standard.E2.1.Micro`，每台 1/8 OCPU、1 GB 内存，独立于 A1 额度 | 按 Oracle 的适用免费资源条款，不计入 A1 CPU / 内存池 |
| 块存储 | 主区域启动卷和数据卷合计 200 GB | 同样需要核对适用的免费资源和性能计费条款 |

这些是共享额度，不是每台 A1 各有 2H12G 或 4H24G。项目的配置按钮会按本地账户类型给出参考规格；切换类型不会悄悄改掉已填数值，超出参考值会显示提示。

**用量页面不是账单：**

- 当前统计覆盖配置区域与所选区间，不递归汇总子区间；租户的其他区间仍可能占用共享额度。
- A1 CPU / 内存显示当前相关实例的估算，不是整个月的 OCPU·小时 / GB·小时累计账单。
- AMD Micro 单独按实例台数统计；已停止但未终止的 AMD 实例仍占用实例名额。
- 存储按全部可用域读取启动卷，并加上数据卷；包含未挂载、删除实例后保留的卷，排除已终止的卷。
- 存储显示的是分配容量，不是操作系统中 `df -h` 显示的文件已用空间；备份、对象存储和性能项目也不能直接混成这 200 GB。
- 配额、服务限制、资源容量和免费账单额度是不同概念。PAYG 超出免费用量可能收费；不会因为客户端展示了免费参考值就自动阻止收费。

## 任务重试与实例管理

### 可重试与不可重试错误

缺少宿主机容量、API 限流、部分服务端错误及网络异常具有不同的处理路径；配置错误会停止任务并保留日志。日志会显示错误码和可用的请求 ID，便于区分 `NotAuthenticated`、`LimitExceeded` 和 `Out of host capacity`。

「立即重试」用于主动唤醒等待中的尝试。「停止任务」停止后续循环；已经发送给 OCI 的请求不会因此撤销，必要时应刷新实例列表和 OCI 控制台确认结果。

### 实例生命周期

支持查看实例状态并提交启动、停止、软重启、终止指令。**终止操作不可撤销，当前界面会提示其启动盘处理方式**；执行前请检查确认弹窗和 OCI 中的实际资源。停止实例并不等于删除启动卷，也不等于释放全部存储用量。

### 实例详情与 SSH 密钥下载

在「实例」中选择一台机器，详情会读取区域、可用域、故障域、实例 / 镜像 OCID、操作系统、启动模式、全部已挂载网卡、公网 / 私网 IP、子网 / VCN、MAC 地址，以及实际启动卷容量与性能配置。部分接口缺少权限时保留已读取的信息，并显示具体提示；可单独刷新详情。

「SSH 登录与密钥」提供可编辑登录用户、SSH 命令复制、公钥下载和私钥下载。Oracle Linux 默认提示 `opc`，Ubuntu 默认提示 `ubuntu`，自定义镜像请按实际用户修改；只有私网地址时，需要已有 VPN、堡垒机等网络通路。

- **下载公钥**：导出实例创建元数据中的 SSH 公钥，不依赖本机是否保留私钥。
- **下载私钥**：仅在当前配置、已保存 Profile 或任务配置指向的本机 SSH 公钥旁，找到去掉 `.pub` 后缀的私钥，并验证其与实例公钥匹配时可用。支持 OpenSSH 私钥和未加密 RSA PEM 私钥；加密 OpenSSH 密钥按原样导出，登录仍需原口令。
- **找不到私钥**：按钮禁用并显示原因。OCI 不保存可下载的实例 SSH 私钥，本功能无法恢复已丢失的密钥，也不会生成一把新密钥冒充实例密钥。
- **保存文件**：通过系统保存对话框选择位置。私钥由后端直接写入文件，不把私钥正文传到界面或日志；Linux / macOS 下导出的私钥权限为 `0600`。拒绝覆盖已配置的原始密钥文件。

密钥匹配依据是创建时的公钥，实例内 `authorized_keys` 后续可能已被修改。私钥文件用于登录服务器，请保存在可信位置，不要提交到 Git 或分享给他人。

### 空闲回收风险提示

实例页面可读取部分监控数据并给出参考提示。依赖 Oracle Cloud Agent、Compute Instance Monitoring 和相应 IAM 权限。当前网络指标可能不可用；缺少指标不表示没有风险。应用没有自动制造负载、自动保活或保证免回收的功能，不能用它代替 Oracle 官方判定。

## 本地配置、日志与凭据

OCI API 凭据通常位于 `~/.oci/config`，支持其他本机配置文件路径。示例仅说明格式，所有占位值都需替换为实际完整值：

```ini
[DEFAULT]
user=ocid1.user.oc1..REPLACE_WITH_USER_OCID
fingerprint=aa:bb:cc:dd:ee:ff:00:11:22:33:44:55:66:77:88:99
tenancy=ocid1.tenancy.oc1..REPLACE_WITH_TENANCY_OCID
region=YOUR_HOME_REGION
key_file=/absolute/path/to/oci_api_key.pem
```

Windows 的 `key_file` 可以填写对应的本机完整路径，例如 `C:/Users/yourname/.oci/oci_api_key.pem`；不要直接复制 Linux 路径。当前签名实现不支持带密码的 API 私钥。

应用参数保存在系统为应用分配的配置目录下的 `config.json`，日志保存在应用数据目录下的 `logs.jsonl`。可在设置页的应用信息中查看实际目录；Windows 免安装版也使用这些用户目录。

日志可导出到下载目录；下载目录不可用时回退到应用数据目录下的 `exports`。导出日志可能包含 OCID、IP、路径或请求 ID，提交 Issue 前请按需要脱敏。不要把 API 私钥、OCI config、SSH 私钥或真实账户数据提交到仓库。

## 常见问题 FAQ

### OCI API 返回 401 / NotAuthenticated 怎么办？

先确认 `user`、`tenancy`、`fingerprint` 与 `key_file` 是同一套凭据：公钥上传到了对应用户，私钥仍是该公钥配对的文件。不要在粘贴控制台配置后又生成一套新密钥而忘记重新上传。检查系统时间是否准确，私钥文件是否可读。项目会规范化小写指纹，并在能够解析本地 RSA 密钥时检查指纹匹配。

### 为什么一直提示 Out of host capacity？

这是目标可用域暂时没有所需规格容量，不等于凭据配置失败。可以等待重试，或在账号真实支持的可用域之间轮换。项目无法保证何时出现容量。

### 自动发现找不到公网子网怎么办？

确认区域和区间正确，并确认用户具有子网读取权限。到 OCI 的网络页面准备 VCN 和公网子网、互联网网关及路由；若需要 SSH 登录，还要配置对应安全规则。发现不会替你创建这些资源。

### 为什么可用域只有一个？可以手动加三个吗？

不同区域支持的可用域数量不同。以 OCI 返回给你的完整列表为准，不要手动添加不存在的可用域来增加重试次数。

### 付费账户为什么仍显示 2 OCPU / 12 GB？

在「设置 → 租户 Profile」选择 Pay As You Go，并确保该记录的 Profile 名称、配置文件路径与当前配置一致。界面使用本地账户类型记录，不会自动检测 Oracle 的付费状态；确认你在 OCI 中确实已升级 PAYG。

### 存储用量为什么和实例启动盘大小之和不同？

可能还存在数据卷、未挂载的启动卷、删除实例时保留的卷，或其他区间中的资源。本项目从卷 API 读取分配容量，不使用实例数量乘以固定 50 GB，也不统计文件系统实际已用空间。

### 关闭窗口后还会抢机吗？

如果托盘成功创建且托盘设置开启，关闭窗口会隐藏到托盘，进程可继续运行；否则关闭可能退出应用。退出应用、电脑休眠、断网都会影响持续任务。请在托盘和任务状态中确认实际运行情况。

### 有 macOS、桌面 ARM64 或无人值守服务器版本吗？

CI 支持 macOS Intel x64 和 Apple Silicon ARM64 原生 DMG，以及 Windows / Linux x64 桌面包。Windows / Linux ARM64 与无图形服务器版本尚未提供。命令行需求可参考下方列出的上游 CLI 项目；它不是本仓库安装包的替代下载入口。

### 应用会自动更新并覆盖安装吗？

支持「设置 → 关于 → 检查更新」，也可开启自动检查：启动后及运行期间每 24 小时最多自动请求一次（含失败尝试），发现新正式版本时提示。检查记录保存在本机，手动检查可随时重试；关闭开关后不再发起自动检查，已发出的请求可能仍会完成。仓库尚无正式 Release 时会明确提示，不会误报“已是最新版本”。

更新界面显示当前 / 最新版本、检查时间和发布说明，并打开对应 Release 下载页。仅检查 GitHub 发布信息，不发送 OCI 凭据；不包含自动下载、签名验证和替换安装，请手动下载并安装新版。

## 源码开发与本地构建

### 环境要求

- Node.js 22 和 npm，使用 `package-lock.json` 固定前端依赖。
- 当前 stable Rust / Cargo，使用 `Cargo.lock` 固定 Rust 依赖。不要只根据清单中的最低 Rust 版本推断所有锁定依赖都能用旧工具链编译。
- Python 3.11+ 用于仓库自带的打包脚本测试；CI 固定使用 Python 3.12。
- Windows：MSVC C++ Build Tools、Windows SDK 和 WebView2。
- Linux：图形开发库与 Tauri 2 的 WebKitGTK 4.1 依赖。
- macOS：Xcode Command Line Tools（`xcode-select --install`）、Rust 和 Node.js；DMG 必须在 Mac 上打包。

详见 [Tauri 官方环境准备](https://v2.tauri.app/start/prerequisites/)。

### 获取代码并启动桌面开发模式

```bash
git clone https://github.com/inlayin/oci-catcher.git
cd oci-catcher/pc
npm ci
npm run tauri -- dev
```

单独运行 `npm run dev` 只启动 Vite。应用依赖 Tauri IPC，本项目没有提供完整的浏览器后端，因此仅在浏览器打开开发地址可能显示“无法启动控制台”。

### Ubuntu 22.04 构建依赖

```bash
sudo apt-get update
sudo apt-get install --no-install-recommends -y \
  build-essential curl wget file libssl-dev libxdo-dev \
  libwebkit2gtk-4.1-dev libayatana-appindicator3-dev \
  librsvg2-dev patchelf libfuse2 rpm
```

其他发行版请按官方文档使用对应包名，不能直接照搬 APT 命令。

### 检查与测试

从仓库根目录执行：

```bash
npm --prefix pc ci
npm --prefix pc run build
cargo test --manifest-path pc/src-tauri/Cargo.toml --lib --locked
python3 -m unittest discover -s .github/scripts -p 'test_*.py' -v
python3 .github/scripts/release.py metadata
```

Windows 上可使用对应 Python 环境的 `python` 命令替换 `python3`。测试和打包不需要 OCI 私钥，也不会调用真实 OCI 账户创建资源；网络请求回归测试使用本地模拟服务。

### 本机构建安装包

Windows PowerShell，在 `pc` 目录：

```powershell
npm ci
npm run tauri -- build --ci --bundles nsis,msi -- --locked
```

Linux，在 `pc` 目录：

```bash
npm ci
APPIMAGE_EXTRACT_AND_RUN=1 npm run tauri -- build --ci --bundles deb,rpm,appimage -- --locked
```

macOS，在 `pc` 目录（按当前 Mac 架构原生构建）：

```bash
npm ci
APPLE_SIGNING_IDENTITY=- npm run tauri -- build --ci --bundles app,dmg -- --locked
```

macOS 使用 `app,dmg` 同时保留应用和磁盘映像；仅指定 `dmg` 时，Tauri 会清理中间 `.app`，无法执行后续签名与架构校验。发布脚本仍只收集 DMG 安装文件。

Tauri 默认输出到 `pc/src-tauri/target/release/bundle/`。从仓库根目录运行下面的脚本，可按发布规范收集产物；Windows 还会生成包含程序和说明文件的免安装 ZIP：

```bash
# 按当前构建平台选择一条命令。
python .github/scripts/release.py package --platform windows
python3 .github/scripts/release.py package --platform linux
python3 .github/scripts/release.py package --platform macos --arch arm64
# Intel Mac 使用 --arch x64
```

结果写入 `release-artifacts/`。脚本要求输出目录为空，避免把上次构建的包混入新发布。CI 为每个平台显式传入 Rust target，产物位于 `pc/src-tauri/target/<target>/release/bundle/`，并按架构分别收集。使用自定义 Cargo 输出目录时，通过 `--target-dir` 指向包含主程序和 `bundle` 的 release 目录；可用 `--output-dir` 指定新收集目录。

## GitHub Actions 构建与发布

流水线文件：[`.github/workflows/desktop.yml`](.github/workflows/desktop.yml)。第三方 Action 固定到提交 SHA，普通构建只具有仓库读取权限，只有发布 job 获取 `contents: write`。

### 哪些事件会触发？

| 事件 | 行为 | 是否发布 Release |
| --- | --- | --- |
| 向分支推送提交 | 检查版本与打包脚本，Windows / Linux x64、macOS Intel / ARM64 矩阵测试、构建并保存产物 | 否 |
| Pull Request | 同上，不提供发布写入权限或 OCI 凭据 | 否 |
| 推送 `v*` 标签 | 先验证标签与应用版本一致，全部构建成功后上传并发布 | 是 |
| 手动 Run workflow，`publish=false` | 构建产物供下载验证 | 否 |
| 手动 Run workflow，`publish=true`、`draft=true` | 创建 / 补全草稿 Release，供维护者查看 | 保持草稿 |
| 手动 Run workflow，`publish=true`、`draft=false` | 全部构建成功后发布 | 是 |

构建结果在该次 Actions 运行页面的 **Artifacts** 中，保留 14 天；下载通常需要登录 GitHub。Artifacts 中的 ZIP 是 GitHub 的传输归档，其中 `windows-x64-portable.zip` 才是应用免安装包。正式下载应优先使用 Releases。

### 发布前准备

1. 将本项目代码推送到 `inlayin/oci-catcher`，并确认 GitHub Actions 已启用。
2. 确认组织 / 仓库策略允许工作流在发布 job 使用 `contents: write`。
3. 不需要额外配置 PAT 或 OCI Secret；发布使用 GitHub 自动提供的 `GITHUB_TOKEN`。
4. 当前默认构建为未签名版本。若需要可信发布者证书或企业分发，需要另行接入 Windows 代码签名；这与 ZIP 的 SHA-256 完整性校验不是同一回事。

### 空仓库首次推送

如果从未初始化 Git，可在本项目根目录执行下面的命令，将文件推送到已创建的 GitHub 空仓库。已有 Git 仓库请使用原有配置，不要重复添加 `origin`。

```bash
git init
git branch -M main
git add .
git commit -m "feat: initial OCI Catcher desktop app and release pipeline"
git remote add origin https://github.com/inlayin/oci-catcher.git
git push -u origin main
```

首次推送会触发构建，不会直接发布。先在 Actions 检查两个平台的结果，再推送版本标签或使用手动发布选项。

### 通过标签发布新版本

以下示例发布 `v0.4.3`，实际版本可自行选择：

1. 同步修改 `pc/package.json`、`pc/package-lock.json`、`pc/src-tauri/Cargo.toml` 和 `pc/src-tauri/tauri.conf.json` 中的版本号。
2. 更新 `Cargo.lock` 中本项目包的版本，确保版本校验通过；前端锁文件可通过 `npm version` 同步。
3. 检查本次发布说明；运行时页脚版本从 package.json 读取，原生版本从 Cargo.toml 读取。
4. 在仓库根目录运行版本检查和测试，再提交并推送标签。

```bash
# 示例：在 pc 中同步 package.json 与 package-lock.json。
cd pc
npm version 0.4.3 --no-git-tag-version
cd ..

# 手动同步 Cargo.toml 与 tauri.conf.json 的 version 后，刷新自身的 Cargo.lock 记录。
cargo check --manifest-path pc/src-tauri/Cargo.toml
# 审阅 Cargo.lock 差异，确认已同步本项目的版本记录。

python3 .github/scripts/release.py metadata --tag v0.4.3

git add pc/package.json pc/package-lock.json pc/src-tauri/Cargo.toml pc/src-tauri/Cargo.lock pc/src-tauri/tauri.conf.json
git commit -m "chore: release v0.4.3"
git tag -a v0.4.3 -m "OCI Catcher v0.4.3"
git push origin HEAD
git push origin v0.4.3
```

标签必须精确匹配 `v` 加应用版本，例如 `v0.4.3`；`v0.4.4` 标签不能发布版本仍为 `0.4.3` 的二进制。带 `-rc.1` 等后缀的版本会作为 GitHub Prerelease 发布，不抢占稳定版 Latest。

### 发布过程与重跑

- Windows / Linux / macOS 分别构建，任何平台失败都不会执行最终发布。
- 打包脚本检查每种必需格式恰好有一个非空文件，缺少 MSI、ZIP、任一 Linux 格式或任一 Mac 架构的 DMG都会失败，而不是悄悄发布半套产物。
- 发行文件先上传到草稿；全部上传成功后，才将 Release 设为正式发布或 Prerelease。
- 上传失败时可以重跑工作流补全草稿；已经正式发布的同版本会拒绝覆盖，修复应发布新版本。
- 手动发布时，如果同名标签已经指向其他提交，会在构建前失败，防止标签与安装包代码不一致。
- 本地工作区无法替代 Windows / GitHub 托管 runner 的实际验证。首次推送后，请检查 Actions 日志，并在干净的 Windows / Linux / macOS 环境安装测试。

## 项目结构

```text
oci-catcher/
├── .github/
│   ├── workflows/desktop.yml     # CI、矩阵打包、GitHub Release
│   └── scripts/                  # 版本检查、包收集、ZIP、摘要与测试
├── docs/
│   ├── desgin/                   # 功能与 UI 设计文档（保留现有目录名）
│   └── desgin-ui/                # 页面设计资料
├── pc/
│   ├── src/                      # TypeScript 页面、状态管理与样式
│   ├── src-tauri/
│   │   ├── src/                  # OCI 接口、签名调用、任务、配置和日志
│   │   ├── Cargo.toml
│   │   └── tauri.conf.json
│   ├── package.json
│   └── package-lock.json
├── README.md
└── LICENSE
```

详细设计见 [功能设计文档](docs/desgin/01-功能设计文档.md) 和 [UI 设计文档](docs/desgin/02-UI设计文档.md)。设计文档记录的是设计目标，判断具体功能是否可用时，以当前代码与本 README 的实现说明为准。

## 参考项目与技术依赖

本项目参考了 [deeplabua/oci-arm-catcher](https://github.com/deeplabua/oci-arm-catcher) 的 OCI A1 容量重试思路，将相关使用流程做成独立的桌面界面。上游提供命令行项目，**本仓库的桌面安装包在 [inlayin/oci-catcher Releases](https://github.com/inlayin/oci-catcher/releases) 发布**。

主要技术包括：

- [Tauri 2](https://v2.tauri.app/)：Windows / Linux / macOS 桌面窗口、IPC 和原生集成。
- [Rust](https://www.rust-lang.org/)：OCI 请求、任务循环、本地配置、日志与密钥处理。
- [TypeScript](https://www.typescriptlang.org/) + [Vite](https://vite.dev/)：界面和前端构建。
- [oci-request-signer](https://crates.io/crates/oci-request-signer)：OCI 请求签名及 HTTP 客户端。
- [Lucide](https://lucide.dev/)：界面图标，按实际使用内容打包。
- [GitHub Actions](https://docs.github.com/en/actions) + [Tauri 分发文档](https://v2.tauri.app/distribute/)：跨平台构建与发布。

## 参与贡献

欢迎提交 [Issue](https://github.com/inlayin/oci-catcher/issues) 或 Pull Request。问题报告建议包含：系统与架构、应用版本、错误码、脱敏后的日志、复现步骤，以及是否能在 OCI 控制台完成相同操作。

不要在 Issue、截图、PR 或 CI 日志中附上私钥、访问令牌或完整凭据文件。功能改动请说明行为变化；涉及重试、计费展示、凭据和资源操作时，请补充相应验证。

## 项目发现与搜索收录

本 README 使用可直接阅读的 Markdown，包含中英文项目介绍、清晰标题、配置说明和常见错误词，便于 GitHub 搜索及外部搜索引擎理解项目。关键词围绕实际能力：Oracle Cloud、OCI、甲骨文云、Ampere A1、ARM 免费服务器、A1.Flex、Always Free、PAYG、Windows 客户端和 Linux 桌面工具。

维护仓库时还可完成以下配置：

- 将仓库设为公开，并在 GitHub About 填写准确描述，例如：`Oracle Cloud ARM / Ampere A1 instance launcher desktop app for Windows, Linux and macOS, built with Tauri and Rust.`
- 设置相关 Topics：`oracle-cloud`、`oci`、`ampere-a1`、`arm`、`free-tier`、`tauri`、`rust`、`windows`、`linux`、`macos`、`desktop-app`。
- 发布有明确版本号、变更说明和安装包的 Releases，保持文档链接可访问。
- 保持界面预览随功能更新，并补充不含敏感信息的安装演示和有内容的使用案例。
- 若将来建立独立文档站，再为该站配置页面标题、description、canonical、站点地图和搜索引擎站长工具。GitHub README 不支持通过塞入 HTML meta 标签替代这些站点配置。

这些措施有助于内容被发现，但搜索引擎是否收录、何时收录以及排名不由本项目控制；不使用隐藏关键词或重复堆砌来承诺收录效果。

## 许可证

本项目按 [MIT License](LICENSE) 发布。第三方库及参考项目保留各自的许可证与版权声明。Oracle、Oracle Cloud 和 Ampere 等名称属于其各自权利人。
