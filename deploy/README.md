# 知屿和 Artalk 部署

本目录对应两个容器。反向代理、PostgreSQL 和 Redis 使用已有服务。两个容器都不向公网发布端口。按主机实际情况调整 [compose.yml](compose.yml) 底部的外部网络名和系统 CA 证书路径。以下命令假设 PostgreSQL 容器叫 `postgres`，库名为 `wiki`，Wiki 表位于 `public`，数据库管理员为 `postgres`。

## 构建

本地和 GitHub Actions 共用 [`task build`](../taskfile.yml)。手动准备 Linux 部署包时，在项目根目录执行以下命令，按服务器架构选择 `amd64` 或 `arm64`。

```sh
CGO_ENABLED=0 GOOS=linux GOARCH=amd64 task build
cp dist/wiki deploy/wiki
```

将 `deploy` 目录中的二进制文件、Dockerfile、.dockerignore、Compose 文件和 SQL 文件放到服务器的独立目录。当前服务器使用 `/opt/zhiyu`。保留服务器已有的配置、备份和数据文件。

## 已有站点升级文档 SEO

启用 `WIKI_AUTO_MIGRATE=false` 时，发布新版本前由表所有者执行下面的 SQL。已有记录的 `html` 保持空值，静态阅读页会展示转义后的 Markdown。下次保存时会自动生成 HTML，也可以直接手动保存来补齐缓存，无需修改正文。

```sql
ALTER TABLE public.wiki_documents ADD COLUMN IF NOT EXISTS html text;
```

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

## GitHub Actions 自动部署

[Build & Deploy Wiki](../.github/workflows/deploy.yml) 在推送到 `main` 时自动运行，也可在 Actions 页面选择 `main` 手动触发。仓库的 Actions Variables 使用 `SERVER_IP` 和 `SERVER_PORT`（默认 22），Actions Secrets 使用 `SERVER_SSH_KEY`。工作流沿用 `root` 账号和已记录的 SSH 主机公钥。更换服务器或主机密钥时需核对并更新工作流中的公钥。

工作流将前端嵌入 Linux amd64 程序，只上传 `dist/wiki`。[更新脚本](update-wiki.sh) 在 `/opt/zhiyu` 校验文件并单独重建 `zhiyu-wiki`，保留现有配置和 Artalk。重建失败或本机 Nginx 持续无法正常返回首页和 `/api/library` 时，脚本会尝试恢复 `backup/wiki.previous` 并将本次发布标记为失败。数据库迁移和配置变更需单独处理。

## 日常维护

- 仅更新 Wiki 时替换二进制文件，必要时先升级数据库，然后在部署目录执行 `docker compose up -d --build --no-deps zhiyu-wiki`。Artalk 客户端和服务端版本应同步升级。升级后确认两张表仍启用强制行级安全策略。
- 修改 Artalk 管理员密码后同步更新 `.env.wiki`，执行 `docker compose up -d --no-deps zhiyu-wiki` 使凭证生效。移除上述三项即可关闭 Wiki 内的评论管理。
- `wiki_artalk` 只能通过 `public.wiki_comment_pages` 获取允许评论的路径。策略检查手册、文档及全部上级文档，缓存保持关闭。隐藏、删除后的评论仍占用存储，管理后台也看不到，彻底清理请先备份并单独核对。备份请使用有完整读取权限的账号，覆盖 `public`、`artalk` 两个 schema 和 `artalk/data`。
- 新评论、回复和留言默认直接公开，图片上传关闭。如需先审后发，在 `compose.yml` 将 `ATK_MODERATOR_PENDING_DEFAULT` 改为 `"true"`，再运行 `docker compose up -d --no-deps zhiyu-artalk`。切换设置不改变已有待审内容，可登录评论站点的 `/sidebar/` 处理。忘记密码可再次运行 `docker compose exec zhiyu-artalk artalk admin`，使用原昵称和邮箱重设。
- 本次上线保留原 Outline 服务和数据。服务器上的 `/opt/zhiyu/backup` 保存切换前的 Wiki 数据库备份和旧代理配置。需要恢复原站入口时运行 `bash /opt/zhiyu/rollback.sh`，会同时撤下评论域名代理，保留新旧两套数据。
