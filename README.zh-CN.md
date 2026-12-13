# Milo

[English](README.md) | **简体中文**

> 为长期投资者持续核对持有理由的开源个人助手。

从「新建委托」开始，选一家公司，写下为什么愿意长期持有，以及下次财报要核对什么。可以选择营收、毛利率或经营现金流同比下降时优先复查。发现新披露后，打开「长期跟踪」对照当时的理由、可比数据和原文，留下自己的判断和下期追问。主机需要保持运行，表单跟踪无需连接个人账本或配置云模型。

[第一阶段产品调研、方案与架构](docs/MILO-PHASE-1.zh-CN.md) · [桌面复查](docs/media/phase-1-review.png) · [手机阅读](docs/media/phase-1-mobile.png)

已有源码环境请先运行 `pnpm db:migrate` 应用 0016，再启动 Web 和 Agent。聊天中也能说「每周帮我跟踪中芯国际毛利率环比变化，若经营现金流同比下降，优先复查」。聊天创建的委托回到原对话，表单和未绑定对话的历史委托在长期跟踪里查收。

你可以为每家公司或每个投资问题新开一段对话，下次从「研究对话」接着聊。可以问「我上次导入的持仓里有哪些股票？」，也可以问「中芯国际最新一季经营现金流同比怎么变了？」再接着问「去年同期的数字来自哪一页？」。Milo 通过工具查本机记录或公司公告，在对话里给出结果。

## 开始对话

首次安装时，在仓库根目录复制 `.env.example` 为 `.env`。填写自己的 `DEEPSEEK_API_KEY`。运行 `openssl rand -hex 32`，把输出填入同一文件的 `MILO_CHAT_TOKEN`，供 Web 和 Agent 服务互相认证。默认模型为 `deepseek-flash`。启动 Docker 后运行：

```sh
docker compose up --build -d --wait
```

[打开 Milo](http://localhost:3000) · [在手机上使用](#在手机上使用)

- **已保存的数据**　可以问持仓、投资原则、公司投资理由、跟踪委托或新收录的披露。在研究空间右上角点「导入持仓快照」，再点「导入当前持仓」。首次使用请在主机上完成同花顺只读授权，返回后会继续导入，并显示账户数、持仓数和导入时间。
- **公开财报**　直接说公司、指标和比较期间。中芯国际季度公告可直接读取。美国 SEC 申报需要在本机 `.env` 设置 `SEC_USER_AGENT`，包含应用名称和可联系的邮箱。
- **长期跟踪**　例如「每周帮我跟踪中芯国际的经营现金流同比变化」，之后可以问「我的委托有什么新披露？」。主机上的后台服务负责定期检查。

**数据如何流转。** API 密钥和数据库在你的主机上。发送消息时，本轮对话上下文以及为回答问题而调取的工具结果会发给 DeepSeek 官方 API，可能包括你询问的持仓、金额和投资偏好。每段聊天记录保存在主机的 PostgreSQL 中，桌面和已授权的手机都能打开。Milo 从当前选中的对话提取回答所需的近期消息。未发送的草稿保存在当前浏览器标签页。

公开下载的 [v0.1.0 试用包](https://github.com/liuxzzz/Milo/releases/tag/v0.1.0) 使用旧界面。DeepSeek 聊天入口请用当前源码启动。

## 在终端体验研究流程

安装开发依赖后可以运行以下示例，均无需账本账号、数据库和模型。

| 命令 | 数据来源与结果 |
| --- | --- |
| `pnpm demo:follow-up` | 联网读取中芯国际 2026 年第二、三季度原始公告。用二季报核对毛利率，模拟用户留下复查问题，再从三季报核对产能利用率。 |
| `pnpm demo:smic` | 联网读取中芯国际最新季度公告，默认核对毛利率与产能利用率环比。运行 `pnpm demo:smic "经营现金流同比怎么变了？"` 可以查看同比结果及其依据。 |
| `pnpm demo:filing` | 回放台积电 2025 年报中已转录的历史数字。依赖装好后可离线运行。附注 13 第 F-35 页显示，年末库存同比增加 2.407 亿新台币，约 0.08%。[台积电 2025 年报](https://www.sec.gov/Archives/edgar/data/1046179/000162828026025362/tsm-20251231.htm) |

例如，问「中芯国际这季的营收、净利润和经营现金流，和上季比怎么变了？」2026 年三季度营收环比增长 6.14%，合并本期净利润从 733.219 降至 650.925 百万美元，经营活动现金流量净额从 2,522.116 降至 1,182.208 百万美元。点开结果中的页码可以逐项核实。[经营业绩，第 4 页](https://smic.cdn.shwebspace.com/uploads/6af574c6/ER_EN.pdf#page=4) · [现金流，第 8 页](https://smic.cdn.shwebspace.com/uploads/6af574c6/ER_EN.pdf#page=8)

三季报的现金流表只列本季和上季。如果问「经营现金流同比怎么变了？」，Milo 会再从官网归档读取上年同季公告。2025 年三季度经营现金流为 941.112 百万美元，2026 年三季度比它增加 241.096 百万美元，增幅为 25.62%。两份公告的第 8 页可以分别核对这两个季度的金额。若缺少可比数值，结果会标明无法核实的比较期间。[2026 年三季报现金流](https://smic.cdn.shwebspace.com/uploads/6af574c6/ER_EN.pdf#page=8) · [2025 年三季报现金流](https://smic.cdn.shwebspace.com/uploads/6915b489/ER_EN.pdf#page=8)

要核对自己的解释，可以把「产能利用率上升是否带动毛利率改善？」保存为中芯国际委托，也可以运行 `pnpm demo:smic "产能利用率上升是否带动毛利率改善？"`。2026 年三季度，公司在第 4 页把毛利率环比上升归因于利用率提高和产品组合变化。二季度的利用率也上升了，公司对当季毛利率的解释却是平均售价提高和产品组合变化。对话回复中的页码链接可打开相应公告页。实时命令使用运行时官网公布的最新季度，已保存的历史结果保留收录时的内容。[三季报第 4 页](https://smic.cdn.shwebspace.com/uploads/6af574c6/ER_EN.pdf#page=4) · [二季报第 4 页](https://smic.cdn.shwebspace.com/uploads/6a7d7c4f/ER_EN.pdf#page=4)

## 技术方案

Next.js 和 assistant-ui 提供手机与桌面对话。Web 校验本机或已授权手机的访问，通过服务端调用常驻的 Node.js Agent 服务。Mastra 组织 DeepSeek 的多轮工具调用。PostgreSQL 保存持仓快照、个人投资原则、长期委托与披露证据。财报工作流负责核对期间、计算指标和生成原文引用。历史财报工作流仍支持可选本机 Ollama。[架构决策](docs/ADR-001-MASTRA.zh-CN.md) · [Web 组件](apps/web/README.md)

## 本地开发

使用 `.node-version` 指定的 **Node.js 24.22.3** 和 `packageManager` 指定的 **pnpm 10.34.9**，并启动 Docker。

```bash
pnpm install
pnpm infra:up
pnpm db:migrate
pnpm dev
```

先按「开始对话」配置主机上的 `.env`。Agent 服务默认运行在 `127.0.0.1:4111`。[打开 Milo](http://localhost:3000)

原生开发模式与前面的 Docker 安装共用默认端口，一次选择一种运行方式。

## 在手机上使用

在主机和手机上安装 Tailscale，登录同一账号并连接。在主机上任选下面一条命令。试用包将命令中的 `3000` 换成 `3330`；自定义端口时换成实际的 Web 端口。

| 手机访问的 HTTPS 端口 | 主机命令 |
| --- | --- |
| 443（默认） | `tailscale serve --bg http://127.0.0.1:3000` |
| 8443（示例） | `tailscale serve --bg --https=8443 http://127.0.0.1:3000` |

在主机的 `.env` 中，把 `MILO_MOBILE_ORIGIN` 设为 Serve 输出的 HTTPS 地址，保留自定义端口并去掉末尾的斜杠，例如 `https://your-host.your-tailnet.ts.net:8443`。将 `MILO_MOBILE_OWNER` 设为本人的 Tailscale 登录名。源码版在仓库根目录运行 `docker compose up -d web` 使配置生效。试用包在解压目录重新运行 `./Start-Milo.command`。原生安装则重启 Web 进程。

用已连接的手机打开该 HTTPS 地址，可以添加到主屏幕。Web 保持监听本机回环地址。查看或修改委托时，手机需要连得上主机。首次导入持仓时，先在主机上授权账本。[Tailscale Serve](https://tailscale.com/docs/features/tailscale-serve)

## 构建 Apple Silicon 试用包

维护者可以从 Git 工作区为 Apple Silicon Mac 构建试用包。需要 Python 3.8+、Git、支持 Linux ARM64 的 Docker Buildx、Docker API 1.49+ 和 Compose 2.24.4+。请选择尚未使用的输出文件名。

```sh
revision=$(git rev-parse HEAD)
python3 scripts/apple-silicon-trial.py build --rev "$revision" --output ../Milo-Apple-Silicon.tar.gz
python3 scripts/apple-silicon-trial.py verify --rev "$revision" --archive ../Milo-Apple-Silicon.tar.gz
```

压缩包内含对应提交的源码、AGPL 许可证、两个应用镜像、PostgreSQL 17 以及启停脚本。核验命令使用本地 Git 对象和 Compose CLI，输出整包 SHA-256。分发时将完整提交编号和校验值与下载文件一起提供。

## 工程检查

代码规范使用 [Ultracite](https://www.ultracite.ai/) 的 Biome presets：根目录 core，Web 额外启用 React / Next.js。

```bash
pnpm check         # 格式、lint、导入排序
pnpm fix           # 安全自动修复
pnpm lint:doctor   # Ultracite 配置诊断
pnpm verify        # lint、构建、类型检查、基础测试
pnpm smoke         # 已运行栈的健康与就绪检查
```

详细目录、环境变量、迁移与验证边界见 [开发说明](docs/DEVELOPMENT.zh-CN.md)。

试用反馈可以只写一家公开公司和一个实际核对的问题。如果结果遗漏证据，请附上公告页码；账户资料留在本机。[提交投资委托反馈](https://github.com/liuxzzz/Milo/issues/new?template=investment-workflow.yml)

想比较本机模型，可以运行 `pnpm eval:selection`。七个公开问题分别检查真实工具调用、选取的财报指标与引用，以及证据不足时的行为。[评测样本与实测记录](evals/README.md)

如果这个跟踪流程对你有用，欢迎给 Milo 一个 Star，让更多人看到它。[Milo 的 GitHub 仓库](https://github.com/liuxzzz/Milo)

## 项目规划

- [个人投资委托与技术方案](docs/MILO-PERSONAL-AGENT.zh-CN.md)
- [V1.0 八周开发规划](docs/MILO-V1-PLAN.zh-CN.md)
- [竞品与开源方案调研](docs/COMPETITORS.zh-CN.md)
- [架构决策：采用 Mastra](docs/ADR-001-MASTRA.zh-CN.md)

## 开源许可

Milo 采用 GNU Affero 通用公共许可证第 3 版（`AGPL-3.0-only`）。如果你修改 Milo，并让用户通过网络使用修改版，你须向这些用户提供获取对应源代码的方式。详见[许可证全文](LICENSE)和[第三方组件声明](apps/web/THIRD_PARTY_NOTICES.md)。
