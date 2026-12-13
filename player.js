/* Extension-origin Video Player — immune to host-page CSP (media-src) */
(() => {
  const video = document.getElementById('video');
  const statusBadge = document.getElementById('status');
  const controlsEl = document.getElementById('controls');
  const progressWrap = document.getElementById('progress-wrap');
  const playedBar = document.getElementById('progress-played');
  const bufferedBar = document.getElementById('progress-buffered');
  const playBtn = document.getElementById('play-btn');
  const muteBtn = document.getElementById('mute-btn');
  const speedBtn = document.getElementById('speed-btn');
  const pipBtn = document.getElementById('pip-btn');
  const timeEl = document.getElementById('time');
  const errorBox = document.getElementById('error-box');

  const SPEEDS = [1, 1.5, 2];
  let speedIdx = 0;
  let activeHls = null;
  let activeBlobUrl = '';
  let currentCfg = null;
  let candidateList = [];
  let candidateIdx = 0;
  let triedBlobFallback = false;
  let isScrubbing = false;

  function formatTime(sec) {
    if (!Number.isFinite(sec) || sec < 0) return '0:00';
    const total = Math.floor(sec);
    const m = Math.floor(total / 60);
    const s = total % 60;
    return `${m}:${s < 10 ? '0' : ''}${s}`;
  }

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function cleanupSources() {
    if (activeHls) {
      try {
        activeHls.destroy();
      } catch {
        // ignore
      }
      activeHls = null;
    }
    if (activeBlobUrl) {
      try {
        URL.revokeObjectURL(activeBlobUrl);
      } catch {
        // ignore
      }
      activeBlobUrl = '';
    }
  }

  function syncMuteUI() {
    const isHls = currentCfg && currentCfg.streamType === 'hls';
    if (video.muted || video.volume === 0) {
      muteBtn.classList.remove('unmuted');
      muteBtn.textContent = '🔇 开声';
      statusBadge.textContent = isHls ? 'HLS · 静音' : '静音播放';
    } else {
      muteBtn.classList.add('unmuted');
      muteBtn.textContent = '🔊 静音';
      statusBadge.textContent = isHls ? 'HLS · 有声' : '有声播放';
    }
  }

  function syncPlayUI() {
    playBtn.textContent = video.paused ? '▶ 播放' : '⏸ 暂停';
  }

  function syncProgress() {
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
  }

  function attemptPlay() {
    const p = video.play();
    if (p && typeof p.catch === 'function') {
      p.catch(() => {
        video.muted = true;
        syncMuteUI();
        video.play().catch(() => {});
      });
    }
  }

  function showError(msg) {
    video.style.display = 'none';
    controlsEl.style.display = 'none';
    statusBadge.style.display = 'none';
    errorBox.classList.add('show');

    const poster = (currentCfg && currentCfg.poster) || '';
    const pageUrl = (currentCfg && currentCfg.pageUrl) || '';
    errorBox.innerHTML = `
      ${poster ? `<img class="fallback-poster" id="fb-poster" src="${escapeHtml(poster)}" alt="" title="点击放大封面" referrerpolicy="no-referrer" />` : ''}
      <div class="fallback-overlay">
        <span>${escapeHtml(msg)}</span>
        <div style="display:flex;gap:8px;align-items:center;">
          <button type="button" class="btn unmuted" id="fb-mini">▶ 迷你小窗播放</button>
          <a class="btn" href="${escapeHtml(pageUrl)}" target="_blank" rel="noreferrer">新标签页 ↗</a>
        </div>
      </div>
    `;

    const fbPoster = document.getElementById('fb-poster');
    if (fbPoster && poster) {
      fbPoster.addEventListener('click', () => {
        window.parent.postMessage({ type: 'TRENCH_OPEN_LIGHTBOX', src: poster }, '*');
      });
    }
    const fbMini = document.getElementById('fb-mini');
    if (fbMini && pageUrl) {
      fbMini.addEventListener('click', () => {
        window.parent.postMessage({ type: 'TRENCH_OPEN_MINI', url: pageUrl }, '*');
      });
    }
  }

  async function tryBlobFetchPlayback() {
    if (triedBlobFallback) return false;
    triedBlobFallback = true;
    statusBadge.textContent = '缓存加速中…';

    for (const url of candidateList) {
      try {
        const res = await fetch(url);
        if (!res.ok) continue;
        const len = Number(res.headers.get('content-length') || 0);
        if (len > 35 * 1024 * 1024) continue; // cap in-memory blob at 35MB
        const blob = await res.blob();
        if (!blob || blob.size < 1024) continue;
        activeBlobUrl = URL.createObjectURL(blob);
        video.src = activeBlobUrl;
        attemptPlay();
        return true;
      } catch {
        // try next mirror
      }
    }
    return false;
  }

  function loadCurrentCandidate() {
    const srcUrl = candidateList[candidateIdx];
    if (!srcUrl) {
      tryBlobFetchPlayback().then((ok) => {
        if (!ok) {
          const code = video.error ? ` (code ${video.error.code})` : '';
          showError(`该视频流加载失败${code}，可点下方迷你小窗直接观看。`);
        }
      });
      return;
    }

    const isHls =
      (currentCfg && currentCfg.streamType === 'hls') || /\.m3u8(\?|$)/i.test(srcUrl);

    if (isHls) {
      if (window.Hls && window.Hls.isSupported()) {
        const hls = new window.Hls({ enableWorker: false, lowLatencyMode: true, backBufferLength: 30 });
        activeHls = hls;
        hls.loadSource(srcUrl);
        hls.attachMedia(video);
        hls.on(window.Hls.Events.MANIFEST_PARSED, () => attemptPlay());
        hls.on(window.Hls.Events.ERROR, (_evt, data) => {
          if (data && data.fatal) {
            cleanupSources();
            candidateIdx += 1;
            loadCurrentCandidate();
          }
        });
      } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
        video.src = srcUrl;
        attemptPlay();
      } else {
        showError('当前浏览器不支持播放此 M3U8 视频流');
      }
    } else {
      video.src = srcUrl;
      attemptPlay();
    }
  }

  function startPlayback(cfg) {
    cleanupSources();
    currentCfg = cfg;
    speedIdx = 0;
    triedBlobFallback = false;
    candidateIdx = 0;

    const list = [];
    if (Array.isArray(cfg.videoUrls)) {
      for (const u of cfg.videoUrls) {
        if (u && !list.includes(u)) list.push(u);
      }
    }
    if (cfg.videoUrl && !list.includes(cfg.videoUrl)) {
      list.unshift(cfg.videoUrl);
    }
    candidateList = list;

    video.style.display = 'block';
    controlsEl.style.display = 'flex';
    statusBadge.style.display = 'inline-block';
    errorBox.classList.remove('show');
    errorBox.innerHTML = '';

    if (cfg.poster) video.poster = cfg.poster;
    video.muted = cfg.autoplayMuted !== false;
    video.volume = typeof cfg.defaultVolume === 'number' ? cfg.defaultVolume : 0.85;
    video.playbackRate = 1;
    speedBtn.textContent = '1x';
    syncMuteUI();
    syncPlayUI();

    loadCurrentCandidate();
  }

  video.addEventListener('error', () => {
    if (!currentCfg) return;
    if (activeBlobUrl) {
      const code = video.error ? ` (code ${video.error.code})` : '';
      showError(`视频解码失败${code}，可点击下方迷你小窗直接观看。`);
      return;
    }
    candidateIdx += 1;
    loadCurrentCandidate();
  });

  video.addEventListener('play', syncPlayUI);
  video.addEventListener('pause', syncPlayUI);
  video.addEventListener('timeupdate', syncProgress);
  video.addEventListener('loadedmetadata', syncProgress);
  video.addEventListener('progress', syncProgress);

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
      video.volume = (currentCfg && currentCfg.defaultVolume) || 0.85;
    }
    syncMuteUI();
  });

  speedBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    speedIdx = (speedIdx + 1) % SPEEDS.length;
    video.playbackRate = SPEEDS[speedIdx];
    speedBtn.textContent = `${SPEEDS[speedIdx]}x`;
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
      // ignore
    }
  });

  // Scrubber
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
    window.parent.postMessage({ type: 'TRENCH_PLAYER_SCRUB', active: true }, '*');
  });
  progressWrap.addEventListener('pointermove', (e) => {
    if (isScrubbing) seekByClientX(e.clientX);
  });
  const endScrub = (e) => {
    if (!isScrubbing) return;
    isScrubbing = false;
    try {
      progressWrap.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    window.parent.postMessage({ type: 'TRENCH_PLAYER_SCRUB', active: false }, '*');
  };
  progressWrap.addEventListener('pointerup', endScrub);
  progressWrap.addEventListener('pointercancel', endScrub);

  // Keep parent hover card alive while pointer is inside or interacting with the iframe
  const markInside = () => {
    window.parent.postMessage({ type: 'TRENCH_PLAYER_HOVER', inside: true }, '*');
  };
  document.addEventListener('pointerenter', markInside);
  document.addEventListener('pointermove', markInside);
  document.addEventListener('pointerdown', markInside, true);
  document.addEventListener('mouseover', markInside);
  document.addEventListener('mouseleave', () => {
    if (!isScrubbing) {
      window.parent.postMessage({ type: 'TRENCH_PLAYER_HOVER', inside: false }, '*');
    }
  });

  window.addEventListener('message', (e) => {
    const msg = e.data;
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'TRENCH_LOAD_VIDEO') {
      startPlayback(msg);
    } else if (msg.type === 'TRENCH_STOP_VIDEO') {
      cleanupSources();
      video.pause();
      video.removeAttribute('src');
      video.load();
    }
  });

  window.addEventListener('beforeunload', cleanupSources);
  window.parent.postMessage({ type: 'TRENCH_PLAYER_READY' }, '*');
})();
