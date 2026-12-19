# Milo

[English](README.md) | **简体中文**

Milo 是一个开源的个人持仓问答助手。你可以在自己的电脑上连接同花顺投资账本，把当前持仓同步到本机，在一个对话框里连续提问。

[数据与隐私](#数据和隐私) · [同花顺与开源项目调研](./docs/INVESTMENT-SPRITE-REFERENCES.zh-CN.md) · [AGPL-3.0](LICENSE)

## 启动

安装 Node.js 24.22.3 并启动支持 Compose 的 Docker。在仓库根目录运行以下两条命令。

```sh
node scripts/setup-local.mjs
docker compose up --build -d --wait
```

[打开 Milo](http://localhost:3000) · [在手机上使用](#在手机上使用)

首次运行会按 `.env.example` 创建 `.env`，随机生成数据库密码和 Web 与 Agent 共用的 `MILO_CHAT_TOKEN`。已有 `.env` 会原样保留。如果缺少该密钥，运行 `openssl rand -hex 32`，将结果填入 `MILO_CHAT_TOKEN` 后再启动。请勿分享或提交 `.env`。

## 首次使用

1. 在本机首页填入 [DeepSeek API Key](https://platform.deepseek.com/api_keys)，点击「继续」。Milo 向 DeepSeek 验证密钥并读取你可用的模型。
2. 选择模型，点击「开始对话」。之后可以点输入框左下角的模型名更换模型或密钥。
3. 点击「连接同花顺」，在同花顺完成只读授权。返回后自动同步当前股票与基金持仓。已有有效授权但尚无快照时，Milo 会自动开始同步。
4. 试着问「我现在持有哪些股票和基金？」「按币种算，前三项分别占多少？」或「只看第二个账户呢？」。

下次打开直接回到持仓对话。点击输入框下方的持仓数量可重新同步。读取不完整时保留最近一次成功结果。只读连接目前覆盖账户目录和持仓，暂未接入历史成交、买入成本、现金流水或实时行情。Milo 不会下单。

## 数据和隐私

- **留在本机**的内容包括数据库、同花顺授权和模型设置。Docker 分别使用 `postgres_data`、`ledger_auth` 和 `model_settings` 卷。原生 Agent 默认把密钥和选择的模型保存在 `~/.milo/model/deepseek.json`，文件权限为 `0600`。文件以明文保存，请保护主机和备份。
- **同花顺**负责授权并提供只读持仓。可在[同花顺 AI 连接](https://tzzb.10jqka.com.cn/pc/index.html#/mcpConnect)撤销授权。本机已有快照仍会保留。
- **DeepSeek** 在验证密钥和列出模型时收到认证请求。提问时，模型会收到问题、近期持仓对话以及按需读取的证券名称、代码、数量、市值、币种、占比和数据时点等。工具以序号表示账户。本机负责按币种计算市值和集中度。请勿在提问中填写个人身份信息或密钥。

已有安装请先备份数据库，再按启动步骤更新。Compose 自动执行迁移。旧对话和复盘记录留在数据库，持仓问答使用独立会话。如果已有 CSV 快照，首页会要求你明确确认替换。未在页面保存过模型时，可继续使用原有的 `DEEPSEEK_API_KEY` 与 `DEEPSEEK_MODEL`。公开的 [v0.1.0 试用包](https://github.com/liuxzzz/Milo/releases/tag/v0.1.0) 使用早期界面。

## 技术方案

Next.js 和 assistant-ui 提供单页对话。Web 处理授权、同花顺 MCP 同步和会话持久化，通过内部认证调用常驻 Mastra Agent。每轮回答固定读取同一份持仓快照，工具只开放持仓查询。[架构决策](docs/ADR-001-MASTRA.zh-CN.md) · [Web 组件](apps/web/README.md) · [开发与验证](docs/DEVELOPMENT.zh-CN.md)

## 本地开发

使用 `.node-version` 指定的 **Node.js 24.22.3** 和 `packageManager` 指定的 **pnpm 10.34.9**，并启动 Docker。

```bash
node scripts/setup-local.mjs
pnpm install
pnpm infra:up
pnpm db:migrate
pnpm dev
```

Agent 服务默认运行在 `127.0.0.1:4111`。[打开 Milo](http://localhost:3000)

原生开发模式与前面的 Docker 安装共用默认端口，一次选择一种运行方式。

## 在手机上使用

在主机和手机上安装 Tailscale，登录同一账号并连接。在主机上任选下面一条命令。试用包将命令中的 `3000` 换成 `3330`；自定义端口时换成实际的 Web 端口。

| 手机访问的 HTTPS 端口 | 主机命令 |
| --- | --- |
| 443（默认） | `tailscale serve --bg http://127.0.0.1:3000` |
| 8443（示例） | `tailscale serve --bg --https=8443 http://127.0.0.1:3000` |

在主机的 `.env` 中，把 `MILO_MOBILE_ORIGIN` 设为 Serve 输出的 HTTPS 地址，保留自定义端口并去掉末尾的斜杠，例如 `https://your-host.your-tailnet.ts.net:8443`。将 `MILO_MOBILE_OWNER` 设为本人的 Tailscale 登录名。源码版在仓库根目录运行 `docker compose up -d web` 使配置生效。试用包在解压目录重新运行 `./Start-Milo.command`。原生安装则重启 Web 进程。

用已连接的手机打开该 HTTPS 地址，可以添加到主屏幕。Web 保持监听本机回环地址。请先在主机上配置模型并授权同花顺。手机提问时，主机须保持在线。[Tailscale Serve](https://tailscale.com/docs/features/tailscale-serve)

## 构建 Apple Silicon 试用包

维护者可以从 Git 工作区为 Apple Silicon Mac 构建试用包。需要 Python 3.8+、Git、支持 Linux ARM64 的 Docker Buildx、Docker API 1.49+ 和 Compose 2.24.4+。请选择尚未使用的输出文件名。

```sh
revision=$(git rev-parse HEAD)
python3 scripts/apple-silicon-trial.py build --rev "$revision" --output ../Milo-Apple-Silicon.tar.gz
python3 scripts/apple-silicon-trial.py verify --rev "$revision" --archive ../Milo-Apple-Silicon.tar.gz
```

压缩包内含对应提交的源码、AGPL 许可证、两个应用镜像、PostgreSQL 17 以及启停脚本。核验命令使用本地 Git 对象和 Compose CLI，输出整包 SHA-256。分发时将完整提交编号和校验值与下载文件一起提供。

## 工程检查

仓库使用 [Ultracite](https://www.ultracite.ai/) 的 Biome 核心规则，Web 额外启用 React 和 Next.js 规则。

```bash
pnpm check         # 格式、lint、导入排序
pnpm fix           # 安全自动修复
pnpm lint:doctor   # Ultracite 配置诊断
pnpm verify        # lint、构建、类型检查、基础测试
pnpm smoke         # 已运行栈的健康与就绪检查
```

[开发说明](docs/DEVELOPMENT.zh-CN.md)记录服务接口、环境变量与验收范围。早期[交易复盘](docs/LOCAL-REVIEW.zh-CN.md)和[长期委托](docs/MILO-PERSONAL-AGENT.zh-CN.md)的代码与[隔离评测](evals/README.md)仍在仓库中。首页只提供同花顺持仓问答。

## 开源许可

Milo 采用 GNU Affero 通用公共许可证第 3 版（`AGPL-3.0-only`）。如果你修改 Milo，并让用户通过网络使用修改版，你须向这些用户提供获取对应源代码的方式。详见[许可证全文](LICENSE)和[第三方组件声明](apps/web/THIRD_PARTY_NOTICES.md)。
