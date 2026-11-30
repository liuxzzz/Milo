# Milo Web 组件

使用 Next.js App Router、Tailwind CSS v4、assistant-ui、Magic UI 与 shadcn/ui。首页 `/` 是唯一业务页面。用户可以用电脑或手机创建长期投资委托，查看带原文链接的披露记录，导入和查看当前持仓，也可以把自己写下的问题带入委托确认表单。旧业务地址会跳转到首页。

## 选择顺序

Agent 聊天专用组件使用 assistant-ui。普通 UI 先查 Magic UI 是否有符合当前交互、无障碍与视觉要求的组件，没有合适组件时使用 shadcn/ui。两者均未覆盖的业务组合，再基于已有组件封装。动效按实际交互需要使用，遵循减少动态效果设置。

| 当前组件 | 来源 | 使用位置 |
| --- | --- | --- |
| 聊天线程与输入框 | assistant-ui | 首页对话 |
| Button | shadcn/ui，Radix Slot | 管理跟踪委托和导入持仓 |

## 手机上使用

首页使用响应式布局，可通过主机配置的私有 HTTPS 地址在手机浏览器打开。iOS Safari 可在分享菜单选择「添加到主屏幕」，Android 浏览器可在菜单中选择安装或添加到主屏幕。启动时仍需连接自己的 Milo 主机。清单和应用图标随仓库提供，持仓与委托请求使用 `no-store`，应用不会将这些数据写入离线缓存。[Next.js PWA 指南](https://nextjs.org/docs/app/guides/progressive-web-apps)

首页可选择中芯国际的公司官网季度业绩，或选择美国 SEC 发行人。中芯国际官网可以直接使用；SEC 需要先在主机配置联系方式。写下跟踪问题与检查频率后，可在手机上查看披露原文、记录个人判断、暂停、恢复或结束委托。首次同花顺授权需在主机完成，手机端随后可查看或更新持仓。

## 聊天 UI 接入范围

依赖固定为 `@assistant-ui/react` 0.15.36 与 `@assistant-ui/react-markdown` 0.14.26。当前仅接入前端组件，使用 `useExternalStoreRuntime`，并设置 `isSendDisabled: true`。

输入框在本页保留草稿。选择「用这个问题新建委托」可以带入原话，能识别唯一公司时会预选发行人。只有保存委托才会启动跟踪。「导入当前持仓」直接调用 Web 业务接口。同花顺授权完成后回到首页继续导入，结果按来源账本展示在对话中。

后续聊天数据由独立的 Mastra 服务提供，Web 继续通过服务端调用 Agent 服务，不将 Agent runtime 引入浏览器。当前接入不依赖 Assistant Cloud。

## 目录与主题

- `components.json`：shadcn 配置与 `@magicui` 官方 registry。
- `postcss.config.mjs`：Tailwind PostCSS 插件。
- `src/app/globals.css`：Tailwind 入口、语义主题变量与基础样式；背景为 `#F5F3EF`、正文为 `#191615`。
- `src/components/assistant-ui`：Agent 聊天组件与本地 runtime 适配。
- `src/components/magicui`：Magic UI 源组件与必要的本地适配。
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

只添加当前需要的组件。生成后核对 API、语义标签、主题、焦点和 reduced-motion 行为，再接入页面；不要直接覆盖已经适配的组件。Magic UI DotPattern 保留官方出处、MIT 许可和本地修改说明；shadcn 源组件许可见 `THIRD_PARTY_NOTICES.md`。

参考：[Tailwind Next.js 安装](https://tailwindcss.com/docs/installation/framework-guides/nextjs)、[Magic UI 安装](https://magicui.design/docs/installation)、[shadcn 手动安装](https://ui.shadcn.com/docs/installation/manual)。
