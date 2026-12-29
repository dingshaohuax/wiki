---
title: 构建与验证
description: 用 Task 在本机编译 Wiki，生成 Linux 安装包，运行前端和后端测试。
---

以下命令都在仓库根目录运行。开发工具和数据库的准备步骤见[本地运行](../../getting-started/)。

## 构建本机程序

```bash
go -C backend vet ./...
task build
task start
```

`task build` 按 `frontend/pnpm-lock.yaml` 安装依赖，检查 TypeScript 并用 Vite 构建前端。Go 再将前端资源嵌入 `dist/wiki`（Windows 为 `dist/wiki.exe`）。

安装前端依赖时，pnpm 按 [`frontend/pnpm-workspace.yaml`](https://github.com/dingshaohuax/wiki/blob/main/frontend/pnpm-workspace.yaml) 中的 `patchedDependencies` 自动应用[编辑器补丁](https://github.com/dingshaohuax/wiki/tree/main/frontend/patches)，让 `md-editor` 支持插入和显示加密块。升级编辑器时，一并核对补丁、版本声明和锁文件。

启动后打开 [http://localhost:18081/](http://localhost:18081/)。打包后不需要单独运行 Vite。运行时需要 PostgreSQL，Redis 可选。`task start` 读取根目录 `.env`，直接运行二进制时需由运行环境注入变量。

## 生成 Linux 发布包

Windows、macOS、Linux 均可执行以下任务。默认目标为 amd64，ARM64 服务器在命令末尾加 `GOARCH=arm64`。

| 用途 | 命令 | 默认产物 |
| --- | --- | --- |
| 仅构建 Linux 可执行文件 | `task linux` | `dist/wiki` |
| 生成安装包，含配置模板、初始化和升级 SQL、服务文件 | `task package` | `dist/wiki-linux-amd64.tar.gz` |

两个任务都会写入 `dist/wiki`。在其他平台上交叉编译后，先用 `task build` 重新生成本机版本，再运行 `task start`。

`task package` 将 SQL 脚本放入安装包，不会自动执行。新站依次执行包内的 `backend/internal/library/schema.sql` 和 `deploy/wiki-role.sql`，即可建好加密块相关表并授予运行账号访问权限。已有存储配额的多用户站点首次升级到支持加密块的版本时，请在发布前执行 [`deploy/document-blocks.sql`](https://github.com/dingshaohuax/wiki/blob/main/deploy/document-blocks.sql) 并[核对运行账号权限](../../deployment/maintenance/#已有站点升级)。GitHub Actions 的自动发布包不包含 SQL。

[安装到服务器](../../deployment/)时，如果代理也在宿主机上运行，可设置 `HTTP_HOST=127.0.0.1`。容器中的 Nginx UI 需要[核对宿主机网关和监听地址](https://github.com/dingshaohuax/wiki/blob/main/deploy/README.md#反向代理)。

## 运行测试

```bash
pnpm --dir frontend test
go -C backend test -race ./...
```

前端测试覆盖站长初始化页面、目录排序、导入导出、跨文档引用、附件查重、转码和取消上传等行为。

后端测试从当前进程读取以下可选配置。缺少配置时跳过对应的集成测试，多吉云请求使用模拟响应。

| 变量 | 用途 |
| --- | --- |
| `TEST_PGSQL_PARAMS` | 在独立测试库的临时 schema 中验证站长初始化、登录和文档管理 |
| `TEST_REDIS_ADDR`、`TEST_REDIS_PASSWORD`、`TEST_REDIS_DB` | 测试跨实例登录和退出 |

### 验证加密块

[`blocks.test.mjs`](https://github.com/dingshaohuax/wiki/blob/main/frontend/tests/blocks.test.mjs) 和 [`sourceBlocks.test.mjs`](https://github.com/dingshaohuax/wiki/blob/main/frontend/tests/sourceBlocks.test.mjs) 验证源码编辑边界、撤销和按权限导出。配置测试库后，运行 `go -C backend test ./cmd -run '^TestDocumentBlocks$' -count=1` 可单独验证用户授权、改密、版本冲突、事务回滚、首屏和附件访问。

手动验收时，在公开文档内分别插入仅自己可见、密码访问和指定用户可见的块。用作者、获授权用户和匿名访客打开同一文档，检查只有作者能编辑。输入密码前后分别查看只读源码、下载 Markdown 和 ZIP，确认内容与当时能阅读的部分一致。再修改密码、撤销授权并刷新，检查旧凭据和已撤销的授权均已失效。

## 构建说明文档

[文档站](https://github.com/dingshaohuax/wiki/tree/main/doc)独立使用 Astro 和 Starlight。无需启动 Go、数据库或 Wiki 前端。

```bash
pnpm --dir doc install --frozen-lockfile
pnpm --dir doc build
pnpm --dir doc preview
```

默认打开 [http://localhost:4321/wiki/](http://localhost:4321/wiki/)。GitHub Pages 只发布 `doc/dist/`，实际知识库仍由 Go 服务提供。
