# Wiki 多用户开发与验证

每位作者都能在同一个 Wiki 站点独立写作、管理和分享知识库。站点也可供个人使用。当前范围不含协同编辑、共享工作区、团队权限和会员。

## 从空库启动新站

- **本地开发**按[快速开始](README.md#快速开始)连接独立的 PostgreSQL 空库。使用有建表权限的账号，设置 `WIKI_AUTO_MIGRATE=true`。本地调试可设置 `AUTH_LOG_CODE=true`，运行 `task dev` 后从后端终端获取初始化链接和验证码。
- **服务器部署**按[部署说明](deploy/README.md)准备空库，依次执行[建表脚本](backend/internal/library/schema.sql)和[运行账号授权脚本](deploy/wiki-role.sql)。配置 SMTP，保持 `WIKI_AUTO_MIGRATE=false` 和 `AUTH_LOG_CODE=false`。将 `WIKI_PUBLIC_URL` 设为站点根地址，可生成完整的初始化链接，启用注册审核时必填。
- **首次访问**按首页提示打开启动日志中的[站长初始化链接](deploy/README.md#初始化站长)。用户名、邮箱和 6 位验证码均为必填。提交成功后自动登录并返回首页。站长账号保存在数据库中。未配置 SMTP 且关闭本地验证码时，站点只读，不生成初始化链接。
- **启用评论**时，按 [Artalk 部署说明](deploy/artalk/README.md#首次接入)创建评论服务，并使用实际的 `ARTALK_SITE` 执行[评论权限脚本](deploy/artalk/visibility.sql)。个人留言板使用用户 ID 标识，注册后自动生效。

新站的两份脚本已包含加密块表和授权。已有多用户站点请先[检查升级路径和运行账号权限](deploy/README.md#已有站点启用加密块)。已有存储配额时只需 [document-blocks.sql](deploy/document-blocks.sql)。使用 GitHub Actions 时在发布前单独执行。

配置示例见 [`.env.example`](.env.example)。请勿分享真实密钥、验证码、初始化链接、审核链接或数据库备份。

## 产品规则

### 账号和注册

- 每个站点只有一位站长，固定为用户 ID 1，用户名在初始化时填写。普通注册始终创建成员。
- `username` 同时用于密码登录和公开主页，全站唯一。站长初始化和成员注册共用 `ValidUsername`，长度为 2–32 个字符，可用小写英文字母、数字和连字符，以字母开头，以字母或数字结尾。`admin`、`api` 等系统路径保留。在个人资料中改名时仅允许小写字母和数字，长度和首位规则相同。昵称可修改、可重复，未设置时显示用户名。邮箱不在公开主页展示。
- [demo.sql](demo.sql) 在站长尚未初始化时用 `owner` 占位，供只读浏览。初始化会将该账号的用户名改为表单所填的值，示例内容仍归用户 ID 1 所有。初始化后导入示例会沿用站长的实际用户名。
- 个人资料包括昵称、简介、头像和横幅。登录可以用邮箱验证码，也可以在「账户安全」设置密码后使用用户名登录。
- 站长在「站点设置」保存两个开关，立即生效。数据库字段为 `site_settings.allow_registration` 和 `require_approval`，默认分别为关、开。

| 允许注册 | 需要审核 | 实际流程 |
| --- | --- | --- |
| 关 | 任意 | 隐藏注册入口，后端拒绝发注册验证码和提交新申请。已有账号正常登录 |
| 开 | 开 | 填用户名、邮箱验证码和申请理由。站长收到审核邮件，同意后用户用邮箱验证码登录 |
| 开 | 关 | 填用户名并验证邮箱，无需理由，注册后自动登录 |

审核链接有效期 24 小时，数据库只存令牌摘要。预览不会消耗链接，同意或拒绝只能成功一次。**持有链接即可审批**，不要转发。待审期间保留用户名和邮箱。关闭注册或切换为免审核后，原有申请仍须单独决定，不会自动获批。站长可在「用户管理」停用或启用成员，停用会使已有会话失效，保留原内容和访问权限。

### 个人主页与分享

| 地址示例 | 用途 |
| --- | --- |
| `/` | 待初始化时提示从服务器获取链接，其他时候显示产品介绍 |
| `/admin/setup#…` | 站长初始化页面，填写用户名、邮箱和 6 位验证码。链接 30 分钟内有效，完成或重启后失效 |
| `/recent`、`/books`、`/guestbook` | 全站「最近」「知识库」「留言板」。留言板依赖评论配置 |
| `/guestbook/dingshaohua` | 作者的公开留言板，访客可从作者主页进入并留言。与全站和其他作者的留言板分开保存留言、回复和草稿 |
| `/dingshaohua` | 作者主页，默认在「最近」标签页展示该作者的公开文档，可复制主页链接 |
| `/dingshaohua?view=books` | 作者的知识库。本人可管理分类、手册和独立文档，其他人只看到允许访问的内容 |
| `/dingshaohua/python`、`/dingshaohua/python/start` | 手册和章节。章节末段可用 Slug 或文档 ID |
| `/article/{id}`、`/doc/{id}` | 独立阅读，以及公开文档跳转到当前正文地址 |

登录或免审核注册成功后刷新当前页面，退出后返回产品介绍页 `/`。点头像 →「我的主页」进入自己的 `/用户名` 主页，点「写文档」创建独立文档，点「知识库」管理文档、手册和分类。个人主页显示横幅和内容统计，横幅可在「个人设置」→「基本资料」修改。

产品介绍页文案固定，不加载全站目录、「最近」列表或榜单。全站「最近」支持按文档标题、手册名、作者用户名或昵称搜索。个人主页只搜索当前作者的文档标题。启用评论后，访客无需登录即可在留言板公开留言。

### 隔离和权限

加密块的产品范围、请求格式、编辑器补丁和部署检查见[文档加密块需求与技术方案](DOCUMENT_BLOCKS_HANDOFF.md)。

- 配置 Artalk 管理凭据后，只有站长能在 Wiki 内编辑、删除留言。后端同时核对作者、站点、页面键和评论 ID。
- **站长访问其他人的内容时遵守访客规则。** 公开内容可读，密码内容要逐级解锁，隐藏内容不可见。站长无权代写、整本导出或读取他人私密附件。此约束作用于应用和接口，服务器、数据库、云存储凭据仍能访问底层数据。
- 分类、手册和文档使用 `user_id`，手册路径按 `(user_id, path)` 唯一。不同作者可以各有一本 `python`。独立文档可选分类，手册内的章节和分组归属同一位作者。写操作根据登录会话判断作者，不能信任客户端提交的归属信息。
- 正文、目录、「最近」列表、搜索、首屏 HTML、独立阅读、评论和附件均要遵守对应权限。整本导出和导入只用于本人的手册，读者可下载有权阅读的单篇。
- [加密块](doc/src/content/docs/guide/blocks.md)默认仅作者可见。读者必须先能打开本文，再按块输入密码或登录获授权的账号。用户名可检索，授权按用户 ID 记录。只有作者能改内容和权限。只读源码和单篇导出只展开当前可读内容，顶栏复制正文和创建副本跳过全部块。
- 块正文在数据库和导出文件中均为明文。站内附件继续检查来源文档权限，资源清理须包含块内引用。
- 所有用户的对象目录为 `users/{用户ID}/assets/`。站点资源归用户 1。上传查重、跨文档复制和导入复用限本人目录。
- 成员默认可用 100 MB，站长不限额。站长在「用户管理」设置 `site_settings.default_limit_mb` 及单人例外 `users.storage_limit_mb`，后者为 NULL 时跟随默认值。服务端对同一成员的新增上传串行核对云端用量。超额后仍可复用本人已有文件。
- 个人在 `/account/storage` 清理自己的资源，站长在 `/admin/cleanup` 管理全站。删除前按用户核对正文、首屏 HTML、封面、头像和横幅等引用，保护上传不足 24 小时的对象。站长看到的其他成员候选项匿名显示。**定时清理默认每天北京时间 03:00 执行，开发环境不要连接生产对象存储。**

## 代码入口

| 任务 | 建议先读 |
| --- | --- |
| 站长初始化 | [setup.go](backend/internal/auth/setup.go)、[Setup.tsx](frontend/src/pages/Setup.tsx)、[setup_test.go](backend/cmd/setup_test.go) |
| 登录、注册、审批 | [auth.go](backend/internal/auth/auth.go)、[password.go](backend/internal/auth/password.go)、[registration.go](backend/internal/auth/registration.go) |
| 数据模型、目录和权限 | [schema.sql](backend/internal/library/schema.sql)、[handler.go](backend/internal/library/handler.go)、[permission.go](backend/internal/library/permission.go)、[profile.go](backend/internal/library/profile.go) |
| 注册开关和管理界面 | [site_settings.go](backend/internal/library/site_settings.go)、[Settings.tsx](frontend/src/pages/Settings.tsx)、[AuthDialog.tsx](frontend/src/components/AuthDialog.tsx)、[Review.tsx](frontend/src/pages/Review.tsx)、[Users.tsx](frontend/src/pages/Users.tsx) |
| 地址、分享和首屏 | [main.tsx](frontend/src/main.tsx)、[paths.ts](frontend/src/api/paths.ts)、[Library.tsx](frontend/src/pages/Library.tsx)、[Reader.tsx](frontend/src/pages/Reader.tsx)、[document.go](backend/cmd/document.go)、[vite.config.ts](frontend/vite.config.ts) |
| 产品介绍页和站点预览 | [Landing.tsx](frontend/src/pages/Landing.tsx)、[landing.css](frontend/src/pages/landing.css)、[Settings.tsx](frontend/src/pages/Settings.tsx) |
| 文档和手册互动榜 `GET /api/rankings` | [rankings.go](backend/internal/library/rankings.go)、[stats.go](backend/internal/artalk/stats.go)、[ranking_test.go](backend/cmd/ranking_test.go)、[stats_test.go](backend/internal/artalk/stats_test.go) |
| 全站和个人留言板 | [Comments.tsx](frontend/src/components/Comments.tsx)、[comments.go](backend/internal/library/comments.go)、[visibility.sql](deploy/artalk/visibility.sql)、[comments_test.go](backend/cmd/comments_test.go) |
| 加密块、解锁和源码编辑 | [blocks.go](backend/internal/library/blocks.go)、[DocumentBlock.tsx](frontend/src/components/DocumentBlock.tsx)、[blocks.ts](frontend/src/api/blocks.ts)、[sourceBlocks.ts](frontend/src/components/source/sourceBlocks.ts) |
| 附件、配额、清理和导出 | [assets.go](backend/internal/library/assets.go)、[storage.go](backend/internal/library/storage.go)、[cleanup.go](backend/internal/library/cleanup.go)、[cleanup_refs.go](backend/internal/library/cleanup_refs.go)、[client.go](backend/internal/dogecloud/client.go)、[exportDocuments.ts](frontend/src/components/exportDocuments.ts) |

站长未绑定邮箱且已启用发信时，`GET /api/session` 返回 `setupRequired: true`。初始化发码走 `POST /api/auth/setup/code`，提交走 `POST /api/auth/setup`，提交时必须提供 `username`、`email` 和 `code`。两步都校验链接中的令牌。

注册发码走 `POST /api/auth/apply/code`，提交走 `POST /api/auth/apply`。返回 `pending: true` 时等待审核，`false` 时已建立会话。`POST /api/auth/review` 省略 `approve` 表示预览。`/api/library` 不带用户名时返回全站公开目录，个人目录和「最近」列表按 `?username=…` 筛选，`/api/books/{path}` 必须带用户名。

## 测试与验收

本地曾用 Artalk 2.10.1 联调。文档和手册榜直接使用 Artalk 的评论数和点赞数，无需额外统计阅读量。测试时要覆盖最近 100 页之外的文档、隐藏和加密内容的排除、评论服务离线时的排序，以及全站和个人留言板的隔离。

本地验证码和模拟存储可验证应用流程。上线验收时另行确认 SMTP 真实投递和独立存储空间的上传、读取与清理。

按[快速开始](README.md#快速开始)准备开发工具。将 `TEST_PGSQL_PARAMS` 指向独立测试库，测试账号需能创建 schema。未配置时部分集成测试会跳过。先构建前端，再运行带生产标签的后端测试。

```bash
task install
pnpm --dir doc install --frozen-lockfile
pnpm --dir frontend test
pnpm --dir frontend build
go -C backend vet ./...
go -C backend test ./... -count=1
go -C backend test -tags production ./... -count=1
pnpm --dir doc build
```

在独立环境中复验以下场景。

1. 在新站验证只有通过初始化链接才能创建站长，完成后自动登录，链接不能重用。重启服务后直接登录，验证首页、阅读页登录后均停留在当前页，退出后返回产品介绍页。检查手机导航和个人主页，仅本人能看到管理按钮。
2. 在全站和两位作者的留言板分别留言、回复、保存草稿，刷新后检查各自归属。普通成员不能代改留言。
3. 切换三种注册状态，检查待审占名、拒绝后重试及链接不能重复使用。让两位作者使用相同昵称和手册路径，检查内容和附件的访问范围。
4. 在独立测试存储中导入、导出并扫描资源，确认跨账号不会误用或误删。
5. 在公开文档中添加三种加密块，分别用作者、被授权成员和匿名访客检查阅读、编辑、源码和导出。改密和撤销授权后重新读取，并确认公开首屏、摘要和封面不含块内容。

相关测试见 [blocks_test.go](backend/cmd/blocks_test.go)、[blocks.test.mjs](frontend/tests/blocks.test.mjs)、[sourceBlocks.test.mjs](frontend/tests/sourceBlocks.test.mjs)、[setup_test.go](backend/cmd/setup_test.go)、[registration_test.go](backend/cmd/registration_test.go)、[isolation_test.go](backend/cmd/isolation_test.go)、[profile_test.go](backend/cmd/profile_test.go)、[document_test.go](backend/cmd/document_test.go)。
