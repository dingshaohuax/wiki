---
title: 用 Docker 接入 Artalk
description: 用 Docker 接入 Artalk，验证评论可见性，重建容器或切换评论站点。
---

Artalk 为 Wiki 提供[评论、点赞和留言板](../../guide/comments/)。本页使用 Docker Compose，假设 Wiki 已建表，PostgreSQL 和 Nginx UI 容器正在运行。全部服务由宿主机管理时，请看 [Ubuntu 原生安装](../native/)。

## 首次接入

新站的 Wiki 初始化脚本已包含加密块建表和授权。已有多用户站点按[已有站点升级](../maintenance/#已有站点升级)补齐表和授权。已接入 Artalk 时无需重跑 `init.sql`，升级后直接[验证评论权限](#验证评论权限)即可。

先保持评论域名的代理关闭。在服务器的 root 终端中，按[首次接入手册](https://github.com/dingshaohuax/wiki/blob/main/deploy/artalk/README.md#首次接入)完成以下步骤。

1. 把安装包的 `deploy/artalk/` 内容放到 `/opt/artalk/`。从[环境变量模板](https://github.com/dingshaohuax/wiki/blob/main/deploy/artalk/.env.example)创建 `.env`，[填写站点名和两个域名](#核对两个域名)，设置数据库密码和独立的 `ATK_APP_KEY`。对照 [compose.yml](https://github.com/dingshaohuax/wiki/blob/main/deploy/artalk/compose.yml) 核对数据库和代理所在的 Docker 网络。
2. 在 Wiki 使用的 PostgreSQL 数据库中执行一次 [init.sql](https://github.com/dingshaohuax/wiki/blob/main/deploy/artalk/init.sql)，创建 `artalk` schema 并为 `wiki_artalk` 账号授权。
3. 在 `/opt/artalk` 执行 `docker compose config -q && docker compose up -d wiki-artalk`。确认建表成功后，运行 `docker compose exec wiki-artalk artalk admin` 创建独立的评论管理员。
4. [设置评论权限](https://github.com/dingshaohuax/wiki/blob/main/deploy/artalk/README.md#4-设置评论权限)，确认 `atk_pages`、`atk_comments` 均启用强制行级安全，且两条策略中的站点名一致。核对评论账号的读取权限后，再把评论域名的 [HTTPS 代理](https://github.com/dingshaohuax/wiki/blob/main/deploy/artalk/README.md#5-配置-nginx-ui) 指向 `wiki-artalk:23366`。
5. 配好 Wiki 的评论地址和站点名，执行 `systemctl restart wiki`。只在 Artalk 后台管理评论时，Wiki 的 `ARTALK_ADMIN_*` 留空即可。

### 核对两个域名

将示例域名换成实际地址。Artalk 的站点地址指向 **Wiki 首页**，Wiki 的评论地址指向 **Artalk 根路径**。

```dotenv title="/opt/artalk/.env"
ATK_SITE_DEFAULT="Wiki"
ATK_SITE_URL=https://wiki.example.com
ATK_TRUSTED_DOMAINS="https://wiki.example.com https://comments.example.com"
```

```dotenv title="/opt/wiki/.env"
ARTALK_SERVER=https://comments.example.com
ARTALK_SITE="Wiki"
```

## 验证评论权限

用[手册中的权限查询](https://github.com/dingshaohuax/wiki/blob/main/deploy/artalk/README.md#4-设置评论权限)确认 `wiki_artalk` 能查询 `wiki.comment_pages`，不能直接读取 `wiki.documents`、`wiki.users`、`wiki.document_blocks` 和 `wiki.document_block_users`。

在 Wiki 的 `/api/session` 核对 `artalkServer` 和 `artalkSite`。以访客身份在 `/guestbook` 和 `/guestbook/用户名` 分别发表不同的测试留言，刷新后确认每条留言只出现在对应的留言板。再用一篇公开的子文档测试评论，替换下方的域名、站点名和文档 ID。

```bash
curl -sSG https://comments.example.com/api/v2/comments \
  --data-urlencode 'site_name=Wiki' --data-urlencode 'page_key=/doc/123'
```

公开时应能读到测试评论。插入加密块后，公开文档的评论仍然公开，请勿在评论中引用受限正文。隐藏父文档或给手册设密后，再次请求应看不到原评论。恢复公开后，评论应重新出现。

:::caution[私密文档的评论仍能读取时]
先暂停评论代理，核对 [visibility.sql](https://github.com/dingshaohuax/wiki/blob/main/deploy/artalk/visibility.sql) 中的两条策略，检查 `wiki_artalk` 角色是否能绕过行级安全，并关闭 Artalk 和代理缓存。复测通过后再开放。
:::

## 重建容器

先备份 PostgreSQL 整库、`/opt/wiki/.env` 和整个 `/opt/artalk/`。评论保存在数据库的 `artalk` schema，只备份 `data/` 无法恢复评论。整库备份含加密块的明文正文和授权名单，请加密保存。

如果只丢失了容器，数据库、`compose.yml`、`.env` 和 `data/` 都还在，直接重建即可。保留原有密钥，跳过初始化和创建管理员。

```bash
cd /opt/artalk
docker compose config -q && docker compose up -d --force-recreate wiki-artalk
docker compose ps
docker compose logs --tail=50 wiki-artalk
curl -fsS https://comments.example.com/api/v2/version
```

只改环境变量时，用 `docker compose up -d wiki-artalk` 重新加载。单独执行 `restart` 不会应用新值。遇到 502、跨域或登录错误时，参考[常见问题](https://github.com/dingshaohuax/wiki/blob/main/deploy/artalk/README.md#常见问题)。

## 切换评论站点

修改知识库显示名称不影响评论。只有需要换一组评论时才[切换站点](https://github.com/dingshaohuax/wiki/blob/main/deploy/artalk/README.md#切换评论站点)。**旧评论仍保留在原站点。**

1. 将 `ARTALK_SITE` 和 `ATK_SITE_DEFAULT` 改为同一个名称，区分大小写。保留原数据库和账号。
2. 在 `/opt/artalk` 运行 `docker compose config -q && docker compose stop wiki-artalk`。显式传入新的 `ARTALK_SITE`，重新应用并验证两条可见性策略。数据库进程不会读取 Wiki 的 `.env`。
3. 执行 `docker compose up -d wiki-artalk && systemctl restart wiki`，再验证留言和文档权限。
