/* Shared configuration, target platform matchers, and token Website-slot detection */
(function (root) {
  const DEFAULT_ALLOWED_DOMAINS = [
    'gmgn.ai',
    'axiom.trade',
    'dexscreener.com',
    'pump.fun',
    'four.meme',
    'birdeye.so',
    'bullx.io',
    'ave.ai',
    'photon-sol.tinyastro.io',
    'defined.fi',
    'geckoterminal.com',
    'x.com',
    'twitter.com',
  ];

  // 5 supported mainstream platforms for token Website link parsing
  const TARGET_PLATFORMS = {
    weibo: {
      id: 'weibo',
      label: '微博',
      accent: '#f97316',
      hosts: ['weibo.com', 'weibo.cn', 'm.weibo.cn', 'video.weibo.com', 't.cn'],
    },
    xiaohongshu: {
      id: 'xiaohongshu',
      label: '小红书',
      accent: '#ff2442',
      hosts: ['xiaohongshu.com', 'xhslink.com'],
    },
    wechat: {
      id: 'wechat',
      label: '微信公众号',
      accent: '#07c160',
      hosts: ['mp.weixin.qq.com'],
    },
    twitter: {
      id: 'twitter',
      label: '推特 / X',
      accent: '#38bdf8',
      hosts: ['x.com', 'twitter.com', 't.co', 'fxtwitter.com', 'vxtwitter.com'],
    },
    douyin: {
      id: 'douyin',
      label: '抖音',
      accent: '#2dd4bf',
      hosts: ['douyin.com', 'v.douyin.com', 'iesdouyin.com'],
    },
  };

  const DEFAULT_ENABLED_PLATFORMS = {
    weibo: true,
    xiaohongshu: true,
    wechat: true,
    twitter: true,
    douyin: true,
  };

  // Own official social handles of Web3 trading terminals (never treat as a token Website link)
  const TERMINAL_OFFICIAL_HANDLES = new Set([
    'gmgnai',
    'dexscreener',
    'axiomexchange',
    'pumpdotfun',
    'four_meme_',
    'birdeye_so',
    'bullx_io',
    'aveai_info',
    'geckoterminal',
    'definedfi',
    'tinyastro_io',
  ]);

  const DEFAULT_SETTINGS = {
    enabled: true,
    websiteSlotOnly: true,
    hoverDelayMs: 240,
    autoplayMuted: true,
    defaultVolume: 0.85,
    parserMode: 'tikhub', // 'tikhub' | 'custom'
    tikhubApiKey: '',
    tikhubBaseUrl: 'https://api.tikhub.io',
    customParserUrl: '',
    customParserToken: '',
    allowedDomains: DEFAULT_ALLOWED_DOMAINS,
    enabledPlatforms: DEFAULT_ENABLED_PLATFORMS,
  };

  function normalizeDomain(raw) {
    if (!raw || typeof raw !== 'string') return '';
    return raw
      .trim()
      .toLowerCase()
      .replace(/^https?:\/\//, '')
      .replace(/^www\./, '')
      .replace(/\/.*$/, '')
      .replace(/:\d+$/, '');
  }

  function isDomainAllowed(hostname, allowedDomains) {
    const host = normalizeDomain(hostname);
    if (!host) return false;
    const list = Array.isArray(allowedDomains) ? allowedDomains : DEFAULT_ALLOWED_DOMAINS;
    return list.some((entry) => {
      const target = normalizeDomain(entry);
      if (!target) return false;
      return host === target || host.endsWith('.' + target);
    });
  }

  /**
   * Matches a target link URL against the 5 mainstream platforms.
   * Returns platform metadata object { id, label, accent } or null if unsupported.
   */
  function matchTargetPlatform(urlStr, enabledPlatforms) {
    if (!urlStr || typeof urlStr !== 'string') return null;
    let parsed;
    try {
      parsed = new URL(urlStr);
    } catch {
      return null;
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;

    const host = normalizeDomain(parsed.hostname);
    const flags = enabledPlatforms || DEFAULT_ENABLED_PLATFORMS;

    for (const key of Object.keys(TARGET_PLATFORMS)) {
      if (flags[key] === false) continue;
      const plat = TARGET_PLATFORMS[key];
      const hit = plat.hosts.some((h) => host === h || host.endsWith('.' + h));
      if (hit) {
        // Ignore trading terminal's own official X profile links
        if (key === 'twitter') {
          const segs = parsed.pathname.split('/').filter(Boolean);
          if (segs.length === 1 && TERMINAL_OFFICIAL_HANDLES.has(segs[0].toLowerCase())) {
            return null;
          }
          // Ignore bare x.com / home / intent / share utility links
          if (
            segs.length === 0 ||
            ['home', 'explore', 'notifications', 'messages', 'settings', 'intent', 'share', 'i'].includes(
              segs[0].toLowerCase()
            )
          ) {
            if (!(segs[0]?.toLowerCase() === 'i' && segs[1]?.toLowerCase() === 'status')) {
              return null;
            }
          }
        }
        return plat;
      }
    }
    return null;
  }

  root.TRENCH_CONFIG = {
    DEFAULT_ALLOWED_DOMAINS,
    TARGET_PLATFORMS,
    DEFAULT_ENABLED_PLATFORMS,
    TERMINAL_OFFICIAL_HANDLES,
    DEFAULT_SETTINGS,
    normalizeDomain,
    isDomainAllowed,
    matchTargetPlatform,
  };
})(typeof self !== 'undefined' ? self : window);
