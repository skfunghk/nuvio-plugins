/**
 * Nuvio plugin for StarNightAnime 星夜動漫 (sn-video.com).
 *
 * getStreams(tmdbId, "movie"|"tv", season, episode) → mp4.
 *
 * The site is a Vite SPA, but all data comes from public JSON APIs on its own subdomains; none of
 * them is behind a Cloudflare browser challenge, and the media is a plain MP4 (Range supported):
 *
 *   search   GET  https://cms.sn-video.com/api/public/search?q=<繁体片名>&page=1&per_page=15
 *   detail   GET  https://cms.sn-video.com/api/public/posts/{id}     → post.snvideo 起止集
 *   episode  POST https://cms.sn-video.com/api/public/video-url      {post_id, episode}
 *                 → { url: "https://video-api.sn-video.com/player?data=…" }
 *   player   GET  <player url>  → 1.5 s 后 window.location.href = video-forward-api…?data&dataKey
 *   forward  GET  <forward url> → 1 分钟内有效，返回 DPlayer 页面
 *                 → window.PLAYER_CONFIG.url = [{url:"https://hls.…/video?<token>"}, …]（两条镜像）
 *   media    GET  <hls url>     → 206 video/mp4（ftypmp42，支持 Range）
 *
 * 严格匹配（本插件 0.1.0 的策略）：
 *   * 片名归一后必须相同（繁简/异体折叠，去掉季/期/部 标记后比较）；
 *   * 站点标题里的「季标记」必须与 TMDB 的季一致：数字季互相相等、或两边都无标记（第 1 季）、
 *     或 TMDB 该季的季名与站点后缀互含（例如都写「Final Season」）；
 *   * 任何一条不满足就放弃这个候选，宁可返回 0 条也不串季。
 *
 * 片名来自宿主注入的 TMDB key（TMDB_API_KEY），插件内不保存任何密钥。
 * Promise 链式写法：旧版 Nuvio 会拒绝动态加载代码里的 async 函数。
 */
(function () {
  var VERSION = '0.1.0';
  var TAG = '[snanime]';
  var CMS = 'https://cms.sn-video.com/api';
  var SITE = 'https://sn-video.com';
  var TMDB_API = 'https://api.themoviedb.org/3';
  var UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
  var TMDB_LANGUAGES = ['zh TW', 'zh HK', 'zh CN', 'ja JP'];
  var TMDB_REGIONS = /^(TW|HK|CN|SG)$/;
  var MAX_TITLES = 4;
  var DEADLINE_MS = 40000;
  var PER_PAGE = 15;

  function emit(level, message) {
    var line = TAG + ' ' + message;
    try {
      if (typeof console[level] === 'function') console[level](line);
      else console.log(line);
    } catch (e) { /* 无宿主日志时忽略 */ }
  }

  function fail(code, message) {
    var error = new Error(message || code);
    error.code = code;
    return error;
  }

  function tmdbKey() {
    return typeof TMDB_API_KEY === 'string' ? TMDB_API_KEY.trim() : '';
  }

  function httpText(url, headers, init) {
    var options = { headers: headers || {}, redirect: 'follow' };
    if (init) {
      if (init.method) options.method = init.method;
      if (init.body) options.body = init.body;
    }
    return fetch(url, options).then(function (response) {
      return response.text().then(function (body) {
        return { ok: !!response.ok, status: Number(response.status) || 0, body: body || '', url: String(response.url || url) };
      });
    }).catch(function (error) {
      return { ok: false, status: 0, body: '', url: url, error: error };
    });
  }

  function httpJson(url, headers, init) {
    return httpText(url, headers, init).then(function (result) {
      if (!result.ok) throw fail(result.status === 404 ? 'NOT_FOUND' : 'UPSTREAM_ERROR', url.split('/')[2] + ' 返回 ' + result.status);
      try {
        return JSON.parse(result.body);
      } catch (e) {
        throw fail('UPSTREAM_CHANGED', url.split('/')[2] + ' 返回了无法解析的数据');
      }
    });
  }

  function formQuery(map) {
    var parts = [];
    for (var key in map) {
      if (!Object.prototype.hasOwnProperty.call(map, key)) continue;
      if (map[key] === undefined || map[key] === null || map[key] === '') continue;
      parts.push(encodeURIComponent(key) + '=' + encodeURIComponent(map[key]));
    }
    return parts.length ? '?' + parts.join('&') : '';
  }

  function tmdb(path, query) {
    var base = TMDB_API + path + formQuery(query);
    return httpJson(base + (base.indexOf('?') >= 0 ? '&' : '?') + 'api_key=' + encodeURIComponent(tmdbKey()));
  }

  // ------------------------------------------------------------------ 片名归一
  // 繁→简 + 常见异体（祕/秘、裏/里 这类会让片名直接对不上）；只用于比较。
  var VARIANT_PAIRS = ["擊击", "進进", "龍龙", "劍剑", "戰战", "學学", "園园", "貓猫", "戀恋", "愛爱", "時时", "間间", "頭头", "們们", "說说", "劇剧", "場场", "鬥斗", "靈灵", "獸兽", "島岛", "夢梦", "藥药", "銀银", "車车", "軍军", "隊队", "門门", "開开", "關关", "麼么", "樣样", "這这", "來来", "對对", "無无", "與与", "為为", "業业", "樂乐", "從从", "會会", "還还", "讓让", "記记", "憶忆", "風风", "雲云", "電电", "話话", "誰谁", "殺杀", "復复", "興兴", "傳传", "讀读", "書书", "寫写", "體体", "點点", "兩两", "幾几", "內内", "別别", "則则", "剛刚", "動动", "勝胜", "勢势", "區区", "醫医", "華华", "萬万", "葉叶", "藝艺", "處处", "號号", "蟲虫", "術术", "補补", "裝装", "見见", "觀观", "規规", "視视", "覺觉", "訂订", "計计", "訓训", "設设", "試试", "詩诗", "該该", "認认", "語语", "誠诚", "誤误", "請请", "諾诺", "課课", "調调", "談谈", "論论", "證证", "護护", "變变", "贊赞", "貝贝", "負负", "財财", "貨货", "販贩", "責责", "貴贵", "買买", "費费", "資资", "賽赛", "趕赶", "軌轨", "轉转", "輪轮", "農农", "遠远", "選选", "遺遗", "郵邮", "鄉乡", "釋释", "鑑鉴", "長长", "閃闪", "閉闭", "閒闲", "問问", "陣阵", "陰阴", "陸陆", "陽阳", "隨随", "險险", "隱隐", "雙双", "雜杂", "難难", "霧雾", "靜静", "響响", "頁页", "頂顶", "項项", "順顺", "須须", "預预", "頓顿", "領领", "頻频", "顆颗", "題题", "願愿", "類类", "顯显", "飛飞", "養养", "餘余", "馬马", "驗验", "髮发", "魚鱼", "鳥鸟", "麗丽", "黃黄", "齊齐", "齒齿", "齡龄", "麵面", "祕秘", "裡里", "裏里", "週周", "臺台", "佈布", "佔占", "傢家", "峯峰", "綫线", "鷄鸡", "敎教", "於于", "祇只", "牠它", "啟启", "兇凶", "嚮向", "囪囱", "喫吃", "夥伙", "衆众", "跡迹", "鵰雕", "滅灭", "彈弹", "鏈链", "鍊炼", "邊边", "個个", "櫻樱", "歸归", "蓮莲", "網网", "緣缘", "給给", "絕绝", "續续", "織织", "繪绘", "聲声", "華华"];
  var VARIANT_MAP = null;

  function fold(text) {
    if (!VARIANT_MAP) {
      VARIANT_MAP = {};
      for (var i = 0; i < VARIANT_PAIRS.length; i++) {
        var pair = VARIANT_PAIRS[i];
        if (pair.length === 2) VARIANT_MAP[pair.charAt(0)] = pair.charAt(1);
      }
    }
    var value = String(text || ''), out = '';
    for (var j = 0; j < value.length; j++) {
      var ch = value.charAt(j);
      out += VARIANT_MAP[ch] || ch;
    }
    return out;
  }

  function norm(value) {
    return fold(String(value || '')).toLowerCase().replace(/[\s\u3000]+/g, '')
      .replace(/[：:·・,，.。!！?？'"“”‘’\-—_()（）\[\]【】/]/g, '');
  }

  function baseTitle(name) {
    return String(name || '')
      .replace(/第\s*[0-9一二三四五六七八九十]+\s*[季期部]/g, ' ')
      .replace(/\bS\s*\d{1,2}\b/gi, ' ')
      .replace(/\b\d{1,2}(?:st|nd|rd|th)\s*Season\b/gi, ' ')
      .replace(/Season\s*\d{1,2}/gi, ' ')
      .replace(/[\[【(（][^\]】)）]{0,24}[\]】)）]/g, ' ');
  }

  var CN_DIGITS = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };

  function chineseNumber(text) {
    if (!text) return null;
    if (text.length === 1) return CN_DIGITS[text] || null;
    var parts = text.split('十');
    if (parts.length !== 2) return null;
    var tens = parts[0] ? (CN_DIGITS[parts[0]] || 0) : 1;
    var ones = parts[1] ? (CN_DIGITS[parts[1]] || 0) : 0;
    return tens * 10 + ones;
  }

  /**
   * 从标题里取出「季标记」。
   *   { kind: 'number', num: 2 }           第2季 / 第二季 / S2 / Season 2 / 2nd Season
   *   { kind: 'text', text: 'finals...' }  Final Season / 完結篇 这类非数字后缀
   *   { kind: 'none' }                     没有季标记
   */
  function seasonMarker(title) {
    var text = String(title || '');
    var m = /第\s*(\d{1,2})\s*[季期部]/.exec(text);
    if (m) return { kind: 'number', num: Number(m[1]) };
    m = /第\s*([一二三四五六七八九十]{1,3})\s*[季期部]/.exec(text);
    if (m) {
      var num = chineseNumber(m[1]);
      if (num) return { kind: 'number', num: num };
    }
    m = /\bS\s*0*(\d{1,2})\b/.exec(text);
    if (m) return { kind: 'number', num: Number(m[1]) };
    m = /\b(\d{1,2})(?:st|nd|rd|th)\s*Season\b/i.exec(text);
    if (m) return { kind: 'number', num: Number(m[1]) };
    m = /\bSeason\s*(\d{1,2})\b/i.exec(text);
    if (m) return { kind: 'number', num: Number(m[1]) };
    var special = /final\s*season|完結篇|最终季|最終季|完结篇|the\s*final|ova|oad|特別篇|特别篇|剧场版|劇場版/i.exec(text);
    if (special) return { kind: 'text', text: norm(special[0]) };
    return { kind: 'none' };
  }

  function pushTitle(list, seen, value, rank) {
    var text = String(value || '').trim();
    if (text.length < 2 || seen[text]) return;
    seen[text] = true;
    list.push({ text: text, rank: rank });
  }

  function tmdbTitles(data, isMovie) {
    var titles = [], seen = {};
    pushTitle(titles, seen, isMovie ? data.title : data.name, 1);
    pushTitle(titles, seen, isMovie ? data.original_title : data.original_name, 1);
    var translations = (data.translations && data.translations.translations) || [];
    for (var i = 0; i < TMDB_LANGUAGES.length; i++) {
      var want = TMDB_LANGUAGES[i].split(' ');
      for (var t = 0; t < translations.length; t++) {
        var entry = translations[t];
        if (entry.iso_639_1 !== want[0]) continue;
        if (want[1] && entry.iso_3166_1 !== want[1]) continue;
        pushTitle(titles, seen, entry.data && (entry.data.title || entry.data.name), 2);
      }
    }
    var alts = (data.alternative_titles && (data.alternative_titles.titles || data.alternative_titles.results)) || [];
    for (var a = 0; a < alts.length; a++) {
      if (TMDB_REGIONS.test(String(alts[a].iso_3166_1 || ''))) pushTitle(titles, seen, alts[a].title, 3);
    }
    return titles;
  }

  // ------------------------------------------------------------------ 严格匹配
  function seasonName(data, season) {
    var list = (data && data.seasons) || [];
    for (var i = 0; i < list.length; i++) {
      if (Number(list[i].season_number) === Number(season)) return String(list[i].name || '');
    }
    return '';
  }

  /** 站点条目与期望季是否严格一致 */
  function seasonAgrees(siteTitle, data, season, isMovie) {
    if (isMovie) return true;
    var want = Number(season) >= 0 ? Number(season) : 1;
    var marker = seasonMarker(siteTitle);
    if (want <= 1) {
      // 第 1 季：站点标题不能带别的季号，也不能是 Final Season 之类的特别季
      return marker.kind === 'none' || (marker.kind === 'number' && marker.num === 1);
    }
    if (marker.kind === 'number') return marker.num === want;
    if (marker.kind === 'text') {
      var name = norm(baseTitle(seasonName(data, want)));
      return !!name && (marker.text.indexOf(name) >= 0 || name.indexOf(marker.text) >= 0);
    }
    return false;
  }

  function pickEntry(cards, titles, data, season, isMovie) {
    var best = null;
    for (var i = 0; i < cards.length; i++) {
      var card = cards[i];
      var cardKey = norm(card.title), cardBase = norm(baseTitle(card.title));
      if (!cardKey) continue;
      var matched = false;
      for (var t = 0; t < titles.length; t++) {
        var key = norm(titles[t].text), base = norm(baseTitle(titles[t].text));
        if (!key) continue;
        if (cardKey === key || (cardBase && (cardBase === key || cardBase === base))) { matched = true; break; }
      }
      if (!matched) continue;
      if (!seasonAgrees(card.title, data, season, isMovie)) continue;
      // 同分时取集数更多的那个（合并放送的条目更像正片）
      var weight = Number(card.total_episodes) || 0;
      if (!best || weight > best.weight) best = { card: card, weight: weight };
    }
    return best ? best.card : null;
  }

  // ------------------------------------------------------------------ 站点链路
  function searchSite(title) {
    var url = CMS + '/public/search' + formQuery({ q: title, page: 1, per_page: PER_PAGE });
    return httpJson(url, { 'User-Agent': UA, Origin: SITE, Referer: SITE + '/' }).then(function (payload) {
      var data = (payload && payload.data) || {};
      var list = data.data || [];
      return list.map(function (row) {
        return {
          id: row.id,
          title: String(row.title || ''),
          total_episodes: Number(row.total_episodes) || 0,
          image: row.image_url || '',
          status: row.anime_status_name || '',
        };
      });
    });
  }

  function detail(postId) {
    return httpJson(CMS + '/public/posts/' + encodeURIComponent(postId), { 'User-Agent': UA, Origin: SITE, Referer: SITE + '/' })
      .then(function (payload) {
        var post = (payload && payload.data && payload.data.post) || {};
        var sn = post.snvideo || {};
        return {
          id: Number(post.id) || Number(postId),
          title: String(post.title || ''),
          start: sn.start_episode == null ? null : String(sn.start_episode),
          end: sn.end_episode == null ? null : String(sn.end_episode),
          about: String(post.about || ''),
        };
      });
  }

  function videoUrl(postId, episode) {
    return httpJson(CMS + '/public/video-url', {
      'User-Agent': UA,
      Origin: SITE,
      Referer: SITE + '/',
      'Content-Type': 'application/json',
    }, { method: 'POST', body: JSON.stringify({ post_id: postId, episode: String(episode), token: null }) })
      .then(function (payload) {
        var url = payload && payload.data && payload.data.url;
        if (!url) throw fail('UPSTREAM_CHANGED', 'video-url 没有返回播放器地址');
        return url;
      });
  }

  /** 「影片載入中」页里 1.5 秒后跳转的 forward 地址 */
  function forwardFrom(html) {
    var m = /window\.location\.href\s*=\s*"([^"]+)"/.exec(String(html || ''));
    if (!m) throw fail('UPSTREAM_CHANGED', '播放器页没有跳转地址');
    return m[1].replace(/\\u0026/gi, '&').replace(/\\\//g, '/');
  }

  /** DPlayer 页里的 window.PLAYER_CONFIG.url 列表 */
  function playerUrls(html) {
    var source = String(html || '');
    var at = source.indexOf('PLAYER_CONFIG');
    if (at < 0) throw fail('UPSTREAM_CHANGED', '播放器页没有 PLAYER_CONFIG');
    var slice = source.slice(at, at + 40000);
    var urls = [], seen = {}, m, re = /"(https:\/\/[^"]+)"/g;
    while ((m = re.exec(slice))) {
      var url = m[1];
      if (!/\/video\?/.test(url) || seen[url]) continue;
      seen[url] = true;
      urls.push(url.replace(/\\\//g, '/'));
    }
    if (!urls.length) throw fail('UPSTREAM_CHANGED', 'PLAYER_CONFIG 里没有媒体地址');
    return urls;
  }

  function clampEpisode(info, episode) {
    var numbers = [];
    if (info.start && /^\d+$/.test(info.start)) numbers.push(Number(info.start));
    if (info.end && /^\d+$/.test(info.end)) numbers.push(Number(info.end));
    var start = numbers.length ? Math.min.apply(null, numbers) : 1;
    var end = numbers.length ? Math.max.apply(null, numbers) : null;
    var wanted = Number(episode);
    if (!(wanted >= 1)) return null;
    if (end && wanted > end) return null;
    if (start > 1 && wanted < start) return null;
    return String(wanted);
  }

  // ------------------------------------------------------------------ 入口
  function getStreams(tmdbId, mediaType, season, episode) {
    var started = Date.now();
    var id = String(tmdbId == null ? '' : tmdbId).trim().replace(/^(tmdb|movie|series):/i, '').split(':')[0];
    var type = String(mediaType || '').toLowerCase();
    var isMovie = type === 'movie';
    if (!/^\d+$/.test(id)) {
      emit('warn', '只支持数字 TMDB ID（收到 ' + (id || '空') + '）');
      return Promise.resolve([]);
    }
    if (!tmdbKey()) {
      emit('warn', 'HOST_UNSUPPORTED 宿主没有提供 TMDB_API_KEY');
      return Promise.resolve([]);
    }
    var path = (isMovie ? '/movie/' : '/tv/') + id;
    var wantedSeason = isMovie ? null : (Number(season) >= 0 ? Number(season) : 1);
    var wantedEpisode = isMovie ? 1 : (Number(episode) >= 1 ? Number(episode) : 1);

    return tmdb(path, { language: 'zh-TW', append_to_response: 'translations,alternative_titles' })
      .catch(function (error) {
        if (error.code === 'NOT_FOUND') throw error;
        return tmdb(path, { language: 'zh-TW' });
      })
      .then(function (data) {
        var titles = tmdbTitles(data, isMovie);
        if (!titles.length) throw fail('NOT_FOUND', 'TMDB 没有这部作品的片名');
        emit('log', 'v' + VERSION + ' id=' + id + ' ' + (isMovie ? 'movie' : 'S' + wantedSeason + 'E' + wantedEpisode)
          + ' 片名 ' + titles.slice(0, 3).map(function (t) { return t.text; }).join(' / '));

        // 严格模式：先试 TMDB 的完整片名，再试去掉季后缀的基础片名
        var queue = [], seen = {};
        titles.forEach(function (t) {
          var full = String(t.text || '').trim();
          var base = baseTitle(full).trim();
          [full, base].forEach(function (candidate) {
            if (candidate.length < 2 || seen[candidate]) return;
            seen[candidate] = true;
            queue.push(candidate);
          });
        });
        queue = queue.slice(0, MAX_TITLES * 2);

        var step = function (index) {
          if (index >= queue.length) return Promise.resolve(null);
          if (Date.now() - started > DEADLINE_MS) return Promise.resolve(null);
          return searchSite(queue[index]).then(function (cards) {
            if (!cards.length) return step(index + 1);
            var card = pickEntry(cards, titles, data, wantedSeason, isMovie);
            if (!card) {
              emit('log', '「' + queue[index] + '」' + cards.length + ' 条候选没有严格匹配的季');
              return step(index + 1);
            }
            return detail(card.id).then(function (info) {
              var siteEpisode = isMovie ? '1' : clampEpisode(info, wantedEpisode);
              if (!siteEpisode) {
                emit('warn', '「' + info.title + '」集数范围 ' + (info.start || '?') + '-' + (info.end || '?') + '，没有第 ' + wantedEpisode + ' 集');
                return step(index + 1);
              }
              return videoUrl(info.id, siteEpisode).then(function (player) {
                return httpText(player, { 'User-Agent': UA, Referer: SITE + '/' }).then(function (page) {
                  if (!page.ok) throw fail('UPSTREAM_ERROR', '播放器页 ' + page.status);
                  var forward = forwardFrom(page.body);
                  return httpText(forward, { 'User-Agent': UA, Referer: SITE + '/' }).then(function (player2) {
                    if (!player2.ok) throw fail('UPSTREAM_ERROR', 'forward ' + player2.status);
                    return playerUrls(player2.body);
                  });
                });
              }).then(function (urls) {
                var streams = [];
                for (var i = 0; i < urls.length && i < 3; i++) {
                  streams.push({
                    name: '星夜動漫 · ' + (i === 0 ? '主線' : '備用 ' + i),
                    title: info.title + (isMovie ? '' : ' 第 ' + siteEpisode + ' 集'),
                    url: urls[i],
                    quality: 'HD',
                    type: 'mp4',
                    language: 'zh',
                    headers: { 'User-Agent': UA, Referer: SITE + '/' },
                  });
                }
                emit('log', '命中「' + info.title + '」第 ' + siteEpisode + ' 集 → ' + urls.length + ' 条线路');
                return streams;
              });
            });
          }).catch(function (error) {
            emit('warn', queue[index] + ': ' + (error.code || '') + ' ' + error.message);
            return step(index + 1);
          });
        };

        return step(0).then(function (streams) {
          if (!streams || !streams.length) {
            emit('warn', '没有严格匹配到可播放的线路');
            return [];
          }
          return streams;
        });
      })
      .catch(function (error) {
        emit('error', error.code + ': ' + error.message);
        return [];
      });
  }

  module.exports = { getStreams: getStreams };
  module.exports.internals = {
    version: VERSION,
    fold: fold,
    norm: norm,
    baseTitle: baseTitle,
    seasonMarker: seasonMarker,
    seasonAgrees: seasonAgrees,
    pickEntry: pickEntry,
    forwardFrom: forwardFrom,
    playerUrls: playerUrls,
    clampEpisode: clampEpisode,
    tmdbTitles: tmdbTitles,
  };
})();
