(() => {
  const {
    DEFAULT_SETTINGS,
    DEFAULT_ENABLED_PLATFORMS,
    TARGET_PLATFORMS,
    normalizeDomain,
    isDomainAllowed,
  } = window.TRENCH_CONFIG;

  const toggleEnabled = document.getElementById('toggle-enabled');
  const toggleWebsiteOnly = document.getElementById('toggle-website-only');
  const toggleMuted = document.getElementById('toggle-muted');
  const hoverDelayInput = document.getElementById('hover-delay');
  const delayValueEl = document.getElementById('delay-value');
  const currentHostEl = document.getElementById('current-host');
  const toggleCurrentBtn = document.getElementById('toggle-current-site');
  const platformCountEl = document.getElementById('platform-count');
  const platformGridEl = document.getElementById('platform-grid');
  const domainCountEl = document.getElementById('domain-count');
  const domainListEl = document.getElementById('domain-list');
  const addDomainForm = document.getElementById('add-domain-form');
  const domainInput = document.getElementById('domain-input');
  const modeTabs = document.querySelectorAll('.mode-tab');
  const tikhubForm = document.getElementById('tikhub-form');
  const tikhubKeyInput = document.getElementById('tikhub-key-input');
  const toggleKeyVisBtn = document.getElementById('toggle-key-vis');
  const tikhubBaseSelect = document.getElementById('tikhub-base-select');
  const testTikhubBtn = document.getElementById('test-tikhub-btn');
  const tikhubTestResult = document.getElementById('tikhub-test-result');
  const parserApiForm = document.getElementById('parser-api-form');
  const parserApiInput = document.getElementById('parser-api-input');
  const parserTokenInput = document.getElementById('parser-token-input');
  const clearCacheBtn = document.getElementById('clear-cache-btn');
  const statusMsgEl = document.getElementById('status-msg');

  let settings = {
    ...DEFAULT_SETTINGS,
    enabledPlatforms: { ...DEFAULT_ENABLED_PLATFORMS },
  };
  let activeHost = '';

  function flashStatus(msg) {
    statusMsgEl.textContent = msg;
    clearTimeout(flashStatus._t);
    flashStatus._t = setTimeout(() => {
      statusMsgEl.textContent = '';
    }, 1800);
  }

  async function saveSettings() {
    await chrome.storage.local.set({ settings });
    render();
  }

  function renderCurrentSite() {
    if (!activeHost) {
      currentHostEl.textContent = '非普通网页';
      toggleCurrentBtn.textContent = '不可用';
      toggleCurrentBtn.disabled = true;
      toggleCurrentBtn.classList.add('inactive');
      return;
    }

    currentHostEl.textContent = activeHost;
    toggleCurrentBtn.disabled = false;
    const allowed = isDomainAllowed(activeHost, settings.allowedDomains);
    if (allowed) {
      toggleCurrentBtn.textContent = '已启用 · 点击停用';
      toggleCurrentBtn.classList.remove('inactive');
    } else {
      toggleCurrentBtn.textContent = '未启用 · 点击加入';
      toggleCurrentBtn.classList.add('inactive');
    }
  }

  function renderPlatforms() {
    const flags = settings.enabledPlatforms || DEFAULT_ENABLED_PLATFORMS;
    const keys = Object.keys(TARGET_PLATFORMS);
    const activeCount = keys.filter((k) => flags[k] !== false).length;
    platformCountEl.textContent = `${activeCount} / ${keys.length}`;
    platformGridEl.innerHTML = '';

    keys.forEach((key) => {
      const plat = TARGET_PLATFORMS[key];
      const active = flags[key] !== false;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `plat-chip${active ? ' active' : ''}`;
      btn.style.setProperty('--p-accent', plat.accent);
      btn.innerHTML = `<span class="p-dot"></span><span>${plat.label}</span>`;
      btn.addEventListener('click', () => {
        settings.enabledPlatforms = {
          ...DEFAULT_ENABLED_PLATFORMS,
          ...settings.enabledPlatforms,
          [key]: !active,
        };
        saveSettings();
        flashStatus(`${!active ? '已开启' : '已关闭'} ${plat.label}`);
      });
      platformGridEl.appendChild(btn);
    });
  }

  function render() {
    toggleEnabled.checked = Boolean(settings.enabled);
    toggleWebsiteOnly.checked = settings.websiteSlotOnly !== false;
    toggleMuted.checked = settings.autoplayMuted !== false;
    hoverDelayInput.value = String(settings.hoverDelayMs || 240);
    delayValueEl.textContent = `${settings.hoverDelayMs || 240} ms`;

    const mode = settings.parserMode === 'custom' ? 'custom' : 'tikhub';
    modeTabs.forEach((tab) => {
      tab.classList.toggle('active', tab.dataset.mode === mode);
    });
    if (tikhubForm) tikhubForm.classList.toggle('hidden', mode !== 'tikhub');
    if (parserApiForm) parserApiForm.classList.toggle('hidden', mode !== 'custom');

    if (tikhubKeyInput) tikhubKeyInput.value = settings.tikhubApiKey || '';
    if (tikhubBaseSelect) tikhubBaseSelect.value = settings.tikhubBaseUrl || 'https://api.tikhub.io';
    if (parserApiInput) parserApiInput.value = settings.customParserUrl || '';
    if (parserTokenInput) parserTokenInput.value = settings.customParserToken || '';

    renderPlatforms();

    const domains = settings.allowedDomains || [];
    domainCountEl.textContent = `${domains.length} 个`;
    domainListEl.innerHTML = '';

    domains.forEach((d) => {
      const chip = document.createElement('span');
      chip.className = 'domain-chip';
      const label = document.createElement('span');
      label.textContent = d;
      const rmBtn = document.createElement('button');
      rmBtn.type = 'button';
      rmBtn.textContent = '×';
      rmBtn.title = `移除 ${d}`;
      rmBtn.addEventListener('click', () => {
        settings.allowedDomains = settings.allowedDomains.filter((item) => item !== d);
        saveSettings();
        flashStatus(`已移除 ${d}`);
      });
      chip.appendChild(label);
      chip.appendChild(rmBtn);
      domainListEl.appendChild(chip);
    });

    renderCurrentSite();
  }

  toggleEnabled.addEventListener('change', () => {
    settings.enabled = toggleEnabled.checked;
    saveSettings();
    flashStatus(settings.enabled ? '已开启解析卡' : '已暂停解析卡');
  });

  toggleWebsiteOnly.addEventListener('change', () => {
    settings.websiteSlotOnly = toggleWebsiteOnly.checked;
    saveSettings();
    flashStatus(settings.websiteSlotOnly ? '仅解析代币官网链接' : '解析页面内全部 5 平台链接');
  });

  toggleMuted.addEventListener('change', () => {
    settings.autoplayMuted = toggleMuted.checked;
    saveSettings();
  });

  hoverDelayInput.addEventListener('input', () => {
    delayValueEl.textContent = `${hoverDelayInput.value} ms`;
  });

  hoverDelayInput.addEventListener('change', () => {
    settings.hoverDelayMs = Number(hoverDelayInput.value);
    saveSettings();
  });

  toggleCurrentBtn.addEventListener('click', () => {
    if (!activeHost) return;
    const allowed = isDomainAllowed(activeHost, settings.allowedDomains);
    if (allowed) {
      settings.allowedDomains = settings.allowedDomains.filter(
        (d) => !isDomainAllowed(activeHost, [d])
      );
      flashStatus(`已在 ${activeHost} 停用`);
    } else {
      settings.allowedDomains = Array.from(new Set([activeHost, ...settings.allowedDomains]));
      flashStatus(`已加入 ${activeHost}`);
    }
    saveSettings();
  });

  addDomainForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const cleaned = normalizeDomain(domainInput.value);
    if (!cleaned) return;
    if (!settings.allowedDomains.includes(cleaned)) {
      settings.allowedDomains = [cleaned, ...settings.allowedDomains];
      saveSettings();
      flashStatus(`已添加 ${cleaned}`);
    }
    domainInput.value = '';
  });

  modeTabs.forEach((tab) => {
    tab.addEventListener('click', () => {
      settings.parserMode = tab.dataset.mode === 'custom' ? 'custom' : 'tikhub';
      saveSettings();
    });
  });

  if (toggleKeyVisBtn && tikhubKeyInput) {
    toggleKeyVisBtn.addEventListener('click', () => {
      tikhubKeyInput.type = tikhubKeyInput.type === 'password' ? 'text' : 'password';
    });
  }

  if (tikhubForm && tikhubKeyInput && tikhubBaseSelect) {
    const persistTikHub = (showMsg) => {
      settings.parserMode = 'tikhub';
      settings.tikhubApiKey = tikhubKeyInput.value.trim();
      settings.tikhubBaseUrl = tikhubBaseSelect.value;
      chrome.storage.local.set({ settings });
      chrome.runtime.sendMessage({ type: 'CLEAR_CACHE' });
      if (showMsg) {
        flashStatus(settings.tikhubApiKey ? 'TikHub Key 已自动保存' : '已清除 TikHub Key');
      }
    };

    // Auto-save on paste / edit / node change so closing the popup never loses the key
    let keyDebounce = null;
    tikhubKeyInput.addEventListener('input', () => {
      clearTimeout(keyDebounce);
      keyDebounce = setTimeout(() => persistTikHub(true), 250);
    });
    tikhubBaseSelect.addEventListener('change', () => persistTikHub(true));

    tikhubForm.addEventListener('submit', (e) => {
      e.preventDefault();
      clearTimeout(keyDebounce);
      persistTikHub(false);
      render();
      flashStatus(settings.tikhubApiKey ? 'TikHub Key 已保存并生效' : '已清除 TikHub Key');
    });
  }

  if (testTikhubBtn && tikhubKeyInput && tikhubBaseSelect && tikhubTestResult) {
    testTikhubBtn.addEventListener('click', () => {
      const apiKey = tikhubKeyInput.value.trim();
      const baseUrl = tikhubBaseSelect.value;

      // Also persist immediately when testing!
      settings.parserMode = 'tikhub';
      settings.tikhubApiKey = apiKey;
      settings.tikhubBaseUrl = baseUrl;
      chrome.storage.local.set({ settings });
      chrome.runtime.sendMessage({ type: 'CLEAR_CACHE' });

      tikhubTestResult.className = 'test-result';
      tikhubTestResult.textContent = '正在测试 TikHub 连接…';
      testTikhubBtn.disabled = true;

      chrome.runtime.sendMessage({ type: 'TEST_TIKHUB_KEY', apiKey, baseUrl }, (res) => {
        testTikhubBtn.disabled = false;
        if (chrome.runtime.lastError || !res) {
          tikhubTestResult.className = 'test-result err';
          tikhubTestResult.textContent = '扩展后台未响应，请先刷新扩展';
          return;
        }
        tikhubTestResult.className = `test-result ${res.ok ? 'ok' : 'err'}`;
        tikhubTestResult.textContent = (res.ok ? '✓ ' : '✕ ') + (res.message || '') + (res.ok ? '（已自动保存）' : '');
      });
    });
  }

  if (parserApiForm && parserApiInput) {
    parserApiForm.addEventListener('submit', (e) => {
      e.preventDefault();
      settings.parserMode = 'custom';
      settings.customParserUrl = parserApiInput.value.trim();
      settings.customParserToken = parserTokenInput ? parserTokenInput.value.trim() : '';
      saveSettings();
      chrome.runtime.sendMessage({ type: 'CLEAR_CACHE' });
      flashStatus(settings.customParserUrl ? '自定义解析 API 已保存' : '已切回本地直连解析');
    });
  }

  clearCacheBtn.addEventListener('click', () => {
    chrome.runtime.sendMessage({ type: 'CLEAR_CACHE' }, () => {
      flashStatus('预览缓存已清空');
    });
  });

  chrome.storage.local.get('settings', (res) => {
    if (res && res.settings) {
      settings = {
        ...DEFAULT_SETTINGS,
        ...res.settings,
        enabledPlatforms: {
          ...DEFAULT_ENABLED_PLATFORMS,
          ...(res.settings.enabledPlatforms || {}),
        },
      };
    }
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      const url = tabs && tabs[0] && tabs[0].url;
      if (url && /^https?:\/\//i.test(url)) {
        try {
          activeHost = normalizeDomain(new URL(url).hostname);
        } catch {
          activeHost = '';
        }
      }
      render();
    });
  });
})();
