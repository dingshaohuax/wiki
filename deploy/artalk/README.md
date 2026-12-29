# Artalk 评论服务（Docker）

[首次接入](#首次接入) · [评论策略](#4-设置评论权限) · [Nginx UI](#5-配置-nginx-ui) · [重建容器](#重建容器) · [切换评论站点](#切换评论站点) · [排查问题](#常见问题)

Wiki 由宿主机的 `wiki.service` 运行。Artalk、PostgreSQL 和 Nginx UI 运行在 Docker 里。以下示例使用当前站点的域名，服务器命令在 root 的 Bash 中执行。GitHub Actions 只发布 Wiki。

按 [Compose 模板](compose.yml) 和[环境变量示例](.env.example)填写配置。Wiki、Artalk 和数据库策略使用相同的评论站点名。

| 配置位置 | 示例 | 用途 |
| --- | --- | --- |
| `/opt/wiki/.env` | `ARTALK_SERVER=https://comments.dingshaohua.com` | 浏览器访问评论服务的地址，末尾不加 `/sidebar/` |
| `/opt/wiki/.env` | `ARTALK_SITE="Wiki"` | Wiki 读取和管理哪个站点的评论 |
| `/opt/artalk/.env` | `ATK_SITE_DEFAULT="Wiki"` | Artalk 后台「站点」中的名称 |
| `/opt/artalk/.env` | `ATK_SITE_URL=https://wiki.dingshaohua.com` | 被评论的文章所在的网站 |
| `/opt/artalk/.env` | `ATK_DB_NAME=wiki` | PostgreSQL 数据库名。改站点名时保持不动 |
| 数据库 `wiki` | 两条 `wiki_visible` 策略中的 `site_name = 'Wiki'` | 限制 Artalk 读写本站公开文档和留言板的评论 |

## 首次接入

新站先完成 Wiki [数据库初始化](../README.md#初始化数据库)，建表和授权脚本已包含加密块。已有多用户站点升级时按[已有站点启用加密块](../README.md#已有站点启用加密块)操作。已接入 Artalk 的站点无需重跑 `init.sql`，升级后可直接[验证评论账号权限](#4-设置评论权限)。

首次接入前确认 PostgreSQL 和 Nginx UI 容器已运行。建议在[初始化站长](../README.md#初始化站长)后接入评论。完成权限设置后再对外开放评论代理。

### 1. 放好文件和配置

将本目录的 [compose.yml](compose.yml)、[.env.example](.env.example)、[init.sql](init.sql) 和 [visibility.sql](visibility.sql) 放到服务器 `/opt/artalk/`。如果服务器上已有解压后的 Wiki 安装包，可以执行下列命令。已有同名文件会保留。

```bash
mkdir -p /opt/artalk && cd /opt/artalk
cp -n /root/wiki-release/deploy/artalk/{compose.yml,.env.example,init.sql,visibility.sql} .
(umask 077 && cp -n .env.example .env)
chmod 600 .env
docker network inspect nginx_default postgres_default --format '{{.Name}} {{range .Containers}}{{.Name}} {{end}}'
```

`nginx_default` 应包含 `nginx-ui`，`postgres_default` 应包含 `postgres`。名称不同时，对照实际容器调整模板的网络名、`ATK_DB_HOST` 和下方命令。不要新建两个没有接入相应容器的空网络。

编辑 `/opt/artalk/.env`，替换示例域名，按下表填好密码和密钥。两个可信来源之间用空格分隔。

```dotenv
ATK_SITE_DEFAULT="Wiki"
ATK_SITE_URL=https://wiki.dingshaohua.com
ATK_TRUSTED_DOMAINS="https://wiki.dingshaohua.com https://comments.dingshaohua.com"
```

| 配置 | 填什么 |
| --- | --- |
| `ATK_DB_PASSWORD` | PostgreSQL 角色 `wiki_artalk` 的密码。新角色可用 `openssl rand -hex 24` 生成，下一步用同一个值 |
| `ATK_APP_KEY` | Artalk 应用密钥。首次用 `openssl rand -hex 32` 生成一次，之后保留 |
| `ARTALK_ADMIN_PASSWORD` | 已有 Artalk 管理员的登录密码。仅在 Wiki 内管理评论时填到 **`/opt/wiki/.env`** |

### 2. 准备数据库角色

在 Navicat 选中 `wiki` 库执行以下查询，或用管理员连接该库查询。

```sql
SELECT current_database(), to_regnamespace('artalk') AS artalk_schema,
       to_regrole('wiki_artalk') AS artalk_role,
       to_regclass('wiki.documents') AS wiki_docs;
```

确认 `wiki_docs` 指向 `wiki.documents`，且 `artalk_schema` 和 `artalk_role` 都为 `NULL`。若有同名对象，请先核对其用途及权限。

输入上一步在 `.env` 填写的数据库密码。脚本创建独立的 `artalk` schema 和 `wiki_artalk` 角色，设置 `search_path=artalk`。业务表由 Artalk 启动时创建。

```bash
cd /opt/artalk
(
  set -eu
  read -rsp 'wiki_artalk 数据库密码 ' ATK_DB_PASSWORD
  echo
  : "${ATK_DB_PASSWORD:?密码不能为空}"
  export ATK_DB_PASSWORD
  docker exec -i -e ATK_DB_PASSWORD postgres psql -X -U postgres -d wiki -f - < init.sql
)
```

### 3. 启动并创建管理员

```bash
cd /opt/artalk
docker compose config -q && docker compose up -d wiki-artalk
docker compose ps
docker compose logs --tail=50 wiki-artalk
```

确认没有数据库连接或建表错误。在交互式终端执行以下命令，按提示输入昵称、邮箱和密码，创建独立的 Artalk 管理员。此账号与 Wiki 站长分开。镜像里的 [artalk 命令](https://github.com/ArtalkJS/Artalk/blob/v2.10.1/scripts/docker-artalk-runner.sh)会使用容器挂载的配置。

```bash
docker compose exec wiki-artalk artalk admin
```

### 4. 设置评论权限

Artalk 建表完成后，使用 PostgreSQL 管理账号执行 [visibility.sql](visibility.sql)。将下方的 `Wiki` 换成实际站点名，`psql` 不会读取 Wiki 的 `.env`。

```bash
cd /opt/artalk
docker exec -i -e ARTALK_SITE='Wiki' postgres psql -X -U postgres -d wiki -f - < visibility.sql
```

脚本只更新公开路径视图、授权和两张表的行级安全策略，可重复执行。

<details>
<summary>只用 Navicat 执行策略（和上面的命令二选一）</summary>

在 [visibility.sql](visibility.sql) 里从 `BEGIN;` 复制到 `COMMIT;`，包括这两行。选中 `wiki` 库，把两处 `:'site_name'` 整体替换为 `'Wiki'`，核对后一起运行。不要复制文件开头的 `\getenv`、`\gset` 等 psql 命令。

</details>

**在 Navicat 验证**时选中 `wiki` 库执行以下 SQL。应返回 `atk_pages` 和 `atk_comments` 两行，两个安全开关都为真，`roles` 为 `{wiki_artalk}`，`qual` 中的站点名与配置一致。

```sql
SELECT p.tablename, c.relrowsecurity, c.relforcerowsecurity, p.roles, p.qual
FROM pg_policies p
JOIN pg_class c ON c.relname = p.tablename AND c.relnamespace = 'artalk'::regnamespace
WHERE p.schemaname = 'artalk' AND p.policyname = 'wiki_visible'
  AND p.tablename IN ('atk_pages', 'atk_comments');
```

再检查评论账号的读取权限。结果应依次为 `t、f、f、f、f`。评论账号可查询公开路径，不能直接读取文档、用户、加密块正文或授权名单。

```sql
SELECT has_table_privilege('wiki_artalk', 'wiki.comment_pages', 'SELECT') AS can_read_paths,
       has_table_privilege('wiki_artalk', 'wiki.documents', 'SELECT') AS can_read_docs,
       has_table_privilege('wiki_artalk', 'wiki.users', 'SELECT') AS can_read_users,
       has_table_privilege('wiki_artalk', 'wiki.document_blocks', 'SELECT') AS can_read_blocks,
       has_table_privilege('wiki_artalk', 'wiki.document_block_users', 'SELECT') AS can_read_block_users;
```

公开文档插入加密块后，评论仍然公开。请勿在评论里引用受限正文。

### 5. 配置 Nginx UI

在评论域名的 **HTTPS** 站点添加 `resolver` 指令，值为 `127.0.0.11 valid=10s ipv6=off`。只把下方内容放进 **`Location /` 的内容框**，不要再包一层 `location`，保留原有的 `/.well-known/acme-challenge` 和证书配置。

```nginx
set $artalk_upstream wiki-artalk:23366;
proxy_set_header Host $host;
proxy_set_header X-Forwarded-Proto $scheme;
proxy_set_header X-Real-IP $remote_addr;
proxy_set_header X-Forwarded-For $remote_addr;
proxy_cache off;
proxy_pass http://$artalk_upstream;
```

保存并启用站点。如需手动重载，执行 `docker exec nginx-ui nginx -t && docker exec nginx-ui nginx -s reload`。检查 `https://comments.dingshaohua.com/sidebar/` 能打开并登录。

### 6. 让 Wiki 加载评论

在 `/opt/wiki/.env` 中更新以下两项，不要重复追加同名变量。

```dotenv
ARTALK_SERVER=https://comments.dingshaohua.com
ARTALK_SITE="Wiki"
```

只使用 Artalk 后台时，`ARTALK_ADMIN_NAME`、`ARTALK_ADMIN_EMAIL` 和 `ARTALK_ADMIN_PASSWORD` 全部留空。需要在 Wiki 内编辑和删除评论时，填写已有 Artalk 管理员的邮箱和密码。昵称可选，同一邮箱下有多个昵称时再填。修改这些变量不会创建管理员或重置密码。

执行 `systemctl restart wiki`，按[上线验收](../README.md#上线验收)验证。以后要关闭 Wiki 的评论入口，清空 `ARTALK_SERVER` 并重启 Wiki。

## 重建容器

适用于 **只删了容器，原数据库和 `/opt/artalk` 都还在**。先确认 `compose.yml`、`.env` 和 `data/` 都在。无需重跑初始化 SQL，也不用重建管理员。

若整个目录丢失，请先从备份恢复配置和数据，缺失的模板按[首次接入](#首次接入)补齐。

```bash
cd /opt/artalk
docker compose config -q && docker compose up -d --force-recreate wiki-artalk
docker compose ps
docker compose logs --tail=50 wiki-artalk
```

看到 `wiki-artalk` 为 `Up` 后，检查 `curl -fsS https://comments.dingshaohua.com/api/v2/version`，再打开 Wiki 的 `/guestbook`。容器只显示 `23366/tcp` 属于正常情况，Nginx UI 走 Docker 内网。

- 只改 Artalk 配置，用 `docker compose config -q && docker compose up -d wiki-artalk`。单独执行 `restart` 不会重新加载容器环境变量。
- 只改 Wiki 配置，用 `systemctl restart wiki`。只改知识库后台的显示名称，两边都不用重启。
- 改配置前备份 `/opt/wiki/.env`、`/opt/artalk/` 和 PostgreSQL 的 `wiki` 整库。评论在库里的 `artalk` schema，单独备份 `data/` 无法恢复评论。整库备份含加密块的明文正文和授权名单，请加密保存。

## 切换评论站点

仅在需要换一组评论时操作。**更改站点名后，原有评论仍归属原站点。** 以下以 `Wiki` 为例，名称区分大小写，带空格时保留引号。

1. 在 `/opt/wiki/.env` 设置 `ARTALK_SITE="Wiki"`，在 Artalk 实际生效的配置中设置 `ATK_SITE_DEFAULT="Wiki"`。站点 URL、数据库名和账号都不用改。
2. 准备好 [visibility.sql](visibility.sql)。在 `/opt/artalk` 执行 `docker compose config -q && docker compose stop wiki-artalk` 暂停评论。按[设置评论权限](#4-设置评论权限)把两条策略切到同一个名字。
3. 策略验证通过后，在 `/opt/artalk` 执行 `docker compose up -d wiki-artalk && systemctl restart wiki`。按[上线验收](../README.md#上线验收)核对 `artalkSite` 并测试留言。

## 常见问题

| 现象 | 先检查 |
| --- | --- |
| 评论域名返回 502 | 确认 `nginx-ui` 与 `wiki-artalk` 都在 `nginx_default`。检查上游是否为 `wiki-artalk:23366` |
| 容器反复重启，提示密码错误 | 查 `docker compose logs --tail=50 wiki-artalk`。确认 `ATK_DB_PASSWORD` 对应 `wiki_artalk`。删容器或清空表不会重置数据库角色密码 |
| Wiki 没有评论区 | 看 `/api/session` 中的 `artalkServer` 和 `artalkSite`。测试无访问密码的公开文档或 `/guestbook` |
| “评论暂时无法加载”或发不出去 | 先查[留言接口和跨域响应头](../README.md#上线验收)，再核对站点名、两条策略和 `SELECT page_key FROM wiki.comment_pages;` 中的 `/guestbook`、`/doc/{文档 ID}` |
| 隐藏文档的评论仍能直读 | 暂停对外评论入口。核对两表强制行级安全、`wiki_artalk` 无超级用户和绕过行级安全权限，关闭 Artalk 和代理缓存 |
| Wiki 启动提示评论管理配置错误 | 检查管理员邮箱和密码是否成对填写。不需要管理时清空三个 `ARTALK_ADMIN_*`，再看 `journalctl -u wiki -n 50 --no-pager` |
