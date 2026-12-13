# Milo 基础工程开发说明

更新于 2026-11-19。

首页对话框支持编辑草稿，也可通过同花顺投资记账本 MCP 导入当前持仓。结果在同一对话中按来源账本展示证券代码、数量、市值、币种以及来源时点。服务端读取授权账本目录以定位持仓，股票和基金接口返回的其他内容在映射时丢弃。持仓导入可独立于 Agent 运行。

## 环境与启动

- Node.js：24.22.3，见 `.node-version`；该版本满足 Ultracite 的运行要求。
- pnpm：10.34.9，见根 `package.json` 的 `packageManager`。
- Docker Engine 与 Compose v2：用于 PostgreSQL 和完整容器栈。
- 依赖版本由 `pnpm-lock.yaml` 固定；CI 与 Docker 使用 `--frozen-lockfile`。

本地开发：

```bash
cp .env.example .env
pnpm install
pnpm infra:up
pnpm db:migrate
pnpm dev
```

`pnpm dev` 先构建共享包和 Taro H5，再加载根 `.env` 并启动包 watch、Next.js 开发服务器和 Agent 服务。共享包产物使用 ESM + 类型声明；各应用通过 workspace 包导入，避免跨包引用源码路径。

### Taro 客户端

本地 Web 启动后打开 `/app` 进入「今日投研」。Taro 客户端位于 `apps/client`。H5 产物由 Next.js 同源提供，手机通过原有的 Tailscale Serve 授权访问部署地址的 `/app`，支持添加到主屏幕。聊天、披露、任务和偏好使用现有业务 API，后台跟踪由常驻 Agent 服务执行。修改 Taro 界面后，用 `pnpm --filter @milo/client build:h5` 更新本地 H5。

`pnpm --filter @milo/client build:weapp` 输出到 `apps/client/dist/weapp`。微信开发者工具可打开 `apps/client` 预览客户端。当前小程序未接入私有工作区的身份验证。iOS、Android 原生包和桌面安装包尚未接入构建。

仅开发持仓功能时可以使用 `pnpm dev:web`，需要 PostgreSQL。仅启动 Agent 可用 `pnpm dev:agent`，但仍需 PostgreSQL。缺少有效数据库配置或数据库不可达时，Agent 启动失败并返回非零退出码。

从已有迁移的数据库启动完整容器栈：

```bash
docker compose up --build -d --wait
pnpm smoke
docker compose down
```

停止服务不会删除数据库 volume。容器端口仅绑定宿主机回环地址，当前配置用于本地开发。容器进程以非 root 用户运行，启用 init 转发信号。Web 与 Agent 分别健康检查；Web 空态界面不依赖 Agent 已就绪。

本地进程与容器模式默认占用相同端口，切换前停止上一种模式。

## 包边界

| 路径 | 当前内容 |
| --- | --- |
| `apps/client` | Taro 跨端工作区，提供 H5 和微信小程序构建 |
| `apps/web` | Next.js App Router、带持仓导入和结果展示的 assistant-ui 首页对话、Web liveness、Tailwind v4 与 Magic UI / shadcn 暖纸主题 |
| `apps/agent-service` | Node HTTP 健康端点、环境校验、启动和信号关闭 |
| `packages/agent` | Mastra 实例、空 Agents/Workflows/Tools 注册表、PostgresStore 与 worker 生命周期 |
| `packages/domain` | Zod 健康响应契约、Decimal 接入；无财务规则 |
| `packages/connectors` | 通用 MCP 连接器及独立的同花顺只读持仓客户端 |
| `packages/db` | Drizzle / pg 连接工厂、业务迁移与持仓快照事务 |
| `packages/contracts` | 前后端共用的持仓响应结构 |
| `skills` | 任务规范的存放约定；无投资 Skill |
| `evals` | 评测边界说明；无业务评测成绩 |

## 环境变量

`.env` 仅供本地，不能提交真实凭据。根命令统一加载它，包内不隐式寻找其他环境文件。

| 变量 | 用途 |
| --- | --- |
| `DATABASE_URL` | 本地 Web、Agent、Drizzle 的 PostgreSQL 连接串 |
| `POSTGRES_DB` / `POSTGRES_USER` / `POSTGRES_PASSWORD` | Compose 数据库初始化配置；默认值仅供本地 |
| `POSTGRES_PORT` | PostgreSQL 宿主机端口；修改后同步调整本地 `DATABASE_URL` |
| `MASTRA_SCHEMA` | 框架运行 schema，默认 `mastra` |
| `AGENT_HOST` / `AGENT_PORT` | 本地 Agent 监听地址与端口，默认 `127.0.0.1:4111` |
| `PORT` | 本地 Web 端口 / Compose Web 宿主机端口，默认 `3000` |
| `SMOKE_WEB_URL` / `SMOKE_AGENT_URL` | 可选，覆盖 smoke 探针的目标地址 |

Compose 为 Web 和 Agent 注入独立的 `PGHOST`、`PGPORT`、`PGDATABASE`、`PGUSER`、`PGPASSWORD` 字段，服务校验后编码为连接地址。显式 `DATABASE_URL` 优先，本地自行填写 URI 时需正确编码特殊字符。Agent 容器内部固定监听 `0.0.0.0:4111`；Web 容器内部固定使用 3000。更改数据库初始化凭据不会修改已有 volume 内的账户，已有数据卷需按 PostgreSQL 的正常账户管理流程处理。

## 数据库与迁移

- Mastra PostgresStore 管理 `mastra` schema 的框架运行表。
- Milo 在 `milo` schema 保存最近一次完整持仓与导入时间。首次导入前应运行仓库内的迁移。
- Drizzle 迁移账本使用 `milo_migrations`，不会接管 Mastra 表。
- 运行 `pnpm db:migrate` 会创建账户持仓表与同步记录表。

```bash
pnpm db:generate   # 定义业务表后生成待审查迁移
pnpm db:migrate    # 应用已提交的迁移
pnpm db:studio     # 本地数据库查看工具
```

业务迁移由开发/发布步骤显式执行，不在 Web 请求中自动运行。不得让 Drizzle 从整个数据库自动生成并修改 Mastra 运行表。

## 健康检查与生命周期

| 端点 | 含义 |
| --- | --- |
| Web `GET /api/health` | Next.js 进程可响应；不验证数据库、账本或模型 |
| Agent `GET /health/live` | HTTP 进程存活 |
| Agent `GET /health/ready` | runtime 已完成初始化，且 PostgreSQL 查询成功；失败为 503 |

响应字段为 `service`、`status` 和 ISO 时间 `timestamp`。Agent ready 返回 `ok` 或 `unavailable`；不返回连接串和供应商错误详情。

常驻服务启动时检查 PostgreSQL 并调用 Mastra `startWorkers()`，退出时停止接收 HTTP、关闭 runtime、存储和连接池。空工作流注册表不会发起投资任务或调用模型。刷新续读、等待确认、强杀后业务恢复和幂等发布尚无业务实现，不能依据健康端点宣称已验收。

## 代码规范与验证

按 [Ultracite 官方配置](https://www.ultracite.ai/docs/monorepos) 设置 Biome：根目录使用 core，Web 使用 core + React + Next.js。编辑器推荐 Biome 扩展，保存时格式化并安全修复；代码代理约定见根 `AGENTS.md`。

```bash
pnpm lint:doctor
pnpm check
pnpm fix
pnpm typecheck
pnpm test
pnpm verify
pnpm smoke
```

`lint:doctor` 特意避开 pnpm 自身的 `doctor` 命令。`verify` 依次执行代码规范、所有包构建、类型检查和基础测试。`smoke` 需要已运行的栈，检查 Web 与 Agent 的 liveness/readiness。CI 同时执行工程检查和容器启动 smoke。

基础测试不调用付费模型或真实账本。后续必须单独完成 ADR-001 的三项业务验收：真实 MCP、暂停后重启确认、强杀恢复且不重复发布。

## 本次基础验证记录

2026-11-16，使用隔离的 Node.js 24.22.3 / pnpm 10.34.9 工具链完成，未修改系统默认 Node：

- 冻结锁文件安装成功；Ultracite doctor 5 项通过，无警告或失败。
- `pnpm verify` 通过：58 个文件的规范检查、6 个 workspace 构建与类型检查、7 项 Agent 配置/健康测试。
- 本地 PostgreSQL 连接、空业务迁移、Agent 正常启动与退出通过；数据库不可达启动失败符合预期。
- `pnpm dev` 启动后 Web / Agent liveness 和 Agent readiness 三项 smoke 通过。
- Agent 的 pnpm 独立生产部署包实际启动成功；Next.js standalone 在隔离目录中验证页面、健康端点、CSS 和图标成功。
- 使用 ego (lite) 检查五页导航与选中状态，390px 窄屏无横向溢出。
- `docker compose config --quiet` 通过；PostgreSQL 容器实际运行正常。完整 Web / Agent 容器构建在拉取 Node 基础镜像时遇到 Docker Hub 超时、备用官方镜像仓库连接失败，因此 Linux 容器完整启动尚未验证。CI 配置已添加，远端 CI 尚未运行。

本机默认 3000 端口已被其他程序占用，本次未跟踪的 `.env` 使用 `PORT=3310`。仓库示例仍以 3000 为默认值。

## assistant-ui 接入验证

2026-11-17，沿用 Node.js 24.22.3 / pnpm 10.34.9 完成对话 UI 接入：

- `pnpm verify` 通过：70 个文件的规范检查、6 个 workspace 构建与类型检查、7 项既有基础测试。
- `/chat` 使用 assistant-ui 外部状态 runtime；可以编辑草稿和点击示例问题预填。runtime 禁用发送，输入框与表单也阻止提交，未添加聊天 API 或模型请求。
- 使用 ego (lite) 检查建议预填、输入焦点、回车及组合键不发送、刷新清空草稿、研究页与对话页导航。桌面输入框保持在视口内，375px / 390px 窄屏无横向溢出，并检查减少动态效果模式。
- 本次仅启动 Web，在独立端口 `3317` 查看页面，未更改本地 `.env` 或 Agent 服务。未执行服务集成 smoke；未验证真实模型、MCP、会话持久化或断线恢复。

## 当前持仓导入

打开本机首页，在对话框中点击「导入当前持仓」。首次使用需要在同花顺浏览器授权页允许只读访问，回到同一标签页后继续导入。服务端先调用 `promptAccountSelection`，再按账本类型调用 `queryStockPosition` 或 `queryFundAccount`。前端读取 `GET /api/ledger/accounts`，手动导入使用 `POST /api/ledger/import`。重新打开页面只读取本地结果。

持仓按账本分组保存，明确为零的持仓数量会被过滤。未知金额、时点和币种保留为空。所有来源账本读取完整后，用一笔数据库事务发布快照。上游错误或不完整时保留上次成功结果；并发同步按开始时间决定最新结果。

主机 Web 绑定回环地址。手机使用仓库首页说明的私网 HTTPS 所有者身份访问；首次账本授权仍在电脑上完成。OAuth 凭据由服务端保存在 `~/.milo/ledger-auth` 或 `MILO_LEDGER_AUTH_DIR` 指定的私有目录，容器使用 `ledger_auth` 数据卷。自动化测试可以在服务端设置 `MILO_LEDGER_ACCESS_TOKEN`。若需撤销访问，可以在同花顺「AI 连接」页管理授权。[同花顺投资记账本](https://tzzb.10jqka.com.cn/pc/index.html#/mcpConnect)

2026-11-19 在本机完成官方 OAuth 客户端注册与授权跳转验证，并使用隔离 MCP 响应、实际 Web 生产入口和 PostgreSQL 17 验证股票、基金、空仓、刷新及失败回滚。测试使用的账户与持仓是合成样本。

## 投资委托验收 · 2026-11-30

- Node.js 24.22.3、PostgreSQL 17 和固定 pnpm 锁文件下运行 `pnpm verify`。在隔离测试库设置 `MILO_TEST_DATABASE_URL` 并为本机模型设置 `MILO_TEST_OLLAMA_MODEL=qwen2.5:1.5b` 时，测试实际覆盖数据库和模型。真实用户库仅用于日常使用。
- 使用无云推理的 Ollama 0.40.19 运行 qwen2.5:1.5b。Mastra Agent 在真实模型请求中调用证据工具，收到毛利率数据后选择工具返回的证据 ID。完整常驻进程对受控 SEC 响应发布结果，重启后去重，上游返回 429 后保留上次结果并进入重试。
- 在浏览器的手机视口创建委托、刷新回读、暂停及恢复，实际访问 Web API 和隔离 PostgreSQL。在 360px 视口为一份合成披露追加两次投资判断，再分页回读早于最近十份披露的记录。私网代理身份与来源检查已用测试请求核对；实体手机入网、安装及同花顺本人账户导入待验证。
- `pnpm demo:filing` 将台积电 2025 年 Form 20-F 附注 13 的两期库存转录为历史输入，在相同工作流中复算出增加 240,700,000 TWD。实时 SEC JSON 的读取需要配置可联系的运营邮箱。[披露档案](https://www.sec.gov/Archives/edgar/data/1046179/000162828026025362/0001628280-26-025362-index.htm)
- 两个全新的隔离 Compose 数据卷均完成自动迁移、Web 和 Agent 启动。实测修复了 Next.js standalone 在容器内使用内部监听地址导致私有 API 返回 403 的问题，修复后能从宿主机创建、暂停、恢复和结束委托，并在替换 Web 容器后读回投资原则和委托。基础镜像通过官方 ECR 获取并校验，Docker Hub 在本机直连超时。
- 本地发布候选 `df80452` 已通过冻结依赖安装、37 项测试（无跳过）、本机模型调用、公开年报回放及业务 smoke。实际户主的日常数据与 browser QA 及公开回放的测试数据库隔离。

## 中芯国际官网季度业绩 · 2026-11-30

2026-11-30 在独立的 Linux ARM64 Compose 安装上，从空库、未配置 SEC 联系信息的状态，通过 Web 创建中芯国际委托。后台自动读取官网季度 PDF，输出 2026 年三季度毛利率 29.9%、营收 3,190.0 百万美元、产能利用率 97.3%。另行读取同一 PDF 第 1、5 页核对本季和上季原始数值。通过 Web 两次提交同一判断请求后，历史中保留一条记录并链接该 PDF。四项 smoke 检查通过。[本次核对的季度原文](https://smic.cdn.shwebspace.com/uploads/6af574c6/ER_EN.pdf)

默认安装可使用中芯国际官网。运行 `pnpm demo:smic` 从官网查询最新的实际季度披露；`pnpm demo:filing` 使用历史年报转录样本。旧 SEC 委托在迁移后保留检查进度、披露和判断。支持的来源和手机操作见[中文使用说明](../README.zh-CN.md)。

## 个人判断随下一份披露复查

`0006_decision_follow_up` 保存本次研究对应的判断版本。提交判断时省略复查问题会沿用当前问题，显式提交空字符串会结束额外复查。旧客户端可继续保存判断，历史记录可以保留空问题。两端同时编辑时，过期版本收到冲突提示，页面保留草稿。正在运行的检查遇到新判断会释放租约并重新领取，避免按已撤销的授权发布结果。

2026-11-30 的隔离验收从中芯国际真实二季报建立历史起点，通过手机视口保存一条判断，再恢复跟踪。常驻服务从官网读取三季报，同一份 PDF 支持原委托的毛利率与新增的产能利用率问题。两次修改和清空当前复查问题后，历史结果仍关联原判断和当时的两份资料。该过程使用历史资料演练一个跨季场景。48 项测试在 PostgreSQL 17 和本机 Ollama 环境下通过，另从已有数据的 0005 库实测升级至 0006。[手机视口的跨期复查](media/mobile-follow-up-live.png)

在终端执行 `pnpm demo:follow-up` 可回放两期官方公告，复查问题可通过命令行参数传入。

## 从持仓发起研究 · 2026-11-30

用两组账户、五行合成持仓在 360px 和 390px 浏览器视口验收。中芯国际和苹果能预选披露公司，基金、未知证券和市场冲突会留待本人选择。编辑中切换持仓会保留草稿，取消后焦点回到原入口。在保存时更换披露公司也能成功，实际请求只包含来源、发行人、问题、频率和重试编号。

在同一隔离数据库保存两条中芯国际委托，其中毛利率委托直接来自持仓行。后台运行 Mastra 和本机 Ollama，在同一份 2026 年三季度公告中分别找出毛利率由 25.3% 升至 29.9%（第 1 页）和产能利用率由 93.7% 升至 97.3%（第 5 页）。这是两条不同问题的委托，使用合成持仓和实际披露。真实账户与实体手机仍待本人试用。[季度公告原文](https://smic.cdn.shwebspace.com/uploads/6af574c6/ER_EN.pdf)

## 财报前记录公司的投资理由

迁移 `0007_issuer_thesis_revisions` 保存发行人、版本号、本人确认的理由及可选复查问题。每条新收录的披露可以关联当时已保存的理由版本，个人原话与公开证据分别存储。用含旧委托和披露的 0006 测试库升级后确认，旧披露仍为空关联。

在 PostgreSQL 17、本机 Ollama 和 360px 手机视口上，先从合成持仓为中芯国际记录理由，再将复查问题确认为每周委托。常驻服务从官网公告第 1 页取得毛利率 29.9% 和上季 25.3%，结果关联第 1 版理由。第二个标签页修改理由后，第一个标签页提交过期版本时看见最新内容，并保留两个输入草稿。再次确认产生第 3 版，返回原披露及判断历史，两处仍能读到第 1 版。[手机视口实测](media/mobile-investment-thesis.png) · [原始公告](https://smic.cdn.shwebspace.com/uploads/6af574c6/ER_EN.pdf)

在 360px 浏览器视口刷新首页后，展开公司选择器才读取理由目录。此前手填的 SEC CIK 可以从目录再次进入。在手机标签页没有草稿时，切回该标签页会读到另一端刚确认的版本；有草稿时保留输入，显式保存时再核对版本冲突。

## 公司披露怎样解释毛利率变化

2026-11-30，用同一句“产能利用率提高是否带动毛利率改善？”核对中芯国际官网的三个季度。2026 年一、二季度各自第 4 页列出产品组合变化与平均售价提高；三季度第 4 页列出产能利用率提高与产品组合变化。Milo 同时展示公司英文原句和页码。提问指向另一项指标、预测或同比，或者未读到对应本季及上季的解释时，结果会标出证据缺口。SEC 目前查阅申报目录和 XBRL 数字，原因类问题会提示还需查阅的文字证据。[一季报](https://smic.cdn.shwebspace.com/uploads/6a057e3f/ER_EN.pdf#page=4) · [二季报](https://smic.cdn.shwebspace.com/uploads/6a7d7c4f/ER_EN.pdf#page=4) · [三季报](https://smic.cdn.shwebspace.com/uploads/6af574c6/ER_EN.pdf#page=4)

在隔离 PostgreSQL 17 上将公告目录固定到二季度，让旧版常驻服务读取官网 PDF 并保存结果。通过 Web 留下复查问题后，换用新版服务并恢复跟踪。常驻服务通过实时官网目录收录了三季度公告，本机 Ollama 参与指标选取。新公告的主结果和复查结果都能追溯到第 4 页，仍关联原先的本人理由和二季度判断；存量二季报摘要逐字保持一致。这个演练使用合成私人记录。完整 `pnpm verify` 通过 68 项测试，零跳过，隔离服务的四项 smoke 检查通过。

在 360px 的 ego lite 视口中，用键盘从委托主结果和后续复查分别打开“公告第 4 页”，两次新标签的 PDF 查看器都定位到第 4 页（共 13 页）。历史结果中已有的页码也能打开。用户自己的备注按原文显示。用“毛利率为什么下降？”重查实际三季报时，研究结果按披露的两个数字指出毛利率环比上升。
