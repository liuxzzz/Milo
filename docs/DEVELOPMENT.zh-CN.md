# Milo 开发与运行

Milo 为一位所有者保存投资原则、研究委托、持仓快照和历次投资判断。Web 提供桌面和手机界面，常驻 Agent 服务负责查询到期委托。两者共享本机 PostgreSQL 中的业务数据。[产品设计](MILO-PERSONAL-AGENT.zh-CN.md)

## 启动

使用 Docker Compose v2 可以直接运行整个应用。从仓库根目录执行以下命令。Compose 会启动 PostgreSQL，应用迁移，然后启动 Web 和 Agent。

```bash
docker compose up --build -d --wait
```

默认在主机的 `http://127.0.0.1:3000` 打开 Milo。运行 `docker compose down` 可停止本项目的容器，数据库和账本授权保存在 Docker 数据卷中。

开发源代码使用 Node.js 24.22.3、pnpm 10.34.9 和 Docker。开发模式与完整容器模式占用相同的默认端口，一次选择一种。

```bash
cp .env.example .env
pnpm install --frozen-lockfile
pnpm infra:up
pnpm db:migrate
pnpm dev
```

## 调试披露来源

安装依赖后，以下两个命令可以分别验证来源接入和离线计算。它们运行独立的 Mastra 工作流，输出到当前终端，不会创建委托或向个人业务库写入结果。

| 命令 | 输入 | 验证范围 |
| --- | --- | --- |
| `pnpm demo:follow-up` | 从中芯国际官网归档读取 2026 年第二、三季度的业绩 PDF | 在两个历史报告期运行同一个研究工作流，追踪一条示例复查问题。可在命令末尾传入自己的问题。该演示使用内存，无需个人数据库。 |
| `pnpm demo:smic` | 中芯国际官网的季度业绩目录和官方 PDF，执行时联网读取 | 发现公告、核对发行人及报告期间、从原文识别指标和页码。源站不可用、格式有变或指标证据不足会影响结果。 |
| `pnpm demo:filing` | 项目内从台积电 FY2025 年报附注 13 转录的数据 | 相同 SEC 研究工作流对固定输入复算两期余额差，依赖安装后可以断网运行。验证实时 SEC 数据需要另配联系信息并运行委托。 |

`GET /api/mandates` 返回 `enabledSources` 供界面展示已配置的来源。默认是 `["smic"]`，格式有效的 `SEC_USER_AGENT` 会将 `sec` 加入其中。`workerConfigured` 沿用旧版接口含义，只反映 SEC 联系信息是否已配置。服务健康由 `/health/live`、`/health/ready` 检查，单条委托的检查结果和失败状态由业务表记录。CI 的默认启动检查对应 `workerConfigured: false` 和 `enabledSources: ["smic"]`。

公开请求仅包含资料源所需的信息。SMIC 路径读取发行人官网目录、对应年份和公告文件。SEC 路径用公开 CIK 查询申报及财务数据，按要求发送 `SEC_USER_AGENT`。资料源能看到正常 HTTPS 请求的网络信息。用户的研究问题、投资原则、持仓和判断不会放入这些请求或发给云模型。已授权的同花顺连接单独处理本人账本读取所需的凭据和账本标识。

## 配置

| 配置项 | 作用 |
| --- | --- |
| `SEC_USER_AGENT` | 访问 SEC 的应用名称和运营者联系邮箱。留空时后台仍可领取中芯国际委托。设置后重建容器环境或重启原生服务，后台可领取两种来源的到期委托。 |
| `DATABASE_URL` | 原生开发模式的本机 PostgreSQL 地址。修改主机 PostgreSQL 端口时，一并调整连接串。 |
| `POSTGRES_DB`、`POSTGRES_USER`、`POSTGRES_PASSWORD`、`POSTGRES_PORT` | Compose 的初始数据库、账户和端口。已创建数据卷的账户信息由 PostgreSQL 管理。 |
| `MASTRA_SCHEMA` | Mastra 自己的运行数据，默认使用 `mastra`。Milo 的业务表使用 `milo`，迁移账本使用 `milo_migrations`。 |
| `PORT`、`AGENT_PORT` | Web 与 Agent 的主机端口，默认分别为 3000、4111。 |
| `MILO_OLLAMA_MODEL` | 主机原生 Agent 可以使用同机 Ollama 已安装的模型。Ollama 运行时需配置 `OLLAMA_NO_CLOUD=1`。默认 Compose 使用规则匹配和财务数值工具。 |
| `MILO_MOBILE_ORIGIN`、`MILO_MOBILE_OWNER` | Tailscale Serve 的 HTTPS 地址与所有者登录名。手机上的 Web 操作使用主机数据库。首次账本授权在主机完成。 |
| `MILO_LEDGER_AUTH_DIR` | 主机的私有账本凭据目录，默认使用 `~/.milo/ledger-auth`。Compose 使用 `ledger_auth` 数据卷。 |

主机配置、手机访问和本机模型命令见[中文使用说明](../README.zh-CN.md)。

## 工作区

| 模块 | 职责 |
| --- | --- |
| `apps/web` | Next.js 页面、所有者访问控制、账本只读授权、委托和判断 API。 |
| `apps/agent-service` | 进程健康检查、到期委托领取、退出处理。 |
| `packages/agent` | Mastra 工作流、财报数据的选取、可选的本机模型工具调用。 |
| `packages/connectors` | SEC 申报及 XBRL 数据、中芯国际官网季度业绩 PDF、同花顺投资记账本只读连接器。 |
| `packages/domain`、`packages/contracts` | 按账户及币种计算持仓集中度，共享 API 契约。 |
| `packages/db` | 交易事务、委托租约、披露去重、投资判断历史和 Drizzle 迁移。 |

业务委托用 `source` 和 `issuerId` 标识来源和公司。中芯国际使用 `smic` 与 `688981`，港股代码 00981 对应同一家发行人。SEC 使用 `sec` 与十位 CIK。迁移会把已保存的 CIK 标记为 SEC，同时保留旧游标、披露和个人判断。旧客户端仍可用 `cik` 字段创建 SEC 委托。SMIC 披露按季度和 PDF 内容摘要识别版本，SEC 继续按 accession 编号识别。

新增业务表时先修改 `packages/db/src/schema.ts`，运行 `pnpm db:generate` 并审查迁移，再用 `pnpm db:migrate` 更新开发库。[数据库说明](../packages/db/README.md) · [架构决策](ADR-001-MASTRA.zh-CN.md)

## 当前持仓导入

从首页的「导入当前持仓」连接同花顺投资记账本并授权只读访问。服务先读取授权账本目录，再加载股票和基金持仓。每次完成全部账本读取后，才替换本机快照。刷新页面读取上次成功的快照。来源未提供的币种、市值或数据时点在界面可见。[同花顺投资记账本](https://tzzb.10jqka.com.cn/pc/index.html#/mcpConnect)

## 验证

```bash
pnpm lint:doctor
pnpm verify
pnpm smoke
```

`pnpm verify` 包含格式、构建、类型与测试。`MILO_TEST_DATABASE_URL` 可指向独立空白测试库以启用 PostgreSQL 集成测试。`MILO_TEST_OLLAMA_MODEL` 可启用本机模型测试。`pnpm smoke` 检查运行中 Web 的健康端点和 Agent 的存活、就绪端点；也可通过 `SMOKE_WEB_URL` 与 `SMOKE_AGENT_URL` 指定测试实例。

验证个人使用时，可先创建一项跟踪委托，等待一份真实披露，打开原文核对结论，再记录自己的判断。真实账本字段、手机私网登录和实际设备安装需要使用者在自己的环境里验收。

2026-11-30 在独立的 Linux ARM64 Compose 安装上，从空库、未配置 SEC 联系信息的状态，通过 Web 创建中芯国际委托。后台自动读取官网季度 PDF，输出 2026 年三季度毛利率 29.9%、营收 3,190.0 百万美元、产能利用率 97.3%。另行读取同一 PDF 第 1、5 页核对本季和上季原始数值。通过 Web 两次提交同一判断请求后，历史中保留一条记录并链接该 PDF。四项 smoke 检查通过。[本次核对的季度原文](https://smic.cdn.shwebspace.com/uploads/6af574c6/ER_EN.pdf)

## 个人判断随下一份披露复查

`0006_decision_follow_up` 保存本次研究对应的判断版本。提交判断时省略复查问题会沿用当前问题，显式提交空字符串会结束额外复查。旧客户端可继续保存判断，历史记录可以保留空问题。两端同时编辑时，过期版本收到冲突提示，页面保留草稿。正在运行的检查遇到新判断会释放租约并重新领取，避免按已撤销的授权发布结果。

2026-11-30 的隔离验收从中芯国际真实二季报建立历史起点，通过手机视口保存一条判断，再恢复跟踪。常驻服务从官网读取三季报，同一份 PDF 支持原委托的毛利率与新增的产能利用率问题。两次修改和清空当前复查问题后，历史结果仍关联原判断和当时的两份资料。该过程使用历史资料演练一个跨季场景。48 项测试在 PostgreSQL 17 和本机 Ollama 环境下通过，另从已有数据的 0005 库实测升级至 0006。[手机视口的跨期复查](media/mobile-follow-up-live.png)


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
