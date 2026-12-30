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
| 加密块 | [`DocumentBlock.tsx`](https://github.com/dingshaohuax/wiki/blob/main/frontend/src/components/DocumentBlock.tsx) 负责编辑和解锁，[`api/blocks.ts`](https://github.com/dingshaohuax/wiki/blob/main/frontend/src/api/blocks.ts) 负责保存前拆分和导出时展开，[`library/blocks.go`](https://github.com/dingshaohuax/wiki/blob/main/backend/internal/library/blocks.go) 按权限组装正文并同步块数据 |
| PostgreSQL 连接池与表结构 | [`platform/database/postgres.go`](https://github.com/dingshaohuax/wiki/blob/main/backend/internal/platform/database/postgres.go) 管理连接，[`library/schema.sql`](https://github.com/dingshaohuax/wiki/blob/main/backend/internal/library/schema.sql) 定义业务表 |
| 评论管理与文件存储 | [`internal/artalk/`](https://github.com/dingshaohuax/wiki/tree/main/backend/internal/artalk) 和 [`internal/dogecloud/`](https://github.com/dingshaohuax/wiki/tree/main/backend/internal/dogecloud) 封装外部服务调用 |

## 保存一篇文档

1. **提交草稿。** 点击保存时，阅读器调用 [`useDocument.ts`](https://github.com/dingshaohuax/wiki/blob/main/frontend/src/pages/useDocument.ts) 的 `flush(true)`。自动保存也走同一条路径。发送 `PUT /api/documents/{id}` 前，前端把完整 Markdown 中的加密块替换为单行引用，随标题和版本号提交主文档。每个块的正文和权限放在 `blocks` 数组中。
2. **校验并写入。** [`saveDocument`](https://github.com/dingshaohuax/wiki/blob/main/backend/internal/library/documents.go) 校验标题、正文和块引用，按文档 ID、作者和版本号更新文档。标题、正文、块内容或块权限变化都会递增文档版本号并更新修改时间。只有主文档 Markdown 变化时才替换[首屏 HTML](../seo/)。
3. **保留后续输入。** 保存成功后，前端将服务端返回的版本号和修改时间合入当前草稿。保存期间新输入的文字会留在编辑器里。

如果两个窗口都打开了第 3 版，窗口 A 先修改并保存，文档就更新到第 4 版。此时窗口 B 仍带着第 3 版提交，更新匹配不到记录，后端返回 `409`。窗口 B 会保留草稿并暂停自动保存。文档已被删除时也会得到同样的响应。

[`TestWiki`](https://github.com/dingshaohuax/wiki/blob/main/backend/cmd/main_test.go) 验证了并发编辑时，后提交的草稿无法覆盖先保存的修改，也检查了手动保存未修改的草稿时，首屏 HTML、版本号和修改时间保持不变。运行该测试需要设置 [`TEST_PGSQL_PARAMS`](../build/#运行测试)。

## 加密块的存储与访问

独立文档和手册章节都采用**分开存储、合并读取、拆分提交**。读取和保存各用一次文档请求。编辑器始终保留完整 Markdown，前端只在构造保存请求时拆分草稿。

| 阶段 | 主文档 `content` | 块正文和权限 |
| --- | --- | --- |
| 分开存储 | 每个块在原位置保留单行引用 `:::secret{UUID}` | 块表保存正文和权限模式，授权表按用户 ID 记录授权 |
| 合并读取（GET 响应） | 后端将可读块展开为带正文的容器，未解锁的密码块保留空容器，其余不可见块省略 | `blocks` 只含对应的元数据，不重复传输正文 |
| 拆分提交（PUT 请求） | 前端将容器替换为单行引用 | `blocks` 携带每个块的 ID、正文及权限设置，与主文档一起提交 |

读取时，后端只需按固定格式查找引用。保存时，同样一行 `:::secret{id="UUID"}` 可能是容器的开始，也可能是代码示例。前端的 `blockPayload` 复用 `md-editor` 的 `parseMarkdownBlocks` 来区分这两种情况并识别加宽的围栏，避免在 Go 中再维护一套容器解析规则。

### 存储与权限校验

`wiki.documents.content` 中的引用使用小写 UUID。`wiki.document_blocks` 保存所属文档 ID、明文 Markdown、权限模式和访问密码的 bcrypt 哈希。`wiki.document_block_users` 按块 ID 和用户 ID 保存授权关系，用户改名不影响授权。删除文档会级联删除块及其授权记录。

- **读取。** `GET /api/documents/{id}` 和 `GET /api/articles/{id}` 在同一数据库快照中检查手册、上级文档、本文及各块的权限，确保正文与授权信息来自同一版本。独立阅读接口把文档放在 `article` 字段中。
- **读取响应中的 `blocks`。** 每项含 `id` 和 `permission`。只有未解锁的密码块标记 `locked: true`，只有作者能收到授权名单 `users`。元数据不重复正文，接口不返回密码或哈希。
- **授权与解锁。** 登录用户通过 `GET /api/block-users?q=关键词` 搜索用户名。读者向 `POST /api/documents/{id}/blocks/{blockId}/unlock` 提交密码，成功后凭 Cookie 重新读取文档，原编辑器就地展开正文。读者查看源码和导出时会重新读取文档，仅展开可见内容。作者导出正在编辑的文档时使用当前草稿。
- **编辑。** `md-editor` 和 CodeMirror 直接使用完整 Markdown。可视化模式通过 `customBlocks` 注册 `secret` 容器，整篇共用一个编辑器。Wiki 在 `create` 和 `onDuplicate` 中分配新 UUID，整块副本默认仅自己可见。同一文档内剪切移动按原 ID 关联权限。
- **源码围栏。** 开始行也支持 `:::secret{#uuid}`。遇到可能提前结束块的正文时，编辑器会自动加宽两端围栏。作者可以直接修改或删除围栏，落在块外的文字会作为普通正文自动保存。
- **保存。** 服务端校验作者、版本和占位符与块的对应关系，锁定文档行后，在同一事务中同步块、授权关系和主文档。正文没有有效块引用时，省略 `blocks` 或提交 `blocks: []` 都会删除该文档的全部块和授权。
- **附件。** 站内文件沿用来源文档的读取权限。[跨文档粘贴和转存](../../guide/assets/#跨文档粘贴)同时处理普通正文和块内资源，读取和清理文件时也要检查两处引用。

## 后端开发约定

按业务分包，在包内按职责拆文件。简单查询可以直接在对应的处理函数中完成。多处需要相同判断时，把规则提取到业务包中，让各个入口共用。

- **校验归属。** 独立文档有可选的分类，章节通过手册继承分类。数据库用复合外键保证文档、手册和分类的作者一致。
- **共享规则。** 例如手动清理和定时清理都调用 [`AssetCleanup.run`](https://github.com/dingshaohuax/wiki/blob/main/backend/internal/library/cleanup.go)。调整哪些文件可以删除时，两个入口都需要验证。
- **保持数据一致。** 需要共同成功的写操作使用同一事务。例如 [`moveEntry`](https://github.com/dingshaohuax/wiki/blob/main/backend/internal/library/order.go) 先锁定手册，再检查目标层级、修改父子关系并重排目录。按版本更新时要检查受影响的行数。
- **传递请求上下文。** 数据库操作使用 `db.WithContext(ctx)`，调用外部服务时继续传递 `ctx`。在 HTTP 入口将错误映射为状态码，底层错误详情留在服务端日志中。

## 开发与部署的区别

[本地开发](../../getting-started/)时，Vite 将 API 和文档首屏请求转给 Go。生产构建时，Vite 把资源写入 `backend/cmd/dist/`，Go 通过 [`web.go`](https://github.com/dingshaohuax/wiki/blob/main/backend/cmd/web.go) 将它们嵌入可执行文件。构建命令见[构建与验证](../build/)。

`doc/` 是独立的 Astro 文档站。GitHub Pages 只发布 `doc/dist/`，不连接 Wiki 数据库。
