---
title: 项目架构
description: 从保存一篇文档的过程了解 Wiki 的前后端分工、代码目录、版本冲突和事务处理。
---

Wiki 用 React 提供阅读和编辑界面，Go 负责权限校验、业务规则和数据读写。PostgreSQL 保存手册、文档和站点设置。部署时，一个 Go 进程同时提供网页和 API。

## 从哪里开始读代码

前端从 [`frontend/src/main.tsx`](https://github.com/dingshaohuax/wiki/blob/main/frontend/src/main.tsx) 注册页面路由。后端从 [`backend/cmd/main.go`](https://github.com/dingshaohuax/wiki/blob/main/backend/cmd/main.go) 连接数据库、初始化用户会话、注册路由并启动定时清理。

| 要修改的功能 | 代码位置 |
| --- | --- |
| 手册阅读、编辑与独立阅读 | [`frontend/src/pages/`](https://github.com/dingshaohuax/wiki/tree/main/frontend/src/pages) 下的 `Reader.tsx`、`useDocument.ts` 和 `ArticleReader.tsx` |
| 目录、附件、导入导出等交互 | [`frontend/src/components/`](https://github.com/dingshaohuax/wiki/tree/main/frontend/src/components) |
| 接口请求和前端类型 | [`frontend/src/api/`](https://github.com/dingshaohuax/wiki/tree/main/frontend/src/api) |
| 站长初始化、用户注册与审批、登录、密码和会话 | [`backend/internal/auth/`](https://github.com/dingshaohuax/wiki/tree/main/backend/internal/auth) |
| 个人资料与站点注册设置 | [`backend/internal/library/`](https://github.com/dingshaohuax/wiki/tree/main/backend/internal/library) 下的 `profile.go` 和 `site_settings.go` |
| 手册、文档、访问权限和目录排序 | [`backend/internal/library/`](https://github.com/dingshaohuax/wiki/tree/main/backend/internal/library) 下的 `handler.go`、`documents.go`、`permission.go` 和 `order.go` |
| PostgreSQL 连接池与表结构 | [`platform/database/postgres.go`](https://github.com/dingshaohuax/wiki/blob/main/backend/internal/platform/database/postgres.go) 管理连接，[`library/schema.sql`](https://github.com/dingshaohuax/wiki/blob/main/backend/internal/library/schema.sql) 定义业务表 |
| 评论管理与文件存储 | [`internal/artalk/`](https://github.com/dingshaohuax/wiki/tree/main/backend/internal/artalk) 和 [`internal/dogecloud/`](https://github.com/dingshaohuax/wiki/tree/main/backend/internal/dogecloud) 封装外部服务调用 |

## 保存一篇文档

1. **提交草稿。** 点击保存时，阅读器调用 [`useDocument.ts`](https://github.com/dingshaohuax/wiki/blob/main/frontend/src/pages/useDocument.ts) 的 `flush(true)`。自动保存也走同一条路径。请求 `PUT /api/documents/{id}` 携带标题、Markdown 正文和当前版本号。
2. **校验并写入。** [`library/handler.go`](https://github.com/dingshaohuax/wiki/blob/main/backend/internal/library/handler.go) 在登录用户路由组里处理请求，写入时按文档作者校验权限。校验标题和正文后，后端生成[首屏 HTML](../seo/)，按文档 ID 和版本号更新同一行。标题、正文或归属改变时会递增版本号并更新修改时间。独立文档有可选的分类，章节通过手册继承分类。数据库用复合外键保证文档、手册和分类的作者一致。
3. **保留后续输入。** 保存成功后，前端将服务端返回的版本号和修改时间合入当前草稿。保存期间新输入的文字会留在编辑器里。

如果两个窗口都打开了第 3 版，窗口 A 先修改并保存，文档就更新到第 4 版。此时窗口 B 仍带着第 3 版提交，更新匹配不到记录，后端返回 `409`。窗口 B 会保留草稿并暂停自动保存。文档已被删除时也会得到同样的响应。

[`TestWiki`](https://github.com/dingshaohuax/wiki/blob/main/backend/cmd/main_test.go) 验证了并发编辑时，后提交的草稿无法覆盖先保存的修改，也检查了手动保存未修改的草稿时，首屏 HTML、版本号和修改时间保持不变。运行该测试需要设置 [`TEST_PGSQL_PARAMS`](../build/#运行测试)。

## 后端开发约定

按业务分包，在包内按职责拆文件。简单查询可以直接在对应的处理函数中完成。多处需要相同判断时，把规则提取到业务包中，让各个入口共用。

- **共享规则。** 例如手动清理和定时清理都调用 [`AssetCleanup.run`](https://github.com/dingshaohuax/wiki/blob/main/backend/internal/library/cleanup.go)。调整哪些文件可以删除时，两个入口都需要验证。
- **保持数据一致。** 需要共同成功的写操作使用同一事务。例如 [`moveEntry`](https://github.com/dingshaohuax/wiki/blob/main/backend/internal/library/order.go) 先锁定手册，再检查目标层级、修改父子关系并重排目录。按版本更新时要检查受影响的行数。
- **传递请求上下文。** 数据库操作使用 `db.WithContext(ctx)`，调用外部服务时继续传递 `ctx`。在 HTTP 入口将错误映射为状态码，底层错误详情留在服务端日志中。

## 开发与部署的区别

[本地开发](../../getting-started/)时，Vite 将 API 和文档首屏请求转给 Go。生产构建时，Vite 把资源写入 `backend/cmd/dist/`，Go 通过 [`web.go`](https://github.com/dingshaohuax/wiki/blob/main/backend/cmd/web.go) 将它们嵌入可执行文件。构建命令见[构建与验证](../build/)。

`doc/` 是独立的 Astro 文档站。GitHub Pages 只发布 `doc/dist/`，不连接 Wiki 数据库。
