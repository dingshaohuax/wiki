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
2. 创建一个空的 PostgreSQL 开发库，将 `PGSQL_PARAMS` 指向该库。使用能创建 schema 和表的账号，设置 `WIKI_AUTO_MIGRATE=true`。本地 HTTP 设置 `COOKIE_SECURE=false` 和 `WIKI_TRUST_PROXY=false`。
3. 本地试写时设置 `AUTH_LOG_CODE=true`，只读浏览时保留默认的发信配置。运行 `task dev`，打开 [http://localhost:5174/](http://localhost:5174/)。

**初始化站长**时，把终端「站长初始化链接」中的 `/admin/setup#…` 整段接到 `http://localhost:5174` 后打开。填写[用户名](https://dingshaohuax.github.io/wiki/guide/account/#选择用户名)和邮箱，点「获取验证码」，输入终端里的 6 位验证码。三项均为必填，点「完成初始化」后自动登录并返回首页。

链接 30 分钟内有效，请勿分享。线上请[配置 SMTP](https://dingshaohuax.github.io/wiki/deployment/)，仅在[本地调试](https://dingshaohuax.github.io/wiki/getting-started/)时将验证码写入终端。

登录后从「我的主页」点「写文档」即可开始，独立文档默认仅自己可见。打开「知识库」可继续编辑，也可以将文档移入手册。移动后，`/article/{文档 ID}` 和站内附件地址保持不变。

## 在文档中插入加密块

新站的[初始化脚本](deploy/README.md#初始化数据库)已包含加密块。已有多用户站点首次启用时请先[更新数据库并核对授权](deploy/README.md#已有站点启用加密块)。已启用加密块的站点无需新增 SQL。文档读取接口已更新，请同时部署同一版本的前后端。

在可视化编辑模式下，点顶栏的锁图标，或从段落旁六点菜单选择「插入」→「加密块」。点块右上角设置权限。普通正文和多个加密块共用一个编辑器，暂不支持块内嵌套加密块。详见[加密块使用指南](https://dingshaohuax.github.io/wiki/guide/blocks/)。

- **仅自己可见**是默认设置，其他读者看不到该块。
- **密码访问**允许已能打开文档的读者输入密码后原地展开。解锁凭据有效期为 24 小时，改密后旧凭据失效。
- **指定用户可见**可按用户名搜索并多选。授权按用户 ID 保存，改名不影响权限。读者还需登录并有权打开文档。

只有作者可以编辑。在源码模式下可以修改分隔行，也可以移动、复制或删除整块。复制出的新块默认仅自己可见，密码和授权在可视化模式设置。**分隔行被删除或无法识别时，留在块外的文字会作为普通正文自动保存，按文档权限可见。**

读者查看源码、导出 Markdown 或 ZIP 时，Wiki 会重新读取文档，只把当前可读的块展开为普通 Markdown。作者导出正在编辑的文档时使用当前草稿。导出文件包含明文，导入时不会恢复块权限。创建文档副本和顶栏复制正文会跳过加密块。

加密块使用服务端访问控制，数据库保存明文。站内图片和附件沿用文档权限，有本文阅读权限且拿到文件链接的人可以直接读取。

加密块采用**分开存储、合并读取、拆分提交**。后端按权限一次返回完整 Markdown，前端保存时复用 md-editor 拆分容器，将主文档和所有块一次提交。详见[加密块的存储与访问](doc/src/content/docs/development/architecture.md#加密块的存储与访问)。

## 开放注册

站长和成员都自行选择用户名，用于密码登录和公开主页地址。例如 `/dingshaohua` 是作者主页，`/dingshaohua/python` 是该作者的手册。在个人资料中改名后需更新分享链接。昵称可重复、可修改。

站点默认关闭注册。在头像菜单 →「站长设置」→「站点设置」启用「允许注册」，即可选择是否需要管理员审核。两种模式都要验证邮箱。启用审核还要配置站点根地址 `WIKI_PUBLIC_URL`，站长会通过邮件收到一次性审批链接。

成员默认有 **100 MB** 文件存储空间，站长不限额。点头像 →「个人设置」→「存储空间」可查看用量、手动清理文件。全站默认每天北京时间 03:00 清理上传已满 24 小时且未被引用的文件。站长可在「用户管理」调整默认额度和个人额度。关闭自动建表的已有站点请先[更新配额字段](deploy/README.md#已有站点启用存储配额)。

## 核心依赖

| 功能 | 依赖 |
| --- | --- |
| 阅读与写作 | React、[md-editor](https://github.com/dingshaohuax/md-editor)、CodeMirror |
| 服务与存储 | Go、PostgreSQL |
| 可选服务 | Redis 持久会话、Artalk 评论、多吉云附件存储 |
