---
title: cxxi QQ Music QR
emoji: 🎵
colorFrom: gray
colorTo: gray
sdk: docker
app_port: 7860
pinned: false
---

# cxxi QQ 音乐扫码服务

零依赖 Node 服务，给 cxxi 站点提供 QQ 音乐扫码登录。

- 无状态：登录态只回给发起扫码的浏览器，服务端不存账号
- 接口：`/status` `/qr/new` `/qr/check` `/playlists` `/playlist` `/songurl` `/search` `/logout`
- 可选环境变量 `ALLOW_ORIGIN`：填站点域名（多个用英文逗号），只允许这些来源调用

部署完把 Space 的直链（形如 `https://用户名-空间名.hf.space`）填到站点 QQ 音乐页的服务地址里。
Sun Dec 27 07:15:25 PM +08 2026
