# 星夜動漫（sn-video.com）· Nuvio 插件

- 入口：`snanime/snanime.js`，`getStreams(tmdbId, "movie"|"tv", season, episode)`
- 版本：0.1.0
- 语言：繁体中文站点；片名来自宿主注入的 `TMDB_API_KEY`（插件内不保存任何密钥）

## 站点链路（全部是公开 JSON / 纯 HTML，无 Cloudflare 挑战）

```
搜索   GET  https://cms.sn-video.com/api/public/search?q=<繁体片名>&page=1&per_page=15
详情   GET  https://cms.sn-video.com/api/public/posts/{id}          → post.snvideo.start_episode / end_episode
取流   POST https://cms.sn-video.com/api/public/video-url           {post_id, episode:"1", token:null}
       → {"data":{"url":"https://video-api.sn-video.com/player?data=…"}}
播放器 GET  <player url>      → 1.5s 后 window.location.href = video-forward-api…?data&dataKey
转发   GET  <forward url>     → 约 1 分钟内有效；返回 DPlayer 页
       → window.PLAYER_CONFIG.url = [{"url":"https://hls.…/video?<token>"}, {…第二条镜像}]
媒体   GET  <hls url>         → 206 video/mp4（ftypmp42，支持 Range）
```

令牌是一次性的、分钟级过期，所以每次 `getStreams` 都现场解析，不做缓存。

## 严格匹配规则（本插件策略）

1. **片名**：TMDB 的 zh-TW/zh-HK/zh-CN/ja-JP 标题 + 备用标题，做繁简与异体折叠（`擊/击`、`祕/秘`、`裏/里`、`滅/灭`…）后去空格与标点比较；同时比较「去掉季号后的基础片名」。
2. **季**：
   - 站点标题的季号（`第2季`、`第二季`、`S2`、`Season 2`、`2nd Season`）必须与 TMDB 季号相等；
   - 站点无季号时，只接受 TMDB 第 1 季（`season 0` 按第 1 季处理）；
   - 非数字季（`Final Season`、`完結篇`…）只有与 TMDB 该季的季名互含才通过；
   - **任何一条不满足就放弃该候选，宁可返回 0 条也不串季。**
3. **集**：用 `post.snvideo.start_episode/end_episode` 夹住集号，超出范围直接放弃。

结果：`進擊的巨人` S1 命中（id 97，25 集）；`The Final Season` 因为站点被拆成「前篇/後篇」两条各 1 集，严格模式下**不出流**。

## 返回

每集最多 3 条线路（`name` 区分「主線 / 備用 N」），`type: "mp4"`，带 `User-Agent` 与 `Referer` 头。

## 测试

```bash
node --test test/snanime.test.mjs                  # 12 项离线（纯函数 + 真实响应夹具）
SNANIME_LIVE=1 node --test test/snanime.test.mjs   # 追加 1 项真实全链
```

夹具：`test/fixtures/snanime-search-aot.json`（真实搜索响应）、`test/fixtures/snanime-player.html`（真实 DPlayer 页，含两条镜像）。

实测（2026-11-28）：离线 12 项 + 真实链 1 项全部通过；真实链耗时约 15–18 秒（搜索 → 取流 → 播放器 → 转发 → PLAYER_CONFIG → MP4 Range 206）。
