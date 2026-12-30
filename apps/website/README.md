# Milo 产品官网

[官网](https://liuxzzz.github.io/Milo/)由独立的 `@milo/website` 生成。[首页](src/app/page.tsx)、[交互示例](src/components/examples.tsx)、[隐私与问答](src/components/privacy.tsx)、[样式](src/app/site.css)和[插图](src/assets/milo-desk.svg)都在这里。示例使用模拟持仓和公开财报。更新试用包时，核对[下载链接](src/components/links.ts)、安装条件和包大小。

## 本机开发

在仓库根目录使用 `.node-version` 和 `packageManager` 指定的 Node.js 和 pnpm 版本运行下列命令。

```sh
pnpm --filter @milo/website install --frozen-lockfile
pnpm dev:site
```

访问 [127.0.0.1:3001](http://127.0.0.1:3001/)。官网不读取主应用的环境配置，也不需要数据库、Agent 或同花顺授权。根目录的 `pnpm dev` 和应用容器不启动官网。

## 构建与发布

`pnpm build:site` 将官网导出到 `apps/website/out/`。默认部署在域名根目录。在本机运行 `SITE_BASE_PATH=/Milo pnpm build:site` 可以检查项目子路径下的静态资源和锚点。

从 GitHub Actions 手动运行 [Publish Milo website](../../.github/workflows/website.yml)，选择 `main`。工作流读取 GitHub Pages 的站点路径，单独安装并构建官网，只上传通过[产物检查](scripts/check-export.mjs)的 `out/` 目录。普通推送不会更新线上站点。
