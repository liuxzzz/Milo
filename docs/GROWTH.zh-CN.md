# Milo 开源运营记录

目标为 500 个真实 GitHub Star。项目以一条可复核的投资委托展示价值，面向自己研究上市公司的个人投资者，以及构建本地金融工具的开发者。

## 观测基线

| 观测日（上海） | Star | 最近 14 天页面访问 / 独立访问者 | 最近 14 天克隆 / 独立克隆者 |
| --- | ---: | ---: | ---: |
| 2026-11-30 | 1 | 19 / 2 | 176 / 112 |

这些是 GitHub 的仓库级观测；克隆可能包含自动任务。未来按同一时间窗口复读；页面访问、克隆、Star 和成功完成一次委托分别记录。产品数据默认留在本机，激活及留存通过试用者自愿反馈记录。

```sh
gh repo view liuxzzz/Milo --json stargazerCount,url
gh api repos/liuxzzz/Milo/traffic/views --jq '{views:.count,unique:.uniques}'
gh api repos/liuxzzz/Milo/traffic/clones --jq '{clones:.count,unique:.uniques}'
gh api repos/liuxzzz/Milo/traffic/popular/referrers
```

## 发布实验

| 阶段 | 动作 | 观察后如何调整 |
| --- | --- | --- |
| 首次公开试用 → 50 Star | README 放一条带财报页码的示例和启动路径。发布时附上手机视口的财报回放和事前理由截图。向自托管开发者和长期投资者分别介绍，记录来源。 | 有访问却跑不起来，复现首次安装；能运行却不保留委托，记录缺少的披露源、指标或提醒条件。 |
| 50 → 200 Star | 将反复出现的问题做成可复现的示例或有明确验收条件的贡献任务，公开总结实测的部署与市场覆盖。 | 按完成试用和贡献的情况选择下一次发布渠道。 |
| 200 → 500 Star | 发布经过使用者核验的场景与发行说明，邀请使用者贡献新的市场数据适配或经脱敏的公开评测。 | 记录每轮访问来源、净新增 Star、有效反馈及问题解决情况；对比持续效果。 |

## 发布状态 · 2026-11-30

2026-11-30 上海时间 16:30 正式发布 **v0.1.0**。发布时默认分支和发行标签都指向 `77b6d69965fefdd5bbe854c3e317c43a5098d057`，源码采用 AGPL-3.0-only。Apple Silicon 试用包和独立校验文件已随版本上传。整包 288,860,381 字节，SHA-256 为 `e6dfd0d282c5ea7c1a41d864ba87b6d002f6df6095323154d15df9ca1463879d`。正式包已从干净克隆构建，完成解压启动、读取真实公告和重启回读。两个公开 CI 任务均通过。[正式发行](https://github.com/liuxzzz/Milo/releases/tag/v0.1.0) · [发布标签的 CI](https://github.com/liuxzzz/Milo/actions/runs/46382355840)

未登录访客从中英文 README 中的公开链接下载了整包和独立校验文件。本机网络单连接曾提前断开，使用同一地址的 HTTP Range 续传后拼接出完整的 288,860,381 字节，SHA-256 与公开清单一致。

16:32 首次公开增长快照记录为 **1 Star、0 Fork、0 个开放 Issue/PR**。当日的附件下载包含发布核验；真实试用需以用户反馈为依据。[首次快照](https://github.com/liuxzzz/Milo/actions/runs/46382537213)

发布当日，仓库简介写明了 SEC 申报、中芯国际业绩和带出处的投资理由复核，并加入 `investment-research`、`fundamental-analysis`、`sec-filings`、`self-hosted` 和 `ai-agent` 五个主题。GitHub 仓库搜索用这五个 `topic:` 条件及 `repo:liuxzzz/Milo` 查询，命中此仓库。[公开元数据](https://api.github.com/repos/liuxzzz/Milo) · [主题搜索](https://github.com/search?q=repo%3Aliuxzzz%2FMilo+topic%3Ainvestment-research&type=repositories)

默认分支提交 `85ff47b` 在中英文下载说明下加入双语试用反馈入口。读者选择已经完成的阶段即可提交，也可以补充卡点或公开公告页码。当天复读时试用包下载计数为 6，校验文件为 4；截至该次观测，公开 Issue 中独立用户自报保存委托和复核公告的账号数均为 0。后续人工读已关闭和开放的反馈，按账号去重，排除维护者和机器人。选择复核公告的用户同时计入保存委托人数。演示、下载和维护者验收分别记录。[试用反馈表](https://github.com/liuxzzz/Milo/issues/new?template=investment-workflow.yml) · [提交](https://github.com/liuxzzz/Milo/commit/85ff47b508d4110a8805b3641633495b5b751773)

已核对英文目录 Awesome Finance Agents 的 Investment Research 分类，贡献指南接受自荐并提供专用 Issue 表单。可向维护者展示一项可复现的研究任务：跟踪公司公告，在每次收录时保留投资理由版本并附上对应证据。申请及收录各自以对方仓库的公开记录为准。[贡献指南](https://github.com/aowang-ai/awesome-finance-agents/blob/main/CONTRIBUTING.md) · [推荐入口](https://github.com/aowang-ai/awesome-finance-agents/issues/new?template=resource_suggestion.yml)

**功能验收 `a967173`。** 一条可供试用者检验的委托是“产能利用率上升是否带动毛利率改善？”三季报把当季变化归因于利用率提高与产品组合变化；二季报给出的解释是平均售价提高与产品组合变化。手机尺寸浏览器已从主结果和复查问题两处实际打开三季报第 4 页。首次试用可观察从写下问题到打开原文耗时多久，以及用户核对后是否愿意继续跟踪。[三季报第 4 页](https://smic.cdn.shwebspace.com/uploads/6af574c6/ER_EN.pdf#page=4) · [二季报第 4 页](https://smic.cdn.shwebspace.com/uploads/6a7d7c4f/ER_EN.pdf#page=4)

发布前，本机验证了 `a967173`。当时的试用包 `Milo-a967173-Apple-Silicon.tar.gz` 含该提交的源码和 ARM64 镜像，大小 288,867,331 字节，SHA-256 为 `4a7d4c8075610ac2c00fa8a9c32282d0bf161a7608480c5be283041b9e5adf0f`。已从解压后的包实际启动、核对官网三季报，在停止和重启之后读回原结果。

**前次验收 `e7c5115`。** 投资者可以在财报发布前写下对公司的投资理由，约定下次要核对的问题。试用包从空数据卷启动后，先为中芯国际保存第 1 版理由，再从官网三季度公告第 1 页核对毛利率从 25.3% 升至 29.9%。修订理由并重启后，先前的结果仍关联第 1 版，两版理由均可回看。新委托使用第 2 版，从同一公告第 5 页核对了产能利用率从 93.7% 升至 97.3%。另用 23 家合成发行人验证了未关联持仓的公司也能从目录找回。[理由编辑的手机视口截图](media/mobile-investment-thesis.png) · [公告原文](https://smic.cdn.shwebspace.com/uploads/6af574c6/ER_EN.pdf)

本地文件 `Milo-e7c5115-Apple-Silicon.tar.gz` 为 275.45 MiB，SHA-256 为 `944730933d687f864eed55d2110384954fa33d0bb241f71fdf1634d3cb033896`。试用包经校验包含该提交源码和 Linux ARM64 镜像。启动 Docker Desktop 后解压，双击 `Start-Milo.command`，默认以独立项目 `milo-trial` 在 `http://localhost:3330` 打开。查询实时公告需要联网。

**前次验收 `5253d01`。** 本机 HTTPS 代理模拟私网本人身份，经 8443 创建的中芯国际委托可在桌面回读。29 秒演示是在浏览器的手机尺寸视口回放两次历史披露，压缩了等待时间，末尾展示公告节选。实体手机、真实 Tailscale 配对和本人账本仍待试用。[手机视口演示](media/smic-follow-up-demo.gif)

## 试用者已经提出过的问题

| 公开反馈 | Milo 已覆盖的部分 | 下一轮试用观察 |
| --- | --- | --- |
| Wealthfolio 一位用户想给每项资产保留研究笔记，当初的理由能按时间、跨持仓查回。[用户原帖](https://github.com/wealthfolio/wealthfolio/issues/576) | 有无持仓都可以先给公司写理由；后来收到财报时，能看到收录当时的版本。 | 一份新披露到来时，试用者是否愿意回看当初的理由？看完后，他保留了判断，还是改变了下次要查的问题？ |
| Ghostfolio 用户反馈，券商导出格式让初次导入和更新变得费力，其他参与者点名了自己使用的券商。[公开讨论](https://github.com/ghostfolio/ghostfolio/discussions/6004#discussioncomment-16350746) | 公告委托可以独立于账本运行，同花顺提供可选的只读导入。 | 试用者能否先为自己关心的公司完成一次核对？缺少哪一种持仓输入会影响继续使用？ |
| Folio 维护者把定时公告检查、后台运行和从提醒打开报告写进需求。[开发者需求](https://github.com/helsome/folio/issues/38) | 用户关闭 Milo 后，主机继续执行委托，下次打开能看到披露。 | 用户愿意在什么时候回来看？哪些变化值得在应用外提醒？ |

以上是其他项目中两位用户和一位开发者的需求线索。Milo 自己的实际采用情况仍需由试用反馈验证。

## 面向试用者的介绍草稿

**中文**

下次财报出来时，你想用什么证据重新判断一家公司？Milo 可以在你自己的电脑上先记下投资理由，再替你跟踪公开披露。例如写下「我想确认毛利率改善时，产能利用率也在上升」，等中芯国际发布业绩，就能逐项核对原文。以后改了看法，也能回到旧报告，看清当时依据的是哪一版理由。欢迎用一家公开公司试试，把哪一步有帮助、哪里缺证据告诉我们。[Milo 仓库](https://github.com/liuxzzz/Milo)

**English**

What would make you change your view of a company at its next earnings release? Save your thesis in Milo before the report arrives, then give it a question to track. For SMIC, you might ask whether higher gross margin came with higher capacity utilization. Open the cited pages to check, and revisit the thesis you held at the time even after you revise it. Try a public company you follow and tell us where the evidence helped or fell short. [Milo on GitHub](https://github.com/liuxzzz/Milo)

## 持续留档

2026-11-30 按项目负责人的要求暂停运营，GitHub 已停用 `.github/workflows/community.yml`，目录申请尚未提交。当前优先用本人实际关心的问题验收产品，等待负责人明确恢复运营。此前的每周记录及首份快照可以在 Actions 中查阅。[历史快照](https://github.com/liuxzzz/Milo/actions/workflows/community.yml)
