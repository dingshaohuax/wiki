# Wiki 多人改造交接

**目标是让几位朋友共用一个 Wiki 站点，各自写作、管理和分享自己的知识库。** 保留个人使用体验。当前范围不含协同编辑、共享工作区、团队权限、会员和存储配额。

## 当前进展（2026-12-19）

**功能已在 `codex/multi-user` 实现并通过本地验证，尚未合并到 `main` 或部署，未操作正式库。**

| 提交 | 已完成 |
| --- | --- |
| `834f8db` | 多用户独立写作、内容隔离、个人资料、注册开关与审核 |
| `f448d45` | 全站首页与个人主页分开、登录跳转、最近编辑、全站搜索、互动双榜、独立个人留言板 |

继续时先看 `git diff --stat 834f8db..f448d45`。**上线前先核对现有数据库版本和 Artalk 权限视图**。排行榜直接复用 Artalk 数据，无需阅读量脚本。个人留言板需要让旧站的评论权限视图识别作者路径，见[部署检查](#部署前先确认库的状态)。

## 换一台电脑接着做

单人登录版标签是 `single-user`，对应提交 `0541ea3`。多人版在 `codex/multi-user` 分支。进入已克隆的仓库后，先检查本地是否有未保存的改动，再切换分支。

```bash
git status --short --branch
git fetch origin --tags
git switch codex/multi-user
git pull --ff-only origin codex/multi-user
git diff --stat single-user..HEAD
```

如果本地尚无这个分支且 Git 无法自动匹配，使用 `git switch --track origin/codex/multi-user`。标签只保存代码，数据库、对象存储和环境变量需要单独备份。

## 已确定并实现的产品规则

### 账号和注册

- 每个站点只有一位站长，固定为用户 ID 1。服务启动时根据 `USER_USERNAME` 和 `USER_EMAIL` 初始化。普通注册始终创建成员。修改站长邮箱会清除旧密码和会话，已有站长不能通过改环境变量重命名。
- `username` 同时用于密码登录和公开主页，全站唯一，可在个人资料中修改。允许 2–32 位小写字母、数字和连字符，首位必须是字母，末位不能为连字符。`admin`、`api` 等系统路径保留。昵称可修改、可重复，未设置时显示用户名。邮箱不在公开主页展示。
- 个人资料包括昵称、简介、头像和横幅。登录可以用邮箱验证码，也可以在「账户安全」设置密码后使用用户名登录。
- 站长在「站点设置」保存两个开关，立即生效。数据库字段为 `site_settings.allow_registration` 和 `require_approval`，默认分别为关、开。已移除 `ALLOW_REGISTRATION` 环境变量和邀请注册方案。

| 允许注册 | 需要审核 | 实际流程 |
| --- | --- | --- |
| 关 | 任意 | 隐藏注册入口，后端拒绝发注册验证码和提交新申请。已有账号正常登录 |
| 开 | 开 | 填用户名、邮箱验证码和申请理由。站长收到审核邮件，同意后用户用邮箱验证码登录 |
| 开 | 关 | 填用户名并验证邮箱，无需理由，注册后自动登录 |

审核链接有效期 24 小时，数据库只存令牌摘要。预览不会消耗链接，同意或拒绝只能成功一次。**持有链接即可审批**，不要转发。待审期间保留用户名和邮箱。关闭注册或切换为免审核后，原有申请仍须单独决定，不会自动获批。站长可在「用户管理」停用或启用成员，停用会使已有会话失效，保留原内容和访问权限。

### 个人主页与分享

| 地址示例 | 用途 |
| --- | --- |
| `/` | 访客和已登录用户均可查看产品介绍 |
| `/recent`、`/books`、`/guestbook` | 全站最近发布、全部手册、留言板。留言板依赖评论配置 |
| `/guestbook/dingshaohua` | 作者的公开留言板，访客可从作者主页进入并留言。与全站和其他作者的留言板分开保存留言、回复和草稿 |
| `/dingshaohua` | 作者主页，默认展示该作者最近公开发布的文档，可复制主页链接 |
| `/dingshaohua?view=books` | 作者全部手册。本人可管理分类和手册，其他人只看到允许访问的部分 |
| `/dingshaohua/python`、`/dingshaohua/python/start` | 手册和章节。章节末段可用 Slug 或文档 ID |
| `/article/{id}`、`/doc/{id}` | 独立阅读，以及公开文档跳转到当前正文地址 |

个人主页沿用 `single-user` 的横幅、统计、文档和手册布局。登录或免审核注册成功后刷新当前页面。点头像 →「我的主页」进入自己的 `/用户名` 主页。退出后返回产品介绍页 `/`。首页文案固定，横幅仍可在站点设置中调整。

产品介绍页不加载全站目录、最近发布或榜单。全站列表仍可通过原地址直达，旧搜索书签 `/?q=…` 转到 `/recent?q=…`。全站「最近发布」支持按文档标题、手册名、作者用户名或昵称搜索。个人主页只搜索当前作者的文档标题。

个人留言板沿用 `guestbook` 命名。分享时使用 `/guestbook/用户名`，新用户的 Artalk 页面键使用用户 ID，升级前的用户保留原始页面键。`/用户名/guestbook` 优先打开同名手册，浏览器查不到手册时才转到个人留言板。访客无需登录即可公开留言。

头像菜单 →「我的主页」→「全部手册」是作者管理入口。全站不再单列「我的手册」。已取消独立的 `handle`、`legacy_path`、`/mine` 和 `/book/…` 回退。之前分享的旧手册链接要换成用户名路径。

### 隔离和权限

- 配置 Artalk 管理凭据后，只有站长能在 Wiki 内编辑、删除留言。后端同时核对作者、站点、页面键和评论 ID。
- **站长访问其他人的内容时遵守访客规则。** 公开内容可读，密码内容要逐级解锁，隐藏内容不可见。站长无权代写、整本导出或读取他人私密附件。此约束作用于应用和接口，服务器、数据库、云存储凭据仍能访问底层数据。
- 分类和手册使用 `user_id`，手册路径按 `(user_id, path)` 唯一。不同作者可以各有一本 `python`。文档和分组沿所属手册判定归属。写操作根据登录会话判断作者，不能信任客户端提交的归属信息。
- 正文、目录、最近发布、搜索、首屏 HTML、独立阅读、评论和附件均要遵守对应权限。整本导出和导入只用于本人的手册，读者可下载有权阅读的单篇。
- 所有用户的对象目录为 `users/{用户ID}/assets/`。站点资源归用户 1。升级见 [附件迁移说明](deploy/README.md#附件目录迁移)。上传查重、跨文档复制和导入复用限本人目录。
- 站长负责资源清理。按用户核对正文、首屏 HTML、封面、头像和横幅等引用，保护上传不足 24 小时的对象，删除前再次核对。其他成员的候选项匿名显示。**定时清理默认开启，开发环境不要连接生产对象存储。**

## 代码入口

| 任务 | 建议先读 |
| --- | --- |
| 站长初始化、登录、注册、审批 | [auth.go](backend/internal/auth/auth.go)、[password.go](backend/internal/auth/password.go)、[registration.go](backend/internal/auth/registration.go) |
| 数据模型、目录和权限 | [schema.sql](backend/internal/library/schema.sql)、[handler.go](backend/internal/library/handler.go)、[permission.go](backend/internal/library/permission.go)、[profile.go](backend/internal/library/profile.go) |
| 注册开关和管理界面 | [site_settings.go](backend/internal/library/site_settings.go)、[Settings.tsx](frontend/src/pages/Settings.tsx)、[AuthDialog.tsx](frontend/src/components/AuthDialog.tsx)、[Review.tsx](frontend/src/pages/Review.tsx)、[Users.tsx](frontend/src/pages/Users.tsx) |
| 地址、分享和首屏 | [main.tsx](frontend/src/main.tsx)、[paths.ts](frontend/src/api/paths.ts)、[Library.tsx](frontend/src/pages/Library.tsx)、[Reader.tsx](frontend/src/pages/Reader.tsx)、[document.go](backend/cmd/document.go)、[vite.config.ts](frontend/vite.config.ts) |
| 产品介绍页和横幅预览 | [Landing.tsx](frontend/src/pages/Landing.tsx)、[landing.css](frontend/src/pages/landing.css)、[Settings.tsx](frontend/src/pages/Settings.tsx) |
| 保留的榜单接口 `GET /api/rankings` | [rankings.go](backend/internal/library/rankings.go)、[stats.go](backend/internal/artalk/stats.go)、[ranking_test.go](backend/cmd/ranking_test.go)、[stats_test.go](backend/internal/artalk/stats_test.go) |
| 全站和个人留言板 | [Comments.tsx](frontend/src/components/Comments.tsx)、[comments.go](backend/internal/library/comments.go)、[visibility.sql](deploy/artalk/visibility.sql)、[comments_test.go](backend/cmd/comments_test.go) |
| 附件、清理和导出 | [assets.go](backend/internal/library/assets.go)、[cleanup.go](backend/internal/library/cleanup.go)、[cleanup_refs.go](backend/internal/library/cleanup_refs.go)、[client.go](backend/internal/dogecloud/client.go)、[exportDocuments.ts](frontend/src/components/exportDocuments.ts) |

注册发码走 `POST /api/auth/apply/code`，提交走 `POST /api/auth/apply`。返回 `pending: true` 时等待审核，`false` 时已建立会话。`POST /api/auth/review` 省略 `approve` 表示预览。`/api/library` 不带用户名时返回全站公开目录，个人目录和最近发布按 `?username=…` 筛选，`/api/books/{path}` 必须带用户名。

## 部署前先确认库的状态

### 多人版业务表

旧版用户名迁移适用于**只有一位站长、没有待审申请**的已有站点。真实数据库是否执行过之前的 SQL 尚未确认。先核对表结构，避免重复执行。需要用户执行的 SQL 请直接完整贴出来，用户自行操作正式库。

```sql
SELECT table_name, column_name
FROM information_schema.columns
WHERE table_schema = 'wiki'
  AND (table_name, column_name) IN (
    ('users', 'singleton'), ('users', 'handle'), ('books', 'user_id'),
    ('registration_requests', 'username'),
    ('site_settings', 'allow_registration'), ('site_settings', 'require_approval')
  )
ORDER BY table_name, column_name;
```

| 数据库现状 | 操作 |
| --- | --- |
| 确认是空库 | 直接使用新版 [schema.sql](backend/internal/library/schema.sql)，按需应用 [wiki-role.sql](deploy/wiki-role.sql) |
| `users.singleton` 仍存在 | 先执行 [upgrade-multi-user.sql](deploy/upgrade-multi-user.sql)，再执行 [upgrade-usernames.sql](deploy/upgrade-usernames.sql) |
| 已有 `books.user_id`，尚无注册开关和申请用户名 | 只执行 [upgrade-usernames.sql](deploy/upgrade-usernames.sql)，之前做过独立主页升级也适用 |
| 已有两个注册开关和申请用户名 | 核对新版结构，勿重复执行。若只存在部分字段，先排查迁移进度 |

升级前先停旧服务、备份数据库。脚本中的站长用户名示例为 `dingshaohua`，要与环境变量一致。旧库自动建表不会补齐缺失字段。回退单人版需要对应版本的数据库备份。详见[部署说明](deploy/README.md)。

```dotenv
USER_USERNAME=dingshaohua
USER_EMAIL=owner@example.com
WIKI_PUBLIC_URL=https://wiki.dingshaohua.com
```

邮箱请替换为实际站长邮箱，审核模式需要站点根地址和发信配置。本地调试可使用 `AUTH_LOG_CODE=true`，生产环境保持关闭。仅分享 [.env.example](.env.example)，不要向聊天工具提交真实密钥、验证码、审核链接或数据库备份。

### 个人留言板的 Artalk 权限

已启用 PostgreSQL 行级安全策略的站点，在确认 `wiki.users.username` 存在后，执行 [upgrade-guestbook.sql](deploy/upgrade-guestbook.sql)，再用实际 `ARTALK_SITE` 按[评论权限说明](deploy/artalk/README.md#4-设置评论权限)重新执行最新版 [visibility.sql](deploy/artalk/visibility.sql)。脚本可重复执行，无需搬迁旧留言。新注册用户会自动出现在视图中。

## 验证记录与下一步

- 提交前在隔离 PostgreSQL 中复跑后端测试，开发模式 45 项、生产模式 47 项通过。前端 86 项测试、前后端构建、`go vet` 和文档构建（16 页）通过。此前已验证两种旧库升级起点。
- 本地 Artalk 2.10.1 联调通过。验证了最近 100 页之外的文档仍可上榜、隐藏和加密内容排除、服务离线时回退，以及更新权限视图后原有全站留言保留。浏览器实测登录和注册跳转、阅读页登录、不同作者的留言与回复、草稿隔离、同名手册和手机导航。
- 尚需在目标环境核实真实 SMTP 投递、对象存储和数据库升级情况。本地邮件使用测试验证码，对象存储使用模拟服务。

在新环境先按 [README](README.md) 安装依赖。后端集成测试需设置 `TEST_PGSQL_PARAMS` 指向独立测试库，否则部分用例会跳过。先构建前端，再运行带生产标签的后端测试。

```bash
pnpm --dir frontend test
pnpm --dir frontend build
go -C backend vet ./...
go -C backend test ./... -count=1
go -C backend test -tags production ./... -count=1
pnpm --dir doc build
```

换机后可按以下顺序在独立环境复验。

1. 以访客身份打开产品介绍页，登录后应停留在产品介绍页。点头像 →「我的主页」检查本人主页。再次访问 `/` 应显示产品介绍页，退出后应回到产品介绍页。本人和访客的主页导航都不显示「最近编辑」，仅本人能看到管理按钮。
2. 在全站和两位作者的留言板分别留言、回复、保存草稿，刷新后检查各自归属。普通成员不能代改留言。
3. 切换三种注册状态，检查待审占名、拒绝后重试及链接不能重复使用。让两位作者使用相同昵称和手册路径，检查内容和附件的访问范围。
4. 在独立测试存储中导入、导出并扫描资源，确认跨账号不会误用或误删。

相关测试见 [registration_test.go](backend/cmd/registration_test.go)、[isolation_test.go](backend/cmd/isolation_test.go)、[profile_test.go](backend/cmd/profile_test.go)、[document_test.go](backend/cmd/document_test.go)。

## 可直接发给接手助手

> 请先阅读仓库根目录的 MULTI_USER_HANDOFF.md，核对当前分支、工作区和 single-user..HEAD 的差异。多人独立使用的核心功能已经实现，请先检查现有实现与测试，再按我接下来的需求继续。保持用户名唯一且不可改、昵称可重复、站长不能越权、附件按用户隔离。不要恢复旧路径、协同或配额。只在隔离环境测试，正式数据库由我操作。涉及 SQL 时请给出适用的表结构、执行顺序和可直接复制的完整 SQL。没有仓库访问权限时，请说明需要我补充哪些文件，区分已经核实的事实和待验证事项。
