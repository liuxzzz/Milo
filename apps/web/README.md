# Milo Web 组件

未配置模型时，首页直接使用本机复盘。已有同花顺持仓快照时，直接进入本机分布或当前标签页选择的复盘月份。没有快照、只有 CSV 或持仓状态读取失败时，[入口组件](src/components/assistant-ui/workspace-shell.tsx)读取本机月报目录，优先恢复仍在目录里的已选月份，否则打开最近一期。空目录保留连接入口，读取失败可以单独重试。已配置模型且尚未选择本机模式时，可从连接页点「在本机复盘」进入已有月报。

同花顺持仓以来源和导入时间为准，已同步的空仓也可进入持仓分布。仅有月报时，输入框旁的「持仓设置」提供连接或手动同步入口。持仓问答还需要配置模型。点击「设置 DeepSeek」可打开模型表单。点「验证密钥」后选择模型并保存，已有的本机复盘继续保留。确认切到持仓问答时再点「切回 DeepSeek」。页面通过同源 `/api/model` 连接常驻 Agent，读取设置时只返回可用模型与当前选择。密钥不会写入浏览器存储。

`use-ledger.ts` 负责一次性处理授权结果。在本机复盘模式，授权后需点「同步持仓」才能导入。持仓问答模式默认在授权返回后自动导入。已有 CSV 时两种模式都要明确确认替换。已同步的用户直接进入 assistant-ui 单会话。桌面和手机共用同一页面，首次授权和密钥设置限主机操作。

持仓问答时浏览器向 `POST /api/conversations/[id]/messages` 发送 `id`、`question`、`after` 和 `holdingsOnly: true`。Web 按机主身份校验请求和历史版本。仅持仓问答的近期上下文会随本轮问题发送。账户序号及所需持仓数据会传给 DeepSeek。对话保存在主机 PostgreSQL，未发送的提问按标签页暂存。详见[开发说明](../../docs/DEVELOPMENT.zh-CN.md)。

输入框下的「持仓分布」直接查询最新快照，无需先选月份。消息使用 `local: true` 和 `allocation: true`，不带 `historyMonth`。浏览器单独保存这个模式的草稿，重试沿用原消息编号。服务端只传本轮问题和上一轮的 `review` 范围，不向模型发送分布问答。

[持仓分布组件](src/components/assistant-ui/review-allocation.tsx)使用当轮的 `allocationChart` 回放。有多个账户或币种时，最新一轮显示对应筛选器。每页最多 6 项，多页才显示翻页操作。点 H 编号所在行查看详情，再点一次返回分布。旧图只读。未知币种组的 `byAccount` 记录各账户的持仓条数，按原序展示各行，不合并同码记录。详见[持仓分布验收](../../docs/DEVELOPMENT.zh-CN.md#持仓分布验收--2026-12-27)。

在分布图点击「持仓财报」或输入同名问题，按 `F1` 等编号选公司。选中持仓 `H1` 后也可点「H1 的财报」，再用「返回分布」回到原图。仅自动匹配同花顺股票持仓中的中芯国际、台积电、英伟达和苹果，跳过基金、CSV 持仓和无法确认公司的记录。

[持仓财报卡片](src/components/assistant-ui/review-holding-filings.tsx)按当轮 `holdingFilings` 回放，`review.kind` 为 `holding-filings`。仅持仓分布模式的最新回答可继续提问，旧回答只读。`detail` 每页最多 3 项委托，每项默认显示本机最新披露。点「查看历史披露」或按本页编号问「第2项委托的历史披露」，切换到 `archive`，每页最多 3 份。展开「核对结果与原文」可查当时的问题、持有理由、原文与本人对这份披露的最新判断。

同一委托的披露按披露日期降序，同日按收录时间降序，缺收录时间的排在当天末尾，仍相同则按披露编号降序。委托列表取这个顺序的第一份。`review.pageIds` 保存原页委托 ID，`review.archive` 单独记录历史翻页位置。「返回委托列表」回到原页。旧会话缺少委托 ID 或委托列表已变化时，请先问「刷新财报」。历史翻页遇到披露更新时，问「刷新历史披露」回到该委托的历史首页。两种刷新都只读本机记录，不触发联网检查。

点「新建委托」会打开[委托表单](src/components/assistant-ui/holding-mandate-dialog.tsx)，确认公司、问题和频率后点「保存委托」才会提交到 `POST /api/mandates`。

[个人记忆](src/components/assistant-ui/memory-dialog.tsx)可从欢迎页或对话输入框下方打开。聊天里可逐次输入「记住我的投资目标是十年后退休」「把风险偏好改成单账户最大回撤不超过 15%」「记住我的投资期限是5年」「M1 改成关注毛利率」「忘记第1条原则」或「清空个人记忆」。命中本机规则时只打开弹窗，明确的单项操作会预填，点「确认保存」或「确认删除」才写入。识别到的指令不写入对话或发给 DeepSeek。规则无法覆盖所有输入，持仓问答中未识别的内容可能发给 DeepSeek，敏感内容请直接用弹窗填写。

[个人记忆请求](src/components/assistant-ui/personal-memory-api.ts)通过 `GET` 和 `PUT /api/investment-profile` 读写本机投资目标、期限、风险偏好和原则，原则按非空行从 `M1` 编号。写入携带 `expectedRevision`，冲突后「载入最新版」会替换草稿。清空时提交 `profile: null`，仍返回新版本，已有委托、持有理由、判断、对话和备份保留。

目标和风险偏好各限单行 240 字。只有明确的单账户回撤上限会用于「综合复盘」，原文不写入回答。详见[个人记忆](../../docs/DEVELOPMENT.zh-CN.md#个人记忆)。

单独保存「单只持仓占比不超过 20%」后可点「核对持仓」。`POST /api/investment-profile/check` 只提交 `expectedRevision` 和从 1 开始的 `number`。主机重读原则和最近同步的同花顺持仓，按全部账户同币种股票和基金总市值计算，不含现金。严格超过才算超限，数据不足时显示「无法核对」。

新建委托时，选好公司并留空问题，可点「按我的投资原则核对最新披露」。表单与 Agent 共用[指标匹配规则](../../packages/domain/src/filing-interests.ts)，按来源预览当前原则匹配的指标。只写「先看现金流」时口径不明确，可改为「先看经营现金流」。换公司会清除自动填入的内容，手写的问题保留。每次检查重新读取原则，问题中明确指定的指标优先。

「本机复盘」通过同源 `/api/ledger/history` 获取已存月份或同步一个月。下拉列表只列已存月份。选中已存月份后，可直接查看综合复盘、操作习惯或资产变动，也可点「本机提问」仅切换月份。消息使用 `local: true` 和 `historyMonth`，与持仓问答共用时间线，草稿和追问按模式及月份分开。主机读取所选月报，跳过模型和 CSV 复盘。空仓也能查看月报。月度回答的 `charts` 与正文保存在同一轮。`ReviewFigures` 只为带月份的回答呈现贡献图，重新打开对话时不按最新账本重算历史图表。

[按区间补齐月报](src/components/assistant-ui/history-range.tsx)可从首份月报或已有复盘进入。[进度请求](src/components/assistant-ui/history-range-api.ts)使用同源 `/api/ledger/history/sync`，只传月份范围、版本、任务编号和确认信息。打开时读取当前任务，等待或同步中每 4 秒回读。停止需二次确认，确认期间暂停轮询。操作后以回读为准，发生冲突或结果不明确时须重新读取。返回月份选择会刷新目录，保留输入草稿。详见[服务与恢复流程](../../docs/DEVELOPMENT.zh-CN.md#按区间补齐月报)。

选已同步的月份，点「操作习惯」在本机查询，保留输入草稿。[操作习惯卡片](src/components/assistant-ui/review-habits.tsx)按当轮 `habits` 回放，`review.kind` 为 `habits`。可切换交易风格、交易频率、反复交易、同日双向和原则偏差。「交易风格」按从新到旧的月份列出买卖笔数占比。问「分析过去一年的交易风格」可回看滚动一年。点 `G1` 查分组流水，再点 `E1` 查原月报费用和备注，点「返回操作习惯」回到原分组页。仅所选月的最新回答可追问，月报或个人记忆更新后需重新查询。

在「本机复盘」展开[补充交易前行情](src/components/assistant-ui/trade-prices.tsx)，用 `GET /api/ledger/trade-prices?month=YYYY-MM` 读取模板标识。不带月份返回本机已存行情。文件在浏览器预览，确认时以 `PUT` 提交原文、预期版本和显式确认标记。空值清空，保留新版本。保存冲突或回包不符时必须重新载入。选择「操作习惯」中的「追涨杀跌」按分组查看达到 3% 的操作、其他可比记录和缺口。只有这个视图要求 `priceRevision`，变更后禁止沿用旧页和编号。

在「个人记忆」逐条保存[交易原则](../../packages/domain/src/ths-habits.ts)，例如「每日交易不超过3笔」「每月交易不超过10笔」或「同一证券同日不双向交易」。笔数上限只核对全部账户合计，同日双向按同一账户、同一代码识别。报告只按生成时保存的原则回看，无法确定交易当时的原则。交易明细和核对结果不发给 DeepSeek。

[定期复盘](src/components/assistant-ui/periodic-dialog.tsx)可从欢迎页或对话输入框下方打开。每日、每周、每月计划默认关闭，聊天指令只预填，分别确认后才启停。按北京时间，每日 09:00 复盘前一日，每周一 09:00 复盘上周，每月 1 日 09:00 复盘上个自然月。可选「全部提醒」或「仅原则偏差」。[首页铃铛](src/components/assistant-ui/periodic-inbox.tsx)只轮询未读数量，提醒仅在 Milo 内显示。

两种提醒都包含待补同步的月份。点「打开月报同步」手动补齐。[报告详情](src/components/assistant-ui/periodic-report.tsx)保留生成时的核对结果和月报来源。继续查收益归因、交易频率或原则偏差时，沿用原日期区间，按最新本机记录和原则重新提问。

[持仓变化提醒](src/components/assistant-ui/holding-watch.tsx)默认关闭。首页铃铛轮询报告和持仓提醒的未读总数，弹窗分开列出。直接说「开启持仓变化提醒」只预填确认。GET `/api/periodic-reviews/holdings` 可用 `before` 查询旧页，PUT 显式确认并核对设置版本，PATCH 仅按提醒 ID 标记已读。待核对时首页提醒列表会刷新。

「盈亏日历」一次展示本机已同步的一个月。每周从周一开始，每页最多两个账户，可问「下一页」或「上一页」。`review.calendar` 保存实际查询月份、月报版本、本页账户序号和可选的最高盈利或最大亏损筛选。`calendars` 随回答保存，按账户记录截止日期、币种、每日金额、原始流水条数和核对状态。各账户只统计已知日盈亏，缺失不补零，并列日期全部保留。账户日盈亏、同花顺日历金额和品种小计不一致时单独提示。

输入框的 `historyMonth` 决定追问上下文。即使问的是「11月的盈亏日历」，输入框也可以保留原先选择的月份。有记录的日期可展开查看详情，原始条数包含当天各类账本流水。只有最新一轮回答是日历，且输入框仍在同一复盘月份时，才能通过按钮查单日归因或证券交易流水。按钮按账户序号和完整日期生成本机提问，例如「账户1 2026-12-03 的收益归因」。历史日历仍可展开。详见[盈亏日历验收](../../docs/DEVELOPMENT.zh-CN.md#盈亏日历验收--2026-12-27)。

「收益曲线与最大回撤」按账户展示本机已同步的净值记录。`review.curve` 保存起止日期、月报版本和本页账户序号。`curves` 随回答保存原始净值指数、累计收益率、回撤幅度和峰值、谷底、恢复日期。至少需要两条正净值记录。缺少区间前参考点时，从区间内首条记录起算。跨月时，前一个月最后一条净值与次月期初参考点必须同日。基准变化时按该日净值比值换算。

可以从「最近三个月的收益曲线」追问「账户1最大回撤是多少」。最新一轮曲线回答在原复盘月份可通过按钮查回撤期间的归因、交易流水和谷底当天的盈亏日历。归因和流水从峰值日次日查到谷底日，包含谷底当天。`review.curveOrigin` 保留原查询范围、月报版本和账户序号，供「返回曲线」使用。详见[收益曲线与最大回撤验收](../../docs/DEVELOPMENT.zh-CN.md#收益曲线与最大回撤验收--2026-12-27)。

区间归因沿用输入框当前的 `historyMonth`，它决定草稿、对话上下文和初始账户序号。实际起止日期和相关月报版本保存在 `review.period`。对话中可以从「这周主要赚在哪？」追问「上周呢？」，无需更换输入框月份。消息标题区分单日归因与区间归因，正文标明实际日期。聊天组件只接收展示标签和当轮图表。

两期比较将前期和后期的起止日期、月份版本、筛选及本页编号保存在 `review.comparison`。消息标题区分「两期盈亏」与「两期仓位」。`ReviewFigures` 用 `periods` 显示两段日期，每项的 `previous` 与 `amount` 共用零线和刻度。按 `B1` 等编号追问时，由 Agent 重新核对原列表与月报版本。旧版单期图表仍可回看。

「多期盈亏 · N 期」支持 3–12 个互不重叠的区间。`review.trend` 保存按日期升序排列的区间、月报版本、筛选条件和本页 R 编号。`matchAll` 为真时同时满足所有条件，分别查询时命中任一条件就列出。`review.offset` 记录页码偏移。问「R1 第2期的交易流水」或「R1 第2期的仓位」时，Agent 复核本页编号与所有相关月报版本，再按第 2 期的实际日期切到单期查询，保留输入框的 `historyMonth`。

首页「多期盈亏贡献」图按账户展示。`trendPeriods` 提供起止日期，每项的 `series` 记录各期盈亏金额，`amount` 为末期金额。只绘制各期金额齐全的证券，同一张图共用刻度和零线。柱形从左到右依次对应最早一期至最近一期，展开「逐期日期与金额」可核对每一期。历史图表随原回答恢复。

仓位复盘复用 `review.period` 和股票账户序号。消息标题区分单日仓位与区间仓位。`review.position` 保存当前同花顺快照的导入时间、筛选条件与本页 P 编号。问「这周我到底加仓了吗？」后可以回复 `P1`，再问「这只股票还剩多少？」。快照或月报更新后需重新查询。只有本机的同花顺持仓能与月报核对，聊天组件无需传入账户标识或原始流水。

[仓位变化图](src/components/assistant-ui/review-position.tsx)读取当轮保存的 `positionChart`。问「这周的仓位变化图」，每页最多五项。点选本页 P 编号进入详情，可查个股流水与收益归因。`review.position.origin` 保留原页与筛选条件，供「返回仓位图」使用。两期比较后问「B1 的同期仓位变化图」，可继续查同期流水或两期盈亏。[图表操作](src/components/assistant-ui/position-ui.ts)仅对原复盘月份的最新回答生效。旧图按原回答展示，后续请求只带复盘范围和本轮问题。

仓位等于股票市值除以当时的同币种账户总资产。期末与期初之差用百分点表示。期初和期末都持有该股且数量、币种和估值均可核实时，先固定期初总资产，依次替换持股数量和单位市值，再固定期末持仓市值，换用期末总资产。三步分别显示数量、单位市值和分母的影响。市值变化包含买卖影响，不能作为投资收益。

缺少期初或期末快照时，详情保留可核实的一端，另一端标为「持仓未核实」。仓位变化未核实且买卖数量齐全、合计大于零时，列表只画该股的买卖构成条，左卖右买。已核实的逐笔变化可在详情和两期图中展开查看，每期最多展示前 32 笔。详见[仓位核对规则](../../docs/DEVELOPMENT.zh-CN.md#仓位变化与未清仓成本)。

单日、区间和两期的流水与清仓列表保留原来的 `historyMonth` 和 `review.period` 或 `review.comparison`。没有时间线时，消息标题按范围显示「区间流水」「两期清仓」等。`review.windowRows` 记录列表类型、筛选条件、页偏移、本页编号和所选记录。例如从「B1 的同期交易流水」追问「L1 的费用和备注」，再问「返回两期盈亏」。回复「所选月交易流水」可切回月报。

区间流水按入账日或确认日筛选，用本页 L 编号查看详情。清仓列表按清仓日筛选，用本页 D 编号查看持有期。详情中的 `#1-3`、`C1-1` 是原月报编号，账户顺序可能与输入框所选月不同。

在月报、区间或两期时间线选中一笔普通股票卖出，点「核对卖出盈亏」会发送带原编号的问句。Agent 优先核对完整清仓记录。未找到对应清仓记录且期末仍持有境内人民币普通股票时，可按两端收盘快照及完整流水复算。最新回答保留所选的 `#` 或 `L` 编号，支持追问「卖出净额」「分摊成本」和返回原页。详见[单笔卖出验收](../../docs/DEVELOPMENT.zh-CN.md#单笔卖出验收--2026-12-28)。

从区间记录进入持有期后，Agent 在追问时核对 `review.windowRows.replay.versions`。直接按月查清仓则以清仓月为 `historyMonth`，从 `C1-1` 等编号进入，核对 `review.cycle.versions`。两种方式都可用 `T3` 查看持有期第三笔交易。持有期可能跨出查询范围，缺月时可按提示补齐区间，再切回原先所选月重新提问。浏览器不会自动发起历史同步。

[交易时间线](src/components/assistant-ui/review-timeline.tsx)读取当轮的 `timeline`，每页最多六笔。月报、区间与两期流水按日期倒序显示，持有期按日期升序显示。交易账户序号取自对应月份的月报。列表中重复的文字流水可展开，核对提示和选中后的单笔详情直接显示。

清仓记录包含多段已核实的持仓时，`timeline.cycleCount` 表示清仓总次数，`items[].cycleNumber` 标明每笔归属。直查月报用 `review.cycle.cycleNumber`、区间和两期用 `review.windowRows.replay.cycleNumber` 保存用户选中的次数。跨页跳转发送「第3次清仓」一类的问句。文字只展开指定段在本页的交易，图上保留同页其他持有期及其序号。追问单笔时使用整条记录内连续的 T 编号。

[时间线交互](src/components/assistant-ui/timeline-ui.ts)只在最新回答和输入框复盘月份一致时生效。选中一笔会发送本页的 `#`、`L` 或 `T` 编号，选中后可切换同页其他记录，或点「返回时间线」恢复当前页。翻页和点选保留草稿。重开会话可查看保存的原图，历史卡片只读。详见[交易时间线验收](../../docs/DEVELOPMENT.zh-CN.md#交易时间线验收--2026-12-27)。

## 目录与主题

- `components.json`：shadcn 配置与 `@magicui` 官方 registry。
- `postcss.config.mjs`：Tailwind PostCSS 插件。
- `src/app/globals.css`：Tailwind 入口、语义主题变量与基础样式；背景为 `#F5F3EF`、正文为 `#191615`。
- `src/components/assistant-ui`：Agent 聊天组件与本地 runtime 适配。
- `src/components/magicui`：预留给按需引入的 Magic UI 源组件。
- `src/components/ui`：shadcn 源组件。
- `src/lib/utils.ts`：导出当前 shadcn 使用的 `cn` 类名合并函数。

布局使用 Tailwind utility，颜色使用 `bg-background`、`text-foreground`、`text-muted-foreground`、`border-border` 等语义 token。避免在页面复制一套独立颜色或重新手写已有基础控件。

## 添加组件

在仓库根目录使用已固定版本的 CLI：

```bash
# 普通 UI 优先查看 Magic UI；替换为实际需要的组件名
pnpm --filter @milo/web exec shadcn add @magicui/blur-fade --path src/components/magicui

# Magic UI 不覆盖所需交互时使用 shadcn/ui
pnpm --filter @milo/web exec shadcn add dialog

pnpm fix
pnpm check
pnpm --filter @milo/web typecheck
```

只添加当前需要的组件。生成后核对 API、语义标签、主题、焦点和 reduced-motion 行为，再接入页面；不要直接覆盖已经适配的组件。引入 Magic UI 组件时需保留官方出处、许可和本地修改说明。shadcn 源组件许可见 `THIRD_PARTY_NOTICES.md`。

参考：[Tailwind Next.js 安装](https://tailwindcss.com/docs/installation/framework-guides/nextjs)、[Magic UI 安装](https://magicui.design/docs/installation)、[shadcn 手动安装](https://ui.shadcn.com/docs/installation/manual)。
