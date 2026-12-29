---
title: 本地运行
description: 配置 PostgreSQL，启动 Wiki，填写用户名、邮箱和验证码创建站长账号并写下第一篇文档。
---

要把 Wiki 装到服务器上，请直接看[首次部署 Wiki](../deployment/)，可以跳过本页。

在本机开发或试用，请准备 Go 1.26+、Node.js 24、pnpm 12、[Task](https://taskfile.dev/) 和 PostgreSQL 15+。以下命令在仓库根目录执行。

## 连接开发数据库

创建一个空的 PostgreSQL 开发库。将 [`.env.example`](https://github.com/dingshaohuax/wiki/blob/main/.env.example) 复制为根目录的 `.env`。**已有配置时请保留原文件**，对照模板补齐缺项。

下面的配置适用于本机 HTTP 和**空开发库**。将数据库名、用户名和密码换成实际值，确保账号能创建 schema 和表。也可以使用 PostgreSQL URL。远程连接按数据库服务商要求配置 TLS。

```dotenv title=".env"
PGSQL_PARAMS="host=127.0.0.1 port=5432 user=wiki_dev password=REPLACE_ME dbname=wiki sslmode=disable"
WIKI_AUTO_MIGRATE=true
COOKIE_SECURE=false
WIKI_TRUST_PROXY=false
```

设置 `WIKI_AUTO_MIGRATE=true` 后，Wiki 启动时会执行 [schema.sql](https://github.com/dingshaohuax/wiki/blob/main/backend/internal/library/schema.sql)，在 `wiki` schema 中创建数据表，包括加密块正文表 `document_blocks` 和用户授权表 `document_block_users`。建表完成后，可将此项设为 `false`。

自动建表不创建或授权运行账号。生产环境由管理员分别执行[建表和授权脚本](../deployment/#2-初始化数据库)。旧库升级前先看[增量 SQL 和权限检查](../deployment/maintenance/#已有站点升级)。

:::caution[开发环境与线上数据分开]
首次运行可把 Redis、邮件、Artalk 和多吉云配置留空。连接正式评论服务会直接改动线上评论。定时清理默认开启，与正式站共用存储空间可能误删附件。
:::

## 启动并登录

要体验写作，在 `.env` 中开启本地验证码。**仅限本地调试**，验证码会写入后端终端，不会发送邮件。只想浏览公开内容，可保留 `AUTH_LOG_CODE=false` 并将 SMTP 配置留空，站点会以只读模式运行。

```dotenv
AUTH_LOG_CODE=true
```

运行以下命令。Task 会安装前端依赖并启动 Vite 和 Go。

```bash
task dev
```

**新站启用验证码后**，首页会提示先初始化站长。只有拿到后端终端里的链接才能创建站长账号。用户名、邮箱和 6 位验证码均为必填。

1. 找到「站长初始化链接」，复制完整的 `/admin/setup#…`，包括 `#` 后的内容，接到 `http://localhost:5174` 后打开。如果终端已显示完整网址，直接打开即可。
2. [选择用户名](../guide/account/#选择用户名)，例如 `chen-notes`。填写邮箱，点击「获取验证码」，从后端终端读取 6 位验证码。
3. 输入验证码，点击「完成初始化」。Wiki 会自动登录并返回首页。点头像 →「个人设置」→「基本资料」可[修改用户名、昵称和头像](../guide/account/#设置个人主页)。

初始化链接自服务启动起 30 分钟内有效，完成后立即失效。请勿分享链接或终端截图。若链接过期，重新运行 `task dev`，使用最新链接并重新获取验证码。

**再次登录**时，打开 [http://localhost:5174/](http://localhost:5174/)，点击「立即使用」，用已绑定的邮箱[登录](../guide/account/#首次登录)。登录后点头像 →「我的主页」→「写文档」[直接开始写作](../guide/writing/)。

默认关闭用户注册。要在本机体验审核流程，请在 `.env` 加入 `WIKI_PUBLIC_URL=http://localhost:5174`，重启后到「站点设置」[开放注册](../guide/account/#管理注册)。打开无痕窗口，用另一个邮箱提交申请。开启本地验证码时，审核链接也会写入后端终端。

### 想先看示例内容

在建表完成且尚未新建内容时，另开终端运行以下命令。将 `wiki` 换成实际开发库名，确保 `psql` 使用同一台服务器和有写入权限的账号。

```bash
psql -X -v ON_ERROR_STOP=1 -d wiki -f demo.sql
```

[示例脚本](https://github.com/dingshaohuax/wiki/blob/main/demo.sql)包含 5 个分类、8 本手册和 17 篇文档，检测到已有内容时会取消导入。该脚本只提供演示数据，不负责建表、授权或升级，安装包不包含它。要试用[加密块](../guide/blocks/)，请在初始化站长后自行插入。

- **先导入示例**时，脚本会用 `owner` 作为临时用户名。初始化前可在 [http://localhost:5174/owner](http://localhost:5174/owner) 只读浏览。完成初始化后，示例内容仍归站长所有，主页地址改用你填写的用户名。
- **先初始化站长**时，导入示例会保留你的用户名。例如填写了 `chen-notes`，导入后访问 [http://localhost:5174/chen-notes](http://localhost:5174/chen-notes) 即可。

<details>
<summary>目录分组在数据库中如何保存？</summary>

`book_sections` 保存手册内的分组。`documents.section_id` 可留空，只能关联同一本手册的分组。[解散分组](../guide/writing/#整理目录)后，数据库只清空关联文档的 `section_id`，保留文档内容、父子关系和排序。

</details>

## 调整端口和服务

`task dev` 和 `task start` 都会读取根目录的 `.env`，进程中已有的同名环境变量优先。修改后请重启服务。

| 服务 | 默认地址 | 单独启动 | 更换端口后一起启动 |
| --- | --- | --- | --- |
| Vite 前端 | `http://localhost:5174` | `task ui` | `UI_PORT=5175 task dev` |
| Go 后端 | `http://localhost:18081` | `task api` | `HTTP_PORT=18082 task dev` |

Vite 会将 API 和文档请求转发给 Go。后端启动后可查看 [API 文档](http://localhost:18081/api/docs)。

## 接入可选服务

- **邮件**。关闭 `AUTH_LOG_CODE`，设置 SMTP 主机 `EMAIL_SMTP_HOST` 和端口 `EMAIL_SMTP_PORT`。支持 587 STARTTLS 和 465 TLS。认证使用 `EMAIL_USER` 与 `EMAIL_PASS`，发件地址 `EMAIL_FROM` 默认取 `EMAIL_USER`。切换到邮件前，请确认绑定的邮箱能收信。
- **Redis**。留空 `REDIS_ADDR` 时使用内存会话，重启后需重新登录。填写后，启用登录的 Wiki 会在启动时检查 Redis 连接。会话保留 7 天，重启后仍有效，退出时立即撤销当前会话。
- **评论和上传**。分别按[评论与留言板](../guide/comments/)和[图片与附件上传](../deployment/maintenance/#配置图片和附件上传)接入独立的开发服务。
