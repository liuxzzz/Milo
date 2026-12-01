# Milo Web 组件

首页提供研究对话列表、当前对话和新对话入口。用户通过 assistant-ui 输入框查询数据、发起跟踪、继续追问。浏览器将提问、消息编号和上一条消息编号提交给同源 `POST /api/conversations/[id]/messages`。Web 校验机主身份，从本机数据库取出该对话的近期上下文，再调用常驻 Agent 服务。DeepSeek API 密钥只配置在 Agent 侧。

手机与桌面使用同一套响应式组件。对话历史保存在本机 PostgreSQL。已打开的旧版标签页首次加载新版时会迁入可读取的历史。未发送的草稿按对话保存在标签页内。首次同花顺授权仍需在主机上打开对话中的授权链接，授权完成后会回到首页。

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
