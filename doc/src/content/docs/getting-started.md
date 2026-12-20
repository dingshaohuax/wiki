---
title: 本地运行
description: 配置 PostgreSQL，启动 Wiki，登录管理员账户并写下第一篇文档。
---

在仓库根目录操作。准备 Go 1.26 或更高版本、Node.js 24、pnpm 12、[Task](https://taskfile.dev/) 和 PostgreSQL 15 或更高版本。要在服务器上长期运行，请看[服务器部署](../deployment/)。

## 连接开发数据库

创建一个空的 PostgreSQL 开发库。将 [`.env.example`](https://github.com/dingshaohuax/wiki/blob/main/.env.example) 复制为根目录的 `.env`。**已有配置时请保留原文件**，对照模板补齐缺项。

下面的配置适用于本机 HTTP 和**空开发库**。将数据库名、用户名和密码换成实际值，确保账号能创建 schema 和表。也可以使用 PostgreSQL URL。远程连接按数据库服务商要求配置 TLS。

```dotenv title=".env"
PGSQL_PARAMS="host=127.0.0.1 port=5432 user=wiki_dev password=REPLACE_ME dbname=wiki sslmode=disable"
WIKI_AUTO_MIGRATE=true
COOKIE_SECURE=false
WIKI_TRUST_PROXY=false
```

数据库已经初始化时，保留模板的 `WIKI_AUTO_MIGRATE=false`。旧版开发库请在启动前[升级数据库](../deployment/#升级已有数据库)。直接运行程序且未设置此变量时，Wiki 默认执行 [schema.sql](https://github.com/dingshaohuax/wiki/blob/main/backend/internal/library/schema.sql)。数据库连接使用 `wiki` 作为 `search_path`，建表脚本不会迁移 `public` 下的旧表，也不会给旧表补列。

:::caution[开发环境与线上数据分开]
首次运行可把 Redis、邮件、Artalk 和多吉云配置留空。连接正式评论服务会直接改动线上评论。定时清理默认开启，与正式站共用存储空间可能误删附件。
:::

## 启动并登录

如果要体验写作，在 `.env` 中填写唯一站长的用户名和邮箱，并开启本地验证码。**仅限本地调试**，验证码会写入后端终端，不会发送邮件。只看公开内容可以将 `USER_EMAIL` 留空。

```dotenv
USER_USERNAME=owner
USER_EMAIL=admin@example.com
AUTH_LOG_CODE=true
```

首次启动时，Wiki 会按这些配置创建站长账号，示例中的主页为 `/owner`。用户名也用于密码登录。请在首次启动前选好[符合要求的用户名](../guide/account/#申请注册)，初始化后可在个人资料中修改用户名。

运行以下命令。Task 会安装前端依赖并启动 Vite 和 Go。

```bash
task dev
```

1. 打开 [http://localhost:5174/](http://localhost:5174/)，点击「开始使用」或右上角「登录」。
2. 填写 `USER_EMAIL` 中的邮箱，点击「获取验证码」，输入后端终端中的 6 位验证码登录。
3. 登录后点头像 →「我的主页」→「全部手册」[创建第一本手册](../guide/writing/)。你还可以到「个人设置」→「基本资料」[设置昵称和头像](../guide/account/#设置个人主页)。

默认关闭用户注册。要在本机体验审核流程，请在 `.env` 加入 `WIKI_PUBLIC_URL=http://localhost:5174`，重启后到「站点设置」[开放注册](../guide/account/#管理注册)。打开无痕窗口，用另一个邮箱提交申请。开启本地验证码时，审核链接也会写入后端终端。

### 想先看示例内容

在建表完成且尚未新建内容时，另开终端运行以下命令。将 `wiki` 换成实际开发库名，确保 `psql` 使用同一台服务器和有写入权限的账号。

```bash
psql -X -v ON_ERROR_STOP=1 -d wiki -f demo.sql
```

[示例脚本](https://github.com/dingshaohuax/wiki/blob/main/demo.sql)包含 5 个分类、8 本手册和 17 篇文档，检测到已有内容时会取消导入。导入后打开站长主页查看示例，按上面的配置访问 [http://localhost:5174/owner](http://localhost:5174/owner) 即可。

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

- **邮件**。关闭 `AUTH_LOG_CODE`，设置收件邮箱 `USER_EMAIL`、SMTP 主机 `EMAIL_SMTP_HOST` 和端口 `EMAIL_SMTP_PORT`。支持 587 STARTTLS 和 465 TLS。认证使用 `EMAIL_USER` 与 `EMAIL_PASS`，发件地址 `EMAIL_FROM` 默认取 `EMAIL_USER`。
- **Redis**。留空 `REDIS_ADDR` 时使用内存会话，重启后需重新登录。填写后，启用登录的 Wiki 会在启动时检查 Redis 连接。会话保留 7 天，重启后仍有效，退出时立即撤销当前会话。
- **评论和上传**。分别按[评论与留言板](../guide/comments/)和[图片与附件上传](../deployment/#配置图片和附件上传)接入独立的开发服务。
