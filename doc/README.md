# Wiki 文档站

[在线文档](https://dingshaohuax.github.io/wiki/)使用 Astro、Starlight 和 Rapide 主题。文档源文件在 [src/content/docs/](src/content/docs/)，侧栏在 [astro.config.mjs](astro.config.mjs)。图标和封面复用 [frontend/public/](../frontend/public/)。

## 本地预览

在仓库根目录使用 Node.js 24 和 pnpm 12。无需配置 Wiki 数据库。

```bash
pnpm --dir doc install --frozen-lockfile
pnpm --dir doc astro dev --background
```

默认地址为 [http://localhost:4321/wiki/](http://localhost:4321/wiki/)。用 `pnpm --dir doc astro dev status` 查看地址，`pnpm --dir doc astro dev stop` 停止服务。

新增页面后，将路径加入侧栏。站内链接使用相对目录并保留尾部斜杠，例如从 `guide/writing.md` 链到 `guide/permissions.md` 时写 `../permissions/`。

## 构建与发布

```bash
pnpm --dir doc build
pnpm --dir doc preview
```

构建产物和搜索索引位于 `doc/dist/`。首次发布前，在[仓库 Pages 设置](https://github.com/dingshaohuax/wiki/settings/pages)的 **Build and deployment → Source** 选择 **GitHub Actions**。

[文档工作流](../.github/workflows/deploy-pages.yml)在 `main` 分支的 `doc/`、`frontend/public/` 或工作流自身有变动时自动运行。也可以在 [Actions](https://github.com/dingshaohuax/wiki/actions/workflows/deploy-pages.yml) 选择 `main` 手动发布。构建会使用 GitHub Pages 返回的站点地址和子路径，上传内容仅包含 `doc/dist/`。

[Wiki 应用的服务器部署](../.github/workflows/deploy.yml)独立运行，只改说明文档不会重启服务。
