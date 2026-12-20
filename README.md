<h1 align="center">
  <img src="frontend/public/logo.svg" width="30" alt="" />
  Wiki
</h1>

<p align="center">
  <strong>可独立部署的 Markdown 知识库</strong><br />
  支持多位作者直接写单篇文档、按分类整理或编成手册，可选择公开、密码访问或隐藏。
</p>

<p align="center">
  <img alt="GitHub Stars" src="https://img.shields.io/github/stars/dingshaohuax/wiki?style=flat&logo=github&color=ac7415" />
  <img alt="近一个月的提交数" src="https://img.shields.io/github/commit-activity/m/dingshaohuax/wiki?label=commits&color=4669aa" />
  <img alt="文档部署状态" src="https://img.shields.io/github/actions/workflow/status/dingshaohuax/wiki/deploy-pages.yml?branch=main&label=docs&logo=githubactions&logoColor=white" />
</p>

<p align="center">
  <a href="https://wiki.dingshaohua.com/">示例站 ↗</a> ·
  <a href="https://dingshaohuax.github.io/wiki/"><strong>使用文档 ↗</strong></a> ·
  <a href="https://dingshaohuax.github.io/wiki/deployment/">服务器部署 ↗</a>
</p>

## 快速开始

准备 Go 1.26+、Node.js 24、pnpm 12、[Task](https://taskfile.dev/) 和 PostgreSQL 15+。

1. 在仓库根目录将 [`.env.example`](.env.example) 复制为 `.env`，已有配置请保留。
2. 将 `PGSQL_PARAMS` 指向独立的开发库。本地 HTTP 设置 `COOKIE_SECURE=false` 和 `WIKI_TRUST_PROXY=false`。首次使用空库时，使用能创建 schema 和表的账号并设置 `WIKI_AUTO_MIGRATE=true`。
3. 运行 `task dev`，打开 [http://localhost:5174/](http://localhost:5174/)。

本地写作时，设置 `USER_EMAIL`、`USER_USERNAME` 和 `AUTH_LOG_CODE=true` 后重启。点击首页右上角「登录」，输入邮箱并点「获取验证码」，用终端里的验证码登录。详见[本地运行](https://dingshaohuax.github.io/wiki/getting-started/)。

登录后从「我的主页」点「写文档」即可开始，独立文档默认仅自己可见。打开「知识库」可继续编辑，也可以将文档移入手册。移动后，`/article/{文档 ID}` 和站内附件地址保持不变。

**已有站点升级独立文档功能**时请先备份。关闭自动迁移的站点需在启动新版前执行 [升级脚本](deploy/upgrade-independent-documents.sql)。启用 Artalk 评论权限策略时还要[更新评论视图](deploy/README.md#升级独立文档)。

## 开放注册

站长由 `USER_EMAIL` 和 `USER_USERNAME` 初始化。用户名用于登录和公开主页地址，可在个人资料中修改，改名后需更新分享链接，昵称可重复、可修改。例如 `/dingshaohua` 是作者主页，`/dingshaohua/python` 是该作者的手册。

站点默认关闭注册。在头像菜单 →「站长设置」→「站点设置」启用「允许注册」，即可选择是否需要管理员审核。两种模式都要验证邮箱。启用审核还要配置站点根地址 `WIKI_PUBLIC_URL`，站长会通过邮件收到一次性审批链接。

**已有库升级前**，请先阅读[迁移步骤](deploy/README.md#从单管理员版本升级)。只有站长的多人版执行 [upgrade-usernames.sql](deploy/upgrade-usernames.sql)。单管理员版先执行 [upgrade-multi-user.sql](deploy/upgrade-multi-user.sql)，再执行用户名升级脚本。空库直接使用新版建表脚本。

## 核心依赖

| 功能 | 依赖 |
| --- | --- |
| 阅读与写作 | React、[md-editor](https://github.com/dingshaohuax/md-editor)、CodeMirror |
| 服务与存储 | Go、PostgreSQL |
| 可选服务 | Redis 持久会话、Artalk 评论、多吉云附件存储 |
