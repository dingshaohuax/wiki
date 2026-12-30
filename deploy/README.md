# Wiki 部署与维护

首次部署按顺序完成[解压安装包](#安装-wiki) → [空库建表与授权](#初始化数据库) → [配置并启动服务](#配置并启动服务) → [初始化站长](#初始化站长) → [上线验收](#上线验收)。

| 场景 | 操作 |
| --- | --- |
| 已有多用户站点更新程序 | 发布前[核对加密块表和授权](#已有站点启用加密块)，还缺存储配额时走[跨版本升级](#已有站点启用存储配额) |
| 全新 Ubuntu 服务器，同时安装 Wiki 和 Artalk | [原生安装、HTTPS 和备份](native/README.md) |
| 接入 Docker 版 Artalk 评论服务 | [首次接入](artalk/README.md#首次接入) · [设置评论权限](artalk/README.md#4-设置评论权限) |
| 启用附件、图片和封面 | [多吉云上传和 URL 鉴权](#配置多吉云上传和-url-鉴权) |
| 使用 GitHub Actions 发布 | [自动发布](#自动发布) · [反向代理](#反向代理) |
| 修改 Wiki 环境变量 | 编辑 `/opt/wiki/.env`，执行 `systemctl restart wiki` |
| 维护评论服务 | [重建容器](artalk/README.md#重建容器) · [切换评论站点](artalk/README.md#切换评论站点) · [排查加载失败](artalk/README.md#常见问题) |

## 安装 Wiki

准备 Linux 主机、systemd、curl、PostgreSQL 15+、SMTP 发信账号和 HTTPS 反向代理。Redis、评论和上传均可后配。服务器命令默认在 root 的 Bash 中执行。**请勿将本地 `.env` 复制到服务器。**

在开发机仓库根目录运行 `task package`。将 `dist/wiki-linux-amd64.tar.gz` 上传为服务器的 `/root/wiki.tar.gz`。ARM64 用 `task package GOARCH=arm64` 并上传对应的包。安装包内含程序、服务文件、安装脚本、配置模板和 SQL，不含本地 `.env`、数据库数据或 `demo.sql`。进入服务器解压。

```bash
mkdir -p /root/wiki-release && cd /root/wiki-release
tar -xzf /root/wiki.tar.gz
```

## 初始化数据库

先创建独立的空库 `wiki`，再执行[建表脚本](../backend/internal/library/schema.sql)和[运行账号授权脚本](wiki-role.sql)。以下在服务器安装包解压目录执行，使用有建表、创建角色和授权权限的 PostgreSQL 管理账号。示例假设 PostgreSQL 容器名和管理账号都叫 `postgres`。

新站的 `schema.sql` 已创建 `wiki.document_blocks` 和 `wiki.document_block_users`，`wiki-role.sql` 已包含两张表的读写授权。两步都完成后无需再执行增量脚本。授权脚本包含 `psql` 元命令，请用 `psql` 运行。

Wiki 运行在宿主机，`PGSQL_PARAMS` 要用宿主机能访问的地址。可用 `docker port postgres 5432/tcp` 检查本机端口映射。容器内的 `postgres:5432` 供同一网络里的 Artalk 使用。无需把数据库端口开放到公网。

**以下命令只用于首次建库。** 如果已准备好空的 `wiki` 库，跳过 `createdb`。PostgreSQL 在宿主机上运行时，使用 `runuser -u postgres -- createdb -E UTF8 wiki` 建库，后面两条命令中从 `docker exec` 到 `psql` 的部分都换成 `runuser -u postgres -- psql`。保留命令最后的输入重定向。

```bash
cd /root/wiki-release
docker exec postgres createdb -U postgres -E UTF8 wiki
docker exec -i postgres psql -X -v ON_ERROR_STOP=1 -1 -U postgres -d wiki -f - < backend/internal/library/schema.sql
```

上一步成功后，输入新角色 `wiki_web` 的数据库密码，并将相同密码填入 `/opt/wiki/.env` 的 `PGSQL_PARAMS`。若角色已存在，脚本会保留原密码。

```bash
(
  set -eu
  read -rsp 'wiki_web 密码 ' WIKI_DB_PASSWORD
  echo
  : "${WIKI_DB_PASSWORD:?密码不能为空}"
  export WIKI_DB_PASSWORD
  docker exec -i -e WIKI_DB_PASSWORD postgres psql -X -U postgres -d wiki -f - < deploy/wiki-role.sql
)
```

## 已有站点启用加密块

**请用同一版本构建并发布前后端。** 文档读取接口现在直接返回按权限组装的 Markdown，旧的块列表接口已移除。已启用加密块的站点无需额外执行 SQL，可直接[核对权限](#核对加密块表权限)。

首次启用时，先备份当前数据库，升级并核对授权后再发布程序。即使没有插入加密块，新版文档保存、附件读取和清理也会用到新表。保留原库、站长和配置，已有 Artalk 无需重新初始化。

已包含存储配额的多用户站点，用管理员连接 `PGSQL_PARAMS` 指向的现有库，执行新版 [document-blocks.sql](document-blocks.sql)。若还缺存储配额，请直接走下方[跨版本升级](#已有站点启用存储配额)。

在新版安装包解压目录或源码根目录执行以下**一条**命令，按实际情况替换容器名和库名。自动发布的站点需提前从对应版本源码取得 SQL。

```bash
# PostgreSQL 位于名为 postgres 的 Docker 容器
docker exec -i postgres psql -X -v ON_ERROR_STOP=1 -U postgres -d wiki -f - < deploy/document-blocks.sql

# PostgreSQL 位于宿主机
runuser -u postgres -- psql -X -v ON_ERROR_STOP=1 -d wiki -f - < deploy/document-blocks.sql
```

增量脚本自带事务，可重复执行，保留原有文档和权限。看到 `COMMIT` 后检查授权。备份时保留两张表，块正文是明文，请限制备份访问范围。

### 核对加密块表权限

脚本会自动为已存在的 `wiki_web` 授权。若使用其他运行账号，请将下面的 `my_wiki_app` 换为实际角色名，由管理员在同一个库中执行。

```sql
GRANT SELECT, INSERT, UPDATE, DELETE
ON wiki.document_blocks, wiki.document_block_users TO my_wiki_app;
```

用以下查询检查两张表，将 `wiki_web` 换为 `PGSQL_PARAMS` 中的实际账号。两行 `ready` 都应为 `t`。若有 `f`，请先核对库名、表是否已创建以及账号的读写权限。

```sql
SELECT tbl, COALESCE(bool_and(has_table_privilege('wiki_web', to_regclass(tbl), op)), false) AS ready
FROM (VALUES ('wiki.document_blocks'), ('wiki.document_block_users')) AS tables(tbl)
CROSS JOIN (VALUES ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE')) AS ops(op)
GROUP BY tbl;
```

## 已有站点启用存储配额

已有多用户站点若缺少下方配额字段，请备份后用数据库管理员在现有库中依次执行新版 [schema.sql](../backend/internal/library/schema.sql) 和 [wiki-role.sql](wiki-role.sql)。这条路径也会补齐加密块，无需再执行 `document-blocks.sql`。以下示例使用已存在的 `wiki_web`，会保留原密码。使用其他运行账号时，跳过第二条，按实际角色[补齐授权](#核对加密块表权限)。

```bash
docker exec -i postgres psql -X -v ON_ERROR_STOP=1 -1 -U postgres -d wiki -f - < backend/internal/library/schema.sql
docker exec -i postgres psql -X -U postgres -d wiki -f - < deploy/wiki-role.sql
```

在宿主机运行 PostgreSQL 时，将两行的 `docker exec -i postgres psql` 换成 `runuser -u postgres -- psql`。第一步成功后再执行第二步，最后[核对加密块表权限](#核对加密块表权限)。

脚本为 `wiki.site_settings` 增加默认额度 `default_limit_mb`，为 `wiki.users` 增加可空的 `storage_limit_mb`。原有成员默认使用 100 MB，站长不限。重复执行保留已设置的额度和原有数据。超额的成员仍可阅读、编辑、复用和清理文件。

## 配置并启动服务

1. 在安装包解压目录执行 `bash deploy/install-wiki.sh`。如果缺少 `/opt/wiki/.env`，脚本会创建权限为 `600` 的模板后退出。**已有该文件时脚本会直接安装并重启服务**，请先检查配置。
2. 编辑 `/opt/wiki/.env`。将 `PGSQL_PARAMS` 指向上一步创建的数据库，使用 `wiki_web` 及其实际密码。保留 `WIKI_AUTO_MIGRATE=false`、`AUTH_LOG_CODE=false`。配置值直接填写，systemd 不展开文件里的变量引用。
3. 填写 [SMTP 发信配置](native/README.md#邮件会话与站点配置)。建议将 `WIKI_PUBLIC_URL` 设为站点根地址，如 `https://wiki.example.com`，以便生成完整的初始化链接。只读站点可留空 `EMAIL_SMTP_HOST`，不生成初始化链接。
4. 若第 1 步只生成了模板，再运行一次 `bash deploy/install-wiki.sh`。执行 `systemctl status wiki --no-pager` 确认服务为 `active`。配置 SMTP 后，新站访问 `/api/session` 应返回 `"setupRequired":true`。

本机 Nginx 可将 HTTPS 请求转到 `127.0.0.1:18081`，参考 [Nginx 模板](native/nginx.conf.example) 中 Wiki 对应的部分。代理在容器中时，需将 `HTTP_HOST` 和代理上游设为可达的宿主机内网地址，仅允许可信代理访问。

## 初始化站长

首次访问首页会看到初始化提示。请确认 HTTPS 已生效，在服务器上查看最新的站长初始化链接。

```bash
journalctl -u wiki -b --no-pager -o cat | grep '站长初始化链接' | tail -n 1
```

1. 在浏览器打开完整链接。未配置 `WIKI_PUBLIC_URL` 时，将 `/admin/setup#…` 接到站点的 HTTPS 根地址后，保留 `#` 后的全部内容。
2. 选择站长用户名，填写邮箱，点「获取验证码」。用户名长 2–32 个字符，允许小写英文字母、数字和连字符，以字母开头，以字母或数字结尾。避开 `admin`、`api` 等系统保留名。
3. 填入邮件里的 6 位验证码。用户名、邮箱和验证码三项均为必填。点「完成初始化」后，Wiki 将站长账号保存到 PostgreSQL，自动登录并返回首页。你可以在个人资料中改名，在「账户安全」中设置密码。

**请勿公开链接或包含链接的日志。** 链接自启动起 30 分钟内有效。尚未完成初始化时，执行 `systemctl restart wiki` 会生成新链接，此前的链接和验证码随即失效。完成后初始化入口关闭，服务重启也不会重新开放。

部署多个实例时，初始化链接和验证码只在生成它们的进程内有效。请将发码和提交请求都转到生成该链接的实例。

站点默认关闭注册。站长可在「站点设置」中开启「允许注册」，并决定是否审核新成员。启用审核前请将 `WIKI_PUBLIC_URL` 设为站点根地址并重启服务。

## 上线验收

在同一个 Bash 窗口下操作，先换成自己的域名和站点名。按[原生安装](native/README.md)操作时可直接沿用之前设置的三个变量，跳过第一段。

```bash
WIKI_HOST=wiki.dingshaohua.com
COMMENTS_HOST=comments.dingshaohua.com
ARTALK_SITE='Wiki'
```

先检查 Wiki。第一个请求应返回 JSON，第二个请求在启用评论时应包含 `artalkServer` 和 `artalkSite`。

```bash
curl -fsS "https://$WIKI_HOST/api/library"
curl -fsS "https://$WIKI_HOST/api/session"
```

**启用评论后**，再从 Wiki 域名的来源测试 Artalk。站点名含空格时保留下方的 `--data-urlencode`。

```bash
curl -fsS "https://$COMMENTS_HOST/api/v2/version"
curl -fsSiG "https://$COMMENTS_HOST/api/v2/comments" \
  -H "Origin: https://$WIKI_HOST" \
  --data-urlencode "site_name=${ARTALK_SITE:?}" --data-urlencode 'page_key=/guestbook'
```

版本接口应返回 `2.10.1`，留言接口应返回 HTTP 200，响应头 `Access-Control-Allow-Origin` 应与 Wiki 的 HTTPS 地址一致。仍加载失败时看[评论排查表](artalk/README.md#常见问题)。

首次上线或修改权限后，在浏览器里做以下检查。使用专门的测试文档和留言。

| 检查 | 预期结果 |
| --- | --- |
| Wiki 站长 | 初始化完成后，`/api/session` 返回 `"loginEnabled":true`。退出后点击首页右上角「立即使用」，用绑定的邮箱和验证码登录。也可在「账户安全」设置密码后用用户名和密码登录 |
| Artalk 管理员 | 访问评论域名下的 `/sidebar/`，用 Artalk 管理员邮箱和密码登录。与 Wiki 管理员是两个账户 |
| 评论与留言 | 访客在 `/guestbook` 和 `/guestbook/用户名` 分别留言，刷新后各自可见，其他作者的留言板不显示这些留言。公开文档可评论、回复和点赞 |
| 加密块 | 用公开测试文档保存三种权限，作者可编辑，获授权读者和解锁后的访客只能查看和导出各自可见的部分。改密、撤销授权后刷新再检查 |
| 访问权限 | 公开文档的 `/doc/{ID}` 会跳转到正文。隐藏父文档或为手册设密后，未登录用户不能读取子文档的原评论。重新公开后评论恢复 |
| Wiki 内管理 | 填了 `ARTALK_ADMIN_*` 时，只有登录 Wiki 的站长能编辑和删除测试留言，普通成员和访客看不到管理操作 |

可以将下方的 `123` 换成有测试评论的实际子文档 ID。在公开、隐藏父文档、重新公开后分别请求一次，确认评论服务本身也受限制。隐藏时不能返回原评论内容。

```bash
curl -sSG "https://$COMMENTS_HOST/api/v2/comments" \
  --data-urlencode "site_name=${ARTALK_SITE:?}" --data-urlencode 'page_key=/doc/123'
```

## 自动发布

应用代码合入 `main` 后，在 GitHub Actions 查看 **Build & Deploy Wiki**。仅修改文档或两个发布工作流时不会重启服务。如需重新部署，可手动选择 `main` 运行该工作流。

使用仓库的 `.github/workflows/deploy.yml` 前，先核对 SSH 主机公钥、root 登录方式、CPU 架构、脚本中的域名和服务器上的 `/opt/wiki/.env`。设置仓库变量 `SERVER_IP`、`SERVER_PORT`（默认 22）与密钥 `SERVER_SSH_KEY`。发布脚本依赖 curl，管理 Nginx UI 还需要 Docker 和 Python 3。

1. 发布前核对本次变更有无新增配置、数据库结构或授权要求。生产配置在 `/opt/wiki/.env`，按需对照[模板](../.env.example)补齐。自动发布包不含 SQL。涉及数据库时，在触发工作流前先备份并按对应版本[升级表结构和运行账号授权](#已有站点启用加密块)。
2. Actions 测试部署脚本，构建 Linux amd64 程序，运行前端测试、`go vet` 和后端测试。后端的开发和生产构建均使用临时 PostgreSQL 测试库。全部通过后，才上传并校验发布包，更新 `wiki.service` 并重启。**发布脚本不会同步本地 `.env`、初始化数据库、更新 Artalk 容器或修改评论策略。**
3. 发布脚本通过正式域名检查 Wiki 首页、`/api/library` 和 `/api/session`，保留面板里的站点配置。涉及评论的改动还需[单独验收](#上线验收)。

```bash
systemctl status wiki --no-pager
journalctl -u wiki -n 50 --no-pager
curl -fsS https://wiki.dingshaohua.com/api/session
```

安装或站点检查失败时，[安装脚本](install-wiki.sh)会尝试恢复上一个程序和服务文件。手动修改过的 `.env` 和数据库需要单独检查、恢复。

### 反向代理

| Nginx UI 站点 | 域名 | HTTPS 的 `location /` 转发到 |
| --- | --- | --- |
| `wiki` | `wiki.dingshaohua.com` | 宿主机的 Docker 网关地址 + `HTTP_PORT` |
| `artalk` | `comments.dingshaohua.com` | [`wiki-artalk:23366`](artalk/README.md#5-配置-nginx-ui) |

Wiki 返回 502 时，先在服务器上核对网关和端口。未设置 `HTTP_PORT` 时默认用 `18081`，已有配置以实际端口为准。

```bash
docker inspect -f '{{(index .NetworkSettings.Networks "nginx_default").Gateway}}' nginx-ui
grep '^HTTP_PORT=' /opt/wiki/.env
systemctl show wiki -p ExecStart
```

在这台服务器上，自动发布会把网关地址写进服务启动命令，覆盖 `HTTP_HOST`。改端口时同步修改 Nginx UI 的 Wiki 上游。网关变化时重新发布并核对上游。**配置自动发布后请勿手动运行安装脚本**，手动模式不会注入网关，可能让 Wiki 重新监听容器访问不到的 `127.0.0.1`。

## 配置多吉云上传和 URL 鉴权

加密块内的文件沿用来源文档权限。有权阅读来源文档且拿到链接的读者可以直接访问。多吉云对整个加速域名校验签名，Wiki 根据当前文档或手册的权限决定是否签发链接。域名只配置一次，以后修改内容可见性无需操作多吉云。**全域开启后，域名下所有未签名链接都会失效，包括 Wiki 目录以外的文件。**

### 多吉云控制台

1. 进入[云存储控制台](https://console.dogecloud.com/oss) → 空间管理 → 目标空间 → 加速域名。确认[自定义加速域名](https://docs.dogecloud.com/oss/manual-config-domain)已绑定该空间，HTTPS 证书有效，CNAME 已生效。
2. 在该域名的「操作」列点「修改配置」，也可以从融合 CDN 的「域名列表」点进同一个域名。在「访问控制」页找到「URL 鉴权」，点编辑并开启。按[多吉云 URL 鉴权文档](https://docs.dogecloud.com/cdn/manual-auth-key)设置独立的鉴权密钥并保存，覆盖整个域名，不给公开文档或文件扩展名设例外。请勿复用云存储 API 密钥。Wiki 自动生成 `auth_key` 参数，失效时间由后端设为签发后 60 秒。
3. 在空间的「加速域名」页停用仍可访问的 `.oss.dogecdn.com` 测试域名。检查同一空间的其他域名和源站入口，确保不能匿名直读 `users/` 下的文件。CDN 使用独立于 Wiki 网页的域名，该目录只供当前站点使用。域名鉴权无法限制通过其他公开入口发起的访问。

### Wiki 服务端

本地在项目根目录 `.env`，线上在 `/opt/wiki/.env` 填写以下配置。本地和线上使用不同的 Wiki 数据库时，请分别使用独立的存储空间和加速域名。GitHub Actions 不同步本地环境文件。

以下示例使用 `wiki.dingshaohua.com` 的附件域名。部署到其他站点时，请将 `DOGECLOUD_PUBLIC_URL` 换成该站点绑定的 HTTPS 加速域名。

```dotenv
DOGECLOUD_ACCESS_KEY=多吉云API的AccessKey
DOGECLOUD_SECRET_KEY=多吉云API的SecretKey
DOGECLOUD_BUCKET=存储空间名
DOGECLOUD_PUBLIC_URL=https://wiki-oss.dingshaohua.com
DOGECLOUD_CDN_AUTH_KEY=该域名的URL鉴权密钥
```

API 密钥需能[按前缀列出文件](https://docs.dogecloud.com/oss/api-file-list)和[上传文件](https://docs.dogecloud.com/oss/api-upload-put)。Wiki 后端需要通过 HTTPS 访问 `api.dogecloud.com` 和加速域名，复用已有文件作为封面时会回读校验。读者从 CDN 直接下载。请保持服务器时钟同步，反向代理不要缓存 `/api/assets/` 的权限响应或跳转。[Nginx 示例](native/nginx.conf.example)中的 `client_max_body_size 10m` 已满足单文件 10 MB 的上限。

更新配置后，本地重启 `task dev`。线上执行 `systemctl restart wiki` 以重新加载环境文件。缺少任一项配置时上传和签发链接会停用。Wiki 无法通过本地配置判断控制台上的鉴权是否生效，上传敏感内容前请完成下面的验证。

### 验证权限

1. 先上传一张无敏感信息的图片到公开手册的可见文档并保存。用未登录的无痕窗口打开文档，在开发者工具的「网络」中勾选「停用缓存」。站内 `/api/assets/doc-…/…` 应返回 302，随后浏览器请求带 `?auth_key=…` 的 CDN 地址并显示图片。
2. 立即从该 CDN 地址删去问号及后面的全部参数，再请求应被拒绝。等待超过 60 秒后，重新请求刚才完整的 CDN 地址也应被拒绝。重新访问公开的站内地址则会得到新的有效签名。
3. 把手册改为私密并保存。访客再请求原站内地址应得到 404，作者仍能预览。已签发的 CDN 地址在剩余有效期内仍可用。已下载或已缓存的副本无法收回。
4. 把同一张图片改名后选为公开手册或分类的封面。检查云端只有一份对象，封面使用独立站内地址，原私密文档的地址仍对访客返回 404。
