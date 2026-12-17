# Wiki 单机部署

Wiki 的程序和配置放在同一个目录。服务器只需要 Linux、systemd、curl 和可访问的 PostgreSQL。Redis、邮件、评论和多吉云按需启用。

| 用途 | 本地开发 | 生产环境 |
| --- | --- | --- |
| 配置 | 仓库根目录 `.env` | `/opt/wiki/.env` |
| 运行 | `task dev` | `/opt/wiki/wiki`，由 `wiki.service` 管理 |
| 配置生效 | 重新运行 `task dev` | `sudo systemctl restart wiki` |

## 安装 Wiki

现有服务器走[自动发布](#自动发布)，跳过本节。以下为手动安装步骤，适用于已有数据库和反向代理的其他服务器。全新的空服务器可参考下方的[全新建站](#全新建站)。手动安装不修改反向代理或评论服务。

1. 在仓库根目录执行 `task package`，将 `dist/wiki-linux-amd64.tar.gz` 上传到服务器的 `/root/`。ARM64 服务器改用 `task package GOARCH=arm64` 和对应架构的文件。包里只带 [.env.example](../.env.example)，不包含任何实际配置。
2. 在服务器以 root 执行以下命令。首次运行会生成仅 root 可读写的 `/opt/wiki/.env`，等待填写配置。已有该文件时会直接沿用它。

```bash
mkdir -p /root/wiki-release && cd /root/wiki-release
tar -xzf /root/wiki-linux-amd64.tar.gz
bash deploy/install-wiki.sh
```

3. 在 `/opt/wiki/.env` 中填写 `PGSQL_PARAMS`，使用已有数据库的业务账号。模板默认 `WIKI_AUTO_MIGRATE=false`，已有站点无需重新建表。按需配置邮件、Redis、`ARTALK_SERVER` 和[多吉云](#配置多吉云上传和-url-鉴权)。配置值直接填写，systemd 不展开文件中的变量引用。
4. 再次执行 `bash deploy/install-wiki.sh` 安装并启动服务，检查 `systemctl status wiki --no-pager`。每次启动都会请求 `/api/library`。失败时用 `journalctl -u wiki -n 50 --no-pager` 查看原因。
5. 将 Wiki 域名的反向代理指向 `HTTP_HOST` 和 `HTTP_PORT` 对应的地址，保留已有评论域名。代理与 Wiki 在同一网络命名空间时可用 `127.0.0.1:18081`，否则请使用代理能访问的宿主机内网地址，限制为可信代理访问。若站点处于维护状态，开放时还要替换 Wiki 站点的 `return 503` 并检查、重载代理。确认首页和 `/api/library` 均返回 200。

日常修改配置只需编辑 `/opt/wiki/.env` 后执行 `systemctl restart wiki`。更新程序见[自动发布](#自动发布)。数据库、评论和附件需分别备份。

## 自动发布

**现有服务器只需填好 `/opt/wiki/.env`，然后合入 `main`。** 无需提前上传程序或创建服务。保留 Nginx UI 中已启用的 `Zhiyu`，首次发布前不要手动创建同名新站。

首次升级到支持 `ARTALK_SITE` 的版本时，若要继续使用原评论站点，请在发布前将原站点名写入 `/opt/wiki/.env`。未设置时新版会使用 `Wiki Comments`。发布脚本会保留已有的 `.env`。

1. [GitHub Actions](../.github/workflows/deploy.yml) 构建并上传 Wiki、服务模板和发布脚本。[安装脚本](install-wiki.sh) 校验生产配置，将权限设为 `root:root 0600`，保留文件内容，安装并启动 `wiki.service`。默认不开启自动建表。
2. [站点脚本](nginx_ui.py) 复用现有证书、续签规则和评论代理，先在 Nginx UI 内部用 HTTPS 检查 Wiki 首页、`/api/library`、评论管理页和 `/api/v2/version`。全部通过后启用下表中的两个站点，停用 `Zhiyu`，再通过正式域名复查。整个过程无需重启 Artalk。
3. **发布成功后，可以在 Nginx UI 中手动删除已停用的 `Zhiyu` 站点**。保留共用证书和 Artalk 的程序、配置及数据。此后发布只更新并验证 Wiki，保留面板里的站点修改。

| Nginx UI 站点 | 域名 | 后端 |
| --- | --- | --- |
| `wiki` | `wiki.dingshaohua.com` | 宿主机上的 `wiki.service` |
| `artalk` | `comments.dingshaohua.com` | 已有的 Artalk |

如果旧配置被改过或新站已存在，脚本会停止拆分。若站点验证失败，脚本会尝试恢复旧站。若安装或发布失败，脚本会尝试恢复上一版 Wiki 程序和服务配置。用 `journalctl -u wiki -n 50` 查看启动错误，修复后可在 Actions 的 `main` 分支重新运行 **Build & Deploy Wiki**。

当前服务器的 Nginx UI 有独立网络。发布时自动获取 `nginx_default` 的宿主机网关作为 Wiki 的监听地址，覆盖 `HTTP_HOST`，不改写 `.env`。`HTTP_PORT` 默认 18081，首次拆分后如需更改端口，请同步修改 Nginx UI 的 `wiki` 上游地址。只有管理现有 Nginx UI 时才用到容器命令。站点检查使用服务器上的 Python 3、nsenter 和 curl。

工作流沿用 Actions Variables 的 `SERVER_IP`、`SERVER_PORT`（默认 22）和 Secret `SERVER_SSH_KEY`。若更换服务器，需核对 SSH 主机公钥、root 登录方式、CPU 架构和站点域名。

## 全新建站

以一台全新的 **Ubuntu Server 24.04 LTS** 为例。Wiki 内嵌网页，Artalk 提供评论、留言和点赞。两者分别由 systemd 管理。Nginx 在本机终止 HTTPS，PostgreSQL 使用独立的数据库角色和 schema。应用端口不对公网开放。

| 对外入口 | Nginx 转发到 | systemd 服务 | PostgreSQL 数据库 `wiki` |
| --- | --- | --- | --- |
| `https://wiki.example.com` | `127.0.0.1:18081` | `wiki.service` | `wiki_web` 读写 `wiki` 下的 6 张表 |
| `https://comments.example.com` | `127.0.0.1:23366` | `artalk.service` | `wiki_artalk` 管理 `artalk.atk_*`，从 `wiki.comment_pages` 读取公开路径 |

**首次部署顺序**

[准备发布包](#准备发布包) → [准备服务器](#准备服务器) → [安装 Artalk](#安装-artalk) → [初始化数据库](#初始化数据库) → [创建管理员和设置评论权限](#创建管理员和设置评论权限) → [启动服务](#启动服务) → [配置域名和-https](#配置域名和-https) → [上线验收](#上线验收)

[多吉云上传](#配置多吉云上传和-url-鉴权) · [升级与备份](#升级与备份) · [常见问题](#常见问题)

> **新站使用空库。** 以下步骤不搬运 `public` 旧表。新文档从 ID 1 开始，沿用旧评论库可能把同编号文档的评论串到新站。也请隔离旧 Redis 会话和多吉云存储。定时清理默认开启，空站可能误删旧站附件。已有站点请先看[升级与备份](#升级与备份)。

## 准备发布包

构建机需要 Go 1.26+、Node.js 22.12+、pnpm 12、[Task](https://taskfile.dev/)。在项目根目录执行以下命令。这里同时新建评论服务，所以额外从仓库单独打包评论服务和反向代理所需的模板。已有评论服务时只用前面的 [Wiki 安装步骤](#安装-wiki)。

```bash
task package
tar -czf dist/site-extras.tar.gz deploy/artalk/init.sql deploy/artalk/visibility.sql deploy/native/artalk.service deploy/native/artalk.env.example deploy/native/nginx.conf.example
scp dist/wiki-linux-amd64.tar.gz deploy@your-server:~/wiki.tar.gz
scp dist/site-extras.tar.gz deploy@your-server:~/
```

服务器 `uname -m` 为 `aarch64` 时，执行 `task package GOARCH=arm64` 并上传 `dist/wiki-linux-arm64.tar.gz`。只传上述两个包，保留本地 `.env` 在开发机上。

## 准备服务器

1. 准备两个域名，A 记录指向服务器。发布 AAAA 记录时也要确认 IPv6 能访问。放行公网 TCP 80、443，保留自己的 SSH 管理通道。数据库、Redis 和两个应用端口只供本机使用。
2. 准备能收验证码的管理员邮箱和能发信的 SMTP 账号。只读站点可跳过邮件配置。
3. 从这里开始，在**服务器同一个 Bash 会话**中执行。先 `sudo -i` 进入 root shell，按实际情况修改上传文件路径和两个域名。每一步成功后再继续。

```bash
export WIKI_HOST=wiki.example.com
export COMMENTS_HOST=comments.example.com
apt-get update
apt-get install -y ca-certificates curl openssl gettext-base postgresql postgresql-client nginx certbot
systemctl enable --now postgresql nginx
runuser -u postgres -- pg_isready

useradd --system --user-group --home-dir /var/lib/zhiyu-artalk --shell /usr/sbin/nologin zhiyu-artalk
install -d -m 0755 /opt/wiki /opt/zhiyu /etc/zhiyu
install -d -m 0750 -o zhiyu-artalk -g zhiyu-artalk /var/lib/zhiyu-artalk

mkdir -p /root/wiki-release
cd /root/wiki-release || exit 1
tar -xzf /home/deploy/wiki.tar.gz
tar -xzf /home/deploy/site-extras.tar.gz
install -m 0644 deploy/native/artalk.service /etc/systemd/system/artalk.service
systemctl daemon-reload
```

后续命令的相对路径均从 `/root/wiki-release` 开始。Wiki 的程序和配置都在 `/opt/wiki/`。Artalk 的程序、配置和运行数据分别在 `/opt/zhiyu/artalk`、`/etc/zhiyu/` 和 `/var/lib/zhiyu-artalk`。两个服务分别使用自己的系统用户。

## 安装 Artalk

版本与 [Wiki 前端](../frontend/package.json) 保持一致。以下命令从 [Artalk v2.10.1 官方发布页](https://github.com/ArtalkJS/Artalk/releases/tag/v2.10.1) 下载对应架构的包，校验发布包的 SHA-256 后再安装。

```bash
(
  set -eu
  case "$(uname -m)" in
    x86_64)  arch=amd64; sha=4d2555de251a1dc56c9e3d14b70f347d4fd243af81fc33d4c5d26704c155d71f ;;
    aarch64) arch=arm64; sha=e75c7cba6492dcdde6855208139c905bebb0299ed0e0d588394a22654dcb6a76 ;;
    *) echo '请在官方发布页选择适合服务器的架构' >&2; exit 1 ;;
  esac
  dir="artalk_v2.10.1_linux_$arch"
  curl -fL --retry 3 -o "$dir.tar.gz" "https://github.com/ArtalkJS/Artalk/releases/download/v2.10.1/$dir.tar.gz"
  printf '%s  %s\n' "$sha" "$dir.tar.gz" | sha256sum -c -
  tar -xzf "$dir.tar.gz"
  install -m 0755 "$dir/artalk" /opt/zhiyu/artalk
  install -m 0640 -o root -g zhiyu-artalk "$dir/artalk.yml" /etc/zhiyu/artalk.yml
)
/opt/zhiyu/artalk -w /var/lib/zhiyu-artalk version
```

发布包中的 `artalk.yml` 默认使用 SQLite。这里保留这份基础配置，用 [artalk.env](native/artalk.env.example) 覆盖数据库、域名等选项。[Artalk 会读取进程中的 ATK_* 变量](https://github.com/ArtalkJS/Artalk/blob/v2.10.1/internal/config/base.go)。**不要直接执行裸的 `artalk admin`**，否则管理员可能建到另一个数据库。下面的管理命令和服务会加载同一份配置。

## 初始化数据库

**Wiki 直接运行时默认会建表。** 建表需要 PostgreSQL 15 或更高版本的服务端。只要已创建数据库、连接账号有创建 schema 和表的权限，且没有设置 `WIKI_AUTO_MIGRATE=false`，Wiki 就会执行内嵌的 [schema.sql](../backend/internal/library/schema.sql)。单独运行 Wiki 时可以采用这种方式。

本方案让数据库管理员负责建表，服务日常只用受限账号。因此首次执行一次下列脚本，[配置模板](../.env.example) 已设置 `WIKI_AUTO_MIGRATE=false`。不要把 `postgres` 管理员密码交给应用。

### 建库与配置

下列步骤假设数据库 `wiki` 和两个角色都尚未创建。先检查同名对象，**有结果先核对用途**。已有空库可跳过 `createdb`。若使用专用的旧角色，授权脚本会保留原密码，对应密码用 `read -rsp '密码 ' WIKI_DB_PASSWORD` 或 `read -rsp '密码 ' ATK_DB_PASSWORD` 输入，替代下方随机生成那一行。已有 `artalk` schema 请勿再次执行 `init.sql`。

```bash
runuser -u postgres -- psql -X -d postgres -c "SELECT datname FROM pg_database WHERE datname='wiki';"
runuser -u postgres -- psql -X -d postgres -c "SELECT rolname FROM pg_roles WHERE rolname IN ('wiki_web','wiki_artalk');"
runuser -u postgres -- createdb -E UTF8 wiki
```

生成两组独立的数据库密码和一枚 Artalk 应用密钥。密钥只生成一次，重新部署时保留原配置。命令将模板里的变量替换为当前值，systemd 不会替你展开模板。

```bash
WIKI_DB_PASSWORD="$(openssl rand -hex 24)"
ATK_DB_PASSWORD="$(openssl rand -hex 24)"
ATK_APP_KEY="$(openssl rand -hex 32)"
export WIKI_DB_PASSWORD ATK_DB_PASSWORD ATK_APP_KEY
(
  set -eu
  : "${WIKI_HOST:?}" "${COMMENTS_HOST:?}" "${WIKI_DB_PASSWORD:?}" "${ATK_DB_PASSWORD:?}" "${ATK_APP_KEY:?}"
  umask 077
  set -C
  sed -e "s/REPLACE_DB_PASSWORD/$WIKI_DB_PASSWORD/" -e "s|^ARTALK_SERVER=$|ARTALK_SERVER=https://$COMMENTS_HOST|" .env.example > /opt/wiki/.env
  envsubst < deploy/native/artalk.env.example > /etc/zhiyu/artalk.env
)
```

首次生成后，两份文件的所有者应为 root，权限为 `600`。若提示文件已存在，请沿用原值，切勿用另一批随机密码继续授权。若中途断开 SSH，重新进入工作目录，从已生成文件取回相应密码，用上面的 `read -rsp` 方式输入并执行 `export WIKI_DB_PASSWORD ATK_DB_PASSWORD`，无需重新生成密钥。

```bash
runuser -u postgres -- psql -X -v ON_ERROR_STOP=1 -1 -d wiki -f - < backend/internal/library/schema.sql
runuser -u postgres -- psql -X -d wiki -f - < deploy/wiki-role.sql
runuser -u postgres -- psql -X -d wiki -f - < deploy/artalk/init.sql
unset WIKI_DB_PASSWORD ATK_DB_PASSWORD ATK_APP_KEY
```

- [Wiki 授权脚本](wiki-role.sql) 设置 `wiki_web` 默认的 `search_path=wiki`。首次建表会写入默认站点设置和单管理员记录，`categories`、`books`、`book_sections`、`documents` 为空。无需执行 `demo.sql`。
- [Artalk 初始化脚本](artalk/init.sql) 创建 `artalk` 并为 `wiki_artalk` 设置 `search_path=artalk`，评论表由 Artalk 自己建。上述 `psql` 命令使用宿主机的 PostgreSQL 16 客户端，角色脚本用 `\getenv` 读取密码。

### 邮件、会话与站点配置

用编辑器打开 `/opt/wiki/.env`，填写邮件配置。不要把填好凭据的环境文件放进仓库。

| 配置 | 填写方式 |
| --- | --- |
| `USER_EMAIL` | 唯一管理员的收件邮箱 |
| `EMAIL_SMTP_HOST`、`EMAIL_SMTP_PORT` | 邮件服务商的 SMTP 服务器，587 使用 STARTTLS，465 使用 TLS |
| `EMAIL_USER`、`EMAIL_PASS`、`EMAIL_FROM` | 发件账号、授权码和发件人。只读站点可将这六个邮件变量全部留空 |
| `ARTALK_SERVER` | 读者浏览器可访问的 `https://comments.example.com`，无路径。`/artalk/` 仅用于本地 Vite 代理 |
| `ARTALK_SITE` | 评论站点名，默认 `Wiki Comments`。与评论服务的 `ATK_SITE_DEFAULT` 和数据库策略一致，区分大小写 |
| `REDIS_ADDR` | 默认留空，重启后需重新登录。要持久化会话可执行 `apt-get install -y redis-server`、`systemctl enable --now redis-server`，再填 `127.0.0.1:6379`、`REDIS_PASSWORD` 和独立的 `REDIS_DB` |
| `DOGECLOUD_*` | 没有上传需求时全部留空。开通前先看[多吉云配置](#配置多吉云上传和-url-鉴权) |

保留 `AUTH_LOG_CODE=false`、`COOKIE_SECURE=true`，从 HTTPS 域名登录。`WIKI_TRUST_PROXY=true` 仅适合这里由本机 Nginx 覆盖真实 IP 请求头的部署。

核对 `/etc/zhiyu/artalk.env`。`ATK_SITE_DEFAULT` 使用与 Wiki 的 `ARTALK_SITE` 相同的值。`ATK_SITE_URL` 填 Wiki 域名，`ATK_TRUSTED_DOMAINS` 同时包含两个带协议的站点地址，用空格分隔。保留 `ATK_DB_TYPE=pgsql`、`ATK_DB_TABLE_PREFIX=atk_` 和 `ATK_CACHE_ENABLED=false`，让评论可见性随文档权限及时更新。

已支持 `ARTALK_SITE` 的版本切换站点时，同步更新两个服务的配置，按下节重新应用可见性策略，再重启服务。无需重新编译或执行 `init.sql`。旧站点的评论保留在原表中，不会迁入新站点。

Artalk 回复通知使用自己的 `ATK_EMAIL_*`，默认关闭。如需邮件通知，填写发件地址、SMTP 主机、端口、用户名和密码后启用 `ATK_EMAIL_ENABLED=true`。若要先审核再展示新评论，设置 `ATK_MODERATOR_PENDING_DEFAULT=true`。


## 创建管理员和设置评论权限

**先完成本节，再把评论域名对外开放。** 在真实的交互式终端运行下面的命令，按提示输入昵称、邮箱和两次密码。此处用 [systemd-run](https://manpages.ubuntu.com/manpages/noble/en/man1/systemd-run.1.html) 临时运行 Artalk 的 [admin 命令](https://github.com/ArtalkJS/Artalk/blob/v2.10.1/cmd/admin.go)，保证它与常驻服务使用相同的运行用户、数据目录和数据库配置。

```bash
systemd-run --wait --collect --pty \
  --uid=zhiyu-artalk --gid=zhiyu-artalk \
  --working-directory=/var/lib/zhiyu-artalk \
  --property=EnvironmentFile=/etc/zhiyu/artalk.env \
  /opt/zhiyu/artalk -w /var/lib/zhiyu-artalk -c /etc/zhiyu/artalk.yml admin
```

Artalk 2.10.1 在执行管理命令时也会建表。先确认已在 PostgreSQL 中看到管理员，再执行[评论可见性策略](artalk/visibility.sql)。如果管理员数为 0 或表不存在，请先检查配置，暂不开放评论域名。

`psql` 从环境变量 `ARTALK_SITE` 读取站点名并写入策略。下面示例使用 `Wiki Comments`，请替换为实际值。单独运行的数据库进程不会读取 Wiki 的 `.env`。

```bash
runuser -u postgres -- psql -X -d wiki -c 'SELECT count(*) AS admins FROM artalk.atk_users WHERE is_admin;'
export ARTALK_SITE='Wiki Comments'
runuser -u postgres -- env ARTALK_SITE="$ARTALK_SITE" psql -X -d wiki -f - < deploy/artalk/visibility.sql
runuser -u postgres -- psql -X -d wiki <<'SQL'
SELECT relname, relrowsecurity, relforcerowsecurity
FROM pg_class
WHERE relnamespace = 'artalk'::regnamespace AND relname IN ('atk_comments', 'atk_pages');
SELECT page_key FROM wiki.comment_pages ORDER BY page_key LIMIT 10;
SELECT has_table_privilege('wiki_artalk', 'wiki.comment_pages', 'SELECT') AS can_read_paths,
       has_table_privilege('wiki_artalk', 'wiki.documents', 'SELECT') AS can_read_docs,
       has_table_privilege('wiki_artalk', 'wiki.users', 'SELECT') AS can_read_users;
SQL
```

检查结果应满足三点。

- `atk_pages` 和 `atk_comments` 各有一行，两列行级安全开关均为 `t`。
- 空站只有 `/guestbook`。公开文档对应 `/doc/{文档 ID}`。手册、文档和全部父文档必须公开且无密码。
- 最后一行依次为 `t、f、f`。评论服务能查允许评论的路径，不能直接读取正文或管理员凭据。

如需在 Wiki 内编辑和删除评论，将刚才的昵称、邮箱和密码分别写入 `/opt/wiki/.env` 中的 `ARTALK_ADMIN_NAME`、`ARTALK_ADMIN_EMAIL` 和 `ARTALK_ADMIN_PASSWORD`。只使用 Artalk 后台管理时三项均留空。Wiki 服务器必须能访问评论域名并验证其 HTTPS 证书。

## 启动服务

[Wiki 服务](native/wiki.service)和 [Artalk 服务](native/artalk.service)分开启动。首次启动只在本机验收，服务正常再配置外网入口。

```bash
systemctl enable --now artalk.service
bash deploy/install-wiki.sh
systemd-analyze verify /etc/systemd/system/wiki.service /etc/systemd/system/artalk.service
systemctl is-active artalk.service wiki.service
curl -fsS http://127.0.0.1:23366/api/v2/version
curl -fsS http://127.0.0.1:18081/api/library
curl -fsS http://127.0.0.1:18081/api/session
```

两项服务均应为 `active`，Artalk 返回 `2.10.1`，新站手册和分类为空。会话接口的 `artalkServer` 应为评论 HTTPS 域名，`artalkSite` 应为配置的站点名，配置了验证码登录时 `loginEnabled` 应为 `true`。进程刚启动时若连接被拒绝，稍等几秒再试，仍未成功则查[服务日志](#常见问题)。

## 配置域名和 HTTPS

以下按 Nginx 直接面向公网、两个域名共用一张证书编写。若已持有覆盖两个域名的证书，修改 [Nginx 模板](native/nginx.conf.example) 中的两个证书路径，跳到安装正式配置。若先前断开过 SSH，重新设置 `WIKI_HOST`、`COMMENTS_HOST`，并回到 `/root/wiki-release`。

**首次签发证书**时，先只为 [Certbot 的 webroot 验证](https://eff-certbot.readthedocs.io/en/stable/using.html#webroot) 开放 HTTP 路径。确认 80 端口可访问、域名没有其他重复的 Nginx 站点配置。

```bash
install -d -m 0755 /var/www/zhiyu-acme
cat >/etc/nginx/conf.d/zhiyu.conf <<EOF
server {
    listen 80;
    listen [::]:80;
    server_name $WIKI_HOST $COMMENTS_HOST;
    location ^~ /.well-known/acme-challenge/ { root /var/www/zhiyu-acme; }
    location / { return 404; }
}
EOF
nginx -t && systemctl reload nginx
certbot certonly --webroot -w /var/www/zhiyu-acme --cert-name zhiyu \
  -d "$WIKI_HOST" -d "$COMMENTS_HOST"
```

**安装正式配置**。只替换两个域名变量，保留 Nginx 自身的 `$host`、`$scheme` 和 `$remote_addr`。HTTPS 代理覆盖 `X-Real-IP`，Wiki 限制上传请求为 10 MB。不要给评论、会话或资源签名接口增加代理缓存。

```bash
envsubst '$WIKI_HOST $COMMENTS_HOST' < deploy/native/nginx.conf.example > /etc/nginx/conf.d/zhiyu.conf
nginx -t && systemctl reload nginx
```

使用上述 Certbot 方案时，保留 HTTP 验证目录，配置续签成功后的重载，并检查自动续签。

```bash
install -d /etc/letsencrypt/renewal-hooks/deploy
printf '%s\n' '#!/bin/sh' 'nginx -t && systemctl reload nginx' \
  > /etc/letsencrypt/renewal-hooks/deploy/zhiyu-nginx
chmod 0755 /etc/letsencrypt/renewal-hooks/deploy/zhiyu-nginx
systemctl enable --now certbot.timer
certbot renew --cert-name zhiyu --dry-run
```

## 上线验收

```bash
curl -fsS "https://$WIKI_HOST/api/library"
curl -fsS "https://$WIKI_HOST/api/session"
curl -fsS "https://$COMMENTS_HOST/api/v2/version"
curl -fsSiG "https://$COMMENTS_HOST/api/v2/comments" \
  -H "Origin: https://$WIKI_HOST" \
  --data-urlencode "site_name=${ARTALK_SITE:?}" --data-urlencode 'page_key=/guestbook'
```

最后一个请求应返回 HTTP 200 和 `Access-Control-Allow-Origin: https://你的主站域名`。然后在浏览器里完成以下检查。

| 检查 | 预期结果 |
| --- | --- |
| Wiki 管理员 | 主站左上角图标或顶栏名称连续点 5 次，首次使用邮箱验证码登录。在「账户安全」设置用户名和密码，退出后再次登录 |
| Artalk 管理员 | 访问 `https://comments.example.com/sidebar/`，用 Artalk 管理员邮箱和密码登录。与 Wiki 管理员是两个账户 |
| 评论与留言 | 在 `/guestbook` 发表一条测试留言，刷新仍可见。新建公开手册和公开文档，能留言、回复和点赞 |
| 访问权限 | 公开文档的 `/doc/{ID}` 会跳转到正文。隐藏父文档或为手册设密后，未登录用户不能读取子文档的原评论。重新公开后评论恢复 |
| Wiki 内管理 | 填了 `ARTALK_ADMIN_*` 时，登录 Wiki 后能编辑测试留言，登出后不再显示管理操作 |

可以将下方的 `123` 换成有测试评论的实际子文档 ID。在公开、隐藏父文档、重新公开后分别请求一次，确认评论服务本身也受限制。隐藏时不能返回原评论内容。

```bash
curl -sSG "https://$COMMENTS_HOST/api/v2/comments" \
  --data-urlencode "site_name=${ARTALK_SITE:?}" --data-urlencode 'page_key=/doc/123'
```

## 升级与备份

以下命令适用于上文的全新站点。使用已有数据库和评论服务时，请沿用各自的备份方式，并单独备份 `/opt/wiki/.env`。

### 备份

在低流量时间以 root 执行。需要严格一致的备份时，先暂停写入。新建独立备份目录，用具有完整读取权限的数据库管理员备份整库，包含 `wiki`、`artalk`、视图和行级策略。

```bash
(
  set -eu
  umask 077
  backup="/var/backups/zhiyu/$(date +%Y%m%d-%H%M%S)"
  mkdir -p "$backup"
  runuser -u postgres -- pg_dump -Fc -d wiki > "$backup/wiki.dump"
  pg_restore --list "$backup/wiki.dump" > "$backup/contents.txt"
  tar -C / -czf "$backup/files.tar.gz" opt/wiki/.env etc/zhiyu var/lib/zhiyu-artalk \
    etc/systemd/system/wiki.service etc/systemd/system/artalk.service etc/nginx/conf.d/zhiyu.conf
  echo "$backup"
)
```

备份内含凭据和 `ATK_APP_KEY`，应加密后存放在异机。多吉云文件、DNS 和证书另行备份或重新配置。`pg_dump` 不创建集群角色。异机恢复时，先在隔离服务器准备同名角色及原有密码、空的 `wiki` 库。以下仅用于恢复演练，将路径改为实际的备份目录。

```bash
backup=/var/backups/zhiyu/20261216-120000
runuser -u postgres -- pg_restore --exit-on-error -d wiki < "$backup/wiki.dump"
runuser -u postgres -- psql -X -v ON_ERROR_STOP=1 -d wiki <<'SQL'
ALTER ROLE wiki_web IN DATABASE wiki SET search_path = wiki;
ALTER ROLE wiki_artalk IN DATABASE wiki SET search_path = artalk;
SQL
```

恢复相同版本的程序，从 `files.tar.gz` 中取回配置和 Artalk 数据，按新机账号核对文件权限。保持测试站与正式环境的存储和邮件隔离，核对授权与评论策略，完成上线验收后再切流。不要在已有评论库上重跑 `artalk/init.sql`。

### 更新服务

在构建机重新生成对应架构的 Wiki，上传为服务器上的 `/home/deploy/wiki.new`。先核对版本是否需要数据库变更。下方命令仅替换 Wiki 可执行文件，不覆盖配置和 Artalk 数据。

```bash
cp -p /opt/wiki/wiki /opt/wiki/wiki.previous
install -m 0755 /home/deploy/wiki.new /opt/wiki/wiki.next
mv -f /opt/wiki/wiki.next /opt/wiki/wiki
systemctl restart wiki
curl --retry 5 --retry-connrefused -fsS http://127.0.0.1:18081/api/library
```

仅当表结构与旧版兼容且需要回滚时，执行 `cp -p /opt/wiki/wiki.previous /opt/wiki/wiki.next && mv -f /opt/wiki/wiki.next /opt/wiki/wiki && systemctl restart wiki`。程序回滚不撤销数据库变更。

- **Artalk 升级**时先备份，核对前端依赖和服务端版本。保留原配置、密钥和工作目录。暂停对外评论入口，替换二进制并重启，检查表结构、重新应用 `visibility.sql` 并复测隐藏文档后再开放。
- **修改配置**后执行 `systemctl restart wiki` 或 `systemctl restart artalk`。修改 `.service` 文件才需要先执行 `systemctl daemon-reload`。
- **重置 Artalk 管理员密码**时，使用[首次创建管理员的命令](#创建管理员和设置评论权限)，输入原昵称和邮箱。启用 Wiki 内管理时同步更新 `ARTALK_ADMIN_PASSWORD` 并重启 Wiki。

## 常见问题

```bash
systemctl status wiki artalk nginx postgresql --no-pager
journalctl -u wiki -u artalk -n 100 --no-pager
nginx -t
ss -ltn | grep -E ':(80|443|18081|23366|5432|6379)\b'
```

| 现象 | 先检查 |
| --- | --- |
| `502 Bad Gateway` | 分别请求两个本机端口。检查二进制架构、服务用户的目录权限和 Nginx 上游地址 |
| Wiki 提示找不到表或权限不足 | 核对两边数据库名。检查 `wiki.users` 等表、`wiki_web` 授权和 `search_path`，确认没有连到旧库 |
| 管理员创建成功但登录失败 | 确认管理命令与服务使用同一份 `artalk.env`、`artalk.yml`，在 `artalk.atk_users` 中检查管理员数量 |
| 评论区不出现或跨域失败 | 看 `/api/session` 的 `artalkServer`，检查 HTTPS 证书和 `ATK_TRUSTED_DOMAINS` 中的协议、域名、端口 |
| 私密文档评论仍能直读 | 先暂停对外评论入口，确认两张表均启用强制行级安全、评论角色无超级用户或绕过行级安全权限，关闭 Artalk 和代理缓存 |
| 收不到 Wiki 验证码 | 检查 `loginEnabled`、收件邮箱、发件授权码、TLS 端口、出站网络和垃圾邮件目录。Artalk 的 SMTP 设置不负责 Wiki 登录 |

## 配置多吉云上传和 URL 鉴权

多吉云对整个加速域名校验签名，Wiki 根据当前文档或手册的权限决定是否签发链接。域名只配置一次，以后修改内容可见性无需操作多吉云。**全域开启后，域名下所有未签名链接都会失效，包括 Wiki 目录以外的文件。**

### 多吉云控制台

1. 进入[云存储控制台](https://console.dogecloud.com/oss) → 空间管理 → 目标空间 → 加速域名。确认[自定义加速域名](https://docs.dogecloud.com/oss/manual-config-domain)已绑定该空间，HTTPS 证书有效，CNAME 已生效。
2. 在该域名的「操作」列点「修改配置」，也可以从融合 CDN 的「域名列表」点进同一个域名。在「访问控制」页找到「URL 鉴权」，点编辑并开启。按[多吉云 URL 鉴权文档](https://docs.dogecloud.com/cdn/manual-auth-key)设置独立的鉴权密钥并保存，覆盖整个域名，不给公开文档或文件扩展名设例外。请勿复用云存储 API 密钥。Wiki 自动生成 `auth_key` 参数，失效时间由后端设为签发后 60 秒。
3. 在空间的「加速域名」页停用仍可访问的 `.oss.dogecdn.com` 测试域名。检查同一空间的其他域名和源站入口，确保不能匿名直读 `wiki/assets/` 下的文件。域名鉴权无法限制通过其他公开入口发起的访问。

### Wiki 服务端

本地在项目根目录 `.env`，线上在 `/opt/wiki/.env` 填写以下配置。本地和线上使用不同的 Wiki 数据库时，请分别使用独立的存储空间和加速域名。GitHub Actions 不同步本地环境文件。

```dotenv
DOGECLOUD_ACCESS_KEY=多吉云API的AccessKey
DOGECLOUD_SECRET_KEY=多吉云API的SecretKey
DOGECLOUD_BUCKET=存储空间名
DOGECLOUD_PUBLIC_URL=https://cdn.example.com
DOGECLOUD_CDN_AUTH_KEY=该域名的URL鉴权密钥
```

API 密钥需能[按前缀列出文件](https://docs.dogecloud.com/oss/api-file-list)和[上传文件](https://docs.dogecloud.com/oss/api-upload-put)。Wiki 后端需要通过 HTTPS 访问 `api.dogecloud.com` 和加速域名，复用已有文件作为封面时会回读校验。读者从 CDN 直接下载。请保持服务器时钟同步，反向代理不要缓存 `/api/assets/` 的权限响应或跳转。[Nginx 示例](native/nginx.conf.example)中的 `client_max_body_size 10m` 已满足单文件 10 MB 的上限。

更新配置后，本地重启 `task dev`。线上执行 `systemctl restart wiki` 以重新加载环境文件。缺少任一项配置时上传和签发链接会停用。Wiki 无法通过本地配置判断控制台上的鉴权是否生效，上传敏感内容前请完成下面的验证。

### 验证权限

1. 先上传一张无敏感信息的图片到公开手册的可见文档并保存。用未登录的无痕窗口打开文档，在开发者工具的「网络」中勾选「停用缓存」。站内 `/api/assets/doc-…/…` 应返回 302，随后浏览器请求带 `?auth_key=…` 的 CDN 地址并显示图片。
2. 立即从该 CDN 地址删去问号及后面的全部参数，再请求应被拒绝。等待超过 60 秒后，重新请求刚才完整的 CDN 地址也应被拒绝。重新访问公开的站内地址则会得到新的有效签名。
3. 把手册改为私密并保存。访客再请求原站内地址应得到 404，管理员仍能预览。已签发的 CDN 地址在剩余有效期内仍可用。已下载或已缓存的副本无法收回。
4. 把同一张图片改名后选为公开手册或分类的封面。检查云端只有一份对象，封面使用独立站内地址，原私密文档的地址仍对访客返回 404。
