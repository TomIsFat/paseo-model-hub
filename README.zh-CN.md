# Model Hub · 模型中心

[English](README.md) · [原项目](https://github.com/LucasLan666666/paseo-providers-manager) · [MIT 许可证](LICENSE)

集中管理 Paseo 的 AI 网关连接、模型配置、近期表现与剪贴板批量迁移。

本项目基于 **LucasLan666666 的 Providers Manager**（上游提交 `486edec`）修改。原作者实现了共享连接管理和各 Agent 适配；此 Fork 增加实际对话表现观察、排序选模、批量导入导出、同 ID 覆盖及界面适配。由 [TomIsFat](https://github.com/TomIsFat) 为个人使用维护，并非原作者的官方版本。保留原版权声明和 MIT 许可证。

## 安装与更新

主机和客户端需要 **Paseo 0.17.4 或更新的兼容版本**，启用插件，并提前安装要使用的 Agent CLI。验证环境为 Linux、Paseo 0.19.1 和浏览器；原生 iOS/Android App 尚未实机验证。

直接从 GitHub 安装：

```bash
paseo plugin add git:TomIsFat/paseo-model-hub
```

也可以在目标主机的 **设置 → 插件** 中，将 `git:TomIsFat/paseo-model-hub` 填入插件来源。无需先上架市场；本项目目前尚未提交市场审核。

更新：

```bash
paseo plugin update paseo-model-hub
```

指定安装本次版本时加 `--ref v0.3.0`；之后普通 Git 更新跟随仓库默认分支。

**每台主机只启用一个管理器。** 本插件与原版 Providers Manager、早期本地 history 增强版共用数据目录和生成的 Provider ID。切换前先导出连接，然后停用旧管理器，再启用 Model Hub；可以保留旧安装以便回退，不能同时启用。

公开版安装 ID 为 `paseo-model-hub`，早期本地版为 `paseo-providers-manager-history`。连接数据目录兼容；设备上的插件语言偏好可能需要重新设置。

## 功能

- 一次配置网关地址、协议和 API Key，为不同 Agent 分别选择模型及默认模型。
- 根据网关目录和 models.dev 匹配上下文、输出上限及能力，支持手动覆盖；不确定值明确标记。
- 输入框旁的 **可用模型** 按近期表现选模；新会话可跨网关，已有会话限定当前 Provider。
- 每个模型最多保留最近 10 次观测，显示成功率、首次响应、流式速度或回复效率；打开选择器不发送测试请求。
- 批量导出和导入连接；相同 ID 覆盖，不存在则新增。
- 跟随 Paseo 语言或按设备选择简体中文/English。桌面为标准工具栏图标，手机/窄屏为智能体设置面板中的整行入口。

## 当前界面

截图使用模拟连接和模型观测数据：

<img src="assets/screenshots/model-hub-import.png" alt="批量导入，按相同 ID 覆盖" width="320" />
<img src="assets/screenshots/model-hub-picker.png" alt="可用模型及近期表现" width="263" />

## 支持的 Agent

| Agent | 支持范围 |
| --- | --- |
| Claude Code | Anthropic Messages |
| Codex | OpenAI Responses。支持完整模型 ID、手动映射及末尾斜杠后的精确模型名匹配，并保留网关路由。 |
| GitHub Copilot | Chat Completions、Responses、Anthropic Messages |
| OpenCode | Chat Completions、Responses、Anthropic Messages |
| Pi / Oh My Pi | Chat Completions、Responses、Anthropic Messages |
| Antigravity | Gemini 兼容网关，模型需映射到 CLI 支持的选择器 ID |
| fx | Chat Completions、Responses、Anthropic Messages |
| Muse Code / Hoplite | 查看自身账号/项目模型目录，尚无已验证的自定义网关接入 |

适配器来自上游；实际兼容性取决于已安装 CLI 暴露的模型和事件，本 Fork 尚未逐一实测所有 CLI 与网关组合。

## 两台主机迁移配置

1. 来源主机打开模型中心 → **批量导出**，勾选连接并复制。
2. 目标主机打开 **批量导入**，粘贴后核对勾选项，再导入。
3. 按连接名生成的 Provider ID 匹配：相同则完整覆盖地址、协议、密钥、模型目录、手动设置以及各 Agent 的模型选择/默认模型；导入内容未包含的旧设置和绑定也会移除。

只处理勾选项；保留被覆盖连接的内部 UUID，重复导入不生成副本；不存在的才新增。同批所选内容出现重复 ID 时会拒绝，需每个 ID 只选择一项。整批校验和提交，提交失败保留原配置。之前导出的版本 1 JSON 仍可使用。

导出含 **明文 API Key**，请私下保管，不要提交 GitHub。不包含对话、模型观测、会话、Agent Profile 或生成文件路径。设备不允许直接读取剪贴板时，可以使用输入框和系统粘贴；每批最多 1000 个连接、10 MB 文本。

GitHub 和插件更新同步的是 **代码**，不会自动同步密钥或连接。手机和电脑连接同一个 Paseo 主机时，本来就共用该主机的连接；两台独立主机才需要导出/导入。

## 指标与数据说明

统计记录 Paseo 回合的可见终态，不等于每次底层 HTTP 请求都成功，也不衡量回答质量。首次响应和速度来自本地可见正文、思考和工具事件；流式速度按字符计算，并非 token/s；回复效率包含思考和等待。缺失观测显示未知，过去成功不保证下次可用。详细口径见 [模型记录与排序](MODEL_HISTORY.md)。

连接密钥和有限的模型记录位于 `$PASEO_HOME/plugin-data/paseo-providers-manager/`。CLI 配置也可能在 Paseo 配置或生成文件中保存密钥。观察器持久化指标和哈希回合标识，不持久化对话正文；不发送健康探测，也不自动重试模型请求。

网关接收模型列表请求、用户主动测试和正常 Agent 推理请求；models.dev 元数据请求不携带网关密钥。「测试全部模型」刷新目录并检查配置，「发送测试请求」会实际发送小型推理请求。Agent CLI 自身另有网络行为。旧生成目录保留七天缓冲期后清理。

修改连接名会改变 `pm-<agent>-<name>` Provider ID；插件会在支持范围内更新 Agent Profile，但不会改写已有会话记录和定时任务。修改正在使用的连接前请阅读 [功能说明](OVERVIEW.zh-CN.md)。

## 开发与反馈

```bash
git clone https://github.com/TomIsFat/paseo-model-hub.git
cd paseo-model-hub
npm ci --ignore-scripts
npm run typecheck
npm test
```

Paseo 直接编译 TypeScript，本插件无需额外运行时构建；使用宿主提供的库和 Node 标准模块。开发时按绝对路径安装本地源码，修改后类型检查并重载 `paseo-model-hub`；不要在 Paseo 管理的 Git 安装目录内直接修改。

当前 150 项自动测试覆盖适配器、存储、观察统计、选模及剪贴板迁移。本 Fork 的问题请提交到 [本仓库 Issues](https://github.com/TomIsFat/paseo-model-hub/issues)。

## 来源与署名

原项目及随附原始素材：[LucasLan666666/paseo-providers-manager](https://github.com/LucasLan666666/paseo-providers-manager)，Copyright © 2026 LucasLan666666，MIT。TomIsFat 维护的 Model Hub 增强内容也使用 [MIT 许可证](LICENSE)。保留上游 Git 历史，首次发布将本地增强内容整理为一个提交。
