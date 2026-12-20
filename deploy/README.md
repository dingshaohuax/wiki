# Wiki 部署与维护

| 场景 | 操作 |
| --- | --- |
| 已有服务器，更新 Wiki | [自动发布](#自动发布) → [上线验收](#上线验收) |
| 旧库首次支持独立文档 | [升级独立文档](#升级独立文档) |
| 多吉云仍使用旧的 `wiki/` 前缀 | 发布前先完成[附件目录迁移](#附件目录迁移) |
| 已启用 PostgreSQL 评论权限策略，升级个人留言板 | 用实际站点名[重新执行最新版 `artalk/visibility.sql`](artalk/README.md#4-设置评论权限)，扩展公开路径视图 |
| 只改 Wiki 环境变量 | 编辑 `/opt/wiki/.env`，执行 `systemctl restart wiki` |
| 评论服务需要恢复或换站点 | [重建容器](artalk/README.md#重建容器) · [切换评论站点](artalk/README.md#切换评论站点) · [排查加载失败](artalk/README.md#常见问题) |
| 另一台服务器已有 PostgreSQL 和反向代理 | [手动安装 Wiki](#安装-wiki) · [接入 Docker 版 Artalk](artalk/README.md#首次接入) |
| 全新 Ubuntu 服务器，所有服务都装在宿主机 | [原生安装、HTTPS 和备份](native/README.md) |
| 启用附件、图片和封面 | [多吉云上传和 URL 鉴权](#配置多吉云上传和-url-鉴权) |

服务器命令默认在 root 的 Bash 中执行。开发机、Wiki 和 Artalk 各用各的配置，**不要把整个本地 `.env` 复制到服务器**。

## 升级独立文档

空库直接使用新版建表脚本。已有库先确认已支持多用户和用户名，尚未升级的老版本先完成[对应迁移](#从单管理员版本升级)。只有一位作者也可能已经使用多用户表结构。

1. 停止旧版 Wiki 并备份 PostgreSQL。旧版写入文档时不会提供作者，不能与新结构混用。
2. 生产环境通常关闭自动迁移。使用表所有者在项目根目录执行下方命令，按实际库名替换 `wiki`。脚本在事务中为旧文档回填手册作者，保留文档编号、归属、正文和权限，允许手册及独立文档不选分类。脚本可重复执行。开发库开启 `WIKI_AUTO_MIGRATE=true` 且账号有修改表结构的权限时，启动新版也会执行相同升级。

   ```bash
   psql -X -v ON_ERROR_STOP=1 -d wiki -f deploy/upgrade-independent-documents.sql
   ```

3. 已启用 Artalk 行级权限策略时，用原站点名按[评论权限说明](artalk/README.md#4-设置评论权限)重新执行 [visibility.sql](artalk/visibility.sql)，以便公开独立文档沿用原评论键。无需搬迁评论或 OSS 文件。
4. 启动新版后，检查已有手册和章节。新建一篇独立文档，验证访客不能读取隐藏内容，公开后能从永久链接访问，移入受限手册后重新受限。验证完成后开放写入。若需回退，在开放写入前恢复备份和旧版程序。

## 附件目录迁移

新版本只读写 `users/{用户ID}/assets/`。首次从旧目录升级时，请在同一维护窗口完成以下操作。

1. 停止所有 Wiki 实例，暂停上传和清理，备份 PostgreSQL 数据库和对象清单。
2. 在同一个桶内复制目录内容，保留原文件名。将 `wiki/assets/` 复制到 `users/1/assets/`，将 `wiki/users/{用户ID}/assets/` 复制到 `users/{用户ID}/assets/`。如果之前已经整理到 `wiki/users/1/assets/`，也复制到 `users/1/assets/`。同名文件先核对内容，不要覆盖不同的文件。按用户核对文件数、大小和校验值。
3. 对 Wiki 数据库执行 [upgrade-asset-paths.sql](upgrade-asset-paths.sql)，例如 `psql -v ON_ERROR_STOP=1 -d wiki -f deploy/upgrade-asset-paths.sql`（按实际数据库名调整）。脚本可重复执行，只更新用户 1 的封面、头像、个人横幅和站点图标引用。旧站点横幅不再参与引用核对，如需保留请在启用清理前单独备份。普通 `/api/assets/doc-…` 引用无需修改。检查文档正文、缓存 HTML 和自填图片地址中的 `/wiki/assets/`、`/wiki/users/` 直链，手动改为对应资源地址，避免沿用旧签名。
4. 如有按路径配置的 CDN 鉴权或访问策略，确保新目录同样受保护。部署新版后分别用站长、成员和访客检查图片与附件，测试上传、重复上传和清理扫描。新上传的文件应出现在对应用户目录。迁移前的清理结果需重新扫描。
5. 验收后再开放写入，确认没有旧链接依赖后再清理旧副本。若开放写入前需要回退，恢复原数据库备份和旧版本，继续使用保留的旧目录。

## 升级个人主页主题

关闭自动迁移的站点请在启动新版服务前用表所有者执行 [upgrade-profile-theme.sql](upgrade-profile-theme.sql)。已有账号默认使用经典蓝。

## 升级固定首页文案

关闭自动迁移的站点升级时，用表所有者执行 [upgrade-static-home.sql](upgrade-static-home.sql)。脚本删除 `wiki.site_settings` 的 `title` 和 `subtitle` 两列，保留站点名称、横幅和其他配置。

## 从已有用户名的版本升级

已支持用户名注册的站点，若关闭自动迁移，请先备份并用表所有者执行 `psql -X -v ON_ERROR_STOP=1 -d wiki -f deploy/upgrade-guestbook.sql`。已启用 Artalk 行级安全策略的站点还需按[评论权限说明](artalk/README.md#4-设置评论权限)更新视图，再启动新版服务。旧留言板保留原键，新账号按用户 ID 区分留言板。

## 从单管理员版本升级

1. 以下升级适用于只有站长的已有站点。先处理完待审申请，停止旧服务并备份 PostgreSQL。空库直接用新版建表脚本。
2. 用表所有者按下表执行脚本，各执行一次。将用户名脚本中的 `dingshaohua` 换成你的站长用户名。如果使用自定义运行角色，请把第一个脚本中的 `wiki_web` 换成实际角色。

   | 原数据库 | 执行顺序 |
   | --- | --- |
   | 单管理员版，有 `wiki.users.singleton` | 先执行 [upgrade-multi-user.sql](upgrade-multi-user.sql)，再执行 [upgrade-usernames.sql](upgrade-usernames.sql) |
   | 多人版，有 `wiki.books.user_id`，还没有 `wiki.site_settings.allow_registration` | 只执行 [upgrade-usernames.sql](upgrade-usernames.sql)，无论是否已经执行过原主页升级脚本 |

   例如在项目根目录执行 `psql -X -v ON_ERROR_STOP=1 -d wiki -f deploy/upgrade-usernames.sql`。原有文档、附件、密码仍然保留，旧 `/book/…` 地址需改成 `/用户名/…`。回退旧版时需恢复对应的数据库备份。
3. 完成[独立文档升级](#升级独立文档)。在 `/opt/wiki/.env` 填入 `USER_EMAIL` 与 `USER_USERNAME`，后者必须和脚本中的用户名一致。配置好 SMTP 后再启动服务，生产环境保持 `AUTH_LOG_CODE=false`。
4. 注册默认关闭。站长可在「站点设置」中打开「允许注册」，并决定是否需要管理员审核。若启用审核，请在启动前配置 `WIKI_PUBLIC_URL=https://wiki.example.com`，用实际站点根地址替换示例。关闭注册后已有用户仍可登录，待审核的申请仍可通过邮件处理。

## 自动发布

当前服务器已在 Nginx UI 分成 `wiki` 和 `artalk` 两个站点。应用代码合入 `main` 后，在 GitHub Actions 查看 **Build & Deploy Wiki**。仅修改文档或两个发布工作流时不会重启服务。如需重新部署，可手动选择 `main` 运行该工作流。

1. 发布前核对本次变更有无新增配置、数据库结构或授权要求。生产配置在 `/opt/wiki/.env`，按需对照[模板](../.env.example)补齐。涉及数据库时先备份。
2. Actions 测试部署脚本，构建 Linux amd64 程序，运行前端测试、`go vet` 和后端测试。后端的开发和生产构建均使用临时 PostgreSQL 测试库。全部通过后，才上传并校验发布包，更新 `wiki.service` 并重启。**发布脚本不会同步本地 `.env`、执行数据库迁移、更新 Artalk 容器或修改评论策略。**
3. 已拆站时，发布脚本通过正式域名检查 Wiki 首页、`/api/library` 和 `/api/session`，保留面板里的站点配置。涉及评论的改动还需[单独验收](#上线验收)。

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

在这台服务器上，自动发布会把网关地址写进服务启动命令，覆盖 `HTTP_HOST`。改端口时同步修改 Nginx UI 的 Wiki 上游。网关变化时重新发布并核对上游。**这里不要运行下方的手动安装脚本**，手动模式不会注入网关，可能让 Wiki 重新监听容器访问不到的 `127.0.0.1`。

<details>
<summary>仅旧站迁移或更换发布机器时查看</summary>

- 工作流 `.github/workflows/deploy.yml` 使用 Variables `SERVER_IP`、`SERVER_PORT`（默认 22）与 Secret `SERVER_SSH_KEY`。迁移时核对 SSH 主机公钥、root 登录方式、CPU 架构、域名和服务器上的 `/opt/wiki/.env`。发布脚本依赖 curl，管理 Nginx UI 还需要 Docker、Python 3 和 nsenter。
- `deploy/nginx_ui.py` 只会自动拆分校验通过的旧 `Zhiyu` 配置。保留旧站启用链接和证书，勿预建同名新站。脚本先在容器内预览两个域名，检查 Wiki 以及 Artalk 管理页和版本，再切换并复查。失败时尝试恢复旧站。
- 已拆站的服务器无需恢复旧配置。首次升级到支持 `ARTALK_SITE` 的版本时，要沿用非默认站点，请在发布前填入原站点名。

</details>

## 安装 Wiki

适用于其他已有反向代理和 PostgreSQL 15+ 的 Linux 主机。服务器需要 systemd 和 curl。只安装 Wiki 也能运行，登录、Redis、评论和上传均可后配。

1. 在开发机仓库根目录运行 `task package`。将 `dist/wiki-linux-amd64.tar.gz` 上传为服务器的 `/root/wiki.tar.gz`。ARM64 用 `task package GOARCH=arm64` 并上传对应的包。安装包只带模板，不含实际 `.env`。
2. 在服务器解压。已有库先核对表结构和授权，空库按[初始化数据库](#初始化数据库)操作后再继续。

```bash
mkdir -p /root/wiki-release && cd /root/wiki-release
tar -xzf /root/wiki.tar.gz
```

3. 首次执行 `bash deploy/install-wiki.sh` 时，如果缺少 `/opt/wiki/.env`，脚本会创建权限为 `600` 的模板后退出。**已有该文件时会直接安装并重启服务**，请先检查配置。
4. 填好 `PGSQL_PARAMS`，使用 `wiki_web` 及其实际密码，保留 `WIKI_AUTO_MIGRATE=false`。配置值直接填写，systemd 不展开文件里的变量引用。若上一步只生成了模板，再运行一次 `bash deploy/install-wiki.sh`。
5. 运行 `systemctl status wiki --no-pager` 确认服务为 `active`。本机 Nginx 可将 HTTPS 请求转到 `127.0.0.1:18081`，参考 [Nginx 模板](native/nginx.conf.example) 中 Wiki 对应的部分。代理在容器中时，需将 `HTTP_HOST` 和代理上游设为可达的宿主机内网地址，仅允许可信代理访问。按[上线验收](#上线验收)检查。

## 初始化数据库

仅用于**已经创建的空库**，默认库名为 `wiki`。先执行[建表脚本](../backend/internal/library/schema.sql)，再执行[运行账号授权](wiki-role.sql)。以下在服务器安装包解压目录执行，使用有建表、创建角色和授权权限的 PostgreSQL 管理账号。示例假设 PostgreSQL 容器名和管理账号都叫 `postgres`。

Wiki 运行在宿主机，`PGSQL_PARAMS` 要用宿主机能访问的地址。可用 `docker port postgres 5432/tcp` 检查本机端口映射。容器内的 `postgres:5432` 供同一网络里的 Artalk 使用。无需把数据库端口开放到公网。

**PostgreSQL 在宿主机上运行时**，下面两条命令中从 `docker exec` 到 `psql` 的部分都换成 `runuser -u postgres -- psql`。保留命令最后的输入重定向。

```bash
cd /root/wiki-release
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

Wiki 使用 `wiki` schema 中的六张业务表。已有库升级时注意，`CREATE TABLE IF NOT EXISTS` 不会补齐旧表缺少的列（例如 `documents.section_id`）。请先对照建表脚本核对差异。需要评论时，继续[初始化 Artalk](artalk/README.md#首次接入)。

## 上线验收

以下示例适用于现有服务器。在同一个 Bash 窗口下操作。其他服务器请先换成自己的域名和站点名。按[原生安装](native/README.md)操作时可直接沿用之前设置的三个变量，跳过第一段。

```bash
WIKI_HOST=wiki.dingshaohua.com
COMMENTS_HOST=comments.dingshaohua.com
ARTALK_SITE='Wiki'
```

先检查 Wiki。只部署 Wiki 时到这里即可。第一个请求应返回 JSON，第二个请求在启用评论时应包含 `artalkServer` 和 `artalkSite`。

```bash
curl -fsS "https://$WIKI_HOST/api/library"
curl -fsS "https://$WIKI_HOST/api/session"
```

再从 Wiki 域名的来源测试 Artalk。站点名含空格时保留下方的 `--data-urlencode`。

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
| Wiki 管理员 | 点击主站右上角「登录」，首次使用邮箱验证码登录。在「账户安全」设置密码，退出后用固定用户名和密码再次登录 |
| Artalk 管理员 | 访问评论域名下的 `/sidebar/`，用 Artalk 管理员邮箱和密码登录。与 Wiki 管理员是两个账户 |
| 评论与留言 | 访客在 `/guestbook` 和 `/guestbook/用户名` 分别留言，刷新后各自可见，其他作者的留言板不显示这些留言。公开文档可评论、回复和点赞 |
| 访问权限 | 公开文档的 `/doc/{ID}` 会跳转到正文。隐藏父文档或为手册设密后，未登录用户不能读取子文档的原评论。重新公开后评论恢复 |
| Wiki 内管理 | 填了 `ARTALK_ADMIN_*` 时，只有登录 Wiki 的站长能编辑和删除测试留言，普通成员和访客看不到管理操作 |

可以将下方的 `123` 换成有测试评论的实际子文档 ID。在公开、隐藏父文档、重新公开后分别请求一次，确认评论服务本身也受限制。隐藏时不能返回原评论内容。

```bash
curl -sSG "https://$COMMENTS_HOST/api/v2/comments" \
  --data-urlencode "site_name=${ARTALK_SITE:?}" --data-urlencode 'page_key=/doc/123'
```

## 配置多吉云上传和 URL 鉴权

多吉云对整个加速域名校验签名，Wiki 根据当前文档或手册的权限决定是否签发链接。域名只配置一次，以后修改内容可见性无需操作多吉云。**全域开启后，域名下所有未签名链接都会失效，包括 Wiki 目录以外的文件。**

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
