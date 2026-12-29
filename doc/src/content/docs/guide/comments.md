---
title: 点赞、评论与留言板
description: 在公开文档上点赞和回复，接入 Artalk，使用 Wiki 管理员账户维护评论和留言。
---

## 发表评论或留言

启用 Artalk 后，访客无需登录就能在[无需密码的公开文档](../permissions/)下方评论，也能在留言板留言。

- 给作者留言，点作者主页的「留言板」，进入 `/guestbook/用户名`，例如 `/guestbook/zhangsan`。
- 给站点留言，直接打开全站留言板 `/guestbook`。

全站和每位作者的留言板各自保存留言和回复。浏览器里的草稿也按留言板分开保存。**个人留言对所有访客公开。**

昵称可自行填写或随机生成，邮箱必填，用于接收回复通知。新评论和留言默认直接公开。公开文档的评论对所有访客可见，请勿在评论里引用[加密块](../blocks/)的私密内容。文档页和留言板都不显示通知中心。

点公开文档标题下方、字数旁的「点赞」即可点赞，再点一次取消。Artalk 按访问 IP 判断点赞状态，无需填写邮箱。留言板没有文档点赞按钮。

未在 Artalk 登记的文档第一次打开时，会创建页面记录并计一次浏览。已有记录的文档不会重复计浏览。

## 接入 Artalk

先按 [Docker 部署指南](../../deployment/artalk/)或[原生安装指南](../../deployment/native/)准备好评论服务。然后修改 Wiki 的 `.env` 并重启服务。

```dotenv
ARTALK_SERVER=https://comments.example.com
ARTALK_SITE=Wiki
```

- `ARTALK_SERVER` 填浏览器可访问的服务地址，不加 `/sidebar/`。留空时不启用评论和留言板。
- `ARTALK_SITE` 填 Artalk 中的站点名称，未填或全为空白时使用 `Wiki`。前端从 `/api/session` 获取 `artalkSite`，后端也按该值校验评论。修改知识库的显示名称不会影响评论。

:::caution[本地调试使用独立的评论服务]
`task dev` 通过 Vite 的 `/artalk/` 转发请求。若填写正式服务地址，本地发表、编辑和删除都会直接影响正式数据。更改根目录 `.env` 后，请重启前后端。
:::

## 在 Wiki 内管理评论

Artalk 管理员可以用独立的邮箱和密码登录评论服务的 `/sidebar/`。如果还想在 Wiki 内管理评论，在 Wiki 后端配置已有 Artalk 管理员的凭据。远程服务须使用 HTTPS。

| 配置项 | 值 |
| --- | --- |
| `ARTALK_ADMIN_EMAIL` | Artalk 管理员邮箱 |
| `ARTALK_ADMIN_PASSWORD` | 该管理员的登录密码 |
| `ARTALK_ADMIN_NAME` | 同一邮箱有多个昵称时，填写对应的昵称 |

三项都留空时，读者仍可正常评论。配置并重启后，只有站长[登录 Wiki](../account/) 后才能在站内管理文档评论、全站留言和个人留言。点「编辑」可修改评论或回复的 Markdown 正文，保留作者和审核状态。点「删除」并确认后，**该条评论及全部回复会永久删除**。

Wiki 后端只管理本站公开页面的评论，不会在浏览器中登录 Artalk。退出 Wiki 后，通过 Wiki 获得的管理权限立即失效。

## 文档变更后的评论

评论使用 `/doc/{文档 ID}` 关联，通知链接按访客权限临时跳转到当前手册和 Slug。修改手册路径、标题或 Slug 不会丢失评论。

隐藏文档、设置访问密码或删除文档后，原评论仍保留在数据库里。部署时必须应用[可见性策略](https://github.com/dingshaohuax/wiki/blob/main/deploy/artalk/visibility.sql)，限制从评论服务直接访问这些评论。文档恢复公开后，原评论也会恢复显示。请勿重用旧文档 ID。

[切换评论站点](../../deployment/artalk/#切换评论站点)时同步更新 Wiki、Artalk 和数据库策略。旧评论保留在原站点。完成后请[验证评论权限](../../deployment/artalk/#验证评论权限)，遇到加载失败时查看[常见问题](https://github.com/dingshaohuax/wiki/blob/main/deploy/artalk/README.md#常见问题)。
