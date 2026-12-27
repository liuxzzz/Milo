# Milo 基础工程开发说明

更新于 2026-12-27。

[首页](../README.zh-CN.md#首次使用)只显示配置模型、连接同花顺和持仓对话。原有交易复盘、公告研究和跟踪服务保留独立接口，不进入持仓 Agent 的工具集。下方按日期保留的实测记录对应各自版本。

## 环境与启动

- Node.js：24.22.3，见 `.node-version`；该版本满足 Ultracite 的运行要求。
- pnpm：10.34.9，见根 `package.json` 的 `packageManager`。
- Docker Engine 与 Compose v2：用于 PostgreSQL 和完整容器栈。
- 依赖版本由 `pnpm-lock.yaml` 固定；CI 与 Docker 使用 `--frozen-lockfile`。

本地开发：

```bash
node scripts/setup-local.mjs
pnpm install
pnpm infra:up
pnpm db:migrate
pnpm dev
```

`pnpm dev` 先构建共享包，再加载根 `.env` 并启动包 watch、Next.js 开发服务器和 Agent 服务。共享包产物使用 ESM + 类型声明；各应用通过 workspace 包导入，避免跨包引用源码路径。

### Taro 客户端

桌面和手机共用 Next.js 的 `/`。旧的 `/app`、`/app/index.html` 会重定向到首页，主屏幕入口也指向 `/`。独立的 Taro 客户端位于 `apps/client`，`pnpm --filter @milo/client build:h5` 输出到 `apps/client/dist/h5`，生产 Web 不包含其页面。

`pnpm --filter @milo/client build:weapp` 输出到 `apps/client/dist/weapp`。微信开发者工具可打开 `apps/client` 预览客户端。当前小程序未接入私有工作区的身份验证。iOS、Android 原生包和桌面安装包尚未接入构建。

仅启动 Web 用 `pnpm dev:web`，完整的首页流程依赖 PostgreSQL 和 Agent。仅启动 Agent 可用 `pnpm dev:agent`，但仍需 PostgreSQL。缺少有效数据库配置或数据库不可达时，Agent 启动失败并返回非零退出码。

完整容器栈通过一次性 migrate 服务迁移新库或已有数据库。升级前请备份数据库并保留已有的配置。

```bash
node scripts/setup-local.mjs
docker compose up --build -d --wait
pnpm smoke
docker compose down
```

停止服务不会删除数据库 volume。容器端口仅绑定宿主机回环地址，当前配置用于本地开发。容器进程以非 root 用户运行，启用 init 转发信号。Web 与 Agent 分别接受健康检查。首页会在 Agent 不可达时提供重试。

本地进程与容器模式默认占用相同端口，切换前停止上一种模式。

## 包边界

| 路径 | 当前内容 |
| --- | --- |
| `apps/client` | Taro 跨端工作区，提供 H5 和微信小程序构建 |
| `apps/web` | Next.js App Router、带持仓导入和结果展示的 assistant-ui 首页对话、Web liveness、Tailwind v4 与 Magic UI / shadcn 暖纸主题 |
| `apps/agent-service` | Node HTTP、服务间认证、本机复盘与云端研究分流、披露检查和进程生命周期 |
| `packages/agent` | Mastra、复盘流程、可选模型工具、财报研究与 PostgresStore |
| `packages/domain` | 十进制交易回放、期间归因、持仓对比与试算、披露和复查规则 |
| `packages/connectors` | 通用 MCP 连接器及独立的同花顺持仓与历史记录只读客户端 |
| `packages/db` | Drizzle / pg 连接工厂、业务迁移、快照历史、流水版本、委托和对话事务 |
| `packages/contracts` | CSV 解析和校验、持仓、流水、对话与复盘范围契约 |
| `skills` | 任务规范的存放约定；无投资 Skill |
| `evals` | 本机 HTTP 回归、公开披露指标评测与隔离的云端对话验收 |

## 环境变量

`.env` 仅供本地，不能提交真实凭据。根命令统一加载它，包内不隐式寻找其他环境文件。

| 变量 | 用途 |
| --- | --- |
| `MILO_CHAT_TOKEN` | 本机和云端对话都需要的 Web → Agent 共享密钥。首次运行初始化脚本随机生成，已有配置不会被覆盖 |
| `MILO_OLLAMA_MODEL` | 原生 Agent 可选的本机模型。要求云推理关闭，默认 Compose 不注入此变量 |
| `DEEPSEEK_API_KEY` / `DEEPSEEK_MODEL` | 未通过首页保存模型时的备用配置 |
| `MILO_MODEL_DIR` | 原生 Agent 设置目录，默认 `~/.milo/model`。使用项目外的私有目录。Docker 固定将 `model_settings` 卷挂在 Agent 的 `/home/node/model` |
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
- Milo 在 `milo` schema 保存业务数据。`0017_portfolio_history` 增加快照来源、历史快照与交易流水。迁移前已有的快照保留并标记为同花顺来源，下次成功替换时进入历史。
- Drizzle 迁移账本使用 `milo_migrations`，不会接管 Mastra 表。
- 原生运行 Web 和 Agent 前执行 `pnpm db:migrate` 应用所有待执行迁移。

```bash
pnpm db:generate   # 定义业务表后生成待审查迁移
pnpm db:migrate    # 应用已提交的迁移
pnpm db:studio     # 本地数据库查看工具
```

业务迁移由开发/发布步骤显式执行，不在 Web 请求中自动运行。不得让 Drizzle 从整个数据库自动生成并修改 Mastra 运行表。

## 首页持仓问答

| 同源 Web 接口 | 行为 |
| --- | --- |
| `GET /api/model` | 返回 `configured`、`model`、`models`，不含密钥，不访问 DeepSeek |
| `POST /api/model` | 接收 `{apiKey}`，或使用 `{}` 以当前密钥刷新列表。Agent 从 `https://api.deepseek.com/models` 读取可选模型，此步不写磁盘 |
| `PUT /api/model` | 接收 `{model, apiKey?}`。重新核对模型列表，原子保存到 `deepseek.json` 并启用新实例，已有请求沿用原实例 |
| `GET /api/ledger/status` | 读取本机授权状态、快照来源、导入时间和持仓数，不联网，不包含账户明细。已保存的凭据或刷新令牌仍可能失效 |
| `GET /api/ledger/connect` | 主机浏览器跳转同花顺，只申请 `tools.read`。授权回调使用 PKCE 与 HttpOnly Cookie 验证，返回首页 |
| `POST /api/ledger/import?auto=1` | 首次授权完成或已有授权且无快照时触发。不会覆盖 CSV。明确同意替换后才调用无 `auto` 参数的版本 |
| `POST /api/conversations/[id]/messages` | `holdingsOnly: true` 只复用持仓对话上下文。Agent 每轮读取一份固定的同花顺快照，工具只提供 `read_holdings`，详情每页最多 8 条 |

模型设置写操作仅允许主机同源请求，Web 使用 `MILO_CHAT_TOKEN` 访问 Agent 的 `/model` 与 `/chat`。Agent 校验所有者和 POSIX 权限，目录默认 `0700`、文件 `0600`。本机设置以明文保存，请保护主机和备份。更换密钥后如已撤换旧密钥，请同时清理旧的环境变量。持仓问答将问题、近期持仓上下文与必要的工具结果发给 DeepSeek，工具以序号代替账户名称和 ID。金额、占比及集中度在本机按币种计算。收到不完整的明细时不能将未核实的数据当作总资产或投资收益。

## 同花顺月度复盘

迁移 `0018_ths_months` 增加按机主、月份保存的当前记录和旧版本。首次连接或更新持仓不会触发历史读取。在原生开发环境运行 `pnpm ledger:tools`，可复用本机授权列出工具及参数类型、必填标记。此命令只列目录，不能证明某一项数据可用。

| 操作 | 行为 |
| --- | --- |
| `GET /api/ledger/history` | 返回本机各月的版本、查询截止日、同步时间、账户和流水数量，无需联网 |
| `POST /api/ledger/history` | 提交 `{"month":"2026-11","expectedRevision":null}`，更新时带上已有版本。北京时间的当月查询至当天，过往月份取自然月。返回单个月份摘要 |
| `POST /api/conversations/[id]/messages` | 使用 `local: true` 和 `historyMonth: "2026-11"`。同一月份的追问只继承查询范围，重新读取当前版本。版本变化时提示重新指定。没有该月时不回退到模型、持仓或 CSV |

每次只更新选中的一个月。按账户目录选出资金账号参数，股票流水每页 100 条，单个账户当月上限 10,000 条。没有稳定的上游流水号，按月在事务内替换，保留内容相同的多笔成交。版本过期返回 409，重复提交相同结果复用原版本。月份读取不完整时保留原数据。月度同步与持仓、CSV 流水独立，不按账户名称拼接。

| 同花顺工具 | 字段及限制 |
| --- | --- |
| `promptAccountSelection` | 逐个账户选择唯一参数，基金同一 ID 优先 `custId`。账本的 `lastSyncTime` 与本机同步时间分别保留 |
| `queryStockPosition`、`queryFundAccount` | 当前持仓单独同步。股票 `costPrice` 是单位成本，不能直接当成剩余总成本。另存股票账户原报 `totalAsset`。云端持仓工具不输出单位成本或账户总资产 |
| `queryMoneyHistory` | 资金流水按 `page/count/maxPage` 取完整月份，保留操作、日期、数量、单价、费用、金额、成本字段及备注。零页、零条数、空列表可以表示空账户 |
| `queryFundSummaryHistory` | 按月取基金确认记录，确认日、金额、份额与操作各自保存。缺失的费用或价格保留未知 |
| `queryPnlSummary` | 使用 `totalProfitLoss` 与 `netValueTrend`。首条为区间前参考点且还有后续记录时，单独保留其日期和 `netValueIndex`，该点不计入当月日盈亏。无交易且无资金汇总的基金若只返回一个区间外净值点，舍弃该盈亏并标注原因 |
| `queryDayCalendarSummary` | 以自然月首末日请求。`profit_map.profit_loss` 为日历总额，`profit_loss_list` 提供日期和每日盈亏，`profit_loss_code` 按市场、种类、代码标识品种，`profitloss` 为期间金额。校验列、行、日期、唯一性和完整性，拒绝超过查询截止日的日记录 |
| `queryDayProfitSummary` | 每个账户按日历返回的日期串行请求，`date` 使用 `YYYY-MM-DD`。`profitlossCode` 为该日品种明细，空数组表示该日未返回品种。日期和账户有回显时核对归属，拒绝重复品种、分页或不完整返回 |
| `queryAssetChangeSummary` | 区分股票与基金的期初期末资产、转入转出、分红与盈亏。资金进出单列 |
| `queryClearedPosition` | 股票清仓记录，校验返回的账户标识，保留开仓日、清仓日、买卖均价、费用、持有期盈亏、清仓次数 `ocCount` 和备注 `remark`。基金无对应工具 |

股票账户剔除期初参考点后，若只剩一个晚于截止日的净值点，仅在无流水、无清仓、日历无逐日和品种记录，且净值、盈亏、资金与日历金额均为零或缺失时，排除该点并标记 `outside-period`。此时账户盈亏和资金变动留空，该月不能证明这个账户的持有期流水完整。有冲突时仍按越界日期拒绝该次月报更新。

月报内的流水号 `#1-3` 指第一个账户原始流水数组的第三条。展示顺序按日期倒序，同日保留目录及原始顺序。编号只在同版本、上一轮显示的候选范围内使用。询问最新或最早一笔时，缺少时间的同日多笔需要用户选择。详情显示账本原始金额与备注，隐藏命中账号、账户名称和常见凭据特征的内容。保护主机和数据库，避免在交易备注里记录敏感信息。

[品种贡献](../packages/domain/src/ths-attribution.ts)按账户独立计算。先用十进制数累加，再比较两位小数，同时要求差值取两位小数为零。分别核对日历总额和账户盈亏、两边的日期和每日金额、各自的逐日合计以及品种小计。未知金额不补零，账户盈亏减去有值品种小计的未解释差额单列。核对一致只涉及已返回的数据，无法保证账本已同步至查询截止日。归因中「股票账户」「基金账户」按账户类型筛选，「股票」「基金」按账本里的品种类型筛选。股票账户中可能包含基金。筛选不改变全账户的核对口径。旧版本没有日历数据时提示重新同步，原流水和其他视图仍可用。

### 按日期归因

月报基础数据全部通过校验后，连接器才会逐日查询品种，结果保存在 `attribution.days[].items`。用户发起一次月度同步即可获得该月返回日期的明细。任一天请求失败或格式错误，整次同步保留原版本。旧版本缺少 `items` 时提示重新同步，原有月度查询仍可用。账本没有回显日期时，只能按请求日期存储，再与两份当日金额交叉核对。

[日期解析](../packages/agent/src/workflows/ths-period.ts)使用上海当天作为相对日期基准，周一为一周的第一天。单期查询接受一个连续区间，拒绝反向范围和明确未来日期。两期和多期比较分别解析。[区间查询](../packages/agent/src/workflows/ths-period-review.ts)按机主读取起止月份的本地版本。缺少月份或查询截止日不足时提示逐月同步。所选月的账户序号优先，历史目录中额外的账户排在后面。换期追问按稳定的外部标识核对身份，不能直接套用变化后的历史序号。`review.period` 记录起止日期及按月排序的版本，用于追问与翻页。

[期间计算](../packages/domain/src/ths-period.ts)按闭区间选取账户逐日盈亏、日历逐日盈亏和单日品种明细，按市场、类型和证券代码累计。逐日核对后再核对总额，单日差额相互抵销也不会标为一致。异常时列出天数和最早三个日期。某品种有无效金额时从区间排行中排除。报告仅覆盖返回的记录日，无法由缺失日期推断休市或零收益。只合并同一账户，同一账户各月均无币种时标明按账本原值汇总，部分缺失或币种冲突时停止合并。月报原始品种总额和清仓盈亏不参与逐日分摊。

## 本机复盘接口

| 同源 Web 接口 | 行为 |
| --- | --- |
| `GET /api/ledger/accounts`、`POST /api/ledger/csv` | 读取快照。独立客户端预览 CSV，确认后提交 `csv`、`expectedImportedAt` 和 `confirm: true`，服务端重新解析 |
| `GET /api/trades`、`POST /api/trades` | 读取当前流水。提交 `csv`、`expectedRevision`、`confirm`。预览为 false，确认后才会替换。卖出超量或重复估值会被拒绝 |
| `DELETE /api/trades` | 提交 `expectedRevision` 和 `confirm: true`。清空后仍有新版本，旧请求不能恢复已清空的流水 |
| `POST /api/conversations/[id]/messages` | 本机模式提交 `local: true`。Web 从该会话加载上次本机范围，Agent 重新取数。云端模式排除本机轮次 |

读取接口限制机主访问，拒绝跨站来源。并发导入遇到版本冲突时返回 409，需要重新读取并预览。相同记录重试不会重复写入。详见[本机 HTTP 验收](../evals/README.md#local-portfolio-review)。

## 健康检查与生命周期

| 端点 | 含义 |
| --- | --- |
| Web `GET /api/health` | Next.js 进程可响应；不验证数据库、账本或模型 |
| Agent `GET /health/live` | HTTP 进程存活 |
| Agent `GET /health/ready` | runtime 已完成初始化，且 PostgreSQL 查询成功；失败为 503 |

响应字段为 `service`、`status` 和 ISO 时间 `timestamp`。Agent ready 返回 `ok` 或 `unavailable`；不返回连接串和供应商错误详情。

常驻服务启动时检查 PostgreSQL 并调用 Mastra `startWorkers()`，退出时停止接收 HTTP、关闭 runtime、存储和连接池。服务就绪只表明运行时和存储可用。真实授权、模型调用、强杀后恢复和幂等发布均需按对应场景独立验证。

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

## 历史验证记录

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

在主机首页保存模型后点击「连接同花顺」。授权回到同一标签页后自动同步。服务端先调用 `promptAccountSelection`，再按账本类型调用 `queryStockPosition` 或 `queryFundAccount`。已有快照时重新打开只读本机，点击输入框中的持仓数更新。

持仓按账本分组保存，明确为零的持仓数量会被过滤。未知金额、时点和币种保留为空。所有来源账本读取完整后，用一笔数据库事务发布快照。上游错误或不完整时保留上次成功结果；并发同步在发布时校验快照版本，冲突返回 409。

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

## 2026-12-19 本机投资复盘验收

在独立 PostgreSQL 17 环境从 0016 升级至 0017 并重复迁移。先前的模拟同花顺快照仍可读取，替换为 CSV 后原快照进入历史。相同请求可重试，过期版本不能覆盖新记录。未指明同花顺时，研究工具无法用同步替换 CSV。

原生 Web 和常驻 Agent 在未配置云端模型的隔离环境通过 6 项 smoke。[HTTP 回归](../evals/local-review/run.mjs)完成 17 轮问答，验证单笔成本、备注、继续持有试算、缺估值、账户与币种、并发替换、清空后旧请求冲突和历史图表回读。Docker Compose 也从空数据卷完成迁移和启动。浏览器验收使用 ego lite 和合成数据，覆盖首页导入、刷新后追问与窄屏图表。

本轮未读取个人账户、未登录竞品，未联调真实同花顺 OAuth、DeepSeek 或 Ollama。浏览器手机视口与小程序构建不代表实体设备试用。


## 同花顺持仓单会话验收 · 2026-12-19

使用独立 PostgreSQL、生产版 Next.js、常驻 Agent 及 MCP SDK。验收时用模拟响应代替同花顺授权服务器、MCP 端点和 DeepSeek，在本机验证 PKCE 回调，浏览器从回调结果页继续自动同步。两个虚构账户的三项市值为 12,000、5,000 和 3,000 元。汇总与追问能核对 20,000 元及三项明细。询问收益率时说明缺少成交与现金流水。

ego lite 检查了桌面与 390px 视口、无效密钥、模型选择和切换、回调参数清理、空仓、同步中断、重新连接、刷新恢复草稿及对话。浏览器存储中未出现模拟密钥。同步不完整时仍可读取旧持仓。独立接口回归覆盖已有 CSV 快照保护。未用真实个人账户或付费模型完成新流程。

## 同花顺历史数据与本机问答验收 · 2026-12-27

使用已有只读授权，`pnpm ledger:tools` 列出 15 个工具，参数均标为必填字符串。此阶段累计接入上表的九个工具。目录中当时另外六个工具为 `queryDayProfitSummary`、`queryMonthCalendarSummary`、`queryFundHoldingReturns`、`queryFundFeeRate`、`queryFundConfirmNav` 和 `queryStockMarketRemark`。后续区间归因已接入其中的 `queryDayProfitSummary`。

- 实际读取 2026 年 11 月和 12 月，验证股票成交、资金变动、清仓、每日净值、当前持仓单位成本以及基金空流水。股票月初参考点可能跨周末。11 月无流水且无资金汇总的基金返回了 12 月的单个净值点，已排除并提示。非空基金流水和股票跨页通过合成样本验证，未取得相应的真实样本。
- 在隔离 PostgreSQL 17 中，生产构建的 Web 通过真实 MCP 同步 11 月，重复同步相同内容复用版本。常驻 Agent 经 Web 连续回答账户盈亏、流水、指定账户追问、资金变动、清仓和每日盈亏，回读六轮及各自的月份和版本。用原消息 ID 改月份返回 409。重启两个服务后可继续上一轮每日盈亏的账户筛选。本机复盘时拦截并检查 Agent 出站调用，未发现云模型请求。此项检查覆盖服务重启后的已完成对话，未演练强杀工作流。
- ego lite 使用隔离的模拟 MCP 和空仓快照，验证选择月份、同步、键盘提问、返回持仓、草稿隔离和刷新恢复，并检查 360px 与 375px 视口的输入区。未验证实体手机和真实 DeepSeek 计费请求。
- Node.js 24.22.3 与 pnpm 10.34.9 下，`pnpm verify` 在隔离数据库通过 238 项，未配置本机 Ollama 的真实取证测试跳过 1 项。Taro H5 入口 306 KiB，超过构建工具的 244 KiB 建议值。`pnpm smoke` 通过 8 项。没有改动日用账本库。

### 月度品种贡献、单笔查询和图表验收 · 2026-12-27

- 用已有只读授权核对 2026 年 11 月和 12 月。两个月的两组股票账户均返回品种金额、日历总额和逐日记录，未提供可核实的账户币种。11 月两组记录按两位小数核对一致。12 月一组品种小计与账户盈亏相差超过 0.01，日历总额及逐日记录能与账户核对。界面列出未解释差额，未推断具体原因。
- 使用临时 PostgreSQL 17、生产构建的 Web 和常驻 Agent。经真实 MCP 同步两个月，相同内容重试复用版本。每月测试 13 轮，包括六种基础查询与追问、品种贡献、盈利与亏损筛选、指定账户、流水编号和费用追问。改月份复用同一消息 ID 返回 409。重启两个进程，回读已存图表并继续追问上一笔的费用。最终文案调整后，使用隔离库内相同月报重跑两组对话及重启回读。检查 Agent 出站 fetch，未检测到对外请求。
- ego lite 中使用独立模拟账户验证空仓入口、月份同步、贡献图正负方向、只看亏损、按证券查流水、按编号看备注、刷新恢复图表并追问费用、切回持仓恢复草稿。检查 360 和 375 像素宽度下的图表，无横向溢出。此项使用模拟数据和浏览器视口，未使用实体手机。
- 最终运行 `pnpm verify` 通过 263 项，未配置 Ollama 的实机测试跳过 1 项，Taro H5 仍有 306 KiB 入口体积警告。`pnpm smoke` 通过 8 项。日常数据库未参与此次核对。
