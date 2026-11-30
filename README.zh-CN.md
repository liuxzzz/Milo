# Milo

[English](README.md) | **简体中文**

> 开源的个人投资 Agent。

把一个想长期核对的问题交给 Milo。比如「中芯国际这季的毛利率和产能利用率，跟上季相比有什么变化？」你的电脑会保存委托，定期检查公司的公开披露。手机和电脑都能打开财报原文、留下自己的判断，下次披露时再回看当时的依据。

这段 29 秒的回放里，投资者在中芯国际二季报旁留下「下次核对产能利用率」。三季报到来，Milo 找到第 5 页的两期数字：93.7% 和 97.3%。回放使用两份公开公告，压缩了跨季等待时间。[二季报原文](https://smic.cdn.shwebspace.com/uploads/6a7d7c4f/ER_EN.pdf) · [三季报第 5 页](https://smic.cdn.shwebspace.com/uploads/6af574c6/ER_EN.pdf#page=5)

[在电脑上启动 Milo](#创建第一条委托) · [用手机连接这台电脑](#在手机上使用)

<img src="docs/media/smic-follow-up-demo.gif" width="320" alt="手机视口中的中芯国际委托。三季报毛利率、基于二季报确认的判断和本期产能利用率复查结果各自标出依据。" />

## 创建第一条委托

**当前版本**。启动 Docker，随后在 GitHub 选择 **Code → Download ZIP**，解压后进入含有 `compose.yaml` 的目录，运行：

```bash
docker compose up --build -d --wait
```

[在这台电脑上打开源码版](http://localhost:3000)

1. 在首页写下自己的投资问题，或点「示例问题」选一个起点。点「用这个问题新建委托」，核对公司、问题和每天或每周的检查频率，点「保存委托」后开始跟踪。查询中芯国际官网的季度业绩公告无需凭据。
2. 保持主机运行，等待首次检查。在结果里打开原始 PDF，对照页码和两期数字，再点「记录我的判断」写下结论。还可以补一句「以后也帮我核对产能利用率」。下一次收到发布日期更晚的披露时，Milo 会列出你当时的判断，用新资料单独核对这条问题。
3. 需要按自己的习惯研究时，在「我的投资原则」保存投资期限和标准。创建委托时可直接点名指标，也可交代「按我的投资原则核对」。委托可随时暂停或结束。

用当前源码版打开首页的「披露收件箱」，可以一起查收各项委托的结果。展开一条披露，核对当时的问题和原文，再决定是否标为已阅。手机与电脑共用阅读状态。升级前的报告可在「全部」里找到，也可以手动放回待阅。

如果检查失败，Milo 会安排在 15 分钟后再试。主机运行时，后台会处理到期的检查。也可以在委托卡片上点「立即重试」，提前检查。检查成功后，卡片会显示这次新收录了几份披露。换台设备打开，同样能看到结果。

**v0.1.0 试用包（Apple Silicon Mac）**。启动 Docker Desktop，下载并完整解压试用包，在解压目录执行 `./Start-Milo.command` 加载随包镜像。用 `./Stop-Milo.command` 可以停止试用并保留数据。[下载 v0.1.0 试用包](https://github.com/liuxzzz/Milo/releases/download/v0.1.0/Milo-v0.1.0-Apple-Silicon.tar.gz) · [发行说明与校验值](https://github.com/liuxzzz/Milo/releases/tag/v0.1.0) · [在这台电脑上打开试用版](http://localhost:3330)

v0.1.0 试用包可能用环比数字回答同比问题。要从首页的问题创建委托、逐项核对利润和经营现金流、确认比较期间或使用披露收件箱，请使用上面的当前源码版。

只看了演示、启动遇到问题，或已经试了自己的研究问题？选一下你试到哪一步就可以提交。[在 GitHub 反馈试用进度](https://github.com/liuxzzz/Milo/issues/new?template=investment-workflow.yml)

如果你已经有自己的判断，可以先在「我的投资理由」选择公司，写下为什么愿意持有它，以及哪一个问题值得复查。保存后可用这个问题新建跟踪委托。每份新收录的公告都会保留收录时你写下的那一版。再次打开「选择公司」，可以找回先前写过理由的公司，包括自己填写 CIK 的公司。[查看手机上的财报和当时的投资理由](docs/media/mobile-investment-thesis.png)

| 披露来源 | 支持范围 | 启用方式 |
| --- | --- | --- |
| 中芯国际投资者关系官网 | 中芯国际的季度业绩公告。Milo 从 PDF 核对营收、合并本期净利润、经营活动现金流量净额、毛利率和产能利用率，按所问期间比较，并注明缺少的同期数值。 | 默认可用。[中芯国际季度业绩](https://www.smics.com/en/site/company_financialSummary) |
| 美国 SEC | 台积电、英伟达、苹果等在 SEC 披露的发行人。选择列表中的公司或填写 CIK，按问题检查申报目录及可用的 XBRL 财务数据。 | 在本机 `.env` 中填写 `SEC_USER_AGENT`，包含应用名称和可联系的邮箱。用原先的启动命令应用配置，原生开发模式则重启服务。 |

可选的同花顺只读连接用于导入当前持仓，按账本和币种查看集中度。点持仓行的「发起跟踪」即可新建委托。核对预选公司，或手动选择实际发布公告的公司，再填写问题和频率并保存。委托请求只携带披露来源、公司标识、问题、频率和用于重试去重的请求编号。首次授权在主机上完成，真实账户的首次导入仍待用户验收。

## 在终端体验研究流程

安装开发依赖后可以运行以下示例，均无需账本账号、数据库和模型。

| 命令 | 数据来源与结果 |
| --- | --- |
| `pnpm demo:follow-up` | 联网读取中芯国际 2026 年第二、三季度原始公告。用二季报核对毛利率，模拟用户留下复查问题，再从三季报核对产能利用率。 |
| `pnpm demo:smic` | 联网读取中芯国际最新季度公告，默认核对毛利率与产能利用率环比。运行 `pnpm demo:smic "经营现金流同比怎么变了？"` 可以查看同比结果及其依据。 |
| `pnpm demo:filing` | 回放台积电 2025 年报中已转录的历史数字。依赖装好后可离线运行。附注 13 第 F-35 页显示，年末库存同比增加 2.407 亿新台币，约 0.08%。[台积电 2025 年报](https://www.sec.gov/Archives/edgar/data/1046179/000162828026025362/tsm-20251231.htm) |

例如，问「中芯国际这季的营收、净利润和经营现金流，和上季比怎么变了？」2026 年三季度营收环比增长 6.14%，合并本期净利润从 733.219 降至 650.925 百万美元，经营活动现金流量净额从 2,522.116 降至 1,182.208 百万美元。点开结果中的页码可以逐项核实。[经营业绩，第 4 页](https://smic.cdn.shwebspace.com/uploads/6af574c6/ER_EN.pdf#page=4) · [现金流，第 8 页](https://smic.cdn.shwebspace.com/uploads/6af574c6/ER_EN.pdf#page=8)

三季报的现金流表只列本季和上季。如果问「经营现金流同比怎么变了？」，Milo 会再从官网归档读取上年同季公告。2025 年三季度经营现金流为 941.112 百万美元，2026 年三季度比它增加 241.096 百万美元，增幅为 25.62%。两份公告的第 8 页可以分别核对这两个季度的金额。若缺少可比数值，结果会标明无法核实的比较期间。[2026 年三季报现金流](https://smic.cdn.shwebspace.com/uploads/6af574c6/ER_EN.pdf#page=8) · [2025 年三季报现金流](https://smic.cdn.shwebspace.com/uploads/6915b489/ER_EN.pdf#page=8)

要核对自己的解释，可以把「产能利用率上升是否带动毛利率改善？」保存为中芯国际委托，也可以运行 `pnpm demo:smic "产能利用率上升是否带动毛利率改善？"`。2026 年三季度，公司在第 4 页把毛利率环比上升归因于利用率提高和产品组合变化。二季度的利用率也上升了，公司对当季毛利率的解释却是平均售价提高和产品组合变化。工作区结果中的页码链接可打开相应公告页。实时命令使用运行时官网公布的最新季度，已保存的历史结果保留收录时的内容。[三季报第 4 页](https://smic.cdn.shwebspace.com/uploads/6af574c6/ER_EN.pdf#page=4) · [二季报第 4 页](https://smic.cdn.shwebspace.com/uploads/6a7d7c4f/ER_EN.pdf#page=4)

公开资料源收到公司或公开文档的查询请求，SEC 还会收到配置的联系信息。持仓、研究问题、投资原则和判断记录在主机上处理。启用模型时，推理使用本机 Ollama 服务。

<details><summary>查看台积电历史财报回放的手机界面</summary>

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
- [架构决策：采用 Mastra](docs/ADR-001-MASTRA.zh-CN.md)

## 开源许可

Milo 采用 GNU Affero 通用公共许可证第 3 版（`AGPL-3.0-only`）。如果你修改 Milo，并让用户通过网络使用修改版，你须向这些用户提供获取对应源代码的方式。详见[许可证全文](LICENSE)和[第三方组件声明](apps/web/THIRD_PARTY_NOTICES.md)。
