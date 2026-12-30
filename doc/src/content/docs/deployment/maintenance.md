---
title: 升级与日常维护
description: 升级已有站点，执行加密块增量 SQL，检查数据库授权，配置上传、评论、自动发布和反向代理。
---

新站请先完成[首次部署](../)和[站长初始化](../#初始化站长)，可直接跳到[开放注册](#开放注册)或其他可选配置。修改 `/opt/wiki/.env` 后执行 `systemctl restart wiki`。

## 已有站点升级

**请同时部署同一版本的前后端。** 文档接口现在直接返回按权限组装的 Markdown，旧的块列表接口已移除。已启用[加密块](../../guide/blocks/)的站点沿用已有表和授权，无需额外执行 SQL。

从更早的多用户版升级时，先备份当前数据库，再更新表结构和授权，最后发布程序。即使暂时不用加密块，新版保存普通文档、读取附件和清理资源时也会查询新表。不要重新建库、创建站长或导入示例数据。

| 当前情况 | 发布前要做什么 |
| --- | --- |
| 已有存储配额，只缺加密块 | 执行下方增量脚本，核对运行账号权限 |
| 还没有存储配额字段 | 按[跨版本升级说明](https://github.com/dingshaohuax/wiki/blob/main/deploy/README.md#已有站点启用存储配额)依次执行新版 `schema.sql` 和 `wiki-role.sql`，已包含加密块 |
| 已按新版脚本建表并授权 | 直接核对权限，无需再跑增量脚本 |

### 在现有数据库上执行增量脚本

使用与待发布程序同版本的 [document-blocks.sql](https://github.com/dingshaohuax/wiki/blob/main/deploy/document-blocks.sql)。手动安装时，进入 `task package` 安装包的解压目录。使用 GitHub Actions 时，**自动发布包不含 SQL，也不会执行迁移**，请在触发发布前从对应版本的源码取得脚本。

在包含 `deploy/` 的目录下按 PostgreSQL 的运行方式二选一。示例用管理员 `postgres` 连接 `wiki` 库，请按 `PGSQL_PARAMS` 核对数据库名和服务器。宿主机安装时，以 root 执行以下命令。

```bash
runuser -u postgres -- psql -X -v ON_ERROR_STOP=1 -d wiki -f - < deploy/document-blocks.sql
```

使用 Docker 时，将第一个 `postgres` 换成容器名。

```bash
docker exec -i postgres psql -X -v ON_ERROR_STOP=1 -U postgres -d wiki -f - < deploy/document-blocks.sql
```

脚本自带事务，可重复执行。看到 `COMMIT` 后，`wiki.document_blocks` 用于保存块正文和权限，`wiki.document_block_users` 用于保存指定用户。原有文档及其权限保持不变。后续备份请包含两张表，按私密资料保管其中的明文正文。

### 核对运行账号权限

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

确认通过后，按原有方式发布 Wiki。保持生产配置 `WIKI_AUTO_MIGRATE=false`，无需重新初始化 Artalk。发布后按[上线验收](#上线验收)检查保存和访问权限。

## 开放注册

个人使用可保持默认关闭。要审核新用户，先在 `/opt/wiki/.env` 中把 `WIKI_PUBLIC_URL` 设为站点根地址，例如 `https://wiki.example.com`。重启 Wiki 后，登录站长账号，在「站长设置」→「站点设置」中[选择注册方式](../../guide/account/#管理注册)。

## 会话和评论

- **保持登录**。默认使用内存会话，服务重启后需要重新登录。想保留会话时再按[配置模板](https://github.com/dingshaohuax/wiki/blob/main/.env.example)填写独立的 Redis 连接信息。
- **评论和留言板**。按运行方式选择 [Docker 版 Artalk](../artalk/) 或 [Ubuntu 原生安装](../native/)。

## 配置图片和附件上传

:::caution[每个环境使用独立的存储空间]
Wiki 默认定时清理未引用的资源。多个数据库共用同一个存储目录时，一个站点可能误删另一个站点的附件。
:::

1. 为多吉云空间绑定独立的 HTTPS 加速域名，开启全域 URL 鉴权，关闭可匿名读取文件的其他入口。开启鉴权会影响该域名下所有未签名链接。
2. 在 `/opt/wiki/.env` 填写 `DOGECLOUD_ACCESS_KEY`、`DOGECLOUD_SECRET_KEY`、`DOGECLOUD_BUCKET`、`DOGECLOUD_PUBLIC_URL` 和独立的 `DOGECLOUD_CDN_AUTH_KEY`。执行 `systemctl restart wiki`。
3. 用公开文档里的测试图片[验证鉴权](https://github.com/dingshaohuax/wiki/blob/main/deploy/README.md#验证权限)。站内地址应跳转到带签名的 CDN 地址。去掉签名或等候超过 60 秒后，直接访问该 CDN 地址应被拒绝。

## 自动发布

仓库的 [Build & Deploy Wiki](https://github.com/dingshaohuax/wiki/blob/main/.github/workflows/deploy.yml) 在应用改动合入 `main` 后通过 SSH 发布 Wiki，也可在 Actions 中选择 `main` 手动运行。GitHub Pages 单独发布说明文档。

涉及数据库结构或权限变更时，先完成[已有站点升级](#已有站点升级)中的数据库操作。启用自动发布前，先核对[部署配置](https://github.com/dingshaohuax/wiki/blob/main/deploy/README.md#自动发布)中的主机公钥、域名和 CPU 架构，再设置仓库变量 `SERVER_IP`、`SERVER_PORT` 和密钥 `SERVER_SSH_KEY`。

## 配置反向代理

| 代理位置 | Wiki 上游地址 |
| --- | --- |
| 同一台主机 | 默认 `127.0.0.1:18081`，参考 [Nginx 模板](https://github.com/dingshaohuax/wiki/blob/main/deploy/native/nginx.conf.example) 的 Wiki 部分 |
| Docker 容器 | 使用容器可达的宿主机内网地址和 `HTTP_PORT`，让 Wiki 的 `HTTP_HOST` 监听同一地址 |

保留原始 `Host`，传递 `X-Forwarded-Proto`。只有可信代理覆盖客户端 IP 请求头、且入口仅允许该代理访问时，才开启 `WIKI_TRUST_PROXY`。关闭会话、评论、`/api/assets/` 和 `/api/documents/{id}/blocks` 等接口的代理缓存，避免不同读者共用权限响应。

使用仓库的 Nginx UI 自动发布方案时，发布脚本会将 Docker 网关写进服务启动命令。出现 502 时，先[核对网关和端口](https://github.com/dingshaohuax/wiki/blob/main/deploy/README.md#反向代理)。手动安装会覆盖这项设置。

## 上线验收

```bash
curl -fsS https://wiki.example.com/api/library
curl -fsS https://wiki.example.com/api/session
```

替换示例域名，确认两个接口都返回 JSON。新站若返回 `"setupRequired":true`，先[初始化站长](../#初始化站长)。启用登录后，检查 `loginEnabled` 为 `true`，再验证[站长登录](../../guide/account/#首次登录)。用访客窗口打开首页和公开文档。启用了评论时再[验证评论权限](../artalk/#验证评论权限)。

用公开测试文档保存三个不同权限的[加密块](../../guide/blocks/)，刷新后确认作者能编辑全部内容。在无痕窗口确认只能看到密码输入框，解锁后检查只读源码和导出结果。再用指定账号登录，检查获授权的段落。

启动失败时，执行 `journalctl -u wiki -n 50 --no-pager` 查看日志，按[部署常见问题](../#遇到问题)检查数据库、发信配置和反向代理。
