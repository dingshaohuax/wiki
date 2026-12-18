---
title: Ubuntu 原生安装
description: 在全新 Ubuntu 主机上安装 Wiki、Artalk、PostgreSQL 和 Nginx，配置 HTTPS、备份和恢复。
---

以全新的 Ubuntu Server 24.04 LTS 为例，Nginx 接收 HTTPS 请求，Wiki 和 Artalk 由 systemd 分别运行。已有数据库和反向代理时，可以[只安装 Wiki](../#安装-wiki)。

| 对外域名 | 本机上游 | 服务 | 数据库角色 |
| --- | --- | --- | --- |
| `wiki.example.com` | `127.0.0.1:18081` | `wiki.service` | `wiki_web` |
| `comments.example.com` | `127.0.0.1:23366` | `artalk.service` | `wiki_artalk` |

:::caution[为新站准备独立的数据]
新站从文档 ID 1 开始编号，沿用旧评论库可能展示其他文章的评论。使用空数据库，隔离 Redis 会话和多吉云存储，避免定时清理误删旧站附件。
:::

## 准备服务器

1. 在仓库根目录执行 `task package`，将安装包上传到服务器。服务器为 `aarch64` 时使用 `task package GOARCH=arm64`。安装包内含模板和数据库脚本，Artalk 程序另行安装。
2. 把两个域名解析到服务器，放行 HTTP、HTTPS 并保留 SSH 管理通道。应用和数据库端口仅供本机使用。
3. 按[准备服务器](https://github.com/dingshaohuax/wiki/blob/main/deploy/native/README.md#准备服务器)安装系统依赖、创建服务用户并解压到 `/root/wiki-release`。后续命令在同一个 root Bash 会话中执行。
4. 按[安装 Artalk](https://github.com/dingshaohuax/wiki/blob/main/deploy/native/README.md#安装-artalk)下载与 Wiki 前端匹配的版本，按 CPU 架构核对校验值并安装。

## 初始化数据库和账号

先按[建库与配置](https://github.com/dingshaohuax/wiki/blob/main/deploy/native/README.md#建库与配置)检查同名库和角色。确认是全新环境后，创建 `wiki` 数据库，为两个角色分别设置密码，再生成 Artalk 应用密钥。保存配置后按顺序执行建表、Wiki 授权和 Artalk 初始化脚本。

| 配置文件 | 需要核对的内容 |
| --- | --- |
| `/opt/wiki/.env` | `PGSQL_PARAMS` 使用 `wiki_web`，保留 `WIKI_AUTO_MIGRATE=false`。需要站长登录时填写固定的 `USER_USERNAME`、`USER_EMAIL` 和 SMTP 配置。启用注册审核还需填写 `WIKI_PUBLIC_URL` |
| `/etc/zhiyu/artalk.env` | 使用 `wiki_artalk` 和同一个数据库。`ATK_SITE_DEFAULT` 与 Wiki 的 `ARTALK_SITE` 一致，可信来源包含两个 HTTPS 域名 |

用[创建管理员和设置评论权限](https://github.com/dingshaohuax/wiki/blob/main/deploy/native/README.md#创建管理员和设置评论权限)中的 `systemd-run` 命令加载服务的环境文件和工作目录。直接运行 `artalk admin` 可能把账号写到默认的 SQLite 数据库。

确认 PostgreSQL 中至少有一名 Artalk 管理员，再应用 `visibility.sql`。验证评论角色能读取 `wiki.comment_pages`，不能直接读取 `wiki.documents` 和 `wiki.users`。

## 启动并检查服务

在安装包解压目录中启动两个服务，先从本机检查接口。

```bash
cd /root/wiki-release
systemctl enable --now artalk.service
bash deploy/install-wiki.sh
systemctl is-active artalk.service wiki.service
curl -fsS http://127.0.0.1:23366/api/v2/version
curl -fsS http://127.0.0.1:18081/api/library
curl -fsS http://127.0.0.1:18081/api/session
```

两个服务都应为 `active`。新站的分类和手册为空，`/api/session` 应返回正确的评论域名和站点名。启动失败时，用 `journalctl -u wiki -u artalk -n 100 --no-pager` 查看日志。

## 开启 HTTPS

按[配置域名和 HTTPS](https://github.com/dingshaohuax/wiki/blob/main/deploy/native/README.md#配置域名和-https)签发覆盖两个域名的证书，使用 [Nginx 模板](https://github.com/dingshaohuax/wiki/blob/main/deploy/native/nginx.conf.example) 时只替换两个域名，保留 Nginx 自身的变量。

执行 `nginx -t && systemctl reload nginx`，检查证书自动续期。最后从外网完成 [Wiki 上线验收](../#上线验收)和[评论权限验证](../artalk/#验证评论权限)。

## 备份和升级

- **备份**时保存 PostgreSQL 整库、两个服务的配置、Artalk 数据目录、systemd 和 Nginx 配置。备份含凭据，需加密异机保存。多吉云对象另行备份。
- **恢复**时在隔离环境中准备同名角色、原有密码和空库。恢复后核对 `search_path`、数据库授权与评论策略，避免在已有评论库上重跑 `init.sql`。
- **升级**前保留旧程序，按原库版本[升级已有数据库](../#升级已有数据库)。回滚二进制文件不会撤销数据库变更。具体命令见[升级与备份](https://github.com/dingshaohuax/wiki/blob/main/deploy/native/README.md#升级与备份)。
