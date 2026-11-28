#!/usr/bin/env node
// snanime（星夜動漫 sn-video.com）测试。
//
//   node --test test/snanime.test.mjs            # 纯函数 + 站点链路的离线夹具
//   SNANIME_LIVE=1 node --test test/snanime.test.mjs   # 额外跑一遍真实 API 全链
//
// 离线部分用 fixtures/snanime-*.json（从真实 API 抓的响应），不需要网络。
// live 部分只替换 TMDB（本机没有 TMDB key），站点请求一律打到真实 API。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PLUGIN = require(join(ROOT, 'snanime', 'snanime.js'));
const I = PLUGIN.internals;

const fixture = (name) => JSON.parse(readFileSync(join(ROOT, 'test', 'fixtures', name), 'utf8'));
const fixtureText = (name) => readFileSync(join(ROOT, 'test', 'fixtures', name), 'utf8');

// ------------------------------------------------------------------ 片名归一
test('fold 折叠繁简与异体（祕/秘、裏/里）', () => {
  assert.equal(I.fold('進擊的巨人'), '进击的巨人');
  assert.equal(I.fold('祕密教學'), '秘密教学');
  assert.equal(I.fold('裏世界'), '里世界');
  assert.equal(I.norm(' 鬼滅 之刃 '), '鬼灭之刃');
});

test('baseTitle 去掉季/期/部 与季号写法', () => {
  assert.equal(I.baseTitle('咒術迴戰 第二季').trim(), '咒術迴戰');
  assert.equal(I.baseTitle('鬼滅之刃 S2').trim(), '鬼滅之刃');
  assert.equal(I.baseTitle('SPY×FAMILY Season 2').trim(), 'SPY×FAMILY');
  assert.equal(I.baseTitle('進擊的巨人 The Final Season 完結篇 後篇').trim(), '進擊的巨人 The Final Season 完結篇 後篇');
});

// ------------------------------------------------------------------ 季标记
test('seasonMarker：数字季、中文数字、Final Season、无标记', () => {
  assert.deepEqual(I.seasonMarker('咒術迴戰 第二季'), { kind: 'number', num: 2 });
  assert.deepEqual(I.seasonMarker('鬼滅之刃 第3季'), { kind: 'number', num: 3 });
  assert.deepEqual(I.seasonMarker('某番 S02'), { kind: 'number', num: 2 });
  assert.deepEqual(I.seasonMarker('某番 2nd Season'), { kind: 'number', num: 2 });
  assert.deepEqual(I.seasonMarker('進擊的巨人 The Final Season 完結篇 後篇'), { kind: 'text', text: 'thefinal' });
  assert.deepEqual(I.seasonMarker('進擊的巨人'), { kind: 'none' });
});

// ------------------------------------------------------------------ 严格季匹配
test('seasonAgrees：第 1 季只接受无标记或第 1 季', () => {
  const data = { seasons: [{ season_number: 1, name: '第1季' }, { season_number: 2, name: '第2季' }] };
  assert.equal(I.seasonAgrees('進擊的巨人', data, 1, false), true);
  assert.equal(I.seasonAgrees('進擊的巨人 第1季', data, 1, false), true);
  assert.equal(I.seasonAgrees('進擊的巨人 第二季', data, 1, false), false);
  assert.equal(I.seasonAgrees('進擊的巨人 The Final Season', data, 1, false), false);
});

test('seasonAgrees：数字季必须相等，不猜', () => {
  const data = { seasons: [{ season_number: 1, name: '第1季' }, { season_number: 2, name: '第2季' }, { season_number: 3, name: '第3季' }] };
  assert.equal(I.seasonAgrees('咒術迴戰 第二季', data, 2, false), true);
  assert.equal(I.seasonAgrees('咒術迴戰 第三季', data, 2, false), false);
  assert.equal(I.seasonAgrees('咒術迴戰', data, 2, false), false, '站点没写季号时不能当成第 2 季');
});

test('seasonAgrees：text 季靠 TMDB 季名互相包含（Final Season）', () => {
  const data = { seasons: [{ season_number: 4, name: 'The Final Season' }] };
  assert.equal(I.seasonAgrees('進擊的巨人 The Final Season', data, 4, false), true);
  assert.equal(I.seasonAgrees('進擊的巨人 The Final Season 完結篇 後篇', data, 4, false), true);
  const other = { seasons: [{ season_number: 4, name: '第4季' }] };
  assert.equal(I.seasonAgrees('進擊的巨人 The Final Season', other, 4, false), false);
});

test('seasonAgrees：电影恒真；第 0 季（特别篇）按第 1 季规则', () => {
  assert.equal(I.seasonAgrees('劇場版 某作品', {}, null, true), true);
  assert.equal(I.seasonAgrees('某作品', {}, 0, false), true);
  assert.equal(I.seasonAgrees('某作品 第二季', {}, 0, false), false);
});

// ------------------------------------------------------------------ 候选挑选
test('pickEntry：从真实搜索结果里严格挑季，不串季', () => {
  const cards = fixture('snanime-search-aot.json').map((row) => ({
    id: row.id,
    title: String(row.title || ''),
    total_episodes: Number(row.total_episodes) || 0,
  }));
  const titles = [{ text: '進擊的巨人', rank: 1 }];
  const tv = { seasons: [{ season_number: 1, name: '第1季' }, { season_number: 4, name: 'The Final Season' }] };

  const season1 = I.pickEntry(cards, titles, tv, 1, false);
  assert.ok(season1, '第 1 季应当命中');
  assert.equal(season1.id, 97);
  assert.equal(I.seasonMarker(season1.title).kind, 'none');

  const season4 = I.pickEntry(cards, titles, tv, 4, false);
  assert.equal(season4, null, '最终季在站点被拆成前后篇两条 1 集条目，严格模式应当放弃');
});

test('pickEntry：片名不同、季号冲突、缺季标记都返回 null', () => {
  const cards = [{ id: 1, title: '鬼滅之刃 第二季', total_episodes: 18 }];
  assert.equal(I.pickEntry(cards, [{ text: '咒術迴戰', rank: 1 }], { seasons: [] }, 2, false), null, '片名不同');
  assert.equal(I.pickEntry(cards, [{ text: '鬼滅之刃', rank: 1 }], { seasons: [] }, 3, false), null, '站点第二季、TMDB 要第 3 季');
  assert.deepEqual(I.pickEntry(cards, [{ text: '鬼滅之刃', rank: 1 }], { seasons: [] }, 2, false), cards[0], '季号一致时命中');
  assert.equal(I.pickEntry(cards, [{ text: '鬼滅之刃', rank: 1 }], { seasons: [] }, 1, false), null, '站点带季号时不能当第 1 季');
});

// ------------------------------------------------------------------ 链路解析
test('forwardFrom 解出跳转地址并还原转义', () => {
  const html = '<script>setTimeout(function () { window.location.href = "https:\\/\\/video-forward-api.sn-video.com\\/getVideoPlayerResourceKey?data=abc\\u0026dataKey=def"; }, 1500);</script>';
  assert.equal(I.forwardFrom(html), 'https://video-forward-api.sn-video.com/getVideoPlayerResourceKey?data=abc&dataKey=def');
  assert.throws(() => I.forwardFrom('<html></html>'), /UPSTREAM_CHANGED|跳转地址/);
});

test('playerUrls 只取 PLAYER_CONFIG 里的 /video? 地址，去重且保序', () => {
  const html = fixtureText('snanime-player.html');
  const urls = I.playerUrls(html);
  assert.equal(urls.length, 2);
  assert.match(urls[0], /^https:\/\/hls\.[^/]+\/video\?/);
  assert.notEqual(urls[0], urls[1]);
  assert.throws(() => I.playerUrls('<html></html>'), /UPSTREAM_CHANGED|PLAYER_CONFIG/);
});

test('clampEpisode 用 snvideo 起止集夹住集号', () => {
  assert.equal(I.clampEpisode({ start: '1', end: '25' }, 12), '12');
  assert.equal(I.clampEpisode({ start: '1', end: '25' }, 26), null);
  assert.equal(I.clampEpisode({ start: '13', end: '25' }, 12), null);
  assert.equal(I.clampEpisode({ start: '13', end: '25' }, 13), '13');
  assert.equal(I.clampEpisode({ start: null, end: null }, 7), '7');
});

// ------------------------------------------------------------------ 真实 API 全链
const LIVE = process.env.SNANIME_LIVE === '1';

test('live: TMDB → 搜索 → video-url → 播放器 → PLAYER_CONFIG → MP4 Range', { skip: !LIVE && '设置 SNANIME_LIVE=1 才跑真实链路' }, async () => {
  const title = '進擊的巨人';
  const cards = await fetch(`https://cms.sn-video.com/api/public/search?q=${encodeURIComponent(title)}&page=1&per_page=15`, {
    headers: { 'User-Agent': 'Mozilla/5.0', Origin: 'https://sn-video.com', Referer: 'https://sn-video.com/' },
  }).then((r) => r.json()).then((p) => p.data.data);
  assert.ok(cards.length > 0, '真实搜索应当有结果');

  const picked = I.pickEntry(
    cards.map((row) => ({ id: row.id, title: row.title, total_episodes: Number(row.total_episodes) || 0 })),
    [{ text: '進擊的巨人', rank: 1 }],
    { seasons: [{ season_number: 1, name: '第1季' }] },
    1,
    false,
  );
  assert.ok(picked, '严格模式应当挑到第 1 季');

  const videoUrl = await fetch('https://cms.sn-video.com/api/public/video-url', {
    method: 'POST',
    headers: { 'User-Agent': 'Mozilla/5.0', Origin: 'https://sn-video.com', Referer: 'https://sn-video.com/', 'Content-Type': 'application/json' },
    body: JSON.stringify({ post_id: picked.id, episode: '1', token: null }),
  }).then((r) => r.json());
  assert.equal(videoUrl.success, true);

  const player = await fetch(videoUrl.data.url, { headers: { 'User-Agent': 'Mozilla/5.0', Referer: 'https://sn-video.com/' } }).then((r) => r.text());
  const forward = I.forwardFrom(player);
  const page = await fetch(forward, { headers: { 'User-Agent': 'Mozilla/5.0', Referer: 'https://sn-video.com/' } }).then((r) => r.text());
  const urls = I.playerUrls(page);
  assert.ok(urls.length >= 1);

  const media = await fetch(urls[0], { headers: { 'User-Agent': 'Mozilla/5.0', Referer: 'https://sn-video.com/', Range: 'bytes=0-255' } });
  assert.equal(media.status, 206);
  assert.match(media.headers.get('content-type') || '', /video\/mp4/);
  const head = Buffer.from(await media.arrayBuffer());
  assert.equal(head.subarray(4, 8).toString('latin1'), 'ftyp', '应当是 MP4（ftyp 盒）');
});
