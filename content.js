/* 战壕信息解析卡 — Shadow DOM Hover Preview & MP4/M3U8 Player */
(() => {
  if (window.__TRENCH_INFO_CARD_LOADED__) return;
  window.__TRENCH_INFO_CARD_LOADED__ = true;

  const { DEFAULT_SETTINGS, isDomainAllowed, matchTargetPlatform } = window.TRENCH_CONFIG || {
    DEFAULT_SETTINGS: {
      enabled: true,
      websiteSlotOnly: true,
      hoverDelayMs: 240,
      autoplayMuted: true,
      defaultVolume: 0.85,
      allowedDomains: [],
      enabledPlatforms: { weibo: true, xiaohongshu: true, wechat: true, twitter: true, douyin: true },
    },
    isDomainAllowed: () => false,
    matchTargetPlatform: () => null,
  };

  let settings = { ...DEFAULT_SETTINGS };
  let isActiveOnThisSite = false;

  let hostEl = null;
  let shadowRoot = null;
  let cardEl = null;
  let lightboxEl = null;

  let hoverTimer = null;
  let hideTimer = null;
  let hidePending = false;
  let currentAnchor = null;
  let currentUrl = '';
  let requestSeq = 0;
  let isScrubbing = false;
  let isPointerInIframe = false;
  let isLightboxOpen = false;
  let activePlayerFrame = null;
  let pendingPlayerPayload = null;
  let lightboxImages = [];
  let lightboxIndex = 0;
  let lightboxZoom = 1;
  let lightboxPan = { x: 0, y: 0 };
  let moveRaf = 0;

  // Geometry-based auto-close: card closes once the pointer leaves the
  // anchor + card + the corridor between them for HIDE_DELAY_MS.
  const HIDE_DELAY_MS = 260;
  const SAFE_PAD = 10;
  const lastPointer = { x: -1, y: -1 };

  let activeHls = null;
  let activeVideo = null;
  let playbackSpeedIdx = 0;
  const SPEEDS = [1, 1.5, 2];

  const CARD_STYLES = `
    :host {
      all: initial;
      position: fixed;
      inset: 0;
      pointer-events: none;
      z-index: 2147483647;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
    }
    * { box-sizing: border-box; margin: 0; padding: 0; }

    .tic-card {
      position: fixed;
      top: 0;
      left: 0;
      width: 392px;
      max-width: calc(100vw - 24px);
      border-radius: 16px;
      background: rgba(11, 14, 22, 0.92);
      backdrop-filter: blur(22px) saturate(150%);
      -webkit-backdrop-filter: blur(22px) saturate(150%);
      border: 1px solid rgba(52, 211, 153, 0.24);
      box-shadow: 0 22px 56px rgba(0, 0, 0, 0.58), 0 0 0 1px rgba(255, 255, 255, 0.05) inset;
      color: #f1f5f9;
      overflow: hidden;
      pointer-events: auto;
      opacity: 0;
      transform: translateY(6px) scale(0.98);
      transition: opacity 0.16s ease, transform 0.16s ease;
      display: none;
    }

    .tic-card.visible {
      display: block;
      opacity: 1;
      transform: translateY(0) scale(1);
    }

    .tic-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 10px 13px;
      border-bottom: 1px solid rgba(255, 255, 255, 0.07);
      background: rgba(255, 255, 255, 0.02);
    }

    .tic-brand {
      display: flex;
      align-items: center;
      gap: 7px;
      min-width: 0;
    }

    .tic-dot {
      width: 7px;
      height: 7px;
      border-radius: 50%;
      background: var(--tic-accent, #10b981);
      box-shadow: 0 0 10px var(--tic-accent, #10b981);
      flex-shrink: 0;
    }

    .tic-domain {
      font-size: 12px;
      font-weight: 600;
      color: #cbd5e1;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .tic-header-right {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-shrink: 0;
    }

    .tic-badge {
      font-size: 10px;
      font-weight: 700;
      letter-spacing: 0.04em;
      padding: 2px 7px;
      border-radius: 999px;
      background: rgba(255, 255, 255, 0.06);
      color: var(--tic-accent, #34d399);
      border: 1px solid rgba(255, 255, 255, 0.14);
      text-transform: uppercase;
    }

    .tic-open {
      color: #94a3b8;
      text-decoration: none;
      font-size: 12px;
      padding: 2px 7px;
      border-radius: 6px;
      background: transparent;
      border: none;
      cursor: pointer;
      font-family: inherit;
      transition: color 0.15s ease, background 0.15s ease;
    }

    .tic-open:hover {
      color: #f8fafc;
      background: rgba(255, 255, 255, 0.09);
    }

    .tic-mini-cta {
      margin-top: 6px;
      width: 100%;
      appearance: none;
      border: 1px solid rgba(45, 212, 191, 0.45);
      background: linear-gradient(135deg, rgba(16, 185, 129, 0.2), rgba(45, 212, 191, 0.16));
      color: #6ee7b7;
      font-size: 12.5px;
      font-weight: 700;
      padding: 8px 12px;
      border-radius: 10px;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 6px;
      font-family: inherit;
      transition: background 0.15s ease, border-color 0.15s ease, transform 0.12s ease;
    }

    .tic-mini-cta:hover {
      background: linear-gradient(135deg, rgba(16, 185, 129, 0.34), rgba(45, 212, 191, 0.28));
      border-color: rgba(110, 231, 183, 0.8);
      color: #ecfdf5;
    }

    /* Loading state */
    .tic-loading {
      display: flex;
      align-items: center;
      gap: 10px;
      padding: 20px 14px;
      font-size: 13px;
      color: #94a3b8;
    }

    .tic-spinner {
      width: 16px;
      height: 16px;
      border-radius: 50%;
      border: 2px solid rgba(52, 211, 153, 0.22);
      border-top-color: #34d399;
      animation: ticSpin 0.75s linear infinite;
      flex-shrink: 0;
    }

    @keyframes ticSpin {
      to { transform: rotate(360deg); }
    }

    /* Video player container */
    .tic-video-wrap {
      position: relative;
      width: 100%;
      background: #02040a;
      aspect-ratio: 16 / 9;
      max-height: 270px;
      overflow: hidden;
      display: flex;
      align-items: center;
      justify-content: center;
    }

    .tic-video {
      width: 100%;
      height: 100%;
      object-fit: contain;
      background: #02040a;
      display: block;
      cursor: pointer;
    }

    .tic-player-frame {
      width: 100%;
      height: 100%;
      border: none;
      display: block;
      background: #02040a;
    }

    .tic-video-status {
      position: absolute;
      top: 8px;
      right: 8px;
      font-size: 10px;
      font-weight: 600;
      padding: 3px 8px;
      border-radius: 999px;
      background: rgba(2, 6, 16, 0.72);
      color: #e2e8f0;
      border: 1px solid rgba(255, 255, 255, 0.12);
      pointer-events: none;
    }

    .tic-controls {
      position: absolute;
      left: 0;
      right: 0;
      bottom: 0;
      padding: 22px 10px 8px;
      background: linear-gradient(to top, rgba(2, 6, 16, 0.94) 0%, rgba(2, 6, 16, 0.65) 55%, transparent 100%);
      display: flex;
      flex-direction: column;
      gap: 6px;
    }

    /* Interactive Progress Bar */
    .tic-progress-wrap {
      position: relative;
      height: 14px;
      display: flex;
      align-items: center;
      cursor: pointer;
    }

    .tic-progress-track {
      position: relative;
      width: 100%;
      height: 4px;
      border-radius: 999px;
      background: rgba(255, 255, 255, 0.2);
      overflow: hidden;
      transition: height 0.12s ease;
    }

    .tic-progress-wrap:hover .tic-progress-track {
      height: 6px;
    }

    .tic-progress-buffered {
      position: absolute;
      top: 0;
      left: 0;
      bottom: 0;
      width: 0%;
      background: rgba(255, 255, 255, 0.32);
    }

    .tic-progress-played {
      position: absolute;
      top: 0;
      left: 0;
      bottom: 0;
      width: 0%;
      background: linear-gradient(90deg, #10b981, #34d399);
    }

    .tic-ctrl-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }

    .tic-ctrl-left,
    .tic-ctrl-right {
      display: flex;
      align-items: center;
      gap: 6px;
    }

    .tic-btn {
      appearance: none;
      border: 1px solid rgba(255, 255, 255, 0.12);
      background: rgba(15, 23, 42, 0.72);
      color: #f8fafc;
      font-size: 11px;
      font-weight: 600;
      height: 26px;
      padding: 0 9px;
      border-radius: 7px;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      gap: 4px;
      transition: background 0.15s ease, border-color 0.15s ease, color 0.15s ease;
      font-family: inherit;
    }

    .tic-btn:hover {
      background: rgba(30, 41, 59, 0.95);
      border-color: rgba(52, 211, 153, 0.55);
    }

    .tic-btn.unmuted {
      background: rgba(16, 185, 129, 0.22);
      border-color: rgba(52, 211, 153, 0.65);
      color: #6ee7b7;
    }

    .tic-time {
      font-size: 11px;
      font-variant-numeric: tabular-nums;
      color: #cbd5e1;
      padding: 0 3px;
    }

    .tic-video-error {
      display: none;
      position: relative;
      width: 100%;
      height: 100%;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 8px;
      padding: 16px;
      text-align: center;
      font-size: 12px;
      color: #cbd5e1;
    }

    .tic-video-error.show {
      display: flex;
    }

    .tic-fallback-poster {
      position: absolute;
      inset: 0;
      width: 100%;
      height: 100%;
      object-fit: cover;
      opacity: 0.78;
      cursor: zoom-in;
    }

    .tic-fallback-overlay {
      position: relative;
      z-index: 2;
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 8px;
      padding: 10px 14px;
      border-radius: 12px;
      background: rgba(6, 10, 20, 0.76);
      backdrop-filter: blur(8px);
      border: 1px solid rgba(255, 255, 255, 0.14);
    }

    /* Image preview */
    .tic-img-wrap {
      width: 100%;
      max-height: 210px;
      background: #060912;
      overflow: hidden;
      border-bottom: 1px solid rgba(255, 255, 255, 0.06);
    }

    .tic-img {
      width: 100%;
      max-height: 210px;
      object-fit: cover;
      display: block;
      cursor: zoom-in;
      transition: transform 0.18s ease, filter 0.18s ease;
    }

    .tic-img:hover {
      filter: brightness(1.08);
    }

    .tic-gallery {
      display: grid;
      grid-template-columns: repeat(2, 1fr);
      gap: 2px;
      background: #060912;
      border-bottom: 1px solid rgba(255, 255, 255, 0.06);
    }

    .tic-gallery img {
      width: 100%;
      height: 112px;
      object-fit: cover;
      display: block;
      cursor: zoom-in;
      transition: transform 0.18s ease, filter 0.18s ease;
    }

    .tic-gallery img:hover {
      filter: brightness(1.1);
      transform: scale(1.02);
    }

    /* Fullscreen Universal Image Lightbox */
    .tic-lightbox {
      position: fixed;
      inset: 0;
      z-index: 2147483647;
      background: rgba(4, 7, 14, 0.88);
      backdrop-filter: blur(14px);
      -webkit-backdrop-filter: blur(14px);
      display: none;
      align-items: center;
      justify-content: center;
      pointer-events: auto;
      user-select: none;
    }

    .tic-lightbox.open {
      display: flex;
    }

    .tic-lb-stage {
      position: relative;
      max-width: 92vw;
      max-height: 86vh;
      display: flex;
      align-items: center;
      justify-content: center;
    }

    .tic-lb-img {
      max-width: 92vw;
      max-height: 84vh;
      object-fit: contain;
      border-radius: 10px;
      box-shadow: 0 24px 64px rgba(0, 0, 0, 0.72);
      cursor: zoom-in;
      transition: transform 0.12s ease-out;
      will-change: transform;
    }

    .tic-lb-img.zoomed {
      cursor: grab;
    }

    .tic-lb-img.dragging {
      cursor: grabbing;
      transition: none;
    }

    .tic-lb-bar {
      position: fixed;
      top: 18px;
      right: 20px;
      display: flex;
      align-items: center;
      gap: 8px;
      z-index: 2;
    }

    .tic-lb-counter {
      position: fixed;
      top: 22px;
      left: 22px;
      font-size: 12px;
      font-weight: 600;
      color: #e2e8f0;
      padding: 4px 11px;
      border-radius: 999px;
      background: rgba(15, 23, 42, 0.78);
      border: 1px solid rgba(255, 255, 255, 0.14);
    }

    .tic-lb-btn {
      appearance: none;
      border: 1px solid rgba(255, 255, 255, 0.16);
      background: rgba(15, 23, 42, 0.82);
      color: #f8fafc;
      font-size: 12px;
      font-weight: 600;
      height: 32px;
      padding: 0 12px;
      border-radius: 999px;
      cursor: pointer;
      text-decoration: none;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      transition: background 0.15s ease, border-color 0.15s ease;
      font-family: inherit;
    }

    .tic-lb-btn:hover {
      background: rgba(30, 41, 59, 0.96);
      border-color: rgba(52, 211, 153, 0.65);
    }

    .tic-lb-nav {
      position: fixed;
      top: 50%;
      transform: translateY(-50%);
      width: 42px;
      height: 42px;
      border-radius: 50%;
      border: 1px solid rgba(255, 255, 255, 0.18);
      background: rgba(15, 23, 42, 0.78);
      color: #f8fafc;
      font-size: 20px;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      transition: background 0.15s ease, border-color 0.15s ease;
    }

    .tic-lb-nav:hover {
      background: rgba(30, 41, 59, 0.96);
      border-color: rgba(52, 211, 153, 0.65);
    }

    .tic-lb-prev { left: 20px; }
    .tic-lb-next { right: 20px; }

    .tic-lb-hint {
      position: fixed;
      bottom: 18px;
      left: 50%;
      transform: translateX(-50%);
      font-size: 11px;
      color: #94a3b8;
      padding: 4px 12px;
      border-radius: 999px;
      background: rgba(15, 23, 42, 0.72);
      border: 1px solid rgba(255, 255, 255, 0.08);
      pointer-events: none;
    }

    .tic-author-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      margin-bottom: 3px;
    }

    .tic-author-left {
      display: flex;
      align-items: center;
      gap: 7px;
      min-width: 0;
    }

    .tic-avatar {
      width: 20px;
      height: 20px;
      border-radius: 50%;
      object-fit: cover;
      flex-shrink: 0;
      border: 1px solid rgba(255, 255, 255, 0.15);
    }

    .tic-author-name {
      font-size: 12px;
      font-weight: 600;
      color: #e2e8f0;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .tic-meta-stats {
      font-size: 11px;
      color: #94a3b8;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      max-width: 185px;
      flex-shrink: 0;
    }

    /* Text metadata body */
    .tic-body {
      padding: 11px 13px 13px;
      display: flex;
      flex-direction: column;
      gap: 5px;
    }

    .tic-title {
      font-size: 13.5px;
      font-weight: 600;
      line-height: 1.38;
      color: #f8fafc;
      display: -webkit-box;
      -webkit-line-clamp: 2;
      -webkit-box-orient: vertical;
      overflow: hidden;
      word-break: break-word;
    }

    .tic-desc {
      font-size: 12px;
      line-height: 1.48;
      color: #94a3b8;
      display: -webkit-box;
      -webkit-line-clamp: 2;
      -webkit-box-orient: vertical;
      overflow: hidden;
      word-break: break-word;
    }

    .tic-url {
      font-size: 11px;
      color: #64748b;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      margin-top: 2px;
    }
  `;

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function formatTime(sec) {
    if (!Number.isFinite(sec) || sec < 0) return '0:00';
    const total = Math.floor(sec);
    const m = Math.floor(total / 60);
    const s = total % 60;
    return `${m}:${s < 10 ? '0' : ''}${s}`;
  }

  function ensureCard() {
    if (hostEl) return;
    hostEl = document.createElement('div');
    hostEl.id = 'trench-info-card-host';
    shadowRoot = hostEl.attachShadow({ mode: 'open' });

    const style = document.createElement('style');
    style.textContent = CARD_STYLES;
    shadowRoot.appendChild(style);

    cardEl = document.createElement('div');
    cardEl.className = 'tic-card';
    cardEl.addEventListener('mouseenter', () => {
      cancelHide();
    });
    cardEl.addEventListener('mouseleave', (e) => {
      lastPointer.x = e.clientX;
      lastPointer.y = e.clientY;
      evaluateHover();
    });

    shadowRoot.appendChild(cardEl);

    // Universal Fullscreen Lightbox inside Shadow DOM
    lightboxEl = document.createElement('div');
    lightboxEl.className = 'tic-lightbox';
    lightboxEl.innerHTML = `
      <span class="tic-lb-counter">1 / 1</span>
      <div class="tic-lb-bar">
        <button type="button" class="tic-lb-btn tic-lb-zoom-out" title="缩小">－</button>
        <button type="button" class="tic-lb-btn tic-lb-zoom-reset" title="重置缩放">100%</button>
        <button type="button" class="tic-lb-btn tic-lb-zoom-in" title="放大">＋</button>
        <a class="tic-lb-btn tic-lb-raw" href="#" target="_blank" rel="noreferrer">原图 ↗</a>
        <button type="button" class="tic-lb-btn tic-lb-close" title="关闭 (Esc)">✕</button>
      </div>
      <button type="button" class="tic-lb-nav tic-lb-prev" title="上一张 (←)">‹</button>
      <div class="tic-lb-stage">
        <img class="tic-lb-img" alt="" referrerpolicy="no-referrer" draggable="false" />
      </div>
      <button type="button" class="tic-lb-nav tic-lb-next" title="下一张 (→)">›</button>
      <div class="tic-lb-hint">滚轮缩放 · 双击/单击切换 2x · Esc 或点击空白关闭</div>
    `;

    const lbImg = lightboxEl.querySelector('.tic-lb-img');
    const lbClose = lightboxEl.querySelector('.tic-lb-close');
    const lbPrev = lightboxEl.querySelector('.tic-lb-prev');
    const lbNext = lightboxEl.querySelector('.tic-lb-next');
    const lbZoomIn = lightboxEl.querySelector('.tic-lb-zoom-in');
    const lbZoomOut = lightboxEl.querySelector('.tic-lb-zoom-out');
    const lbZoomReset = lightboxEl.querySelector('.tic-lb-zoom-reset');

    let dragState = null;

    const applyLbTransform = () => {
      if (lightboxZoom <= 1) {
        lightboxZoom = 1;
        lightboxPan = { x: 0, y: 0 };
      }
      lbImg.style.transform = `translate3d(${lightboxPan.x}px, ${lightboxPan.y}px, 0) scale(${lightboxZoom})`;
      lbImg.classList.toggle('zoomed', lightboxZoom > 1);
      lbZoomReset.textContent = `${Math.round(lightboxZoom * 100)}%`;
    };

    lightboxEl._applyTransform = applyLbTransform;

    lightboxEl.addEventListener('click', (e) => {
      if (e.target === lightboxEl) closeLightbox();
    });
    lbClose.addEventListener('click', (e) => {
      e.stopPropagation();
      closeLightbox();
    });
    lbPrev.addEventListener('click', (e) => {
      e.stopPropagation();
      stepLightbox(-1);
    });
    lbNext.addEventListener('click', (e) => {
      e.stopPropagation();
      stepLightbox(1);
    });
    lbZoomIn.addEventListener('click', (e) => {
      e.stopPropagation();
      lightboxZoom = Math.min(3.5, +(lightboxZoom + 0.5).toFixed(2));
      applyLbTransform();
    });
    lbZoomOut.addEventListener('click', (e) => {
      e.stopPropagation();
      lightboxZoom = Math.max(1, +(lightboxZoom - 0.5).toFixed(2));
      applyLbTransform();
    });
    lbZoomReset.addEventListener('click', (e) => {
      e.stopPropagation();
      lightboxZoom = 1;
      lightboxPan = { x: 0, y: 0 };
      applyLbTransform();
    });

    lightboxEl.addEventListener(
      'wheel',
      (e) => {
        if (!isLightboxOpen) return;
        e.preventDefault();
        const delta = e.deltaY < 0 ? 0.25 : -0.25;
        lightboxZoom = Math.max(1, Math.min(3.5, +(lightboxZoom + delta).toFixed(2)));
        applyLbTransform();
      },
      { passive: false }
    );

    lbImg.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.stopPropagation();
      dragState = {
        startX: e.clientX,
        startY: e.clientY,
        panX: lightboxPan.x,
        panY: lightboxPan.y,
        moved: false,
      };
      if (lightboxZoom > 1) {
        lbImg.classList.add('dragging');
        lbImg.setPointerCapture(e.pointerId);
      }
    });

    lbImg.addEventListener('pointermove', (e) => {
      if (!dragState || lightboxZoom <= 1) return;
      const dx = e.clientX - dragState.startX;
      const dy = e.clientY - dragState.startY;
      if (Math.hypot(dx, dy) > 4) dragState.moved = true;
      lightboxPan.x = dragState.panX + dx;
      lightboxPan.y = dragState.panY + dy;
      applyLbTransform();
    });

    const endDrag = (e) => {
      if (!dragState) return;
      const wasMoved = dragState.moved;
      dragState = null;
      lbImg.classList.remove('dragging');
      try {
        lbImg.releasePointerCapture(e.pointerId);
      } catch {
        // ignore
      }
      if (!wasMoved) {
        lightboxZoom = lightboxZoom > 1 ? 1 : 2;
        if (lightboxZoom === 1) lightboxPan = { x: 0, y: 0 };
        applyLbTransform();
      }
    };
    lbImg.addEventListener('pointerup', endDrag);
    lbImg.addEventListener('pointercancel', endDrag);

    shadowRoot.appendChild(lightboxEl);
    document.documentElement.appendChild(hostEl);
  }

  function upgradeHighResUrl(src) {
    if (!src) return '';
    // Upgrade Weibo thumbnails (orj360 / bmiddle / wap360 / thumbnail / mw690) to /large/
    if (/sinaimg\.cn\/(?:orj360|bmiddle|wap360|thumbnail|mw690)\//i.test(src)) {
      return src.replace(/\/(?:orj360|bmiddle|wap360|thumbnail|mw690)\//i, '/large/');
    }
    return src;
  }

  function updateLightboxView() {
    if (!lightboxEl || !lightboxImages.length) return;
    const rawSrc = lightboxImages[lightboxIndex];
    const hdSrc = upgradeHighResUrl(rawSrc);

    const lbImg = lightboxEl.querySelector('.tic-lb-img');
    const lbCounter = lightboxEl.querySelector('.tic-lb-counter');
    const lbRaw = lightboxEl.querySelector('.tic-lb-raw');
    const lbPrev = lightboxEl.querySelector('.tic-lb-prev');
    const lbNext = lightboxEl.querySelector('.tic-lb-next');

    lightboxZoom = 1;
    lightboxPan = { x: 0, y: 0 };
    if (lightboxEl._applyTransform) lightboxEl._applyTransform();

    lbImg.onerror = () => {
      if (lbImg.src !== rawSrc) {
        lbImg.src = rawSrc;
      }
    };
    lbImg.src = hdSrc;
    lbRaw.href = hdSrc;

    const multi = lightboxImages.length > 1;
    lbCounter.textContent = `${lightboxIndex + 1} / ${lightboxImages.length}`;
    lbCounter.style.display = multi ? 'inline-block' : 'none';
    lbPrev.style.display = multi ? 'inline-flex' : 'none';
    lbNext.style.display = multi ? 'inline-flex' : 'none';
  }

  function openLightbox(images, startIdx = 0) {
    if (!Array.isArray(images) || !images.length) return;
    ensureCard();
    cancelHide();
    lightboxImages = images;
    lightboxIndex = Math.max(0, Math.min(images.length - 1, startIdx));
    isLightboxOpen = true;
    updateLightboxView();
    lightboxEl.classList.add('open');
  }

  function stepLightbox(delta) {
    if (!isLightboxOpen || lightboxImages.length <= 1) return;
    lightboxIndex = (lightboxIndex + delta + lightboxImages.length) % lightboxImages.length;
    updateLightboxView();
  }

  function closeLightbox() {
    if (!isLightboxOpen) return;
    isLightboxOpen = false;
    if (lightboxEl) lightboxEl.classList.remove('open');
    evaluateHover();
  }

  function destroyMedia() {
    isPointerInIframe = false;
    pendingPlayerPayload = null;
    if (activePlayerFrame) {
      try {
        activePlayerFrame.contentWindow?.postMessage({ type: 'TRENCH_STOP_VIDEO' }, '*');
      } catch {
        // ignore
      }
      activePlayerFrame = null;
    }
    if (activeHls) {
      try {
        activeHls.destroy();
      } catch {
        // ignore
      }
      activeHls = null;
    }
    if (activeVideo) {
      try {
        activeVideo.pause();
        activeVideo.removeAttribute('src');
        activeVideo.load();
      } catch {
        // ignore
      }
      activeVideo = null;
    }
  }

  function isCardVisible() {
    return Boolean(cardEl && cardEl.classList.contains('visible'));
  }

  function pointInRect(x, y, r, pad) {
    return x >= r.left - pad && x <= r.right + pad && y >= r.top - pad && y <= r.bottom + pad;
  }

  /** True while the pointer is over the anchor, the card, or the gap between them */
  function isPointerInSafeZone() {
    if (isPointerInIframe) return true;
    const { x, y } = lastPointer;
    if (x < 0 || y < 0 || !cardEl) return false;

    const cr = cardEl.getBoundingClientRect();
    if (pointInRect(x, y, cr, SAFE_PAD)) return true;

    if (currentAnchor && currentAnchor.isConnected) {
      const ar = currentAnchor.getBoundingClientRect();
      if (ar.width > 0 || ar.height > 0) {
        if (pointInRect(x, y, ar, 4)) return true;

        // Corridor between anchor and card (so moving the mouse onto the card never closes it)
        const oL = Math.max(ar.left, cr.left);
        const oR = Math.min(ar.right, cr.right);
        if (oL < oR) {
          const vT = Math.min(ar.top, cr.top);
          const vB = Math.max(ar.bottom, cr.bottom);
          if (x >= oL - SAFE_PAD && x <= oR + SAFE_PAD && y >= vT && y <= vB) return true;
        }
      }
    }
    return false;
  }

  function cancelHide() {
    clearTimeout(hideTimer);
    hidePending = false;
  }

  function scheduleHide(delay = HIDE_DELAY_MS) {
    if (hidePending || isLightboxOpen) return;
    hidePending = true;
    hideTimer = setTimeout(() => {
      hidePending = false;
      if (isScrubbing || isLightboxOpen) return;
      if (isPointerInSafeZone()) return;
      hideCard();
    }, delay);
  }

  function evaluateHover() {
    if (!isCardVisible() || isScrubbing || isLightboxOpen) return;
    if (isPointerInSafeZone()) cancelHide();
    else scheduleHide();
  }

  function hideCard() {
    clearTimeout(hoverTimer);
    cancelHide();
    requestSeq += 1;
    currentAnchor = null;
    currentUrl = '';
    isScrubbing = false;

    // Keep playing if the user popped the video out into Picture-in-Picture
    if (activeVideo && document.pictureInPictureElement === activeVideo) {
      if (cardEl) cardEl.classList.remove('visible');
      const pipVideo = activeVideo;
      pipVideo.addEventListener(
        'leavepictureinpicture',
        () => {
          if (activeVideo === pipVideo && !isCardVisible()) {
            destroyMedia();
            if (cardEl) cardEl.innerHTML = '';
          }
        },
        { once: true }
      );
      return;
    }

    destroyMedia();
    if (cardEl) {
      cardEl.classList.remove('visible');
      cardEl.innerHTML = '';
    }
  }

  function positionCard(rect) {
    if (!cardEl) return;
    const cardWidth = 392;
    const estHeight = cardEl.offsetHeight || 290;
    const margin = 12;

    let left = rect.left;
    if (left + cardWidth > window.innerWidth - margin) {
      left = window.innerWidth - cardWidth - margin;
    }
    if (left < margin) left = margin;

    let top = rect.bottom + 10;
    if (top + estHeight > window.innerHeight - margin) {
      const aboveTop = rect.top - estHeight - 10;
      top = aboveTop >= margin ? aboveTop : Math.max(margin, window.innerHeight - estHeight - margin);
    }

    cardEl.style.left = `${Math.round(left)}px`;
    cardEl.style.top = `${Math.round(top)}px`;
  }

  function renderLoading(url, rect, plat) {
    ensureCard();
    destroyMedia();
    let domain = url;
    try {
      domain = new URL(url).hostname.replace(/^www\./, '');
    } catch {
      // keep raw
    }

    cardEl.style.setProperty('--tic-accent', (plat && plat.accent) || '#10b981');
    const showQuickMini = plat && (plat.id === 'douyin' || plat.id === 'xiaohongshu');
    cardEl.innerHTML = `
      <div class="tic-header">
        <div class="tic-brand">
          <span class="tic-dot"></span>
          <span class="tic-domain">${escapeHtml((plat && plat.label) || domain)}</span>
        </div>
        <div class="tic-header-right">
          <span class="tic-badge">官网解析</span>
          <button type="button" class="tic-open tic-mini-btn" title="在精简悬浮小窗打开（自动复用单窗口）">▶ 小窗</button>
          <a class="tic-open" href="${escapeHtml(url)}" target="_blank" rel="noreferrer">打开 ↗</a>
        </div>
      </div>
      <div class="tic-loading">
        <span class="tic-spinner"></span>
        <span>正在解析${escapeHtml((plat && plat.label) || '')}内容与视频流…</span>
      </div>
      ${
        showQuickMini
          ? `<div style="padding:0 13px 12px;"><button type="button" class="tic-mini-cta">▶ 直接用迷你悬浮小窗查看（免等待 · 复用单窗）</button></div>`
          : ''
      }
    `;
    cardEl.classList.add('visible');
    positionCard(rect);

    cardEl.querySelectorAll('.tic-mini-btn, .tic-mini-cta').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        openMiniPopupWindow(url);
      });
    });
  }

  function mountVideoPlayer(data) {
    const video = cardEl.querySelector('.tic-video');
    const playBtn = cardEl.querySelector('.tic-play-btn');
    const muteBtn = cardEl.querySelector('.tic-mute-btn');
    const speedBtn = cardEl.querySelector('.tic-speed-btn');
    const pipBtn = cardEl.querySelector('.tic-pip-btn');
    const timeEl = cardEl.querySelector('.tic-time');
    const statusBadge = cardEl.querySelector('.tic-video-status');
    const progressWrap = cardEl.querySelector('.tic-progress-wrap');
    const playedBar = cardEl.querySelector('.tic-progress-played');
    const bufferedBar = cardEl.querySelector('.tic-progress-buffered');
    const errorBox = cardEl.querySelector('.tic-video-error');

    if (!video) return;
    activeVideo = video;
    playbackSpeedIdx = 0;

    video.muted = settings.autoplayMuted !== false;
    video.volume = typeof settings.defaultVolume === 'number' ? settings.defaultVolume : 0.85;
    video.loop = true;
    video.playsInline = true;

    const syncMuteUI = () => {
      if (video.muted || video.volume === 0) {
        muteBtn.classList.remove('unmuted');
        muteBtn.textContent = '🔇 开声';
        statusBadge.textContent = data.streamType === 'hls' ? 'HLS · 静音' : '静音播放';
      } else {
        muteBtn.classList.add('unmuted');
        muteBtn.textContent = '🔊 静音';
        statusBadge.textContent = data.streamType === 'hls' ? 'HLS · 有声' : '有声播放';
      }
    };

    const syncPlayUI = () => {
      playBtn.textContent = video.paused ? '▶ 播放' : '⏸ 暂停';
    };

    const syncProgress = () => {
      if (video.duration === Infinity) {
        timeEl.textContent = 'LIVE';
        playedBar.style.width = '100%';
        return;
      }
      if (Number.isFinite(video.duration) && video.duration > 0) {
        const pct = Math.min(100, (video.currentTime / video.duration) * 100);
        playedBar.style.width = `${pct}%`;
        timeEl.textContent = `${formatTime(video.currentTime)} / ${formatTime(video.duration)}`;

        if (video.buffered && video.buffered.length > 0) {
          const bufEnd = video.buffered.end(video.buffered.length - 1);
          bufferedBar.style.width = `${Math.min(100, (bufEnd / video.duration) * 100)}%`;
        }
      }
    };

    const showVideoError = (msg) => {
      video.style.display = 'none';
      const ctrl = cardEl.querySelector('.tic-controls');
      if (ctrl) ctrl.style.display = 'none';
      statusBadge.style.display = 'none';
      errorBox.classList.add('show');

      const fallbackPoster = data.poster || (Array.isArray(data.images) && data.images[0]) || '';
      errorBox.innerHTML = `
        ${
          fallbackPoster
            ? `<img class="tic-fallback-poster" src="${escapeHtml(fallbackPoster)}" alt="" title="点击放大封面" referrerpolicy="no-referrer" />`
            : ''
        }
        <div class="tic-fallback-overlay">
          <span class="tic-err-msg">${escapeHtml(msg)}</span>
          <div style="display:flex;gap:8px;align-items:center;">
            <button type="button" class="tic-btn unmuted tic-err-mini">▶ 迷你小窗播放</button>
            <a class="tic-open" href="${escapeHtml(data.url)}" target="_blank" rel="noreferrer">新标签页 ↗</a>
          </div>
        </div>
      `;

      const posterEl = errorBox.querySelector('.tic-fallback-poster');
      if (posterEl && fallbackPoster) {
        posterEl.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          openLightbox([fallbackPoster], 0);
        });
      }
      const miniEl = errorBox.querySelector('.tic-err-mini');
      if (miniEl) {
        miniEl.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          openMiniPopupWindow(data.url);
        });
      }
    };

    const attemptPlay = () => {
      const p = video.play();
      if (p && typeof p.catch === 'function') {
        p.catch(() => {
          video.muted = true;
          syncMuteUI();
          video.play().catch(() => {});
        });
      }
    };

    // Attach HLS.js or native source
    if (data.streamType === 'hls') {
      if (window.Hls && window.Hls.isSupported()) {
        const hls = new window.Hls({
          enableWorker: false,
          lowLatencyMode: true,
          backBufferLength: 30,
        });
        activeHls = hls;
        hls.loadSource(data.videoUrl);
        hls.attachMedia(video);
        hls.on(window.Hls.Events.MANIFEST_PARSED, () => {
          attemptPlay();
        });
        hls.on(window.Hls.Events.ERROR, (_evt, errData) => {
          if (errData && errData.fatal) {
            showVideoError('M3U8 视频流加载受限（可能存在防盗链或跨域限制）');
          }
        });
      } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
        video.src = data.videoUrl;
        attemptPlay();
      } else {
        showVideoError('当前浏览器环境不支持播放此 M3U8 流');
      }
    } else {
      video.src = data.videoUrl;
      attemptPlay();
    }

    video.addEventListener('play', syncPlayUI);
    video.addEventListener('pause', syncPlayUI);
    video.addEventListener('timeupdate', syncProgress);
    video.addEventListener('loadedmetadata', syncProgress);
    video.addEventListener('progress', syncProgress);
    video.addEventListener('error', () => {
      if (data.streamType !== 'hls') {
        showVideoError('该视频无法直接内嵌播放（可能受防盗链限制），可点击右上角新标签页观看。');
      }
    });

    const togglePlay = () => {
      if (video.paused) attemptPlay();
      else video.pause();
    };

    video.addEventListener('click', togglePlay);
    playBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      togglePlay();
    });

    muteBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      video.muted = !video.muted;
      if (!video.muted && video.volume === 0) {
        video.volume = settings.defaultVolume || 0.85;
      }
      syncMuteUI();
    });

    speedBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      playbackSpeedIdx = (playbackSpeedIdx + 1) % SPEEDS.length;
      const spd = SPEEDS[playbackSpeedIdx];
      video.playbackRate = spd;
      speedBtn.textContent = `${spd}x`;
    });

    pipBtn.addEventListener('click', async (e) => {
      e.stopPropagation();
      try {
        if (document.pictureInPictureElement) {
          await document.exitPictureInPicture();
        } else if (video.requestPictureInPicture) {
          await video.requestPictureInPicture();
        }
      } catch {
        // ignore PiP errors
      }
    });

    // Interactive seek scrubber
    const seekByClientX = (clientX) => {
      if (!Number.isFinite(video.duration) || video.duration <= 0) return;
      const r = progressWrap.getBoundingClientRect();
      const ratio = Math.max(0, Math.min(1, (clientX - r.left) / r.width));
      video.currentTime = ratio * video.duration;
      syncProgress();
    };

    progressWrap.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      isScrubbing = true;
      progressWrap.setPointerCapture(e.pointerId);
      seekByClientX(e.clientX);
    });
    progressWrap.addEventListener('pointermove', (e) => {
      if (!isScrubbing) return;
      seekByClientX(e.clientX);
    });
    const endScrub = (e) => {
      if (!isScrubbing) return;
      isScrubbing = false;
      try {
        progressWrap.releasePointerCapture(e.pointerId);
      } catch {
        // ignore
      }
      lastPointer.x = e.clientX;
      lastPointer.y = e.clientY;
      evaluateHover();
    };
    progressWrap.addEventListener('pointerup', endScrub);
    progressWrap.addEventListener('pointercancel', endScrub);

    syncMuteUI();
    syncPlayUI();
  }

  function openMiniPopupWindow(url) {
    if (!url) return;
    if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.sendMessage) {
      chrome.runtime.sendMessage({ type: 'OPEN_MINI_POPUP', url }, () => {
        hideCard();
      });
    } else {
      window.open(url, 'trench_mini_popup', 'popup=yes,width=400,height=680');
      hideCard();
    }
  }

  function renderPreview(data, rect) {
    if (!data || data.ignored) {
      hideCard();
      return;
    }

    ensureCard();
    destroyMedia();

    const accent = data.platformAccent || '#10b981';
    cardEl.style.setProperty('--tic-accent', accent);

    const platLabel = data.platformLabel || data.siteName || data.domain || '';
    const badgeText =
      data.kind === 'video'
        ? data.streamType === 'hls'
          ? `${platLabel} · M3U8`
          : `${platLabel} · 视频`
        : platLabel || '官网';

    const useExtensionPlayer =
      typeof chrome !== 'undefined' && chrome.runtime && typeof chrome.runtime.getURL === 'function';

    let mediaHtml = '';
    if (data.kind === 'video' && data.videoUrl) {
      if (useExtensionPlayer) {
        const frameSrc = chrome.runtime.getURL('player.html');
        mediaHtml = `
          <div class="tic-video-wrap">
            <iframe
              class="tic-player-frame"
              src="${escapeHtml(frameSrc)}"
              allow="autoplay; fullscreen; picture-in-picture"
            ></iframe>
          </div>
        `;
      } else {
        const posterAttr = data.poster ? ` poster="${escapeHtml(data.poster)}"` : '';
        mediaHtml = `
          <div class="tic-video-wrap">
            <video class="tic-video" muted autoplay loop playsinline preload="auto"${posterAttr}></video>
            <span class="tic-video-status">加载中…</span>
            <div class="tic-controls">
              <div class="tic-progress-wrap" title="拖动或点击跳转进度">
                <div class="tic-progress-track">
                  <div class="tic-progress-buffered"></div>
                  <div class="tic-progress-played"></div>
                </div>
              </div>
              <div class="tic-ctrl-row">
                <div class="tic-ctrl-left">
                  <button type="button" class="tic-btn tic-play-btn">⏸ 暂停</button>
                  <button type="button" class="tic-btn tic-mute-btn">🔇 开声</button>
                  <span class="tic-time">0:00 / 0:00</span>
                </div>
                <div class="tic-ctrl-right">
                  <button type="button" class="tic-btn tic-speed-btn" title="切换倍速">1x</button>
                  <button type="button" class="tic-btn tic-pip-btn" title="画中画悬浮播放">画中画</button>
                </div>
              </div>
            </div>
            <div class="tic-video-error">
              <span class="tic-err-msg">视频加载失败</span>
              <a class="tic-open" href="${escapeHtml(data.url)}" target="_blank" rel="noreferrer">在新标签页打开 ↗</a>
            </div>
          </div>
        `;
      }
    } else if (Array.isArray(data.images) && data.images.length > 1) {
      const imgs = data.images
        .slice(0, 4)
        .map(
          (src, idx) =>
            `<img src="${escapeHtml(src)}" data-lb-idx="${idx}" alt="" title="点击放大查看" referrerpolicy="no-referrer" />`
        )
        .join('');
      mediaHtml = `<div class="tic-gallery">${imgs}</div>`;
    } else if ((Array.isArray(data.images) && data.images[0]) || data.image) {
      const src = (Array.isArray(data.images) && data.images[0]) || data.image;
      mediaHtml = `
        <div class="tic-img-wrap">
          <img class="tic-img" src="${escapeHtml(src)}" data-lb-idx="0" alt="" title="点击放大查看" referrerpolicy="no-referrer" />
        </div>
      `;
    }

    const authorHtml =
      data.author || data.meta
        ? `
          <div class="tic-author-row">
            <div class="tic-author-left">
              ${data.avatar ? `<img class="tic-avatar" src="${escapeHtml(data.avatar)}" alt="" referrerpolicy="no-referrer" />` : ''}
              <span class="tic-author-name">${escapeHtml(data.author || '')}</span>
            </div>
            ${data.meta ? `<span class="tic-meta-stats">${escapeHtml(data.meta)}</span>` : ''}
          </div>
        `
        : '';

    const showMiniCta =
      data.kind !== 'video' &&
      (data.platform === 'douyin' ||
        (data.platform === 'xiaohongshu' && (!data.images || data.images.length === 0)));

    cardEl.innerHTML = `
      <div class="tic-header">
        <div class="tic-brand">
          <span class="tic-dot"></span>
          <span class="tic-domain">${escapeHtml(data.siteName || data.domain || '')}</span>
        </div>
        <div class="tic-header-right">
          <span class="tic-badge">${escapeHtml(badgeText)}</span>
          <button type="button" class="tic-open tic-mini-btn" title="在精简悬浮小窗打开（自动复用单窗口）">▶ 小窗</button>
          <a class="tic-open" href="${escapeHtml(data.url)}" target="_blank" rel="noreferrer">打开 ↗</a>
        </div>
      </div>
      ${mediaHtml}
      <div class="tic-body">
        ${authorHtml}
        <div class="tic-title">${escapeHtml(data.title || data.url)}</div>
        ${data.description ? `<div class="tic-desc">${escapeHtml(data.description)}</div>` : ''}
        ${
          showMiniCta
            ? `<button type="button" class="tic-mini-cta">▶ 迷你悬浮小窗直接播放（免 API · 复用单窗）</button>`
            : ''
        }
        <div class="tic-url">${escapeHtml(data.url)}</div>
      </div>
    `;

    cardEl.classList.add('visible');
    requestAnimationFrame(() => positionCard(rect));

    cardEl.querySelectorAll('.tic-mini-btn, .tic-mini-cta').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        openMiniPopupWindow(data.url);
      });
    });

    if (data.kind === 'video' && data.videoUrl) {
      if (useExtensionPlayer) {
        const frame = cardEl.querySelector('.tic-player-frame');
        if (frame) {
          activePlayerFrame = frame;
          pendingPlayerPayload = {
            type: 'TRENCH_LOAD_VIDEO',
            videoUrl: data.videoUrl,
            videoUrls: data.videoUrls || [data.videoUrl],
            streamType: data.streamType || 'native',
            poster: data.poster || (Array.isArray(data.images) && data.images[0]) || '',
            pageUrl: data.url,
            autoplayMuted: settings.autoplayMuted !== false,
            defaultVolume: typeof settings.defaultVolume === 'number' ? settings.defaultVolume : 0.85,
          };
          frame.addEventListener('load', () => {
            if (frame === activePlayerFrame && pendingPlayerPayload) {
              const payload = pendingPlayerPayload;
              pendingPlayerPayload = null;
              frame.contentWindow?.postMessage(payload, '*');
            }
          });
        }
      } else {
        mountVideoPlayer(data);
      }
    } else {
      const previewImgs =
        Array.isArray(data.images) && data.images.length
          ? data.images.slice(0, 4)
          : data.image
          ? [data.image]
          : [];
      if (previewImgs.length) {
        cardEl.querySelectorAll('img[data-lb-idx]').forEach((imgEl) => {
          imgEl.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            const idx = Number(imgEl.getAttribute('data-lb-idx')) || 0;
            openLightbox(previewImgs, idx);
          });
        });
      }
    }
  }

  /**
   * Determines whether an <a> element represents a token's "Website (官网)" link
   * pointing to one of the 5 enabled mainstream platforms (Weibo, Xiaohongshu, WeChat MP,
   * Twitter/X, Douyin), filtering out site navigation, footers, and non-Website slots.
   */
  function getEligiblePlatform(anchor) {
    if (!anchor || !anchor.href) return null;
    const href = anchor.href;
    if (!/^https?:\/\//i.test(href)) return null;

    // Never trigger on page footer or site-level navigation chrome
    if (anchor.closest('footer, nav')) return null;

    // 1. Target URL must belong to one of the 5 enabled mainstream platforms
    const plat = matchTargetPlatform(href, settings.enabledPlatforms);
    if (!plat) return null;

    // Skip same-origin internal navigation unless in local demo mode
    if (!window.__TRENCH_DEMO_MODE__) {
      try {
        const target = new URL(href);
        if (target.origin === location.origin) return null;
      } catch {
        return null;
      }
    }

    // 2. Token Website-slot filter (when enabled, default ON)
    if (settings.websiteSlotOnly !== false) {
      const slotAttr = (anchor.getAttribute('data-trench-slot') || '').toLowerCase();
      if (slotAttr === 'website') return plat;
      if (slotAttr && slotAttr !== 'website') return null;

      const labelBag = [
        anchor.getAttribute('aria-label') || '',
        anchor.getAttribute('title') || '',
        anchor.getAttribute('data-testid') || '',
        anchor.getAttribute('data-tooltip') || '',
        anchor.textContent || '',
      ]
        .join(' ')
        .trim()
        .toLowerCase();

      // Explicit Website / 官网 button always passes
      if (/(?:\bwebsite\b|\bweb\b|\bsite\b|官网|官方网站)/i.test(labelBag)) {
        return plat;
      }

      // Explicit non-Website social buttons (Telegram, Discord, dedicated X/Twitter button, explorers)
      if (/^(?:x|twitter|推特|telegram|tg|discord|solscan|bscscan|etherscan)$/i.test(labelBag)) {
        return null;
      }

      // Weibo, Xiaohongshu, WeChat MP, Douyin have no separate icon slots on Pump.fun/GMGN/Axiom/DexScreener:
      // when they appear on a token page/card, they come from the token's Website (官网) field.
      if (plat.id !== 'twitter') {
        return plat;
      }

      // For Twitter/X links on trading terminals: distinguish the Website (globe) icon from the separate X icon
      const svg = anchor.querySelector('svg');
      const hasVisibleText = (anchor.textContent || '').trim().length > 0;
      if (svg && !hasVisibleText) {
        const svgMarkup = (svg.outerHTML || '').toLowerCase();
        const isGlobeIcon =
          svg.querySelector('circle, ellipse') !== null ||
          /(?:globe|world|earth|website|link|chain|external)/i.test(svgMarkup);
        if (!isGlobeIcon) {
          // Icon-only X/Twitter logo button (not the Website globe slot) -> skip when websiteSlotOnly is ON
          return null;
        }
      }
    }

    return plat;
  }

  function requestPreviewForAnchor(anchor, plat) {
    const href = anchor.href;
    if (!href || !plat) return;

    cancelHide();
    currentAnchor = anchor;
    currentUrl = href;
    const seq = ++requestSeq;
    const rect = anchor.getBoundingClientRect();

    // Local demo fallback when opened standalone outside Chrome extension runtime
    if (typeof chrome === 'undefined' || !chrome.runtime || !chrome.runtime.sendMessage) {
      if (typeof window.__TRENCH_DEMO_RESOLVER__ === 'function') {
        renderLoading(href, rect, plat);
        Promise.resolve(window.__TRENCH_DEMO_RESOLVER__(href, plat)).then((data) => {
          if (seq !== requestSeq) return;
          renderPreview(data, anchor.getBoundingClientRect());
        });
      }
      return;
    }

    renderLoading(href, rect, plat);

    // Client-side safety timeout so the card can NEVER spin forever
    let settled = false;
    const clientTimeout = setTimeout(() => {
      if (settled || seq !== requestSeq) return;
      settled = true;
      renderPreview(
        {
          platform: plat.id,
          platformLabel: plat.label,
          platformAccent: plat.accent,
          kind: 'post',
          title: `${plat.label}解析超时`,
          description: '目标平台响应较慢，可直接点下方「迷你小窗」或右上角「打开 ↗」。',
          siteName: plat.label,
          domain: new URL(href).hostname,
          url: href,
        },
        anchor.getBoundingClientRect()
      );
    }, 12000);

    try {
      chrome.runtime.sendMessage({ type: 'FETCH_LINK_PREVIEW', url: href }, (res) => {
        if (settled || seq !== requestSeq) return;
        settled = true;
        clearTimeout(clientTimeout);
        if (chrome.runtime.lastError || !res || !res.ok || !res.data) {
          renderPreview(
            {
              platform: plat.id,
              platformLabel: plat.label,
              platformAccent: plat.accent,
              kind: 'post',
              title: `${plat.label}链接`,
              description: '预览请求未能完成，点击下方「迷你小窗」或右上角可直接访问。',
              siteName: plat.label,
              domain: new URL(href).hostname,
              url: href,
            },
            anchor.getBoundingClientRect()
          );
          return;
        }
        renderPreview(res.data, anchor.getBoundingClientRect());
      });
    } catch {
      settled = true;
      clearTimeout(clientTimeout);
      renderPreview(
        {
          platform: plat.id,
          platformLabel: plat.label,
          platformAccent: plat.accent,
          kind: 'post',
          title: '扩展刚刚已更新',
          description: '请按 F5 刷新当前看盘网页，新版悬浮窗与小窗功能即可生效。',
          siteName: plat.label,
          domain: new URL(href).hostname,
          url: href,
        },
        anchor.getBoundingClientRect()
      );
    }
  }

  function onMouseOver(e) {
    if (!isActiveOnThisSite) return;
    if (hostEl && (e.target === hostEl || hostEl.contains(e.target))) return;

    const anchor = e.target && e.target.closest ? e.target.closest('a[href]') : null;
    if (!anchor) return;

    const plat = getEligiblePlatform(anchor);
    if (!plat) return;

    if (anchor === currentAnchor && currentUrl === anchor.href) {
      cancelHide();
      return;
    }

    // Note: do NOT cancel the pending hide of the previous card here,
    // otherwise sweeping across several links leaves a stale card open.
    clearTimeout(hoverTimer);
    hoverTimer = setTimeout(() => {
      requestPreviewForAnchor(anchor, plat);
    }, settings.hoverDelayMs || 240);
  }

  function onMouseOut(e) {
    if (!isActiveOnThisSite) return;
    lastPointer.x = e.clientX;
    lastPointer.y = e.clientY;

    // Note: crossing from the page into our cross-origin player.html iframe ALSO fires
    // mouseout with relatedTarget === null! Only treat it as leaving the browser window
    // if the pointer is outside the card rect.
    if (!e.relatedTarget) {
      if (isCardVisible() && cardEl && pointInRect(e.clientX, e.clientY, cardEl.getBoundingClientRect(), SAFE_PAD)) {
        isPointerInIframe = true;
        cancelHide();
        return;
      }
      lastPointer.x = -1;
      lastPointer.y = -1;
      clearTimeout(hoverTimer);
      if (isCardVisible()) scheduleHide();
      return;
    }

    const anchor = e.target && e.target.closest ? e.target.closest('a[href]') : null;
    if (!anchor) return;
    if (anchor.contains(e.relatedTarget)) return;

    clearTimeout(hoverTimer);
    evaluateHover();
  }

  function onPointerMove(e) {
    isPointerInIframe = false;
    lastPointer.x = e.clientX;
    lastPointer.y = e.clientY;
    if (!isCardVisible() || moveRaf) return;
    moveRaf = requestAnimationFrame(() => {
      moveRaf = 0;
      evaluateHover();
    });
  }

  window.addEventListener('message', (e) => {
    if (!activePlayerFrame || e.source !== activePlayerFrame.contentWindow) return;
    const msg = e.data;
    if (!msg || typeof msg !== 'object') return;

    if (msg.type === 'TRENCH_PLAYER_READY' && pendingPlayerPayload) {
      const payload = pendingPlayerPayload;
      pendingPlayerPayload = null;
      activePlayerFrame.contentWindow?.postMessage(payload, '*');
    } else if (msg.type === 'TRENCH_PLAYER_HOVER') {
      isPointerInIframe = Boolean(msg.inside);
      if (isPointerInIframe) cancelHide();
      else evaluateHover();
    } else if (msg.type === 'TRENCH_PLAYER_SCRUB') {
      isScrubbing = Boolean(msg.active);
      if (!isScrubbing) evaluateHover();
    } else if (msg.type === 'TRENCH_OPEN_MINI' && msg.url) {
      openMiniPopupWindow(msg.url);
    } else if (msg.type === 'TRENCH_OPEN_LIGHTBOX' && msg.src) {
      openLightbox([msg.src], 0);
    }
  });

  // Page scrolled / feed re-rendered: the anchor may have moved away from the pointer
  function onScrollOrResize() {
    if (!isCardVisible()) return;
    evaluateHover();
  }

  function onKeyDown(e) {
    if (isLightboxOpen) {
      if (e.key === 'Escape') {
        e.preventDefault();
        closeLightbox();
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        stepLightbox(-1);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        stepLightbox(1);
      }
      return;
    }
    if (e.key === 'Escape') {
      hideCard();
    }
  }

  function evaluateActiveState() {
    if (window.__TRENCH_DEMO_MODE__) {
      isActiveOnThisSite = true;
      return;
    }
    isActiveOnThisSite = Boolean(
      settings.enabled && isDomainAllowed(window.location.hostname, settings.allowedDomains)
    );
    if (!isActiveOnThisSite) {
      hideCard();
    }
  }

  document.addEventListener('mouseover', onMouseOver, true);
  document.addEventListener('mouseout', onMouseOut, true);
  document.addEventListener('mousemove', onPointerMove, { capture: true, passive: true });
  document.addEventListener('keydown', onKeyDown, true);
  window.addEventListener('scroll', onScrollOrResize, { capture: true, passive: true });
  window.addEventListener('resize', onScrollOrResize, { passive: true });
  window.addEventListener('blur', () => {
    // Clicking inside our own extension player iframe (progress bar / unmute / pause)
    // blurs the host page window — do NOT close the card!
    if (
      isPointerInIframe ||
      isScrubbing ||
      (hostEl && document.activeElement === hostEl) ||
      (shadowRoot && activePlayerFrame && shadowRoot.activeElement === activePlayerFrame)
    ) {
      return;
    }
    if (isLightboxOpen) closeLightbox();
    if (isCardVisible()) hideCard();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      if (isLightboxOpen) closeLightbox();
      if (isCardVisible()) hideCard();
    }
  });

  // Safety net: if the hovered link was removed by a live feed re-render, close the card
  setInterval(() => {
    if (isCardVisible() && currentAnchor && !currentAnchor.isConnected) {
      evaluateHover();
    }
  }, 500);

  if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
    chrome.storage.local.get('settings', (res) => {
      if (res && res.settings) {
        settings = { ...DEFAULT_SETTINGS, ...res.settings };
      }
      evaluateActiveState();
    });

    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === 'local' && changes.settings && changes.settings.newValue) {
        settings = { ...DEFAULT_SETTINGS, ...changes.settings.newValue };
        evaluateActiveState();
      }
    });
  } else {
    evaluateActiveState();
  }
})();
