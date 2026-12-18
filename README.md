<h1 align="center">
  <img src="frontend/public/logo.svg" width="30" alt="" />
  Wiki
</h1>

<p align="center">
  <strong>可独立部署的个人 Markdown 知识库</strong><br />
  用可视化或源码模式写作，按分类整理手册，为整本手册或单个章节设置访问权限。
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

本地写作时，设置 `USER_EMAIL` 和 `AUTH_LOG_CODE=true` 后重启。连续点击首页左上角图标 5 次，输入邮箱并点「获取验证码」，用终端里的验证码登录。详见[本地运行](https://dingshaohuax.github.io/wiki/getting-started/)。

## 核心依赖

| 功能 | 依赖 |
| --- | --- |
| 阅读与写作 | React、[md-editor](https://github.com/dingshaohuax/md-editor)、CodeMirror |
| 服务与存储 | Go、PostgreSQL |
| 可选服务 | Redis 持久会话、Artalk 评论、多吉云附件存储 |
