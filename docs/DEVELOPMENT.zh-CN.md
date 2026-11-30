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

需要观察一次离线研究时，可以在安装依赖后运行 `pnpm demo:filing`。回放读取公开年报转录样本，不会写入个人工作区。

## 配置

| 配置项 | 作用 |
| --- | --- |
| `SEC_USER_AGENT` | 研究服务查询 SEC 披露使用的应用名称和运营者联系邮箱。配置有效并重启服务后，开始检查到期委托。 |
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
| `packages/connectors` | SEC 公开披露及同花顺投资记账本只读连接器。 |
| `packages/domain`、`packages/contracts` | 按账户及币种计算持仓集中度，共享 API 契约。 |
| `packages/db` | 交易事务、委托租约、披露去重、投资判断历史和 Drizzle 迁移。 |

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
