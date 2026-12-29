# Milo v0.2.0 后的技术治理

2026-12-29，基线为 `fb0050b`。本文记录源码工作区的变更和本机验收。已公开的 v0.2.0 试用包仍使用原有流程。本轮没有新增或改写数据库迁移。

## 检查范围

按 Web、独立 Taro 客户端、Agent 服务和共享包的入口追踪静态导入、动态导入和再导出，检查重复实现、长函数和仅被测试引用的模块。人工复核首页、复盘、私有数据读写、后台任务及启停路径。另查迁移、构建和试用脚本。静态扫描不能覆盖所有运行时分支。

| 指标 | 基线 | 本轮 |
| --- | ---: | ---: |
| TS、TSX、JS、MJS、CSS 文件 | 534 | 536 |
| 非测试行数 | 71,105 | 66,676 |
| 测试行数 | 49,469 | 50,279 |
| 无产品入口和测试引用的旧 Web 组件 | 16 | 0 |
| 直接依赖 `ths-review.ts` 的非测试文件 | 23 | 6 |

行数按 Git 可见且存在的文件统计，含本轮新增文件、注释和空行，文件名含 `.test.` 的归入测试。删除的 16 个组件合计 4,119 行，包括旧持仓、委托、披露、持有理由和复盘页面，移除了仅供旧组件使用的 `motion` 直接依赖。仍由测试使用的 `chat-preference-command.ts` 和 `test-migrations.ts` 保留。

## 前端

- [首页](../apps/web/src/components/assistant-ui/workspace-shell.tsx)在没有模型配置时直接进入本机流程。已有同花顺快照可直接使用持仓分布，只有月报时恢复已选月份或最近一期。没有数据时保留连接和同步入口。授权后手动同步，已有 CSV 时仍需确认替换。保存模型设置后仍留在当前复盘。
- [对话](../apps/web/src/components/assistant-ui/thread.tsx)按需加载，常用入口集中在输入框下方。个人记忆和定期复盘用同一套入口处理按钮和文字指令，保留确认、取消、键盘焦点和本机或云端发送提示。慢请求完成后再轮询，避免持续丢弃结果。
- [月报](../apps/web/src/components/assistant-ui/history-dialog.tsx)使用月份选择和已存月份下拉，只保留综合复盘、操作习惯和资产变动三个快捷问题。区间补齐和补充行情仍可使用。[持仓图](../apps/web/src/components/assistant-ui/review-allocation.tsx)省去正文已有的标题、统计和时间，只有存在多项选择时才显示相应筛选或翻页。点击选中行可返回分布。
- 独立 H5 使用一层导航。将 [Taro 请求](../apps/client/src/api.ts)和[业务接口](../apps/client/src/workspace-api.ts)分开，修复分页参数、公司持有理由、历史会话和重试范围。核对已读状态和对话回执，只在打开历史时读取对话目录。生产 Web 的 `/` 仍是单会话。

## 后端

- [Web 请求读取](../apps/web/src/server/request-body.ts)统一按字节限制 JSON，校验媒体类型和 UTF-8，处理错误分块、中断和取消。先鉴权，再读取内容。研究类写入上限为 32 KiB，其他接口保留各自限制。[Agent 地址](../apps/web/src/server/agent-client/endpoint.ts)仅允许本机和指定 Compose 服务。
- [持仓仓库](../packages/db/src/ledger-repository.ts)在 PostgreSQL 内聚合数量。状态查询只取来源、时间和数量，版本检查仅取元信息。只取当前快照时省去历史查询和额外事务。保留快照替换锁、版本检查、已同步空仓和从未导入的区别。
- [聊天契约](../packages/contracts/src/chat.ts)与[会话契约](../packages/contracts/src/conversations.ts)共用范围和图表校验，保留各自的请求、回执和持久化限制。[复盘提问解析](../packages/agent/src/workflows/review-query.ts)统一处理账户、证券、市场和翻页，直接供多个工作流使用。
- [HTTP 请求](../apps/agent-service/src/request.ts)、[对话编排](../apps/agent-service/src/chat-service.ts)和[关停](../apps/agent-service/src/shutdown.ts)分开。委托、定期复盘、月报补齐共用[轮询逻辑](../apps/agent-service/src/polling-worker.ts)，各自保留间隔和失败重试策略。单个队列不会重叠执行。关停时等待进行中的操作结束再释放资源。领取委托期间收到停止信号会按租约结束该次检查。
- Mastra [生命周期](../packages/agent/src/runtime.ts)和[存储](../packages/agent/src/storage.ts)独立维护。并发启动共享一次初始化，启动失败可重试。停止后，迟到的就绪检查不能把服务重新标成可用。业务写入仍由业务数据库事务负责。
- [容器构建](../Dockerfile)单独打包 Agent。原来的 `deploy --legacy` 在安装后再次访问 npm，现场遇到一次连接重置。改为按共享锁文件和已填充的 pnpm 缓存部署，在打包步骤禁用网络。Web 构建不再等待这一步。Agent 服务包只收录 `dist` 和包元数据，保留数据库包的迁移文件。开发时的工作区链接不变。

## 本机验收

使用 Node.js 24.22.3、pnpm 10.34.9、隔离 PostgreSQL 17、生产构建的 Web 与常驻 Agent。测试数据为合成记录。桌面和窄屏使用 ego lite 验证。

| 场景 | 结果 |
| --- | --- |
| 空库、无密钥的欢迎页 | 浏览器已解码的 JS 资源合计从 1,758,341 降至 916,193 字节，减少 47.9%。只统计欢迎页，进入对话后按需加载其他代码。该数值不表示网络流量或耗时 |
| 12 份月报，1099 × 919 视口 | 弹窗内按钮从 22 个减至 6 个，内容高度与可视高度从 1064 / 826 变为 426 / 426 像素。切月后草稿可恢复 |
| 手机模拟与本机复盘 | 320 × 640、360 × 780 检查横向溢出和按钮可点击性。核对多账户、多币种、翻页和返回。合成持仓从 56% 试算至 30%，目标市值 3,000，留存现金 2,600。取消个人记忆、周报及财报委托后未新增相应记录 |
| 独立 H5 | 本机代理连接 Web，7 条披露和 22 家公司均可翻页。已读、未读切换，最新持有理由、2 项持仓摘要、发送本机问题、历史与新对话通过 |
| HTTP 异常输入 | 7 个写接口共 28 次请求，超限、非 JSON、损坏 JSON、非法 UTF-8 分别返回 413、415、400、400。原来 5 个研究接口对这四类输入均返回 400 |
| 全仓与运行服务 | `pnpm verify` 通过 1,223 项，跳过 2 项，失败 0 项。`pnpm smoke` 通过 12 项。正常关停后重启，抽查的会话 10 轮回答全部可读 |
| 隔离 Docker Compose | Agent 打包复用 294 个安装项，下载 0 项。空库执行 25 项既有迁移。已有数据卷重建、空库启动和服务重启均通过 12 项冒烟检查。17 轮对话均有回答，消息编号、持仓摘要、个人记忆和持有理由与重启前一致。过期版本写入返回 409，同一请求重复保存持有理由只产生一版 |
| 兼容性 | 独立空库执行 CSV 回归，10 组检查通过，回读 17 轮对话，覆盖并发替换、重复导入、超卖、清空与持仓保护。试用启动脚本 19 项测试通过 |

### 复验

按[开发说明](DEVELOPMENT.zh-CN.md#环境与启动)准备依赖。为 `MILO_TEST_DATABASE_URL` 指定独立测试库。冒烟检查使用已启动的隔离栈，非默认端口通过 `SMOKE_WEB_URL`、`SMOKE_AGENT_URL` 设置。

```sh
pnpm lint:doctor
pnpm verify
pnpm smoke
python3 -B -m unittest discover -s scripts -p 'test_trial_launcher.py'
```

[CSV 回归](../evals/README.md#local-portfolio-review)会写入合成持仓与对话。仅在另一套刚迁移的空白隔离栈运行 `node evals/local-review/run.mjs --isolated "$SMOKE_WEB_URL"`。端口应指向该空白栈。

### 未覆盖与剩余问题

- 没有接入真实同花顺账户或调用 DeepSeek。模型设置使用模拟模型列表，验证了保存、刷新与主动切换。两项 Ollama 实测因没有配置本机模型跳过。公开披露验证包括台积电历史摘录和中芯国际公开公告追问回放，未做长期定时跟踪。
- 微信小程序只验证构建，未验证私有工作区鉴权或实体手机。独立 H5 的 262 KiB 分块和 305 KiB 入口仍超过 webpack 的 244 KiB 建议值。
- 只有 Agent 最后的打包步骤强制断网，首次拉取基础镜像及依赖需要网络。Linux ARM64 实测，镜像内的第三方包版本组合从 286 个增至 289 个。共享锁文件为 `@modelcontextprotocol/ext-apps` 提供 React、React DOM 和 scheduler。全部版本均可在根锁文件中找到。
- 正常关停和重启已验证。强制中断恢复、安装包升级及对外发布需要单独验收。
