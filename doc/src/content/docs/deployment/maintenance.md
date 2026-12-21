---
title: 可选功能与日常维护
description: 配置注册、会话、文件上传和评论，检查反向代理与站点访问。
---

先完成 [Wiki 部署](../)和[站长初始化](../#初始化站长)。以下操作相互独立，按需选择。修改 `/opt/wiki/.env` 后执行 `systemctl restart wiki`。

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

启用自动发布前，先核对[部署配置](https://github.com/dingshaohuax/wiki/blob/main/deploy/README.md#自动发布)中的主机公钥、域名和 CPU 架构，再设置仓库变量 `SERVER_IP`、`SERVER_PORT` 和密钥 `SERVER_SSH_KEY`。

## 配置反向代理

| 代理位置 | Wiki 上游地址 |
| --- | --- |
| 同一台主机 | 默认 `127.0.0.1:18081`，参考 [Nginx 模板](https://github.com/dingshaohuax/wiki/blob/main/deploy/native/nginx.conf.example) 的 Wiki 部分 |
| Docker 容器 | 使用容器可达的宿主机内网地址和 `HTTP_PORT`，让 Wiki 的 `HTTP_HOST` 监听同一地址 |

保留原始 `Host`，传递 `X-Forwarded-Proto`。只有可信代理覆盖客户端 IP 请求头、且入口仅允许该代理访问时，才开启 `WIKI_TRUST_PROXY`。关闭会话、评论和 `/api/assets/` 的代理缓存。

使用仓库的 Nginx UI 自动发布方案时，发布脚本会将 Docker 网关写进服务启动命令。出现 502 时，先[核对网关和端口](https://github.com/dingshaohuax/wiki/blob/main/deploy/README.md#反向代理)。手动安装会覆盖这项设置。

## 上线验收

```bash
curl -fsS https://wiki.example.com/api/library
curl -fsS https://wiki.example.com/api/session
```

替换示例域名，确认两个接口都返回 JSON。新站若返回 `"setupRequired":true`，先[初始化站长](../#初始化站长)。启用登录后，检查 `loginEnabled` 为 `true`，再验证[站长登录](../../guide/account/#首次登录)。用访客窗口打开首页和公开文档。启用了评论时再[验证评论权限](../artalk/#验证评论权限)。

启动失败时，执行 `journalctl -u wiki -n 50 --no-pager` 查看日志，按[部署常见问题](../#遇到问题)检查数据库、发信配置和反向代理。
