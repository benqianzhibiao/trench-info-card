importScripts('config.js');

const CACHE_TTL_MS = 10 * 60 * 1000;
const MAX_CACHE_SIZE = 160;
const MAX_HTML_BYTES = 450 * 1024;
const FETCH_TIMEOUT_MS = 7500;

const previewCache = new Map();

chrome.runtime.onInstalled.addListener(async () => {
  const existing = await chrome.storage.local.get('settings');
  const merged = {
    ...self.TRENCH_CONFIG.DEFAULT_SETTINGS,
    ...(existing.settings || {}),
    enabledPlatforms: {
      ...self.TRENCH_CONFIG.DEFAULT_ENABLED_PLATFORMS,
      ...((existing.settings && existing.settings.enabledPlatforms) || {}),
    },
  };
  await chrome.storage.local.set({ settings: merged });
});

function setCache(url, data) {
  if (previewCache.size >= MAX_CACHE_SIZE) {
    const oldestKey = previewCache.keys().next().value;
    previewCache.delete(oldestKey);
  }
  previewCache.set(url, { data, ts: Date.now() });
}

function getCache(url) {
  const entry = previewCache.get(url);
  if (!entry) return null;
  if (Date.now() - entry.ts > CACHE_TTL_MS) {
    previewCache.delete(url);
    return null;
  }
  return entry.data;
}

function decodeHtmlEntities(str) {
  if (!str) return '';
  return str
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&nbsp;/gi, ' ')
    .replace(/&#(\d+);/g, (_, num) => String.fromCharCode(Number(num)))
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
}

function stripHtml(html) {
  if (!html) return '';
  return decodeHtmlEntities(
    html
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/p>/gi, '\n')
      .replace(/<[^>]+>/g, '')
  )
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function resolveUrl(candidate, base) {
  if (!candidate) return '';
  const cleaned = decodeHtmlEntities(String(candidate).trim()).replace(/^\/\//, 'https://');
  if (!cleaned || cleaned.startsWith('javascript:') || cleaned.startsWith('data:')) return '';
  try {
    return new URL(cleaned, base).href;
  } catch {
    return '';
  }
}

function formatDateFromUnix(sec) {
  const n = Number(sec);
  if (!Number.isFinite(n) || n <= 0) return '';
  const d = new Date(n * 1000);
  const pad = (v) => String(v).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function formatCompactNum(num) {
  const n = Number(num);
  if (!Number.isFinite(n) || n < 0) return '';
  if (n >= 10000) return `${(n / 10000).toFixed(1)}w`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

function extractMeta(html, keys) {
  for (const key of keys) {
    const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re1 = new RegExp(
      `<meta[^>]+(?:property|name)=["']${escaped}["'][^>]+content=["']([^"']+)["']`,
      'i'
    );
    const m1 = html.match(re1);
    if (m1 && m1[1]) return decodeHtmlEntities(m1[1].trim());

    const re2 = new RegExp(
      `<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']${escaped}["']`,
      'i'
    );
    const m2 = html.match(re2);
    if (m2 && m2[1]) return decodeHtmlEntities(m2[1].trim());
  }
  return '';
}

function extractTitle(html) {
  const m = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  return m && m[1] ? decodeHtmlEntities(m[1].replace(/\s+/g, ' ').trim()) : '';
}

async function fetchWithTimeout(url, options = {}, timeoutMs = FETCH_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      redirect: 'follow',
      credentials: 'include',
      ...options,
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

async function readPartialText(response, maxBytes = MAX_HTML_BYTES) {
  if (!response.body || !response.body.getReader) {
    const text = await response.text();
    return text.slice(0, maxBytes);
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: false });
  let received = 0;
  let out = '';
  try {
    while (received < maxBytes) {
      const { done, value } = await reader.read();
      if (done) break;
      received += value.byteLength;
      out += decoder.decode(value, { stream: true });
    }
  } finally {
    try {
      await reader.cancel();
    } catch {
      // ignore
    }
  }
  return out;
}

function detectStreamType(videoUrl) {
  if (!videoUrl) return 'native';
  return /\.m3u8(\?|$)/i.test(videoUrl) || /mpegurl/i.test(videoUrl) ? 'hls' : 'native';
}

function isShortlinkHost(hostname) {
  const h = self.TRENCH_CONFIG.normalizeDomain(hostname);
  return ['t.co', 't.cn', 'xhslink.com', 'v.douyin.com'].includes(h);
}

/* =========================================================================
   1. 推特 / X 解析器 (FxTwitter API + Twitter Syndication fallback)
   ========================================================================= */
async function parseTwitter(urlStr, plat) {
  const u = new URL(urlStr);
  const segs = u.pathname.split('/').filter(Boolean);
  const statusIdx = segs.findIndex((s) => s.toLowerCase() === 'status' || s.toLowerCase() === 'statuses');

  // Case A: Tweet / Status URL (supports full text, images, AND direct MP4 video!)
  if (statusIdx >= 0 && segs[statusIdx + 1] && /^\d+$/.test(segs[statusIdx + 1])) {
    const tweetId = segs[statusIdx + 1];
    const user = statusIdx > 0 ? segs[statusIdx - 1] : 'i';

    try {
      const res = await fetchWithTimeout(`https://api.fxtwitter.com/${encodeURIComponent(user)}/status/${tweetId}`, {
        credentials: 'omit',
        headers: { Accept: 'application/json' },
      });
      if (res.ok) {
        const json = await res.json();
        const t = json && json.tweet;
        if (t) {
          const videos = (t.media && t.media.videos) || [];
          const photos = ((t.media && t.media.photos) || []).map((p) => p.url).filter(Boolean);
          const firstVideo = videos[0];
          const videoUrl = firstVideo && firstVideo.url ? firstVideo.url : '';

          const statsParts = [];
          if (t.likes != null) statsParts.push(`♥ ${formatCompactNum(t.likes)}`);
          if (t.retweets != null) statsParts.push(`↻ ${formatCompactNum(t.retweets)}`);
          if (t.views != null) statsParts.push(`👁 ${formatCompactNum(t.views)}`);

          return {
            platform: plat.id,
            platformLabel: plat.label,
            platformAccent: plat.accent,
            kind: videoUrl ? 'video' : photos.length ? 'post' : 'post',
            streamType: detectStreamType(videoUrl),
            videoUrl: videoUrl || undefined,
            poster: (firstVideo && firstVideo.thumbnail_url) || photos[0] || '',
            images: photos.slice(0, 4),
            author: t.author ? `${t.author.name} (@${t.author.screen_name})` : `@${user}`,
            avatar: (t.author && t.author.avatar_url) || '',
            meta: statsParts.join(' · '),
            title: t.text ? t.text.slice(0, 260) : `推文 #${tweetId}`,
            description: t.quote && t.quote.text ? `引用 @${t.quote.author?.screen_name || ''}: ${t.quote.text.slice(0, 120)}` : '',
            siteName: 'X / Twitter',
            domain: 'x.com',
            url: urlStr,
          };
        }
      }
    } catch {
      // fall through to syndication
    }

    // Fallback: Twitter official public syndication JSON
    try {
      const synRes = await fetchWithTimeout(
        `https://cdn.syndication.twimg.com/tweet-result?id=${tweetId}&lang=zh-cn&token=4`,
        { credentials: 'omit', headers: { Accept: 'application/json' } }
      );
      if (synRes.ok) {
        const t = await synRes.json();
        if (t && t.text) {
          let videoUrl = '';
          let poster = '';
          const photos = [];
          const mediaList = t.mediaDetails || [];
          for (const m of mediaList) {
            if (m.video_info && Array.isArray(m.video_info.variants)) {
              const mp4s = m.video_info.variants
                .filter((v) => v.content_type === 'video/mp4' && v.url)
                .sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0));
              if (mp4s[0]) {
                videoUrl = mp4s[0].url;
                poster = m.media_url_https || '';
              }
            } else if (m.media_url_https) {
              photos.push(m.media_url_https);
            }
          }
          return {
            platform: plat.id,
            platformLabel: plat.label,
            platformAccent: plat.accent,
            kind: videoUrl ? 'video' : 'post',
            streamType: detectStreamType(videoUrl),
            videoUrl: videoUrl || undefined,
            poster: poster || photos[0] || '',
            images: photos.slice(0, 4),
            author: t.user ? `${t.user.name} (@${t.user.screen_name})` : `@${user}`,
            avatar: (t.user && t.user.profile_image_url_https) || '',
            meta: t.favorite_count != null ? `♥ ${formatCompactNum(t.favorite_count)}` : '',
            title: t.text.slice(0, 260),
            description: '',
            siteName: 'X / Twitter',
            domain: 'x.com',
            url: urlStr,
          };
        }
      }
    } catch {
      // ignore
    }
  }

  // Case B: X Search URL (x.com/search?q=...)
  if (segs[0] && segs[0].toLowerCase() === 'search') {
    const q = u.searchParams.get('q') || '';
    return {
      platform: plat.id,
      platformLabel: plat.label,
      platformAccent: plat.accent,
      kind: 'post',
      author: 'X / Twitter 搜索',
      title: q ? `搜索：${q}` : 'X / Twitter 搜索页',
      description: '代币官网指向推特实时搜索词，点击右上角查看最新动态流。',
      siteName: 'X / Twitter',
      domain: 'x.com',
      url: urlStr,
    };
  }

  // Case C: X Profile URL (x.com/{username})
  if (segs.length >= 1) {
    const handle = segs[0].replace(/^@/, '');
    try {
      const res = await fetchWithTimeout(`https://api.fxtwitter.com/${encodeURIComponent(handle)}`, {
        credentials: 'omit',
        headers: { Accept: 'application/json' },
      });
      if (res.ok) {
        const json = await res.json();
        const user = json && json.user;
        if (user) {
          const metaParts = [];
          if (user.followers != null) metaParts.push(`${formatCompactNum(user.followers)} 关注者`);
          if (user.tweets != null) metaParts.push(`${formatCompactNum(user.tweets)} 推文`);
          return {
            platform: plat.id,
            platformLabel: plat.label,
            platformAccent: plat.accent,
            kind: 'post',
            images: user.banner_url ? [user.banner_url] : [],
            author: `${user.name} (@${user.screen_name})`,
            avatar: user.avatar_url || '',
            meta: metaParts.join(' · '),
            title: `${user.name} (@${user.screen_name})`,
            description: user.description || 'X / Twitter 个人主页',
            siteName: 'X / Twitter',
            domain: 'x.com',
            url: urlStr,
          };
        }
      }
    } catch {
      // ignore
    }
  }

  return {
    platform: plat.id,
    platformLabel: plat.label,
    platformAccent: plat.accent,
    kind: 'post',
    title: `X / Twitter 链接`,
    description: '未能拉取该推文/主页内容，点击右上角在新标签页打开查看。',
    siteName: 'X / Twitter',
    domain: 'x.com',
    url: urlStr,
  };
}

/* =========================================================================
   2. 微博 解析器 (热搜话题 s.weibo.com + 单条微博 + 用户主页)
   ========================================================================= */
function extractWeiboSearchQuery(urlStr) {
  const u = new URL(urlStr);
  const host = u.hostname.toLowerCase();
  // https://s.weibo.com/weibo?q=%23话题%23 or /weibo/关键词
  if (host === 's.weibo.com') {
    const q = u.searchParams.get('q');
    if (q) return q.trim();
    const m = u.pathname.match(/^\/(?:weibo|realtime|hot|video)\/([^/]+)/i);
    if (m && m[1]) {
      try {
        return decodeURIComponent(decodeURIComponent(m[1])).trim();
      } catch {
        return decodeURIComponent(m[1]).trim();
      }
    }
  }
  // https://m.weibo.cn/search?containerid=100103type=1&q=...
  if (u.pathname.startsWith('/search')) {
    const cid = u.searchParams.get('containerid') || '';
    const m = cid.match(/(?:^|&)q=([^&]+)/);
    if (m && m[1]) return decodeURIComponent(m[1]).trim();
    const q = u.searchParams.get('q');
    if (q) return q.trim();
  }
  return '';
}

function findFirstMblogInCards(cards) {
  if (!Array.isArray(cards)) return null;
  for (const card of cards) {
    if (card && card.mblog) return card.mblog;
    if (card && Array.isArray(card.card_group)) {
      for (const sub of card.card_group) {
        if (sub && sub.mblog) return sub.mblog;
      }
    }
  }
  return null;
}

function extractTopicSummaryFromCards(cards) {
  if (!Array.isArray(cards)) return '';
  for (const card of cards) {
    if (card && card.desc1) {
      return [card.desc1, card.desc2].filter(Boolean).join(' · ');
    }
    if (card && Array.isArray(card.card_group)) {
      for (const sub of card.card_group) {
        if (sub && sub.desc1) {
          return [sub.desc1, sub.desc2].filter(Boolean).join(' · ');
        }
      }
    }
  }
  return '';
}

async function parseWeiboSearch(query, urlStr, plat) {
  // 1. Primary: m.weibo.cn mobile search JSON API (returns topic stats + top hot post + video!)
  try {
    const containerid = encodeURIComponent(`100103type=1&q=${query}`);
    const apiUrl = `https://m.weibo.cn/api/container/getIndex?containerid=${containerid}&page_type=searchall`;
    const res = await fetchWithTimeout(apiUrl, {
      headers: {
        Accept: 'application/json, text/plain, */*',
        'X-Requested-With': 'XMLHttpRequest',
      },
    });
    if (res.ok) {
      const json = await res.json();
      const cards = json && json.data && json.data.cards;
      const topBlog = findFirstMblogInCards(cards);
      const topicStats = extractTopicSummaryFromCards(cards);

      if (topBlog) {
        const parsedTop = parseWeiboStatusObject(topBlog, urlStr, plat);
        const topSnippet = parsedTop.title || '';
        return {
          ...parsedTop,
          author: `${parsedTop.author} · 热门首条`,
          meta: topicStats || parsedTop.meta || '微博话题热搜',
          title: query,
          description: topSnippet,
          siteName: '微博话题',
          domain: 's.weibo.com',
          url: urlStr,
        };
      }
      if (topicStats) {
        return {
          platform: plat.id,
          platformLabel: plat.label,
          platformAccent: plat.accent,
          kind: 'post',
          author: '微博热搜话题',
          meta: topicStats,
          title: query,
          description: '已获取话题热度，点击右上角查看完整实时讨论流。',
          siteName: '微博话题',
          domain: 's.weibo.com',
          url: urlStr,
        };
      }
    }
  } catch {
    // fall through to SSR HTML parser
  }

  // 2. Fallback: fetch s.weibo.com HTML directly using user's existing Chrome session cookies
  try {
    const res = await fetchWithTimeout(
      urlStr,
      { headers: { Accept: 'text/html,application/xhtml+xml,*/*;q=0.8' } },
      3200
    );
    const html = await readPartialText(res, MAX_HTML_BYTES);

    // Extract topic stats (阅读 / 讨论) if present
    const totalMatch = html.match(/class=["'][^"']*total[^"']*["'][^>]*>([\s\S]{0,400})<\/div>/i);
    const topicMeta = totalMatch ? stripHtml(totalMatch[1]).replace(/\s+/g, ' ').slice(0, 60) : '';

    // Extract first feed post author & content
    const authorMatch = html.match(/nick-name=["']([^"']+)["']/i);
    const author = authorMatch ? decodeHtmlEntities(authorMatch[1]) : '微博热搜话题';

    const contentMatch =
      html.match(/node-type=["']feed_list_content_full["'][^>]*>([\s\S]{0,1800})<\/p>/i) ||
      html.match(/node-type=["']feed_list_content["'][^>]*>([\s\S]{0,1800})<\/p>/i);
    const postText = contentMatch ? stripHtml(contentMatch[1]).replace(/收起[a-z]?$/i, '').trim() : '';

    // Extract first image from media piclist if present
    const imgMatch = html.match(/https?:\/\/wx\d\.sinaimg\.cn\/(?:orj360|mw690|bmiddle|large)\/[^"'\\\s]+/i);
    const firstImg = imgMatch ? imgMatch[0] : '';

    if (postText || topicMeta) {
      return {
        platform: plat.id,
        platformLabel: plat.label,
        platformAccent: plat.accent,
        kind: 'post',
        images: firstImg ? [firstImg] : [],
        author: postText ? `${author} · 热门首条` : author,
        meta: topicMeta || '微博话题',
        title: query,
        description: postText || '点击右上角查看该话题下的实时讨论。',
        siteName: '微博话题',
        domain: 's.weibo.com',
        url: urlStr,
      };
    }
  } catch {
    // fall through
  }

  // 3. Worst-case clean display: always show the decoded hashtag/query clearly!
  return {
    platform: plat.id,
    platformLabel: plat.label,
    platformAccent: plat.accent,
    kind: 'post',
    author: '微博话题搜索',
    title: query,
    description: '微博搜索页当前需要登录态（在当前 Chrome 登录一次 weibo.com 后刷新即可直接预览热门帖子与视频），也可点击右上角打开。',
    siteName: '微博搜索',
    domain: 's.weibo.com',
    url: urlStr,
  };
}

async function parseWeiboProfile(uid, urlStr, plat) {
  try {
    const res = await fetchWithTimeout(
      `https://m.weibo.cn/api/container/getIndex?type=uid&value=${encodeURIComponent(uid)}`,
      { headers: { Accept: 'application/json', 'X-Requested-With': 'XMLHttpRequest' } }
    );
    if (res.ok) {
      const json = await res.json();
      const user = json && json.data && json.data.userInfo;
      if (user) {
        const metaParts = [];
        if (user.followers_count_str || user.followers_count) {
          metaParts.push(`粉丝 ${user.followers_count_str || formatCompactNum(user.followers_count)}`);
        }
        if (user.statuses_count) metaParts.push(`微博 ${formatCompactNum(user.statuses_count)}`);
        return {
          platform: plat.id,
          platformLabel: plat.label,
          platformAccent: plat.accent,
          kind: 'post',
          author: user.screen_name || `微博用户 ${uid}`,
          avatar: resolveUrl(user.avatar_hd || user.profile_image_url || '', 'https://weibo.com/'),
          meta: metaParts.join(' · '),
          title: user.screen_name || `微博用户 ${uid}`,
          description: user.description || user.verified_reason || '微博个人主页',
          siteName: '微博主页',
          domain: 'weibo.com',
          url: urlStr,
        };
      }
    }
  } catch {
    // ignore
  }
  return null;
}

function extractWeiboId(urlStr) {
  const u = new URL(urlStr);
  const segs = u.pathname.split('/').filter(Boolean);
  if ((segs[0] === 'status' || segs[0] === 'detail') && segs[1]) {
    return segs[1];
  }
  if (segs.length >= 2 && /^\d+$/.test(segs[0]) && /^[A-Za-z0-9]+$/.test(segs[1])) {
    return segs[1];
  }
  return u.searchParams.get('id') || u.searchParams.get('mid') || '';
}

function parseWeiboStatusObject(st, urlStr, plat) {
  const text = stripHtml(st.text_raw || st.text || '');
  const user = st.user || {};
  const author = user.screen_name || '微博用户';
  const avatar = resolveUrl(user.avatar_hd || user.profile_image_url || '', 'https://weibo.com/');

  const photos = [];
  if (Array.isArray(st.pics)) {
    for (const p of st.pics) {
      const picUrl = (p.large && p.large.url) || p.url;
      if (picUrl) photos.push(resolveUrl(picUrl, 'https://weibo.com/'));
    }
  } else if (st.pic_infos && typeof st.pic_infos === 'object') {
    for (const key of Object.keys(st.pic_infos)) {
      const info = st.pic_infos[key];
      const picUrl =
        (info.large && info.large.url) ||
        (info.original && info.original.url) ||
        (info.bmiddle && info.bmiddle.url);
      if (picUrl) photos.push(resolveUrl(picUrl, 'https://weibo.com/'));
    }
  }

  const videoUrls = [];
  const addWeiboVid = (raw) => {
    const resolved = forceHttps(resolveUrl(raw, 'https://weibo.com/'));
    if (resolved && !videoUrls.includes(resolved)) videoUrls.push(resolved);
  };
  let poster = '';
  const pi = st.page_info;
  if (pi && (pi.type === 'video' || pi.media_info)) {
    const mi = pi.media_info || {};
    const urls = pi.urls || {};
    [
      mi.stream_url_hd,
      mi.mp4_720p_mp4,
      mi.mp4_hd_url,
      mi.stream_url,
      mi.mp4_sd_url,
      urls.mp4_720p_mp4,
      urls.mp4_hd_mp4,
      urls.mp4_ld_mp4,
    ].forEach(addWeiboVid);
    poster = forceHttps(resolveUrl((pi.page_pic && pi.page_pic.url) || pi.page_pic || '', 'https://weibo.com/'));
  }
  const videoUrl = videoUrls[0] || '';

  const statsParts = [];
  if (st.attitudes_count != null) statsParts.push(`赞 ${formatCompactNum(st.attitudes_count)}`);
  if (st.comments_count != null) statsParts.push(`评 ${formatCompactNum(st.comments_count)}`);
  if (st.reposts_count != null) statsParts.push(`转 ${formatCompactNum(st.reposts_count)}`);

  return {
    platform: plat.id,
    platformLabel: plat.label,
    platformAccent: plat.accent,
    kind: videoUrl ? 'video' : 'post',
    streamType: detectStreamType(videoUrl),
    videoUrl: videoUrl || undefined,
    videoUrls: videoUrls.length ? videoUrls : undefined,
    poster: poster || photos[0] || '',
    images: photos.slice(0, 4),
    author,
    avatar,
    meta: statsParts.join(' · '),
    title: text ? text.slice(0, 260) : (pi && pi.page_title) || '微博内容',
    description: pi && pi.page_title && text ? pi.page_title : '',
    siteName: '微博',
    domain: 'weibo.com',
    url: urlStr,
  };
}

async function parseWeibo(urlStr, plat) {
  // 0. Handle Weibo Hot Search / Topic Search URLs (s.weibo.com/weibo?q=... or m.weibo.cn/search)
  const searchQuery = extractWeiboSearchQuery(urlStr);
  if (searchQuery) {
    return parseWeiboSearch(searchQuery, urlStr, plat);
  }

  // 0.5 Handle Weibo Profile URLs (weibo.com/u/{uid})
  const u = new URL(urlStr);
  const profileMatch = u.pathname.match(/^\/u\/(\d+)/);
  if (profileMatch && profileMatch[1]) {
    const prof = await parseWeiboProfile(profileMatch[1], urlStr, plat);
    if (prof) return prof;
  }

  const id = extractWeiboId(urlStr);

  if (id) {
    // 1. Try m.weibo.cn public JSON endpoint
    try {
      const res = await fetchWithTimeout(`https://m.weibo.cn/statuses/show?id=${encodeURIComponent(id)}`, {
        headers: {
          Accept: 'application/json, text/plain, */*',
          'X-Requested-With': 'XMLHttpRequest',
        },
      });
      if (res.ok) {
        const json = await res.json();
        if (json && json.ok === 1 && json.data) {
          return parseWeiboStatusObject(json.data, urlStr, plat);
        }
      }
    } catch {
      // fall through
    }

    // 2. Try weibo.com AJAX endpoint (leverages user's existing Weibo browser session if logged in)
    try {
      const res = await fetchWithTimeout(`https://weibo.com/ajax/statuses/show?id=${encodeURIComponent(id)}`, {
        headers: {
          Accept: 'application/json, text/plain, */*',
          'X-Requested-With': 'XMLHttpRequest',
        },
      });
      if (res.ok) {
        const json = await res.json();
        if (json && (json.text_raw || json.text)) {
          return parseWeiboStatusObject(json, urlStr, plat);
        }
      }
    } catch {
      // fall through
    }
  }

  // 3. Fallback: HTML OpenGraph extraction
  return parseGenericHtmlPlatform(urlStr, plat, '微博当前限制匿名预览（登录微博后可获得更完整解析），可点击右上角直接打开。');
}

/* =========================================================================
   3. 微信公众号 解析器 (mp.weixin.qq.com)
   ========================================================================= */
async function parseWechat(urlStr, plat) {
  try {
    const res = await fetchWithTimeout(
      urlStr,
      { headers: { Accept: 'text/html,application/xhtml+xml,*/*;q=0.8' } },
      3200
    );
    const finalUrl = res.url || urlStr;
    const html = await readPartialText(res, MAX_HTML_BYTES);

    const jsVar = (name) => {
      const m = html.match(new RegExp(`var\\s+${name}\\s*=\\s*["']([^"']+)["']`));
      return m && m[1] ? decodeHtmlEntities(m[1].replace(/\\x26/g, '&').trim()) : '';
    };

    const title =
      extractMeta(html, ['og:title', 'twitter:title']) ||
      jsVar('msg_title') ||
      extractTitle(html) ||
      '微信公众号文章';

    let description =
      extractMeta(html, ['og:description', 'twitter:description', 'description']) ||
      jsVar('msg_desc');

    if (!description) {
      const contentMatch = html.match(/id=["']js_content["'][^>]*>([\s\S]{0,4000})/i);
      if (contentMatch && contentMatch[1]) {
        description = stripHtml(contentMatch[1]).slice(0, 180);
      }
    }

    const nickMatch = html.match(/class=["'][^"']*profile_nickname[^"']*["'][^>]*>([\s\S]*?)<\/strong>/i);
    const author =
      (nickMatch && stripHtml(nickMatch[1])) ||
      jsVar('nickname') ||
      extractMeta(html, ['og:article:author']) ||
      '微信公众号';

    const image = resolveUrl(
      extractMeta(html, ['og:image', 'twitter:image']) || jsVar('msg_cdn_url'),
      finalUrl
    );
    const pubDate = formatDateFromUnix(jsVar('ct'));

    // Check if the WeChat article exposes a direct video URL
    const videoMatch = html.match(/https?:\/\/[^"'\\\s]+\.(?:mp4|m3u8)(?:\?[^"'\\\s]*)?/i);
    const videoUrl = videoMatch ? decodeHtmlEntities(videoMatch[0]) : '';

    return {
      platform: plat.id,
      platformLabel: plat.label,
      platformAccent: plat.accent,
      kind: videoUrl ? 'video' : 'post',
      streamType: detectStreamType(videoUrl),
      videoUrl: videoUrl || undefined,
      poster: image,
      images: image ? [image] : [],
      author,
      meta: pubDate,
      title,
      description,
      siteName: '微信公众号',
      domain: 'mp.weixin.qq.com',
      url: finalUrl,
    };
  } catch {
    return {
      platform: plat.id,
      platformLabel: plat.label,
      platformAccent: plat.accent,
      kind: 'post',
      title: '微信公众号文章',
      description: '文章加载超时，请点击右上角在新标签页打开。',
      siteName: '微信公众号',
      domain: 'mp.weixin.qq.com',
      url: urlStr,
    };
  }
}

function extractAllMeta(html, keys) {
  const results = [];
  const seen = new Set();
  for (const key of keys) {
    const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const patterns = [
      new RegExp(`<meta[^>]+(?:property|name)=["']${escaped}["'][^>]+content=["']([^"']+)["']`, 'gi'),
      new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']${escaped}["']`, 'gi'),
    ];
    for (const re of patterns) {
      let m;
      while ((m = re.exec(html)) !== null) {
        const val = m[1] ? decodeHtmlEntities(m[1].trim()) : '';
        if (val && !seen.has(val)) {
          seen.add(val);
          results.push(val);
        }
      }
    }
  }
  return results;
}

function forceHttps(urlStr) {
  if (!urlStr) return '';
  return urlStr.replace(/^http:\/\//i, 'https://');
}

/* =========================================================================
   4. 小红书 解析器 (xiaohongshu.com / xhslink.com)
   提取多图缩略图 (og:image 全量 + __INITIAL_STATE__ + HTML 图片兜底) 与视频流
   ========================================================================= */
function normalizeXhsImage(raw, baseUrl) {
  const resolved = resolveUrl(raw, baseUrl);
  if (!resolved) return '';
  // Upgrade http://sns-webpic...xhscdn.com -> https:// to prevent mixed-content blocking on HTTPS trading sites
  return forceHttps(resolved);
}

function isXhsBrandPlaceholder(urlStr) {
  if (!urlStr) return true;
  // Filter out Xiaohongshu default red-background logo / static FE placeholder banners
  if (
    /fe-platform|fe-static|picasso-static|sns-static|assets\.xhscdn|s\.xiaohongshu\.com|favicon|logo|avatar_default|default_cover|share_default|brand/i.test(
      urlStr
    )
  ) {
    return true;
  }
  // Common static CDN image used as default og:image when not a note photo (sns-webpic / sns-img / notes_pre_post)
  if (/fe-video-[a-z0-9-]+\.xhscdn\.com/i.test(urlStr) && !/\.mp4(\?|$)/i.test(urlStr)) {
    return true;
  }
  return false;
}

function isXhsRealNotePhoto(urlStr) {
  return /sns-webpic|sns-img|sns-na|notes_pre_post|spectrum|ci\.xiaohongshu\.com\/[0-9a-z]/i.test(urlStr);
}

async function parseXiaohongshu(urlStr, plat) {
  // Handle Xiaohongshu search URLs cleanly
  try {
    const u = new URL(urlStr);
    const kw = u.searchParams.get('keyword') || u.searchParams.get('q');
    if (u.pathname.includes('search') && kw) {
      return {
        platform: plat.id,
        platformLabel: plat.label,
        platformAccent: plat.accent,
        kind: 'post',
        author: '小红书搜索',
        title: `搜索：${kw}`,
        description: '代币官网指向小红书话题搜索页，点击右上角「▶ 小窗」或「打开 ↗」查看实时笔记。',
        siteName: '小红书搜索',
        domain: 'xiaohongshu.com',
        url: urlStr,
      };
    }
  } catch {
    // continue
  }

  try {
    const res = await fetchWithTimeout(
      urlStr,
      { headers: { Accept: 'text/html,application/xhtml+xml,*/*;q=0.8' } },
      4500
    );
    const finalUrl = res.url || urlStr;
    const html = await readPartialText(res, 750 * 1024);

    let title = extractMeta(html, ['og:title', 'twitter:title']) || extractTitle(html);
    let description = extractMeta(html, ['og:description', 'twitter:description', 'description']);
    let author = '';
    let avatar = '';
    const images = [];
    const pushImg = (raw) => {
      const u = normalizeXhsImage(raw, finalUrl);
      if (u && !images.includes(u) && !isXhsBrandPlaceholder(u)) {
        images.push(u);
      }
    };

    let videoUrl = forceHttps(
      resolveUrl(extractMeta(html, ['og:video:secure_url', 'og:video:url', 'og:video']), finalUrl)
    );
    let metaStr = '';

    // 1. Extract ALL og:image tags, excluding Xiaohongshu's default red brand banner
    const ogImgs = extractAllMeta(html, ['og:image', 'twitter:image'])
      .map((raw) => normalizeXhsImage(raw, finalUrl))
      .filter((u) => u && !isXhsBrandPlaceholder(u));
    const realOgImgs = ogImgs.filter(isXhsRealNotePhoto);
    for (const u of realOgImgs.length ? realOgImgs : ogImgs) {
      pushImg(u);
    }

    // 2. Parse SSR window.__INITIAL_STATE__ JSON (handles optional trailing semicolon & undefined values)
    const stateMatch = html.match(/window\.__INITIAL_STATE__\s*=\s*(\{[\s\S]*?\})\s*;?\s*<\/script>/i);
    if (stateMatch && stateMatch[1]) {
      try {
        const sanitized = stateMatch[1]
          .replace(/:\s*undefined\b/g, ':null')
          .replace(/([\[,]\s*)undefined\b/g, '$1null');
        const state = JSON.parse(sanitized);
        const noteMap = state && state.note && state.note.noteDetailMap;
        if (noteMap && typeof noteMap === 'object') {
          let note = null;
          for (const key of Object.keys(noteMap)) {
            const candidate = noteMap[key] && noteMap[key].note;
            if (candidate && (candidate.title || candidate.desc || (candidate.imageList && candidate.imageList.length))) {
              note = candidate;
              break;
            }
          }
          if (note) {
            if (note.title) title = note.title;
            if (note.desc) description = note.desc;
            if (note.user) {
              if (note.user.nickname) author = note.user.nickname;
              if (note.user.avatar) avatar = normalizeXhsImage(note.user.avatar, finalUrl);
            }

            if (Array.isArray(note.imageList) && note.imageList.length) {
              images.length = 0;
              for (const img of note.imageList.slice(0, 4)) {
                const infoUrl =
                  Array.isArray(img.infoList) && img.infoList.length
                    ? (img.infoList.find((x) => x.imageScene === 'WB_DFT') || img.infoList[0]).url
                    : '';
                pushImg(img.urlDefault || infoUrl || img.urlPre || img.url);
              }
            }

            // Extract direct H264 MP4 stream if note is a video
            const stream = note.video && note.video.media && note.video.media.stream;
            const h264 = stream && Array.isArray(stream.h264) ? stream.h264[0] : null;
            if (h264 && (h264.masterUrl || (h264.backupUrls && h264.backupUrls[0]))) {
              videoUrl = forceHttps(resolveUrl(h264.masterUrl || h264.backupUrls[0], finalUrl));
            } else if (note.video && note.video.consumer && note.video.consumer.originVideoKey) {
              videoUrl = `https://sns-video-bd.xhscdn.com/${note.video.consumer.originVideoKey}`;
            }

            const interact = note.interactInfo || {};
            const parts = [];
            if (interact.likedCount) parts.push(`赞 ${interact.likedCount}`);
            if (interact.collectedCount) parts.push(`藏 ${interact.collectedCount}`);
            if (interact.commentCount) parts.push(`评 ${interact.commentCount}`);
            metaStr = parts.join(' · ');
          }
        }
      } catch {
        // fall through to regex image fallback below
      }
    }

    // 3. Fallback: scan HTML directly for sns-webpic / ci.xiaohongshu.com note thumbnails
    if (images.length === 0) {
      const picRe = /https?:\\?\/\\?\/sns-webpic-[a-z0-9-]+\.xhscdn\.com\\?\/[^"'\\\s<>]+/gi;
      let m;
      while ((m = picRe.exec(html)) !== null && images.length < 4) {
        const cleaned = m[0].replace(/\\u002F/gi, '/').replace(/\\\//g, '/');
        pushImg(cleaned);
      }
    }

    const looksGated =
      images.length === 0 &&
      !videoUrl &&
      (!title ||
        /安全限制|验证码|登录小红书|小红书\s*-\s*你的生活指南/i.test(title) ||
        /captcha|verify/i.test(finalUrl));

    return {
      platform: plat.id,
      platformLabel: plat.label,
      platformAccent: plat.accent,
      kind: videoUrl ? 'video' : 'post',
      streamType: detectStreamType(videoUrl),
      videoUrl: videoUrl || undefined,
      poster: images[0] || '',
      images: images.slice(0, 4),
      author: author || '小红书笔记',
      avatar,
      meta: metaStr,
      title: looksGated ? '小红书笔记（需登录或触发访问限制）' : (title || '小红书笔记').replace(/\s*-\s*小红书$/, ''),
      description: looksGated
        ? '小红书当前拦截了匿名抓取（在 Chrome 登录一次小红书或配置 TikHub Key 可直接显示多图缩略图），也可点下方小窗查看。'
        : description,
      siteName: '小红书',
      domain: 'xiaohongshu.com',
      url: finalUrl,
    };
  } catch {
    return {
      platform: plat.id,
      platformLabel: plat.label,
      platformAccent: plat.accent,
      kind: 'post',
      title: '小红书链接',
      description: '小红书预览加载超时，请点击下方「▶ 小窗」或右上角直接打开。',
      siteName: '小红书',
      domain: 'xiaohongshu.com',
      url: urlStr,
    };
  }
}

/* =========================================================================
   5. 抖音 解析器 (douyin.com / v.douyin.com / iesdouyin.com)
   ========================================================================= */
function extractDouyinId(urlStr) {
  try {
    const u = new URL(urlStr);
    const modalId = u.searchParams.get('modal_id');
    if (modalId && /^\d+$/.test(modalId)) return modalId;
    const m = u.pathname.match(/\/(?:video|note|share\/video|share\/note)\/(\d+)/i);
    if (m && m[1]) return m[1];
  } catch {
    // ignore
  }
  return '';
}

function parseDouyinHtmlData(html, finalUrl) {
  let title = extractMeta(html, ['og:title', 'twitter:title']) || extractTitle(html);
  let description = extractMeta(html, ['og:description', 'twitter:description', 'description']);
  let poster = forceHttps(resolveUrl(extractMeta(html, ['og:image', 'twitter:image']), finalUrl));
  let videoUrl = forceHttps(
    resolveUrl(extractMeta(html, ['og:video:secure_url', 'og:video:url', 'og:video']), finalUrl)
  );
  let author = '';
  let avatar = '';
  let metaStr = '';
  const images = [];
  const pushImg = (raw) => {
    const u = forceHttps(resolveUrl(raw, finalUrl));
    if (
      u &&
      !images.includes(u) &&
      !/eden-cn|aweme-fe|fe-platform|favicon|logo|icon|badge|emoji|sticker|default_avatar|aweme_default/i.test(u)
    ) {
      images.push(u);
    }
  };
  if (poster) pushImg(poster);

  // 1. Modern Douyin share page JSON: window._ROUTER_DATA = {...};
  const routerMatch = html.match(/window\._ROUTER_DATA\s*=\s*(\{[\s\S]*?\})\s*;?\s*<\/script>/i);
  if (routerMatch && routerMatch[1]) {
    try {
      const router = JSON.parse(routerMatch[1]);
      const loaderData = router && router.loaderData;
      if (loaderData && typeof loaderData === 'object') {
        for (const key of Object.keys(loaderData)) {
          const entry = loaderData[key];
          const item =
            (entry && entry.videoInfoRes && entry.videoInfoRes.item_list && entry.videoInfoRes.item_list[0]) ||
            (entry && entry.aweme_detail);
          if (item) {
            if (item.desc) title = item.desc;
            if (item.author) {
              author = item.author.nickname || author;
              const avList = item.author.avatar_thumb && item.author.avatar_thumb.url_list;
              if (avList && avList[0]) avatar = forceHttps(resolveUrl(avList[0], finalUrl));
            }

            // Photo carousel for Douyin /note/ posts
            if (Array.isArray(item.images) && item.images.length) {
              images.length = 0;
              for (const img of item.images.slice(0, 4)) {
                const u = img && Array.isArray(img.url_list) ? img.url_list[0] : '';
                if (u) pushImg(u);
              }
            }

            const covList =
              (item.video && item.video.cover && item.video.cover.url_list) ||
              (item.video && item.video.origin_cover && item.video.origin_cover.url_list);
            if (covList && covList[0]) {
              poster = forceHttps(resolveUrl(covList[0], finalUrl));
              pushImg(poster);
            }

            const playList = item.video && item.video.play_addr && item.video.play_addr.url_list;
            if (playList && playList[0]) {
              videoUrl = forceHttps(resolveUrl(playList[0].replace('/playwm/', '/play/'), finalUrl));
            }

            const stats = item.statistics || {};
            const parts = [];
            if (stats.digg_count != null) parts.push(`赞 ${formatCompactNum(stats.digg_count)}`);
            if (stats.comment_count != null) parts.push(`评 ${formatCompactNum(stats.comment_count)}`);
            if (stats.share_count != null) parts.push(`转 ${formatCompactNum(stats.share_count)}`);
            metaStr = parts.join(' · ');
            break;
          }
        }
      }
    } catch {
      // ignore JSON parse issues
    }
  }

  // 2. Legacy RENDER_DATA fallback
  if (!videoUrl || !images.length) {
    const renderMatch = html.match(/<script\s+id=["']RENDER_DATA["'][^>]*>([\s\S]*?)<\/script>/i);
    if (renderMatch && renderMatch[1]) {
      try {
        const decoded = decodeURIComponent(renderMatch[1].trim());
        const descM = decoded.match(/"desc"\s*:\s*"([^"]{2,260})"/);
        if (descM && descM[1]) title = JSON.parse(`"${descM[1]}"`);
        const nickM = decoded.match(/"nickname"\s*:\s*"([^"]{1,80})"/);
        if (nickM && nickM[1]) author = JSON.parse(`"${nickM[1]}"`);
        const playM =
          decoded.match(/"playApi"\s*:\s*"([^"]+)"/) ||
          decoded.match(/"play_addr"[\s\S]{0,400}"url_list"\s*:\s*\["([^"]+)"/);
        if (!videoUrl && playM && playM[1]) {
          videoUrl = forceHttps(resolveUrl(playM[1].replace(/\\u002F/gi, '/').replace(/\\\//g, '/'), finalUrl));
        }
        const coverM = decoded.match(/"(?:origin_)?cover"[\s\S]{0,300}"url_list"\s*:\s*\["([^"]+)"/);
        if (coverM && coverM[1]) {
          const cov = forceHttps(resolveUrl(coverM[1].replace(/\\u002F/gi, '/').replace(/\\\//g, '/'), finalUrl));
          if (!poster) poster = cov;
          pushImg(cov);
        }
      } catch {
        // ignore
      }
    }
  }

  // 3. Direct douyinvod & real TOS media cover scan in HTML (never UI icons under /eden-cn/)
  if (!videoUrl) {
    const vodMatch = html.match(/https?:\/\/[^"'\\\s]*douyinvod\.com[^"'\\\s]*/i);
    if (vodMatch) videoUrl = forceHttps(decodeHtmlEntities(vodMatch[0].replace(/\\u002F/gi, '/')));
  }
  if (images.length === 0) {
    const picRe = /https?:\\?\/\\?\/[^"'\\\s<>]*douyinpic\.com\\?\/tos-cn-[ip]-[^"'\\\s<>]+/gi;
    let m;
    while ((m = picRe.exec(html)) !== null && images.length < 4) {
      const cleaned = m[0].replace(/\\u002F/gi, '/').replace(/\\\//g, '/');
      if (!/avatar|aweme_default|logo/i.test(cleaned)) {
        pushImg(cleaned);
      }
    }
  }
  if (!poster && images[0]) poster = images[0];

  const looksGated =
    !videoUrl &&
    images.length === 0 &&
    (!title || /验证码|验证|抖音-记录美好生活|^抖音$|middle_page/i.test(title.trim()));

  return { title, description, poster, images, videoUrl, author, avatar, metaStr, looksGated };
}

async function parseDouyin(urlStr, plat) {
  // Handle Douyin search URLs cleanly (douyin.com/search/{keyword})
  try {
    const u = new URL(urlStr);
    const sm = u.pathname.match(/^\/search\/([^/]+)/i);
    if (sm && sm[1]) {
      const kw = decodeURIComponent(sm[1]);
      return {
        platform: plat.id,
        platformLabel: plat.label,
        platformAccent: plat.accent,
        kind: 'post',
        author: '抖音搜索',
        title: `搜索：${kw}`,
        description: '代币官网指向抖音热门搜索词，点击右上角查看相关短视频列表。',
        siteName: '抖音搜索',
        domain: 'douyin.com',
        url: urlStr,
      };
    }
  } catch {
    // continue
  }

  const awemeId = extractDouyinId(urlStr);
  const isNote = /\/note\//i.test(urlStr);
  const candidateUrls = [];
  if (awemeId) {
    candidateUrls.push(`https://www.iesdouyin.com/share/${isNote ? 'note' : 'video'}/${awemeId}/`);
  }
  if (!candidateUrls.includes(urlStr)) {
    candidateUrls.push(urlStr);
  }

  for (const fetchUrl of candidateUrls) {
    try {
      const res = await fetchWithTimeout(
        fetchUrl,
        { headers: { Accept: 'text/html,application/xhtml+xml,*/*;q=0.8' } },
        2400
      );
      const finalUrl = res.url || fetchUrl;
      const html = await readPartialText(res, MAX_HTML_BYTES);
      const parsed = parseDouyinHtmlData(html, finalUrl);

      if (!parsed.looksGated) {
        return {
          platform: plat.id,
          platformLabel: plat.label,
          platformAccent: plat.accent,
          kind: parsed.videoUrl ? 'video' : 'post',
          streamType: detectStreamType(parsed.videoUrl),
          videoUrl: parsed.videoUrl || undefined,
          poster: parsed.poster,
          images: parsed.images.slice(0, 4),
          author: parsed.author || (isNote ? '抖音图文' : '抖音视频'),
          avatar: parsed.avatar,
          meta: parsed.metaStr,
          title: (parsed.title || (awemeId ? `抖音作品 #${awemeId}` : '抖音作品')).replace(/\s*-\s*抖音$/, ''),
          description: parsed.description,
          siteName: '抖音',
          domain: 'douyin.com',
          url: urlStr,
        };
      }
    } catch {
      // try next candidate quickly
    }
  }

  return {
    platform: plat.id,
    platformLabel: plat.label,
    platformAccent: plat.accent,
    kind: 'post',
    author: isNote ? '抖音图文' : '抖音视频',
    title: awemeId ? `抖音作品 #${awemeId}` : '抖音作品（当前需验证或配置解析接口）',
    description: '抖音网页版未下发封面与视频流：点下方「迷你小窗」可直接看原版，或在弹窗配置 TikHub Key 实现悬停免登秒播。',
    siteName: '抖音',
    domain: 'douyin.com',
    url: urlStr,
  };
}

/* Generic HTML fallback for a matched platform */
async function parseGenericHtmlPlatform(urlStr, plat, fallbackHint) {
  try {
    const res = await fetchWithTimeout(
      urlStr,
      { headers: { Accept: 'text/html,application/xhtml+xml,*/*;q=0.8' } },
      3200
    );
    const finalUrl = res.url || urlStr;
    const html = await readPartialText(res, MAX_HTML_BYTES);
    const title = extractMeta(html, ['og:title', 'twitter:title']) || extractTitle(html) || plat.label;
    const description = extractMeta(html, ['og:description', 'twitter:description', 'description']) || fallbackHint;
    const image = resolveUrl(extractMeta(html, ['og:image', 'twitter:image']), finalUrl);
    const videoUrl = resolveUrl(extractMeta(html, ['og:video:secure_url', 'og:video:url', 'og:video']), finalUrl);

    return {
      platform: plat.id,
      platformLabel: plat.label,
      platformAccent: plat.accent,
      kind: videoUrl ? 'video' : 'post',
      streamType: detectStreamType(videoUrl),
      videoUrl: videoUrl || undefined,
      poster: image,
      images: image ? [image] : [],
      title,
      description,
      siteName: plat.label,
      domain: new URL(finalUrl).hostname.replace(/^www\./, ''),
      url: finalUrl,
    };
  } catch {
    return {
      platform: plat.id,
      platformLabel: plat.label,
      platformAccent: plat.accent,
      kind: 'post',
      title: `${plat.label}链接`,
      description: fallbackHint,
      siteName: plat.label,
      domain: new URL(urlStr).hostname.replace(/^www\./, ''),
      url: urlStr,
    };
  }
}

/* =========================================================================
   TikHub Official API Integration (Douyin + Xiaohongshu)
   Supports https://api.tikhub.io (global) & https://api.tikhub.dev (CN mirror)
   ========================================================================= */
function normalizeBaseUrl(raw) {
  const base = (raw || 'https://api.tikhub.io').trim().replace(/\/+$/, '');
  return /^https?:\/\//i.test(base) ? base : 'https://api.tikhub.io';
}

function pickFirstUrl(list) {
  if (!Array.isArray(list)) return '';
  for (const item of list) {
    if (typeof item === 'string' && /^https?:\/\//i.test(item)) return item;
  }
  return '';
}

function collectDouyinVideoUrls(d) {
  const urls = [];
  const add = (u) => {
    if (typeof u === 'string' && /^https?:\/\//i.test(u)) {
      const clean = u.replace('/playwm/', '/play/');
      if (!urls.includes(clean)) urls.push(clean);
    }
  };
  if (!d || typeof d !== 'object') return urls;

  // 1. TikHub hybrid normalized non-watermark URLs
  const vd = d.video_data || {};
  add(vd.nwm_video_url_HQ);
  add(vd.nwm_video_url);
  add(d.nwm_video_url_HQ);
  add(d.nwm_video_url);

  // 2. Prefer play_addr_h264 FIRST for 100% Chrome H.264 compatibility, then play_addr & bit_rate
  const video = d.video || (d.aweme_detail && d.aweme_detail.video) || null;
  if (video) {
    if (video.play_addr_h264 && Array.isArray(video.play_addr_h264.url_list)) {
      video.play_addr_h264.url_list.forEach(add);
    }
    if (video.play_addr && Array.isArray(video.play_addr.url_list)) {
      video.play_addr.url_list.forEach(add);
    }
    if (Array.isArray(video.bit_rate)) {
      // Prefer non-h265 (is_h265 === 0) first if available
      const sorted = [...video.bit_rate].sort((a, b) => (a.is_h265 || 0) - (b.is_h265 || 0));
      for (const br of sorted) {
        if (br && br.play_addr && Array.isArray(br.play_addr.url_list)) {
          br.play_addr.url_list.forEach(add);
        }
      }
    }
    if (video.download_addr && Array.isArray(video.download_addr.url_list)) {
      video.download_addr.url_list.forEach(add);
    }
  }
  return urls.slice(0, 6);
}

function normalizeTikHubDouyin(json, targetUrl, plat) {
  const root = json && json.data ? json.data : json;
  if (!root || typeof root !== 'object') return null;

  // Unwrap aweme_detail if returned by /douyin/web/fetch_one_video
  const d = root.aweme_detail && typeof root.aweme_detail === 'object' ? root.aweme_detail : root;

  const videoUrls = [...new Set([...collectDouyinVideoUrls(d), ...collectDouyinVideoUrls(root)])];
  const videoUrl = videoUrls[0] || '';

  // Extract photo carousel if it's a Douyin image-note (图文)
  const images = [];
  const rawImgs = d.images || (d.image_data && d.image_data.no_watermark_image_list);
  if (Array.isArray(rawImgs)) {
    for (const img of rawImgs.slice(0, 4)) {
      if (typeof img === 'string' && /^https?:\/\//i.test(img)) {
        images.push(img);
      } else if (img && Array.isArray(img.url_list)) {
        const u = pickFirstUrl(img.url_list);
        if (u) images.push(u);
      }
    }
  }

  // Cover / poster
  let poster =
    (d.cover_data && d.cover_data.cover && pickFirstUrl(d.cover_data.cover.url_list)) ||
    (d.cover_data && d.cover_data.origin_cover && pickFirstUrl(d.cover_data.origin_cover.url_list)) ||
    (d.video && d.video.cover && pickFirstUrl(d.video.cover.url_list)) ||
    (d.video && d.video.origin_cover && pickFirstUrl(d.video.origin_cover.url_list)) ||
    images[0] ||
    '';

  const authorObj = d.author || {};
  const author = authorObj.nickname || authorObj.unique_id || '抖音用户';
  const avatar =
    (authorObj.avatar_thumb && pickFirstUrl(authorObj.avatar_thumb.url_list)) ||
    (authorObj.avatar_larger && pickFirstUrl(authorObj.avatar_larger.url_list)) ||
    (typeof authorObj.avatar === 'string' ? authorObj.avatar : '') ||
    '';

  const stats = d.statistics || {};
  const statParts = [];
  if (stats.digg_count != null) statParts.push(`赞 ${formatCompactNum(stats.digg_count)}`);
  if (stats.comment_count != null) statParts.push(`评 ${formatCompactNum(stats.comment_count)}`);
  if (stats.share_count != null) statParts.push(`转 ${formatCompactNum(stats.share_count)}`);
  if (stats.collect_count != null) statParts.push(`藏 ${formatCompactNum(stats.collect_count)}`);

  const title = (d.desc || d.caption || '').trim();
  if (!videoUrl && !images.length && !title) return null;

  return {
    platform: plat.id,
    platformLabel: plat.label,
    platformAccent: plat.accent,
    kind: videoUrl ? 'video' : 'post',
    streamType: detectStreamType(videoUrl),
    videoUrl: videoUrl || undefined,
    videoUrls: videoUrls.length ? videoUrls : undefined,
    poster,
    images: images.length ? images : poster ? [poster] : [],
    author,
    avatar,
    meta: statParts.join(' · ') || formatDateFromUnix(d.create_time),
    title: title || `抖音作品 #${d.aweme_id || ''}`,
    description: d.create_time && statParts.length ? `发布于 ${formatDateFromUnix(d.create_time)}` : '',
    siteName: '抖音',
    domain: 'douyin.com',
    url: targetUrl,
  };
}

function extractXiaohongshuNoteId(urlStr) {
  try {
    const u = new URL(urlStr);
    const m = u.pathname.match(/\/(?:explore|discovery\/item|notes)\/([0-9a-f]{16,32})/i);
    return m && m[1] ? m[1] : '';
  } catch {
    return '';
  }
}

async function parseViaTikHub(targetUrl, plat, apiKey, baseUrl) {
  const token = (apiKey || '').trim().replace(/^Bearer\s+/i, '');
  if (!token) return null;
  const base = normalizeBaseUrl(baseUrl);
  const headers = {
    Authorization: `Bearer ${token}`,
    Accept: 'application/json',
  };

  if (plat.id === 'douyin') {
    // 1. Primary: TikHub Hybrid Video Data API (accepts share links & full web video URLs)
    try {
      const hybridUrl = `${base}/api/v1/hybrid/video_data?url=${encodeURIComponent(targetUrl)}&minimal=false`;
      const res = await fetchWithTimeout(hybridUrl, { credentials: 'omit', headers }, 9000);
      if (res.ok) {
        const json = await res.json();
        const normalized = normalizeTikHubDouyin(json, targetUrl, plat);
        if (normalized) return normalized;
      }
    } catch {
      // fall through to fetch_one_video
    }

    // 2. Fallback: Douyin Web fetch_one_video by aweme_id
    const awemeId = extractDouyinId(targetUrl);
    if (awemeId) {
      try {
        const oneUrl = `${base}/api/v1/douyin/web/fetch_one_video?aweme_id=${encodeURIComponent(awemeId)}`;
        const res = await fetchWithTimeout(oneUrl, { credentials: 'omit', headers }, 9000);
        if (res.ok) {
          const json = await res.json();
          const normalized = normalizeTikHubDouyin(json, targetUrl, plat);
          if (normalized) return normalized;
        }
      } catch {
        // fall through to local parser
      }
    }
  }

  if (plat.id === 'xiaohongshu') {
    const noteId = extractXiaohongshuNoteId(targetUrl);
    if (noteId) {
      try {
        const xhsUrl = `${base}/api/v1/xiaohongshu/app/get_note_info?note_id=${encodeURIComponent(noteId)}`;
        const res = await fetchWithTimeout(xhsUrl, { credentials: 'omit', headers }, 9000);
        if (res.ok) {
          const json = await res.json();
          const d = json && json.data;
          const note =
            (d && d.data && Array.isArray(d.data) && d.data[0] && d.data[0].note_list && d.data[0].note_list[0]) ||
            (d && d.note) ||
            d;
          if (note && (note.title || note.desc || note.images_list || note.image_list || note.video)) {
            const images = [];
            const rawImgs = note.images_list || note.image_list || [];
            if (Array.isArray(rawImgs)) {
              for (const img of rawImgs.slice(0, 4)) {
                const rawU =
                  (img && (img.url || img.original || img.url_default || img.url_size_large)) ||
                  (typeof img === 'string' ? img : '');
                const u = forceHttps(rawU);
                if (u && /^https:\/\//i.test(u) && !isXhsBrandPlaceholder(u) && !images.includes(u)) {
                  images.push(u);
                }
              }
            }

            const videoUrls = [];
            const addXhsVid = (rawV) => {
              const v = forceHttps(rawV);
              if (v && /^https:\/\//i.test(v) && !videoUrls.includes(v)) videoUrls.push(v);
            };
            if (note.video) {
              addXhsVid(note.video.url);
              const h264List =
                note.video.media && note.video.media.stream && Array.isArray(note.video.media.stream.h264)
                  ? note.video.media.stream.h264
                  : [];
              for (const item of h264List) {
                addXhsVid(item && (item.master_url || item.masterUrl));
                const backups = (item && (item.backup_urls || item.backupUrls)) || [];
                if (Array.isArray(backups)) backups.forEach(addXhsVid);
              }
              if (note.video.consumer && note.video.consumer.origin_video_key) {
                addXhsVid(`https://sns-video-bd.xhscdn.com/${note.video.consumer.origin_video_key}`);
              }
            }
            const videoUrl = videoUrls[0] || '';

            const user = note.user || {};
            const statParts = [];
            if (note.liked_count != null) statParts.push(`赞 ${formatCompactNum(note.liked_count)}`);
            if (note.collected_count != null) statParts.push(`藏 ${formatCompactNum(note.collected_count)}`);
            if (note.comments_count != null) statParts.push(`评 ${formatCompactNum(note.comments_count)}`);

            return {
              platform: plat.id,
              platformLabel: plat.label,
              platformAccent: plat.accent,
              kind: videoUrl ? 'video' : 'post',
              streamType: detectStreamType(videoUrl),
              videoUrl: videoUrl || undefined,
              videoUrls: videoUrls.length ? videoUrls : undefined,
              poster: images[0] || '',
              images,
              author: user.nickname || '小红书笔记',
              avatar: forceHttps(user.images || user.avatar || ''),
              meta: statParts.join(' · '),
              title: note.title || (note.desc || '').slice(0, 120) || '小红书笔记',
              description: note.title && note.desc ? note.desc : '',
              siteName: '小红书',
              domain: 'xiaohongshu.com',
              url: targetUrl,
            };
          }
        }
      } catch {
        // fall through to local HTML parser
      }
    }
  }

  return null;
}

async function testTikHubConnection(apiKey, baseUrl) {
  const token = (apiKey || '').trim().replace(/^Bearer\s+/i, '');
  if (!token) {
    return { ok: false, message: '请先填入 TikHub API Key' };
  }
  const base = normalizeBaseUrl(baseUrl);
  try {
    const res = await fetchWithTimeout(
      `${base}/api/v1/tikhub/user/get_user_info`,
      {
        credentials: 'omit',
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/json',
        },
      },
      7000
    );
    if (res.status === 401 || res.status === 403) {
      return { ok: false, message: `Key 无效或无权限（HTTP ${res.status}）` };
    }
    if (!res.ok) {
      return { ok: false, message: `连接异常（HTTP ${res.status}）` };
    }
    const json = await res.json();
    const user = json.user_data || (json.data && (json.data.user_data || json.data)) || {};
    const parts = [];
    if (user.balance != null && Number(user.balance) > 0) {
      parts.push(`余额 $${Number(user.balance).toFixed(3)}`);
    }
    if (user.free_credit != null) {
      parts.push(`免费额度 $${Number(user.free_credit).toFixed(3)}`);
    }
    const summary = parts.length ? parts.join(' · ') : user.email || '连接正常';
    return { ok: true, message: `连接成功 · ${summary}` };
  } catch (err) {
    return {
      ok: false,
      message: err && err.name === 'AbortError' ? '连接超时，可切换 api.tikhub.dev 节点' : '网络请求失败，请检查网络或节点地址',
    };
  }
}

/* =========================================================================
   Optional User-Configured Custom / Self-Hosted Third-Party Parser API
   Supports templates like `https://your-api.com/parse?url={url}` + optional Bearer Token
   ========================================================================= */
async function tryCustomParserApi(template, token, targetUrl, plat) {
  if (!template || typeof template !== 'string') return null;
  const trimmed = template.trim();
  if (!/^https?:\/\//i.test(trimmed)) return null;

  const endpoint = trimmed.includes('{url}')
    ? trimmed.replace('{url}', encodeURIComponent(targetUrl))
    : `${trimmed}${trimmed.includes('?') ? '&' : '?'}url=${encodeURIComponent(targetUrl)}`;

  const headers = { Accept: 'application/json' };
  const cleanTok = (token || '').trim().replace(/^Bearer\s+/i, '');
  if (cleanTok) {
    headers.Authorization = `Bearer ${cleanTok}`;
  }

  try {
    const res = await fetchWithTimeout(endpoint, { credentials: 'omit', headers }, 9000);
    if (!res.ok) return null;
    const raw = await res.json();

    // Also auto-handle TikHub / Douyin_TikTok_Download_API style payloads on custom endpoints!
    if (plat.id === 'douyin') {
      const dy = normalizeTikHubDouyin(raw, targetUrl, plat);
      if (dy) return dy;
    }

    const d = (raw && raw.data) || raw;
    if (!d || typeof d !== 'object') return null;

    const videoUrl = d.videoUrl || d.video_url || d.play_url || d.nwm_video_url || d.url_video || '';
    const images = Array.isArray(d.images)
      ? d.images.filter((x) => typeof x === 'string' && /^https?:\/\//i.test(x))
      : d.cover || d.poster || d.image
      ? [d.cover || d.poster || d.image]
      : [];

    if (!d.title && !d.desc && !d.description && !videoUrl && images.length === 0) {
      return null;
    }

    return {
      platform: plat.id,
      platformLabel: plat.label,
      platformAccent: plat.accent,
      kind: videoUrl ? 'video' : 'post',
      streamType: detectStreamType(videoUrl),
      videoUrl: videoUrl || undefined,
      poster: d.poster || d.cover || images[0] || '',
      images: images.slice(0, 4),
      author: d.author || d.nickname || plat.label,
      avatar: d.avatar || '',
      meta: d.meta || '',
      title: d.title || d.desc || `${plat.label}内容`,
      description: d.description || (d.title && d.desc ? d.desc : ''),
      siteName: plat.label,
      domain: new URL(targetUrl).hostname.replace(/^www\./, ''),
      url: targetUrl,
    };
  } catch {
    return null;
  }
}

/* =========================================================================
   Main Dispatcher (only parses the 5 enabled mainstream platforms)
   ========================================================================= */
async function fetchPlatformPreview(rawUrl, settingsObj) {
  const s = settingsObj || self.TRENCH_CONFIG.DEFAULT_SETTINGS;
  const enabledPlatforms = s.enabledPlatforms || self.TRENCH_CONFIG.DEFAULT_ENABLED_PLATFORMS;
  const parserMode = s.parserMode || 'tikhub';

  const cached = getCache(rawUrl);
  if (cached) return { ...cached, cached: true };

  let targetUrl = rawUrl;
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { ignored: true };
  }

  // Resolve shortlinks (t.co, t.cn, xhslink.com, v.douyin.com)
  // Note: for v.douyin.com when TikHub is configured, TikHub hybrid endpoint accepts shortlinks directly too!
  const isDouyinShort = self.TRENCH_CONFIG.normalizeDomain(parsed.hostname) === 'v.douyin.com';
  if (isShortlinkHost(parsed.hostname) && !(isDouyinShort && parserMode === 'tikhub' && s.tikhubApiKey)) {
    try {
      const r = await fetchWithTimeout(rawUrl, { method: 'GET' }, 3000);
      if (r.url) targetUrl = r.url;
      try {
        await r.body?.cancel();
      } catch {
        // ignore
      }
    } catch {
      // keep original shortlink URL
    }
  }

  const plat = self.TRENCH_CONFIG.matchTargetPlatform(targetUrl, enabledPlatforms);
  if (!plat) {
    return { ignored: true };
  }

  // 1. Try configured API backend first (TikHub or Custom Third-Party API)
  let apiFailureHint = '';
  if (parserMode === 'tikhub' && s.tikhubApiKey && (plat.id === 'douyin' || plat.id === 'xiaohongshu')) {
    const tikRes = await parseViaTikHub(targetUrl, plat, s.tikhubApiKey, s.tikhubBaseUrl);
    if (tikRes) {
      setCache(rawUrl, tikRes);
      return tikRes;
    }
    apiFailureHint = '（已检测到 TikHub Key，但本次接口未返回有效视频，可在弹窗切换 api.tikhub.dev 节点或检查余额）';
  } else if (
    parserMode === 'custom' &&
    s.customParserUrl &&
    ['douyin', 'xiaohongshu', 'weibo'].includes(plat.id)
  ) {
    const customRes = await tryCustomParserApi(s.customParserUrl, s.customParserToken, targetUrl, plat);
    if (customRes) {
      setCache(rawUrl, customRes);
      return customRes;
    }
  }

  // 2. Built-in direct parsers
  let result;
  switch (plat.id) {
    case 'twitter':
      result = await parseTwitter(targetUrl, plat);
      break;
    case 'weibo':
      result = await parseWeibo(targetUrl, plat);
      break;
    case 'wechat':
      result = await parseWechat(targetUrl, plat);
      break;
    case 'xiaohongshu':
      result = await parseXiaohongshu(targetUrl, plat);
      break;
    case 'douyin':
      result = await parseDouyin(targetUrl, plat);
      break;
    default:
      return { ignored: true };
  }

  if (apiFailureHint && result && result.kind !== 'video' && (!result.images || !result.images.length)) {
    result.description = `${result.description || ''} ${apiFailureHint}`.trim();
  }

  setCache(rawUrl, result);
  return result;
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || typeof msg !== 'object') return false;

  if (msg.type === 'FETCH_LINK_PREVIEW' && typeof msg.url === 'string') {
    chrome.storage.local.get('settings', (stored) => {
      const settingsObj = (stored && stored.settings) || self.TRENCH_CONFIG.DEFAULT_SETTINGS;

      fetchPlatformPreview(msg.url, settingsObj)
        .then((data) => sendResponse({ ok: true, data }))
        .catch((err) => sendResponse({ ok: false, error: String(err) }));
    });
    return true;
  }

  if (msg.type === 'TEST_TIKHUB_KEY') {
    testTikHubConnection(msg.apiKey, msg.baseUrl)
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ ok: false, message: String(err) }));
    return true;
  }

  if (msg.type === 'OPEN_MINI_POPUP' && typeof msg.url === 'string') {
    openOrReuseMiniPopup(msg.url, _sender)
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  }

  if (msg.type === 'CLEAR_CACHE') {
    previewCache.clear();
    sendResponse({ ok: true });
    return false;
  }

  return false;
});

/* =========================================================================
   Reusable Mini Floating Popup Window (chrome.windows API, zero API cost)
   ========================================================================= */
let cachedMiniWindowId = null;

async function getStoredMiniWindowId() {
  if (cachedMiniWindowId != null) return cachedMiniWindowId;
  try {
    if (chrome.storage && chrome.storage.session) {
      const res = await chrome.storage.session.get('miniPopupWindowId');
      if (res && typeof res.miniPopupWindowId === 'number') {
        cachedMiniWindowId = res.miniPopupWindowId;
        return cachedMiniWindowId;
      }
    }
  } catch {
    // ignore
  }
  return null;
}

async function saveMiniWindowId(winId) {
  cachedMiniWindowId = winId;
  try {
    if (chrome.storage && chrome.storage.session) {
      await chrome.storage.session.set({ miniPopupWindowId: winId });
    }
  } catch {
    // ignore
  }
}

async function openOrReuseMiniPopup(url, sender) {
  const existingId = await getStoredMiniWindowId();
  if (existingId != null) {
    try {
      const win = await chrome.windows.get(existingId, { populate: true });
      if (win && win.tabs && win.tabs.length > 0) {
        await chrome.tabs.update(win.tabs[0].id, { url });
        await chrome.windows.update(win.id, { focused: true });
        return { ok: true, reused: true, windowId: win.id };
      }
    } catch {
      // Window was closed by user; fall through to create a new one
      cachedMiniWindowId = null;
    }
  }

  const width = 400;
  const height = 680;
  let left;
  let top;

  try {
    const parentWinId = sender && sender.tab ? sender.tab.windowId : undefined;
    const parentWin =
      parentWinId != null
        ? await chrome.windows.get(parentWinId)
        : await chrome.windows.getLastFocused();
    if (parentWin && typeof parentWin.left === 'number' && typeof parentWin.width === 'number') {
      left = Math.max(16, Math.round(parentWin.left + parentWin.width - width - 24));
      top = Math.max(40, Math.round((parentWin.top || 40) + 84));
    }
  } catch {
    // fallback to browser default position
  }

  const createOpts = {
    url,
    type: 'popup',
    width,
    height,
    focused: true,
  };
  if (typeof left === 'number') createOpts.left = left;
  if (typeof top === 'number') createOpts.top = top;

  const created = await chrome.windows.create(createOpts);
  if (created && typeof created.id === 'number') {
    await saveMiniWindowId(created.id);
    return { ok: true, reused: false, windowId: created.id };
  }
  return { ok: false, error: 'Failed to create popup window' };
}
