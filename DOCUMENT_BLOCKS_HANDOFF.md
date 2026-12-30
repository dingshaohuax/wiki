# 文档加密块需求与技术方案

本次开发分支为 `feat/document-blocks`，起点是 `main` 的 `dfc627c`。独立文档和手册章节的加密块、用户授权、源码、导出、数据库脚本和说明文档均已实现。交接时已完成本地验证，尚未合并到 `main`，也未对线上库执行 SQL。**合并前先核对目标库的表和授权**，推送到 `main` 可能触发自动发布。

## 在另一台电脑接手

在已克隆的仓库根目录运行以下命令。已有本地同名分支时直接用 `git switch feat/document-blocks` 切换。

```bash
git fetch origin
git switch --track origin/feat/document-blocks
git status --short --branch
git diff --stat dfc627c...HEAD
```

可以把下面这段话直接发给新的 AI 会话。

> 请先读仓库根目录的 DOCUMENT_BLOCKS_HANDOFF.md，核对当前分支和已有改动，沿用已实现的加密块方案。请先在独立开发库验证作者、授权成员和匿名访客的完整流程，按我接下来的反馈继续修改。请保留图片附件的原有权限、作者独占编辑权和按可见范围查看源码及导出的规则。

- 看界面和操作步骤，读[加密块使用指南](doc/src/content/docs/guide/blocks.md)。查看用户、站长和多用户隔离规则，读[多用户交接文档](MULTI_USER_HANDOFF.md)。
- 按[本地运行](doc/src/content/docs/getting-started.md)准备 Go 1.26+、Node.js 24、pnpm 12、Task 和 PostgreSQL 15+。新电脑需要自己的 `.env` 和独立开发库，演示账号和本地数据库不随 Git 同步。
- 本地空库可用有建表权限的账号设置 `WIKI_AUTO_MIGRATE=true`，本机 HTTP 设置 `COOKIE_SECURE=false`、`WIKI_TRUST_PROXY=false`，仅限本地调试时启用 `AUTH_LOG_CODE=true`。运行 `task dev`，从终端取初始化链接和验证码，打开 [本地 Wiki](http://localhost:5174/)。
- 想验证指定用户权限，先初始化站长，再开启本地注册，创建第二个账号。可用两个浏览器用户配置和一个无痕窗口同时扮演作者、成员和匿名访客。无需接入正式邮件、Artalk 或多吉云。

## 已确认的产品范围

一篇文档可以混合普通段落和多个受限段落。例如公开旅行路线，给集合地点设密码，只向被选中的朋友展示预订信息，把个人备忘留给自己。作者在可视化模式用顶栏锁图标或段落六点菜单插入加密块，手机端从「…」进入。块内沿用 Markdown 编辑器，可以写列表、表格、代码、公式及插入图片和附件。

**先判断能否打开文档，再判断每一块。** 读者需要满足手册、所有上级文档和本文的访问条件。块授权无法打开隐藏文档，也不会赋予编辑权。下表假设读者已经可以打开本文。

| 身份 | 仅自己可见 `hidden` | 密码访问 `password` | 指定用户可见 `users` | 编辑权限 |
| --- | --- | --- | --- | --- |
| 文档作者 | 可读 | 直接可读 | 可读，可管理名单 | 可改正文、块内容和权限 |
| 被选中的登录用户 | 不显示 | 仍需单独输入块密码 | 直接可读 | 只读 |
| 其他登录用户，含非作者站长 | 不显示 | 需输入块密码 | 不显示 | 只读 |
| 匿名访客 | 不显示 | 可直接输入块密码 | 不显示 | 只读 |

新块默认仅自己可见。用户名搜索支持部分匹配和多选，授权绑定用户 ID，改名后仍然有效。撤销授权或更换密码后，下次请求按新权限判断。已展示的页面不会远程擦除，已下载的文件无法收回。

### 源码、导入导出与复制

| 操作 | 实际行为 |
| --- | --- |
| 作者点「源码」 | 可修改正文和分隔行，剪切、粘贴、删除整块，清空全文，撤销或重做。密码和授权仍在可视化模式设置 |
| 读者点「查看源码」或导出单篇 | 重新获取可读块，按原位置展开已授权或已解锁的内容，不含块 ID 和分隔行，跳过其余块 |
| 作者导出 Markdown 或 ZIP | 当前篇使用编辑草稿，含全部块。整本 ZIP 仅手册作者可导出，其他章节从服务器读取 |
| 重新导入 | 展开后的内容成为普通正文，不恢复块、密码或用户名单。Wiki ZIP 用条目注释将原来含块的章节标为隐藏。普通 Markdown 导入默认公开 |
| 顶栏「复制 Markdown 正文」和「创建副本」 | 所有加密块都跳过，包括作者自己的块。用户仍可以手动复制已看到的文字 |

### 访问边界

- **加密块采用服务端访问控制。** 块正文在数据库、备份和有权导出的文件里均为明文。访问密码保存 bcrypt 哈希。当前方案未提供端到端加密或数据库密文存储。
- **按需求保持文件权限不变。** 图片、音视频和附件沿用来源文档权限。能读来源文档的人拿到文件链接即可访问。块内仅有的文件引用也参与附件访问和清理判断。外链继续遵循来源网站规则。
- 普通正文和首屏不包含块内文字。底层 Markdown 和首屏 JSON 可能包含块的 UUID，可据此判断存在占位符。公开文档的评论仍公开。

## 技术方案

### 主文档存位置，独立表存内容

[表结构](backend/internal/library/schema.sql)把排列顺序留给主文档，权限和内容单独读取。这样列表、公开 HTML 和搜索摘要无需接触受限正文。

| 数据位置 | 内容与约束 |
| --- | --- |
| `wiki.documents.content` | 每块在原位置独占一行 `:::secret{UUID}`，UUID 为小写。没有结束行，也不保存块正文、密码或授权名单 |
| `wiki.document_blocks` | UUID 主键，`document_id` 指向文档并建索引，`content` 存 Markdown，`permission` 为三种权限之一，仅密码模式有 `view_pwd` |
| `wiki.document_block_users` | `(block_id, user_id)` 联合主键。删除文档时级联删除块和名单，删除用户时清理其授权 |

文档继续用 `documents.user_id` 判断作者，块与文档共用版本号。UUID 用于定位，知道 UUID 不能获得阅读权限。新版编辑器沿用以上存储格式。已部署加密块的站点无需额外执行 SQL。

### API 和保存一致性

| 入口 | 调用规则 |
| --- | --- |
| `GET /api/block-users?q=片段` | 登录后按用户名查找，前端去掉开头的 @。排除自己及已停用用户，最多返回 20 条，包含 ID、用户名和昵称 |
| `GET /api/documents/{id}/blocks` | 同一个只读事务中检查文档权限、版本和块权限，返回 `{version, blocks}`。作者可读全部块和名单，其他人只收到可读块和密码框所需信息 |
| `POST /api/documents/{id}/blocks/{blockId}/unlock` | 提交 `password`，校验文档归属关系和密码，成功后签发该块的 HttpOnly Cookie，再拉取块列表 |
| `PUT /api/documents/{id}` | 作者保存 `title`、`content` 和 `version`。有块引用时提交完整的 `blocks` 数组。每块包含 `id`、`content`、`permission`，按模式附加 `password` 或 `userIds` |

1. [blocks.go](backend/internal/library/blocks.go) 中的 `withReadableDocument` 使用 PostgreSQL 可重复读快照。未获授权的私密块和指定用户块直接省略。未解锁的密码块仅返回 ID、模式，缺少 `content` 表示锁定，空字符串表示已获准读取的空块。前端发现版本与主文档不符时提示刷新。
2. [permission.go](backend/internal/library/permission.go) 复用文档密码校验、限频和签名 Cookie。凭据按块隔离，绑定账号或访客身份，有效期 24 小时。已有密码留空保留原哈希，改密后旧凭据失效。密码不能全为空格，按 UTF-8 最多 72 字节。
3. [documents.go](backend/internal/library/documents.go) 的 `saveDocument` 校验占位符与块一一对应，按作者和版本锁定文档行，事务内同步块、授权和正文。拒绝重复、嵌套、跨文档复用 ID 及无效授权。块正文或权限变化也递增文档版本，冲突返回 409，事务失败不落部分修改。
4. **正文没有有效块引用时，省略 `blocks` 或提交 `blocks: []` 都会删除该文档的全部块和授权。** 作者和版本校验仍然生效。新建、导入和创建副本时移除孤立的占位行。静态 HTML、摘要和封面跳过块内容。

### 前端与编辑器

- [Reader.tsx](frontend/src/pages/Reader.tsx) 和 [ArticleReader.tsx](frontend/src/pages/ArticleReader.tsx) 覆盖手册和独立阅读入口。[blocks.ts](frontend/src/api/blocks.ts) 负责识别引用、加载、展开和构造请求。[useDocument.ts](frontend/src/pages/useDocument.ts) 统一管理正文、块草稿、自动保存与版本。解锁只刷新只读内容。
- [DocumentBlock.tsx](frontend/src/components/DocumentBlock.tsx) 通过 `@dingshaohuax/md-editor@0.0.22` 的 `customBlocks` 注册 `secret` 容器，设置 `content: 'markdown'`。整篇文档共用一个可视化编辑器。作者可从加密块标题旁的六点菜单选择「删除」，直接删除整块。
- [richBlocks.ts](frontend/src/components/richBlocks.ts) 在主文档解析出空容器后，按 ID 填入可读正文。密码解锁后原地更新，不重建编辑器。保存时先把容器拆成单行引用和独立块正文，再分别序列化，避免块内文字混入主文档。
- Wiki 实现 `create` 和 `onDuplicate`，为新块和整块副本分配独立 UUID，默认仅自己可见。同一文档内剪切移动保留 ID 和权限。剪切密码块后若删除已保存，原密码哈希已清除，再粘贴按仅自己可见恢复。
- [sourceBlocks.ts](frontend/src/components/source/sourceBlocks.ts) 在 CodeMirror 中使用编辑器原生容器语法。开始行是 `:::secret{id="uuid"}` 或 `:::secret{#uuid}`，结束行是 `:::`。块内正文可能提前结束容器时，自动加宽两端围栏。保存时拆回单行引用和独立块正文。作者直接修改或删除围栏时不拦截、不弹窗。留在块外的文字会作为普通正文自动保存，按文档权限可见。
- [ReaderTools.tsx](frontend/src/components/ReaderTools.tsx)、[DownloadButton.tsx](frontend/src/components/DownloadButton.tsx) 和 [exportDocuments.ts](frontend/src/components/exportDocuments.ts) 通过 `visibleArticle` 展开可见内容。读者入口需丢弃旧块快照，作者导出当前草稿时保留。
- [跨文档粘贴和转存](doc/src/content/docs/guide/assets.md)同时处理普通正文和块内资源。[assets.go](backend/internal/library/assets.go) 与 [cleanup_refs.go](backend/internal/library/cleanup_refs.go) 检查两处引用，保留仅在块内使用的附件。

## 初始化和上线顺序

详细命令见[部署说明](deploy/README.md#已有站点启用加密块)和[文档站升级指南](doc/src/content/docs/deployment/maintenance.md#已有站点升级)。

| 环境 | 操作 |
| --- | --- |
| 新生产库 | 先执行 [schema.sql](backend/internal/library/schema.sql)，再用 psql 执行 [wiki-role.sql](deploy/wiki-role.sql)。已包含两张表和默认运行角色的授权 |
| 已有配额字段的旧多用户库 | 先备份，用管理员在原库执行 [document-blocks.sql](deploy/document-blocks.sql)。自带事务，可重复执行，自动授权已存在的 `wiki_web` |
| 更早的多用户库，缺少配额字段 | 备份后按[跨版本说明](deploy/README.md#已有站点启用存储配额)执行新版全量脚本和授权。保留原库、角色、站长和配置 |
| 已经执行过升级 SQL | 直接[核对权限](deploy/README.md#核对加密块表权限)，确认两行均为 `ready = t`。自定义运行账号需核对两张表的 SELECT、INSERT、UPDATE、DELETE |

生产保持 `WIKI_AUTO_MIGRATE=false`。即使站点暂时不插入加密块，文档保存和附件相关查询也依赖新表。`task package` 含 SQL，安装程序不会执行它们。[自动发布工作流](.github/workflows/deploy.yml)不包含迁移步骤。先确认数据库就绪，再合并或发布。已接入 Artalk 的环境无需重建评论库。

## 验证和后续工作

本次已在本地验证独立文档和手册、三种身份、可视化与源码切换、解锁和导出。前端测试通过，Go 的开发与生产构建测试及 `go vet` 通过。独立 PostgreSQL 实例验证了新表、增量脚本重复执行、缺失授权检测和原有 17 篇示例文档保留。另用干净目录安装依赖、打包并核对 SQL，构建了文档站。线上数据库、真实对象存储和正式发布仍需在对应环境核实。

### 在新环境复验

先设置 `TEST_PGSQL_PARAMS` 指向**独立测试库**。账号需能创建临时 schema，未配置时部分集成测试会跳过。以下命令在仓库根目录运行。

```bash
task install
pnpm --dir frontend test
pnpm --dir frontend build
go -C backend vet ./...
go -C backend test -count=1 ./...
go -C backend test -count=1 -tags production ./...
pnpm --dir doc install --frozen-lockfile
pnpm --dir doc build
```

只查加密块时可运行 `go -C backend test ./cmd -run '^TestDocumentBlocks$' -count=1 -v`，确认输出为 PASS 且没有跳过。用例见[后端集成测试](backend/cmd/blocks_test.go)、[导出和权限测试](frontend/tests/blocks.test.mjs)、[可视化编辑测试](frontend/tests/richBlocks.test.mjs)、[源码编辑测试](frontend/tests/sourceBlocks.test.mjs)。

### 交互验收清单

1. 作者在公开文档里插入三个块，分别写入不同的测试文字并设置三种权限。切换源码修改其中一块，保存并刷新。用另一窗口并发编辑，确认旧版本不会覆盖新内容。
2. 访客看到普通正文和密码框。解锁前后分别检查「查看源码」、Markdown 和 ZIP，只应新增密码块内容。被授权成员登录后能看到指定段落，仍无法编辑。再验证上级手册设密后必须先解锁上级。
3. 改块密码、移除成员并刷新，检查旧凭据与旧授权失效。检查网页首屏、最近列表、复制正文和创建副本均无块内文字。作者导出整本再导入，原含块章节应隐藏且正文已展开。
4. 在独立测试存储中转存普通正文和块内引用的资源，确认两处地址都已更新，清理扫描会保留仅由块引用的文件。按来源文档权限验证链接访问。检查手机菜单、深色模式、中文输入和切换章节时的保存。
5. 用测试文字在源码里剪切移动和复制整块，确认原块保留权限、副本仅自己可见。删掉副本的两行分隔符，等自动保存后用访客窗口刷新，确认文字已按普通正文显示。

### 当前限制

- 每篇最多 100 个顶层块，不能嵌套。单块最多 200 万字符、1,000 名授权用户，整个保存请求仍受 8 MiB 限制。
- ZIP 导出会在展开块和改写链接后重新检查字数。单篇正文超过 200 万字符，或所有标题和正文合计超过 20 MiB，会停止打包。单篇 Markdown 可单独下载。
- 占位符按整行匹配，写代码示例时避免把符合格式的真实 UUID 标记单独放一行。
- 若后续需要附件单独鉴权、加密备份或可恢复块权限的导出格式，应先明确新需求和兼容方式。
