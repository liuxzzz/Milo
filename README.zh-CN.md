# Milo

[English](README.md) | **简体中文**

> 开源的个人投资 Agent。

把一个长期投资判断交给 Milo。比如「帮我跟踪台积电的库存，下次披露时核对有没有改善」。Milo 在自己的电脑上保存委托，定期检查公司披露，把发现和可核对的原文留给你。手机和电脑可以查看同一份研究记录。

## 第一次使用

1. 按下方步骤启动服务，在首页创建跟踪委托。选择台积电或输入其他 SEC 发行人的 CIK，写下你关心的问题，选择每天或每周检查。
2. 在本机 `.env` 中填写 `SEC_USER_AGENT`，包括应用名称及可联系的邮箱，重启服务。电脑运行期间，后台检查到期委托；回来后可查看证据、暂停或结束。
3. 想核对自己的组合时，在主机上只读连接同花顺投资记账本，再按账本和币种查看持仓。首次真实账户导入仍待用户验收。

**公开财报示例**　台积电 2025 年报附注 13 显示，年末库存同比仅升约 0.08%，其中制成品减少、在制品增加。要回答「库存有没有改善」，还要结合周转情况。可在 F-35 核对两个年度的原始数据。[台积电 2025 年报](https://www.sec.gov/Archives/edgar/data/1046179/000162828026025362/tsm-20251231.htm)

安装依赖后，运行 `pnpm demo:filing` 即可通过同一条 Mastra 工作流回放这份公开年报。回放使用从原表转录的历史数字，无需数据库、账本账号、模型或 SEC 联系方式。

当前持续跟踪覆盖在美国 SEC 披露的发行人；明确区分公开文件线索与得到数字支持的结论。自由对话输入支持本地草稿。产品目标和移动端设计见[个人投资委托](docs/MILO-PERSONAL-AGENT.zh-CN.md)。

把研究期限和标准写入「我的投资原则」。创建委托时可以点名指标，也可以交代「按我的投资原则核对」。每份披露旁边可以记录自己的判断和依据，再次确认时会保留旧版本。

<details><summary>查看手机界面的历史财报回放</summary>

![台积电库存委托的公开年报回放，含原文与个人判断入口](docs/media/mobile-filing-replay.png)

</details>

## 技术方案

Next.js 为手机和电脑提供同一套界面。PostgreSQL 保存投资原则、委托、披露和用户历次确认的判断。常驻 Node.js 服务用 Mastra 执行研究任务。可选本机 Ollama 模型通过工具读取证据，程序校验引用并计算数值。[架构决策](docs/ADR-001-MASTRA.zh-CN.md) · [Web 组件](apps/web/README.md)

要启用本机模型，可在运行 Ollama 的主机设置 `OLLAMA_NO_CLOUD=1` 后启动服务，执行 `ollama pull qwen2.5:1.5b`，并在同机运行的 Milo Agent 配置 `MILO_OLLAMA_MODEL=qwen2.5:1.5b`。Milo 每次发送模型请求前会核对云端推理已关闭。默认 Compose 安装使用规则和财务证据；主机 Ollama 集成使用下面的本地开发启动方式。

## 本地开发

使用 `.node-version` 指定的 **Node.js 24.22.3** 和 `packageManager` 指定的 **pnpm 10.34.9**，并启动 Docker。

```bash
cp .env.example .env
pnpm install
pnpm infra:up
pnpm db:migrate
pnpm dev
```

Agent 服务默认运行在 `127.0.0.1:4111`，仅提供健康检查。首页对话框中的持仓导入可独立运行。[打开 Milo](http://localhost:3000)

只安装 Docker 的用户可从仓库根目录直接运行完整容器栈。Compose 先建好业务表，再启动 Web 和 Agent 服务。

```bash
docker compose up --build -d --wait
```

两种模式共用默认端口，请选择一种运行。查看首页和编辑草稿无需模型密钥或账本凭据。

## 在手机上使用

主机和手机登录同一个人的 Tailscale。先在电脑上完成账本授权。在主机本地的 `.env` 设置 `MILO_MOBILE_ORIGIN=https://你的主机名.你的网络.ts.net` 和 `MILO_MOBILE_OWNER=你的Tailscale登录名`。重启 Milo，再运行 `tailscale serve --bg http://127.0.0.1:3000`。用手机打开该 HTTPS 地址，可以添加到主屏幕。使用自定义端口时替换 3000。Web 仅监听回环地址，Serve 为受信任的私网代理。手机离线时要等重新连上主机再查看或修改委托。[Tailscale Serve](https://tailscale.com/docs/features/tailscale-serve)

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

## 项目规划

- [个人投资委托与技术方案](docs/MILO-PERSONAL-AGENT.zh-CN.md)
- [架构决策：采用 Mastra](docs/ADR-001-MASTRA.zh-CN.md)

## 开源许可

Milo 采用 GNU Affero 通用公共许可证第 3 版（`AGPL-3.0-only`）。如果你修改 Milo，并让用户通过网络使用修改版，你须向这些用户提供获取对应源代码的方式。详见[许可证全文](LICENSE)和[第三方组件声明](apps/web/THIRD_PARTY_NOTICES.md)。
