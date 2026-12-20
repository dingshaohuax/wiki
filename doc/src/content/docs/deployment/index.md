---
title: 服务器部署
description: 在 Linux 上安装 Wiki，用 systemd 运行服务，配置反向代理、附件上传与自动发布。
---

Wiki 把前端打包进 Go 程序。已有 PostgreSQL 15+ 和反向代理的 Linux 主机只需再准备 systemd 和 curl。新服务器可按 [Ubuntu 原生安装](./native/) 同时部署数据库、Nginx 和评论服务。

## 安装 Wiki

在开发机的仓库根目录运行 `task package`，把 `dist/wiki-linux-amd64.tar.gz` 上传到服务器的 `/root/wiki.tar.gz`。ARM64 主机改用 `task package GOARCH=arm64`，上传对应的 `arm64` 包。生产配置留在服务器上。

在服务器用 root 运行以下命令。

```bash
mkdir -p /root/wiki-release
cd /root/wiki-release
tar -xzf /root/wiki.tar.gz
```

1. **准备数据库。** 新建空库后，按[初始化数据库](https://github.com/dingshaohuax/wiki/blob/main/deploy/README.md#初始化数据库)依次运行建表脚本和 `deploy/wiki-role.sql`。旧版站点请先[升级已有数据库](#升级已有数据库)。
2. **生成配置。** 运行 `bash deploy/install-wiki.sh`。缺少 `/opt/wiki/.env` 时，脚本会创建模板后退出。**已有配置时脚本会直接尝试安装和重启，请先检查配置。**
3. **连接数据库。** 在 `/opt/wiki/.env` 的 `PGSQL_PARAMS` 填入宿主机可访问的地址、数据库名和 `wiki_web` 的凭据，保留 `WIKI_AUTO_MIGRATE=false`。systemd 不会展开文件中的变量引用。
4. **启动服务。** 若第 2 步只生成了模板，再运行一次 `bash deploy/install-wiki.sh`。用 `systemctl is-active wiki` 确认结果为 `active`。

首次启用登录时，对照[环境变量模板](https://github.com/dingshaohuax/wiki/blob/main/.env.example)填写唯一站长的 `USER_USERNAME`、`USER_EMAIL` 和 SMTP 发信配置。服务启动时创建站长账号。创建后在个人资料中修改用户名，重启不会用配置值覆盖当前用户名。将 `USER_EMAIL` 留空可使站点只供阅读。

站点默认关闭注册。如需审核新用户，把 `WIKI_PUBLIC_URL` 填为站点根地址，例如 `https://wiki.example.com`。线上保留 `AUTH_LOG_CODE=false`、`COOKIE_SECURE=true`，通过 HTTPS 登录。修改环境变量后执行 `systemctl restart wiki`，登录后到「站点设置」[选择注册方式](../guide/account/#管理注册)。需要评论时再[接入 Artalk](./artalk/)。

## 升级已有数据库

**首次升级独立文档功能**时，停止旧服务，备份 PostgreSQL。已支持多用户和用户名的站点，关闭自动迁移时使用表所有者执行 `psql -X -v ON_ERROR_STOP=1 -d wiki -f deploy/upgrade-independent-documents.sql`。按实际库名调整。脚本从手册回填文档作者，保留章节和附件。启用了 Artalk 行级安全策略的站点还需使用原站点名重新执行 `deploy/artalk/visibility.sql`。详见[升级说明](https://github.com/dingshaohuax/wiki/blob/main/deploy/README.md#升级独立文档)。

尚未支持个人留言板的用户名版本还需先执行 `deploy/upgrade-guestbook.sql`。

下面的升级脚本适用于**只有站长一个账号且没有待审申请**的旧库。旧版申请缺少用户名，仍有待审申请时请等其过期后再升级。新建空库直接使用 [schema.sql](https://github.com/dingshaohuax/wiki/blob/main/backend/internal/library/schema.sql) 建表，跳过本节。

停止旧服务，备份 PostgreSQL。检查 [deploy/upgrade-usernames.sql](https://github.com/dingshaohuax/wiki/blob/main/deploy/upgrade-usernames.sql) 里的站长用户名，默认值为 `dingshaohua`。如需调整，请在执行前修改脚本，并在 `/opt/wiki/.env` 里把 `USER_USERNAME` 设为同一个值。用表所有者从项目根目录或安装包解压目录执行对应脚本，**每个脚本只执行一次**。

| 原数据库 | 执行顺序 |
| --- | --- |
| 多人版，有 `wiki.books.user_id`，包括已升级个人主页的版本 | 只执行 `deploy/upgrade-usernames.sql` |
| 单管理员版，有 `wiki.users.singleton` | 先执行 [deploy/upgrade-multi-user.sql](https://github.com/dingshaohuax/wiki/blob/main/deploy/upgrade-multi-user.sql)，成功后再执行 `deploy/upgrade-usernames.sql` |

单管理员版若使用自定义运行账号，请先把 `upgrade-multi-user.sql` 授权段中的 `wiki_web` 换成实际角色。以下命令适用于库名为 `wiki` 的多人版。

```bash
psql -X -v ON_ERROR_STOP=1 -d wiki -f deploy/upgrade-usernames.sql
```

完成用户名升级后，再按本节开头的说明升级独立文档，全部脚本成功后再启动新版。**新版只使用以用户名开头的手册和章节地址**。请检查已分享的链接及正文中的站内引用，按需更新为 `/{用户名}/{手册路径}` 或 `/{用户名}/{手册路径}/{文档 ID 或 Slug}`。独立阅读链接 `/article/{文档 ID}` 仍可使用。回退旧版时需恢复对应的数据库备份。

## 配置反向代理

| 代理位置 | Wiki 上游地址 |
| --- | --- |
| 同一台主机 | 默认 `127.0.0.1:18081`，参考 [Nginx 模板](https://github.com/dingshaohuax/wiki/blob/main/deploy/native/nginx.conf.example) 的 Wiki 部分 |
| Docker 容器 | 使用容器可达的宿主机内网地址和 `HTTP_PORT`，让 Wiki 的 `HTTP_HOST` 监听同一地址 |

保留原始 `Host`，传递 `X-Forwarded-Proto`。只有可信代理覆盖客户端 IP 请求头、且入口仅允许该代理访问时，才开启 `WIKI_TRUST_PROXY`。关闭会话、评论和 `/api/assets/` 的代理缓存。

使用仓库的 Nginx UI 自动发布方案时，发布脚本会将 Docker 网关写进服务启动命令。出现 502 时，先[核对网关和端口](https://github.com/dingshaohuax/wiki/blob/main/deploy/README.md#反向代理)。手动安装会覆盖这项设置。

## 配置图片和附件上传

:::caution[每个环境使用独立的存储空间]
Wiki 默认定时清理未引用的资源。多个数据库共用同一个存储目录时，一个站点可能误删另一个站点的附件。
:::

1. 为多吉云空间绑定独立的 HTTPS 加速域名，开启全域 URL 鉴权，关闭可匿名读取文件的其他入口。开启鉴权会影响该域名下所有未签名链接。
2. 在 `/opt/wiki/.env` 填写 `DOGECLOUD_ACCESS_KEY`、`DOGECLOUD_SECRET_KEY`、`DOGECLOUD_BUCKET`、`DOGECLOUD_PUBLIC_URL` 和独立的 `DOGECLOUD_CDN_AUTH_KEY`。执行 `systemctl restart wiki`。
3. 用公开文档里的测试图片[验证鉴权](https://github.com/dingshaohuax/wiki/blob/main/deploy/README.md#验证权限)。站内地址应跳转到带签名的 CDN 地址。去掉签名或等候超过 60 秒后，直接访问该 CDN 地址应被拒绝。

## 自动发布

仓库的 [Build & Deploy Wiki](https://github.com/dingshaohuax/wiki/blob/main/.github/workflows/deploy.yml) 在应用改动合入 `main` 后通过 SSH 更新服务器，也可在 Actions 中选择 `main` 手动运行。GitHub Pages 单独发布说明文档。

迁移到自己的服务器时，先核对[部署配置](https://github.com/dingshaohuax/wiki/blob/main/deploy/README.md#自动发布)中的主机公钥、域名和 CPU 架构，再设置仓库变量 `SERVER_IP`、`SERVER_PORT` 和密钥 `SERVER_SSH_KEY`。

日常发布更新 Wiki 程序和服务文件。旧版 Nginx UI 站点可能触发一次性拆分。数据库迁移、Artalk 更新和评论策略需另行处理。只改配置时，直接编辑服务器的 `/opt/wiki/.env`，执行 `systemctl restart wiki` 即可。

## 上线验收

替换示例域名，确认两个接口都返回 JSON。启用登录时，检查 `/api/session` 的 `loginEnabled` 为 `true`。

```bash
curl -fsS https://wiki.example.com/api/library
curl -fsS https://wiki.example.com/api/session
```

用访客窗口打开首页和公开文档，再验证[管理员登录](../guide/account/)及[评论权限](./artalk/#验证评论权限)。服务启动失败时，用 `journalctl -u wiki -n 50 --no-pager` 查看日志。安装脚本会尝试恢复上一个程序和服务文件，环境变量和数据库需单独恢复。
