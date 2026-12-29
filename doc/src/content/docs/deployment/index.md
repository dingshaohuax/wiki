---
title: 首次部署 Wiki
description: 在 Ubuntu 上用一个域名部署 Wiki，初始化 PostgreSQL，配置邮箱登录并写下第一篇文档。
---

准备一台全新的 **Ubuntu 24.04** 服务器、一个域名和一个能发验证码的 SMTP 账号。个人使用保持注册关闭即可，评论、Redis 和附件存储都可以以后再配。

先把域名解析到服务器，放行 TCP 80、443，保留 SSH 登录。数据库端口 `5432` 和 Wiki 端口 `18081` 只供本机访问。

已有站点请按[升级步骤](./maintenance/#已有站点升级)更新数据库和授权，保留原库、站长和配置文件。只想在电脑上试用，请看[本地运行](../getting-started/)。

## 1. 打包并上传

在**自己的电脑**上准备 Go 1.26+、Node.js 24、pnpm 12 和 [Task](https://taskfile.dev/)。进入 [Wiki 仓库](https://github.com/dingshaohuax/wiki)根目录，把下面的 `ubuntu@wiki.example.com` 换成你的 SSH 用户名和服务器地址。

以下命令适用于 x86_64 服务器。如果服务器上 `uname -m` 显示 `aarch64`，第一行用 `task package GOARCH=arm64`，第二行把 `amd64` 换成 `arm64`。

```bash
task package
scp dist/wiki-linux-amd64.tar.gz ubuntu@wiki.example.com:~/wiki.tar.gz
ssh ubuntu@wiki.example.com
```

## 2. 初始化数据库

登录**服务器**后，先单独执行 `sudo -i` 切换到 root。把下面的 `/home/ubuntu` 换成上传文件时使用的用户主目录。后续命令都在这个终端中执行。

```bash
apt-get update
apt-get install -y postgresql curl openssl nano
systemctl enable --now postgresql
mkdir -p /root/wiki-release
cd /root/wiki-release
tar -xzf /home/ubuntu/wiki.tar.gz
```

**下方整段只执行一次。** 它会创建 `wiki` 库和 `wiki_web` 账号，生成随机密码并填入 `/opt/wiki/.env`。已有同名库、账号或配置文件时，跳过这段，按[手动安装说明](https://github.com/dingshaohuax/wiki/blob/main/deploy/README.md#安装-wiki)核对。

```bash
(
  set -eC
  runuser -u postgres -- createdb -E UTF8 wiki
  runuser -u postgres -- psql -X -v ON_ERROR_STOP=1 -1 -d wiki -f - < backend/internal/library/schema.sql
  install -d -m 0755 /opt/wiki
  umask 077
  WIKI_DB_PASSWORD=$(openssl rand -hex 24)
  export WIKI_DB_PASSWORD
  template=$(<.env.example)
  printf '%s\n' "${template/REPLACE_DB_PASSWORD/$WIKI_DB_PASSWORD}" > /opt/wiki/.env
  runuser -u postgres -- psql -X -d wiki -f - < deploy/wiki-role.sql
)
```

最后一行显示 `COMMIT`，表示数据库授权完成，可以配置发信了。[schema.sql](https://github.com/dingshaohuax/wiki/blob/main/backend/internal/library/schema.sql) 已创建加密块正文表和用户授权表，[wiki-role.sql](https://github.com/dingshaohuax/wiki/blob/main/deploy/wiki-role.sql) 已为 `wiki_web` 授权。新站无需另跑 `document-blocks.sql` 或 `demo.sql`。生产环境保留 `WIKI_AUTO_MIGRATE=false`。

## 3. 配置发信并启动

运行 `nano /opt/wiki/.env`，将下面的示例换成自己的域名和 SMTP 发信配置。站长的收件邮箱稍后在网页填写，可以和发件邮箱相同。

```dotenv
WIKI_PUBLIC_URL=https://wiki.example.com
EMAIL_SMTP_HOST=smtp.example.com
EMAIL_SMTP_PORT=587
EMAIL_USER=me@example.com
EMAIL_PASS=替换为发信授权码
```

端口按邮件服务商要求填写，通常是 `587`（STARTTLS）或 `465`（TLS）。保留 `AUTH_LOG_CODE=false`。`WIKI_PUBLIC_URL` 用于生成完整的初始化链接，启用注册审核时也需要这个地址。

按 Ctrl+O、回车保存，再按 Ctrl+X 退出。然后启动 Wiki。

```bash
cd /root/wiki-release
bash deploy/install-wiki.sh
curl -fsS http://127.0.0.1:18081/api/session
```

看到「Wiki 已启动」且返回的 JSON 包含 `"setupRequired":true` 就可以继续。新站在初始化完成前会显示 `"loginEnabled":false`。安装脚本会设置开机自启。

## 4. 绑定域名并登录

已有本机 HTTPS 反向代理时，将域名转发到 `http://127.0.0.1:18081`，按[代理设置](./maintenance/#配置反向代理)传递请求头。新服务器可展开下面的步骤。

<details>
<summary>还没有反向代理？用 Nginx 配置 HTTPS</summary>

安装 Nginx 和 [Certbot 的 Nginx 插件](https://eff-certbot.readthedocs.io/en/stable/using.html#nginx)，打开新站点的配置文件。

```bash
apt-get install -y nginx certbot python3-certbot-nginx
nano /etc/nginx/conf.d/wiki.conf
```

粘贴以下内容，替换 `wiki.example.com` 后保存。保留以 `$` 开头的 Nginx 变量。

```nginx
server {
    listen 80;
    listen [::]:80;
    server_name wiki.example.com;
    client_max_body_size 10m;

    location / {
        proxy_pass http://127.0.0.1:18081;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_cache off;
    }
}
```

把下方域名也换成自己的。检查通过后，按 Certbot 提示申请证书。

```bash
nginx -t && systemctl reload nginx
certbot --nginx --redirect -d wiki.example.com
```

</details>

### 初始化站长

第一次访问首页时会看到初始化提示。在服务器上运行以下命令，查看最新的「站长初始化链接」。

```bash
journalctl -u wiki -b --no-pager -o cat | grep '站长初始化链接' | tail -n 1
```

1. 在浏览器中打开日志里的完整 HTTPS 链接，保留 `#` 后面的内容。如果没有设置 `WIKI_PUBLIC_URL`，请将日志里的 `/admin/setup#…` 接到你的站点根地址后再打开。
2. [选择站长用户名](../guide/account/#选择用户名)，填写邮箱，点「获取验证码」。用户名将用于公开主页地址，例如 `chen-notes` 对应 `/chen-notes`。
3. 输入邮件中的 6 位验证码。用户名、邮箱和验证码三项均为必填。点「完成初始化」后，Wiki 会自动登录并返回首页。

**初始化链接仅供部署者使用，请勿转发链接或分享包含链接的日志。** 链接自服务启动起 30 分钟内有效，完成初始化后立即失效。以后直接点首页右上角「立即使用」，用已绑定的邮箱登录。

登录后，点头像 →「我的主页」→「写文档」。写几行字，等显示已保存后刷新，正文还在就部署完成了。

## 遇到问题

| 现象 | 先检查 |
| --- | --- |
| 服务没启动 | 运行 `journalctl -u wiki -n 50 --no-pager`，查看数据库连接或配置错误 |
| 升级后文档保存或附件读取失败 | 若日志提示 `document_blocks` 或 `document_block_users` 不存在或权限不足，检查[新表和运行账号授权](./maintenance/#核对运行账号权限) |
| 域名返回 502 | 重试第 3 步的 `curl`。本机正常时，检查代理地址和端口 |
| 找不到初始化链接 | 已绑定站长的站点可直接登录。未设置 SMTP 且关闭本地验证码时，站点只读，不生成链接 |
| 初始化链接已过期或刷新后看不到表单 | 从日志重新打开完整链接。若已过期，运行 `systemctl restart wiki` 并获取最新链接 |
| 无法登录或收不到验证码 | 核对收件邮箱、SMTP 地址、端口和发信授权码。保存后运行 `systemctl restart wiki`，尚未完成初始化时需使用新链接和新验证码 |

想继续设置？可以[设置登录密码](../guide/account/#设置或重置密码)、[启用图片上传](./maintenance/#配置图片和附件上传)或[接入评论](./maintenance/#会话和评论)。
