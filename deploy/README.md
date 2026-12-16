# 知屿和 Artalk 部署

本目录对应两个容器。反向代理、PostgreSQL 和 Redis 使用已有服务。两个容器都不向公网发布端口。按主机实际情况调整 [compose.yml](compose.yml) 底部的外部网络名和系统 CA 证书路径。以下命令假设 PostgreSQL 容器叫 `postgres`，库名为 `wiki`，Wiki 表位于 `public`，数据库管理员为 `postgres`。

## 构建

本地和 GitHub Actions 共用 [`task build`](../taskfile.yml)。手动准备 Linux 部署包时，在项目根目录执行以下命令，按服务器架构选择 `amd64` 或 `arm64`。

```sh
CGO_ENABLED=0 GOOS=linux GOARCH=amd64 task build
cp dist/wiki deploy/wiki
```

将 `deploy` 目录中的二进制文件、Dockerfile、.dockerignore、Compose 文件和 SQL 文件放到服务器的独立目录。当前服务器使用 `/opt/zhiyu`。保留服务器已有的配置、备份和数据文件。

## 已有站点升级访问权限

默认启动迁移会自动执行以下变更。生产容器设置了 `WIKI_AUTO_MIGRATE=false`，发布前请用表所有者执行 [schema.sql](../backend/internal/library/schema.sql)，或单独执行以下 SQL。

```sql
BEGIN;
ALTER TABLE public.wiki_books ADD COLUMN IF NOT EXISTS view_pwd text NOT NULL DEFAULT '';
ALTER TABLE public.wiki_documents ADD COLUMN IF NOT EXISTS view_pwd text NOT NULL DEFAULT '';
UPDATE public.wiki_books SET visible = false WHERE visible AND view_pwd <> '';
UPDATE public.wiki_documents SET visible = false WHERE visible AND view_pwd <> '';
COMMIT;
```

未设密码的记录保留原有可见性。已设密码的记录保留口令哈希并关闭匿名阅读，旧版服务会将其隐藏。启用 Artalk 的站点同步更新[评论可见性策略](artalk/visibility.sql)。共用同一数据库的 Wiki 实例应统一升级。

示例容器只在内部网络提供服务，开启 `WIKI_TRUST_PROXY=true`，按 Nginx 覆盖的 `X-Real-IP` 区分读者的密码尝试次数。直接对外提供服务时关闭该选项，使用连接来源地址。

## 已有站点升级文档 SEO

启用 `WIKI_AUTO_MIGRATE=false` 时，发布新版本前由表所有者执行下面的 SQL。已有记录的 `html` 保持空值，静态阅读页会展示转义后的 Markdown。下次保存时会自动生成 HTML，也可以直接手动保存来补齐缓存，无需修改正文。

```sql
ALTER TABLE public.wiki_documents ADD COLUMN IF NOT EXISTS html text;
```

## 已有站点升级站点设置

生产容器关闭了自动迁移。发布前，备份数据库并用表所有者执行新版 [schema.sql](../backend/internal/library/schema.sql)，然后为运行账号授权。即使已有站点设置表，也需要创建管理员登录表 `wiki_admin_auth` 并授权。重复执行会保留站点设置和已保存的密码哈希。

```sh
docker exec -i postgres psql -X -v ON_ERROR_STOP=1 -1 -U postgres -d wiki -f - < backend/internal/library/schema.sql
docker exec -i postgres psql -X -v ON_ERROR_STOP=1 -U postgres -d wiki -c 'GRANT SELECT, UPDATE ON public.wiki_site_settings, public.wiki_admin_auth TO wiki_web;'
```

原有站点升级后仍使用邮箱验证码登录。所有 Wiki 实例升级后，可以点击右上角头像，进入「账户安全」设置登录密码。保留 `USER_EMAIL` 和 SMTP 配置，忘记密码时可用验证码登录。Wiki 登录密码与 Artalk 管理员密码相互独立。

共用存储空间的实例都升级后再上传站点图片。旧版资源清理无法识别站点图标和横幅。Artalk 继续使用原有的站点标识和可见性策略。

## 已有站点升级文档设置

跨文档粘贴偏好保存在 `wiki_site_settings.reference_assets`。关闭自动迁移的站点请按[站点设置升级步骤](#已有站点升级站点设置)执行新版 [schema.sql](../backend/internal/library/schema.sql)。沿用站点设置表的读写权限即可。

首次启用时默认「复制到本文」。如果旧表已有 `reference_images`，脚本会将它重命名为 `reference_assets`，原先的图片偏好同时适用于音频、视频和附件。已有新列时保留新列的值。管理员可在头像菜单的「文档设置」中切换。共用数据库的实例应一起升级。

## 已有站点升级资源清理

清理功能仅使用站点设置表中的 `asset_cleanup_enabled` 开关，无需单独的清理表或额外授权。按[站点设置升级步骤](#已有站点升级站点设置)执行新版建表脚本即可。已建好站点设置表的环境也可单独执行以下 SQL，重复执行会保留已保存的开关状态。

```sql
ALTER TABLE public.wiki_site_settings
    ADD COLUMN IF NOT EXISTS asset_cleanup_enabled boolean NOT NULL DEFAULT true;
```

**新增开关默认开启，每天北京时间 03:00 自动清理。** 旧版的计划、空间名和执行记录不会导入。升级前确认 `wiki/assets/` 由当前 Wiki 独占，多吉云 API 密钥具备[删除文件](https://docs.dogecloud.com/oss/api-file-delete)权限。切换存储空间或复制生产库到其他环境前，先关闭开关并隔离存储。若需关闭，可在「资源清理」页操作，或在启动服务前执行 `UPDATE public.wiki_site_settings SET asset_cleanup_enabled = false WHERE singleton;`。

所有实例共用数据库中的开关。执行结果只保留在处理该任务的服务进程内，重启后清空。升级不会删除旧表。

## 首次部署

1. 备份 Wiki 数据库。空库或需升级时，先用表所有者执行 [schema.sql](../backend/internal/library/schema.sql)。生产容器设置了 `WIKI_AUTO_MIGRATE=false`，运行账号只读写业务数据。
2. 在部署目录创建权限为 600 的 `.env.wiki` 和 `artalk/.env`。前者沿用项目根 README 的邮件和 Redis 变量，容器内 Redis 地址为 `redis:6379`。设置 `ARTALK_SERVER=https://comments.example.com`，数据库使用 `PGSQL_PARAMS="host=postgres port=5432 user=wiki_web password=替换为独立密码 dbname=wiki sslmode=disable"`。后者参考 [评论配置](artalk/.env.example)，将示例域名替换为站点和评论域名，分别生成独立的数据库密码和 `ATK_APP_KEY`。启用邮件时设置发件地址、SMTP 主机、端口、账号和密码。不要把 Wiki 的数据库管理账号交给任一容器。
3. 在部署目录执行以下命令。先把两个独立数据库密码放入当前 shell 的 `WIKI_DB_PASSWORD` 和 `ATK_DB_PASSWORD` 环境变量，分别与上述文件里的值保持一致。两个建角色脚本只执行一次。

```sh
docker exec -i -e WIKI_DB_PASSWORD postgres psql -X -U postgres -d wiki < wiki-role.sql
docker exec -i -e ATK_DB_PASSWORD postgres psql -X -U postgres -d wiki < artalk/init.sql
docker compose up -d zhiyu-artalk
docker compose logs --tail=20 zhiyu-artalk
```

4. 确认 Artalk 已启动并在 `artalk` schema 建好 `atk_*` 表。**在开放域名之前**执行可见性策略、创建管理员并启动 Wiki。

```sh
docker exec -i postgres psql -X -U postgres -d wiki < artalk/visibility.sql
docker compose exec zhiyu-artalk artalk admin
```

   如需让 Wiki 管理员直接编辑和删除评论，将上一步的昵称、邮箱和密码分别填入 `.env.wiki` 的 `ARTALK_ADMIN_NAME`、`ARTALK_ADMIN_EMAIL`、`ARTALK_ADMIN_PASSWORD`。确认 Wiki 容器可通过 HTTPS 访问 `ARTALK_SERVER`。这些凭证仅供后端使用，切勿放入前端配置或提交到仓库。首次启动执行 `docker compose up -d --build zhiyu-wiki`。

5. 参考 [Nginx 配置](nginx.conf.example) 替换域名和证书，保留原站点需要的共享配置。测试配置通过后再重载。验证首页、`/guestbook`、已公开的 `/doc/{id}` 跳转和评论后台登录。管理员首次登录使用上一步设置的邮箱和密码。

## 配置多吉云上传和 URL 鉴权

多吉云对整个加速域名校验签名，Wiki 根据当前文档或手册的权限决定是否签发链接。域名只配置一次，以后修改内容可见性无需操作多吉云。**全域开启后，域名下所有未签名链接都会失效，包括 Wiki 目录以外的文件。**

### 多吉云控制台

1. 进入[云存储控制台](https://console.dogecloud.com/oss) → 空间管理 → 目标空间 → 加速域名。确认[自定义加速域名](https://docs.dogecloud.com/oss/manual-config-domain)已绑定该空间，HTTPS 证书有效，CNAME 已生效。
2. 在该域名的「操作」列点「修改配置」，也可以从融合 CDN 的「域名列表」点进同一个域名。在「访问控制」页找到「URL 鉴权」，点编辑并开启。按[多吉云 URL 鉴权文档](https://docs.dogecloud.com/cdn/manual-auth-key)设置独立的鉴权密钥并保存，覆盖整个域名，不给公开文档或文件扩展名设例外。请勿复用云存储 API 密钥。Wiki 自动生成 `auth_key` 参数，失效时间由后端设为签发后 60 秒。
3. 在空间的「加速域名」页停用仍可访问的 `.oss.dogecdn.com` 测试域名。检查同一空间的其他域名和源站入口，确保不能匿名直读 `wiki/assets/` 下的文件。域名鉴权无法限制通过其他公开入口发起的访问。

### Wiki 服务端

本地在项目根目录 `.env`，线上在 `/opt/zhiyu/.env.wiki` 填写以下配置。两处使用同一域名时，鉴权密钥必须一致。GitHub Actions 不同步本地环境文件。

```dotenv
DOGECLOUD_ACCESS_KEY=多吉云API的AccessKey
DOGECLOUD_SECRET_KEY=多吉云API的SecretKey
DOGECLOUD_BUCKET=存储空间名
DOGECLOUD_PUBLIC_URL=https://cdn.example.com
DOGECLOUD_CDN_AUTH_KEY=该域名的URL鉴权密钥
```

API 密钥需能[按前缀列出文件](https://docs.dogecloud.com/oss/api-file-list)和[上传文件](https://docs.dogecloud.com/oss/api-upload-put)。Wiki 后端需要通过 HTTPS 访问 `api.dogecloud.com` 和加速域名，复用已有文件作为封面时会回读校验。读者从 CDN 直接下载。请保持服务器时钟同步，反向代理不要缓存 `/api/assets/` 的权限响应或跳转。[Nginx 示例](nginx.conf.example)中的 `client_max_body_size 10m` 已满足单文件 10 MB 的上限。

更新配置后，本地重启 `task dev`。线上发布新版程序后，在部署目录执行 `docker compose up -d --no-deps --force-recreate zhiyu-wiki` 以重新加载环境文件。缺少任一项配置时上传和签发链接会停用。Wiki 无法通过本地配置判断控制台上的鉴权是否生效，上传敏感内容前请完成下面的验证。

### 验证权限

1. 先上传一张无敏感信息的图片到公开手册的可见文档并保存。用未登录的无痕窗口打开文档，在开发者工具的「网络」中勾选「停用缓存」。站内 `/api/assets/doc-…/…` 应返回 302，随后浏览器请求带 `?auth_key=…` 的 CDN 地址并显示图片。
2. 立即从该 CDN 地址删去问号及后面的全部参数，再请求应被拒绝。等待超过 60 秒后，重新请求刚才完整的 CDN 地址也应被拒绝。重新访问公开的站内地址则会得到新的有效签名。
3. 把手册改为私密并保存。访客再请求原站内地址应得到 404，管理员仍能预览。已签发的 CDN 地址在剩余有效期内仍可用。已下载或已缓存的副本无法收回。
4. 把同一张图片改名后选为公开手册或分类的封面。检查云端只有一份对象，封面使用独立站内地址，原私密文档的地址仍对访客返回 404。

## GitHub Actions 自动部署

[Build & Deploy Wiki](../.github/workflows/deploy.yml) 在推送到 `main` 时自动运行，也可在 Actions 页面选择 `main` 手动触发。仓库的 Actions Variables 使用 `SERVER_IP` 和 `SERVER_PORT`（默认 22），Actions Secrets 使用 `SERVER_SSH_KEY`。工作流沿用 `root` 账号和已记录的 SSH 主机公钥。更换服务器或主机密钥时需核对并更新工作流中的公钥。

工作流将前端嵌入 Linux amd64 程序，只上传 `dist/wiki`。[更新脚本](update-wiki.sh) 在 `/opt/zhiyu` 校验文件并单独重建 `zhiyu-wiki`，保留现有配置和 Artalk。重建失败或本机 Nginx 持续无法正常返回首页和 `/api/library` 时，脚本会尝试恢复 `backup/wiki.previous` 并将本次发布标记为失败。数据库迁移和配置变更需单独处理。

## 日常维护

- 仅更新 Wiki 时替换二进制文件，必要时先升级数据库，然后在部署目录执行 `docker compose up -d --build --no-deps zhiyu-wiki`。Artalk 客户端和服务端版本应同步升级。升级后确认两张表仍启用强制行级安全策略。
- 修改 Artalk 管理员密码后同步更新 `.env.wiki`，执行 `docker compose up -d --no-deps zhiyu-wiki` 使凭证生效。移除上述三项即可关闭 Wiki 内的评论管理。
- `wiki_artalk` 只能通过 `public.wiki_comment_pages` 获取允许评论的路径。策略检查手册、文档及全部上级文档，缓存保持关闭。隐藏、删除后的评论仍占用存储，管理后台也看不到，彻底清理请先备份并单独核对。备份请使用有完整读取权限的账号，覆盖 `public`、`artalk` 两个 schema 和 `artalk/data`。
- 新评论、回复和留言默认直接公开，图片上传关闭。如需先审后发，在 `compose.yml` 将 `ATK_MODERATOR_PENDING_DEFAULT` 改为 `"true"`，再运行 `docker compose up -d --no-deps zhiyu-artalk`。切换设置不改变已有待审内容，可登录评论站点的 `/sidebar/` 处理。忘记密码可再次运行 `docker compose exec zhiyu-artalk artalk admin`，使用原昵称和邮箱重设。
- 本次上线保留原 Outline 服务和数据。服务器上的 `/opt/zhiyu/backup` 保存切换前的 Wiki 数据库备份和旧代理配置。需要恢复原站入口时运行 `bash /opt/zhiyu/rollback.sh`，会同时撤下评论域名代理，保留新旧两套数据。
