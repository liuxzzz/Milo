# Milo Web 组件

首页只显示当前步骤。先用 shadcn/ui 的 Input、Select 和 Button 验证 DeepSeek API Key 并选模型。模型名可以打开 Dialog，复用同一表单。页面通过同源 `/api/model` 连接常驻 Agent，读取设置时只返回可用模型与当前选择。密钥不会写入浏览器存储。

`use-ledger.ts` 负责一次性处理授权结果和自动导入。授权回调回到首页后，只读同步同花顺持仓到主机。已同步的用户直接进入 assistant-ui 单会话。桌面和手机共用同一页面，首次授权和密钥设置限主机操作。

浏览器向 `POST /api/conversations/[id]/messages` 发送 `id`、`question`、`after` 和 `holdingsOnly: true`。Web 按机主身份校验请求和历史版本。仅持仓问答的近期上下文会随本轮问题发送。账户序号及所需持仓数据会传给 DeepSeek。对话保存在主机 PostgreSQL，未发送的提问按标签页暂存。详见[开发说明](../../docs/DEVELOPMENT.zh-CN.md)。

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
