// 戰情指揮中心情報看板邏輯 (Tactical Command Center Logic - High-Tech Edition)

let allBriefingsData = null;
let currentFilteredChannels = [];
let currentCategory = 'all';
let currentType = 'all';
let currentSearchQuery = '';
let activeChannelIndex = -1;
let activeChannel = null;
let activeEdition = null;
let readerHistoryStack = [];
let lastFocusedBeforeReader = null;
let lastCopyAnnouncement = '';
let tocScrollObserver = null;
const copyFeedbackTimers = new WeakMap();

// 輔助函式：渲染 Lucide 圖示並將純裝飾 SVG 標記為 aria-hidden (html / accessibility guide)
function renderIcons() {
  if (typeof lucide === 'undefined' || !lucide.createIcons) return;
  lucide.createIcons();
  document.querySelectorAll('svg.lucide').forEach(svg => {
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
  });
}

// 輔助函式：安全切換按鈕內的 Lucide 圖示（避免已替換成 <svg> 後再次 createIcons 失效）
function swapButtonIcon(button, iconName) {
  if (!button) return;
  const existing = button.querySelector('svg, i');
  const nextIcon = document.createElement('i');
  nextIcon.setAttribute('data-lucide', iconName);
  nextIcon.setAttribute('aria-hidden', 'true');
  nextIcon.className = 'w-4 h-4';
  if (existing) {
    existing.replaceWith(nextIcon);
  } else {
    button.prepend(nextIcon);
  }
  renderIcons();
}

// ==================== 初始化與事件監聽 ====================
document.addEventListener('DOMContentLoaded', async () => {
  initClock();
  setupEventListeners();
  setupAuthSystem();
  
  // 檢查權限 Session
  const session = window.tacticalAuth ? window.tacticalAuth.checkSession() : null;
  if (session) {
    unlockTerminal(session);
    await loadBriefingsData();
    handleHashNavigation();
  } else {
    lockTerminal();
  }
  
  window.addEventListener('hashchange', handleHashNavigation);
});

// 即時時鐘 (台北時間 UTC+8)
function initClock() {
  const clockEl = document.getElementById('live-clock');
  const dateEl = document.getElementById('live-date');
  
  function updateTime() {
    const now = new Date();
    // 轉為台北時間
    const optionsTime = { timeZone: 'Asia/Taipei', hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' };
    const optionsDate = { timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit', weekday: 'short' };
    
    if (clockEl) clockEl.textContent = now.toLocaleTimeString('zh-TW', optionsTime);
    if (dateEl) dateEl.textContent = now.toLocaleDateString('zh-TW', optionsDate);
  }
  
  updateTime();
  setInterval(updateTime, 1000);
}

// 事件監聽綁定
function setupEventListeners() {
  // 分類篩選按鈕 (同步 aria-pressed 狀態)
  document.getElementById('category-filters').addEventListener('click', (e) => {
    const btn = e.target.closest('.filter-btn');
    if (!btn) return;
    
    document.querySelectorAll('.filter-btn').forEach(b => {
      b.classList.remove('active', 'bg-cyan-500/20', 'text-cyan-300', 'border-cyan-500/50', 'shadow-sm', 'shadow-cyan-500/20');
      b.classList.add('bg-slate-900/70', 'text-slate-400', 'border-slate-800');
      b.setAttribute('aria-pressed', 'false');
    });
    
    btn.classList.add('active', 'bg-cyan-500/20', 'text-cyan-300', 'border-cyan-500/50', 'shadow-sm', 'shadow-cyan-500/20');
    btn.classList.remove('bg-slate-900/70', 'text-slate-400', 'border-slate-800');
    btn.setAttribute('aria-pressed', 'true');
    
    currentCategory = btn.dataset.cat;
    applyFiltersAndRender();
  });

  // 型態切換 (全型態 / 每日晨報 / 產業週報，同步 aria-pressed)
  document.querySelectorAll('.type-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.type-btn').forEach(b => {
        b.classList.remove('text-cyan-400', 'bg-slate-800', 'font-semibold', 'shadow-inner');
        b.classList.add('text-slate-400');
        b.setAttribute('aria-pressed', 'false');
      });
      btn.classList.add('text-cyan-400', 'bg-slate-800', 'font-semibold', 'shadow-inner');
      btn.classList.remove('text-slate-400');
      btn.setAttribute('aria-pressed', 'true');
      
      if (btn.id === 'type-all') currentType = 'all';
      else if (btn.id === 'type-daily') currentType = 'daily';
      else if (btn.id === 'type-weekly') currentType = 'weekly';
      
      applyFiltersAndRender();
    });
  });

  // 卡片矩陣事件委派（滑鼠點擊＋鍵盤 Enter / Space 皆可開啟，無 inline onclick）
  const briefingsGrid = document.getElementById('briefings-grid');
  if (briefingsGrid) {
    briefingsGrid.addEventListener('click', (e) => {
      const card = e.target.closest('.spotlight-card[data-channel-id]');
      if (card) openReaderByChannelId(card.dataset.channelId);
    });
    briefingsGrid.addEventListener('keydown', (e) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Enter' || e.key === ' ') {
        const card = e.target.closest('.spotlight-card[data-channel-id]');
        if (card) {
          e.preventDefault();
          openReaderByChannelId(card.dataset.channelId);
        }
      }
    });
  }

  // 搜尋輸入框
  const searchInput = document.getElementById('search-input');
  searchInput.addEventListener('input', (e) => {
    currentSearchQuery = e.target.value.trim().toLowerCase();
    applyFiltersAndRender();
  });

  // 重新整理按鈕
  document.getElementById('btn-refresh').addEventListener('click', async () => {
    const btn = document.getElementById('btn-refresh');
    btn.classList.add('animate-spin');
    await loadBriefingsData(true);
    setTimeout(() => btn.classList.remove('animate-spin'), 600);
  });

  // 閱覽器關閉按鈕
  document.getElementById('btn-close-reader').addEventListener('click', closeReader);
  document.getElementById('btn-close-x').addEventListener('click', closeReader);
  
  // 點擊背景遮罩關閉
  document.getElementById('reader-overlay').addEventListener('click', (e) => {
    if (e.target.id === 'reader-overlay') {
      closeReader();
    }
  });

  // 字體大小縮放 (A- / A+)
  let currentFontSize = 1.025;
  const btnFontDec = document.getElementById('btn-font-dec');
  const btnFontInc = document.getElementById('btn-font-inc');
  if (btnFontDec && btnFontInc) {
    btnFontDec.addEventListener('click', () => {
      currentFontSize = Math.max(0.85, currentFontSize - 0.075);
      const content = document.getElementById('reader-content');
      if (content) content.style.fontSize = `${currentFontSize}rem`;
    });
    btnFontInc.addEventListener('click', () => {
      currentFontSize = Math.min(1.4, currentFontSize + 0.075);
      const content = document.getElementById('reader-content');
      if (content) content.style.fontSize = `${currentFontSize}rem`;
    });
  }

  // 全螢幕切換 (同步 aria-pressed)
  const btnFullscreen = document.getElementById('btn-fullscreen');
  if (btnFullscreen) {
    btnFullscreen.addEventListener('click', () => {
      const panel = document.getElementById('reader-panel');
      const isFull = panel.classList.toggle('is-fullscreen');
      btnFullscreen.setAttribute('aria-pressed', String(isFull));
      swapButtonIcon(btnFullscreen, isFull ? 'minimize-2' : 'maximize-2');
    });
  }

  // 歷史版本下拉切換
  document.getElementById('reader-history-select').addEventListener('change', (e) => {
    if (!activeChannel) return;
    const selectedVal = e.target.value;
    if (selectedVal === 'latest') {
      activeEdition = activeChannel.latest;
    } else {
      activeEdition = activeChannel.history.find(h => h.date === selectedVal);
    }
    renderReaderContent(activeChannel, activeEdition);
  });

  // 上一篇 / 下一篇導航
  document.getElementById('btn-prev-channel').addEventListener('click', navigatePrevChannel);
  document.getElementById('btn-next-channel').addEventListener('click', navigateNextChannel);

  // 複製連結（符合 Modern Web Guidance copy-button 規範，取代阻塞式 alert）
  const btnCopyLink = document.getElementById('btn-copy-link');
  if (btnCopyLink) {
    btnCopyLink.addEventListener('click', () => copyShareLink(btnCopyLink));
  }

  // 鍵盤快捷鍵（尊重 IME 組字與表單控制項焦點，ime-safe-enter-submit）
  document.addEventListener('keydown', (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    const readerOpen = !document.getElementById('reader-overlay').classList.contains('hidden');
    if (!readerOpen) return;
    
    const activeTag = document.activeElement ? document.activeElement.tagName : '';
    const isFormControl = activeTag === 'INPUT' || activeTag === 'TEXTAREA' || activeTag === 'SELECT';

    if (e.key === 'Escape') {
      if (readerHistoryStack.length > 0) {
        navigateBackToParentBriefing();
      } else {
        closeReader();
      }
    } else if (!isFormControl && e.key === 'ArrowLeft') {
      navigatePrevChannel();
    } else if (!isFormControl && e.key === 'ArrowRight') {
      navigateNextChannel();
    }
  });

  // 閱覽器進度條 & 原生 scroll-target-group aria-current 同步 (scrollspy guide)
  const articleScroller = document.getElementById('reader-article-scroll') || document.getElementById('reader-scroll-container');
  const scrollContainer = document.getElementById('reader-scroll-container');
  const syncProgress = (scroller) => {
    if (!scroller) return;
    const scrollTop = scroller.scrollTop;
    const scrollHeight = scroller.scrollHeight - scroller.clientHeight;
    const progress = scrollHeight > 0 ? (scrollTop / scrollHeight) * 100 : 0;
    const bar = document.getElementById('reader-progress-bar');
    if (bar) bar.style.width = `${progress}%`;
  };
  const syncNativeScrollspyAria = () => {
    if (!(typeof CSS !== 'undefined' && CSS.supports && CSS.supports('scroll-target-group: auto'))) return;
    const currentLink = document.querySelector('#reader-toc a:target-current');
    document.querySelectorAll('#reader-toc a').forEach(a => {
      a.setAttribute('aria-current', a === currentLink ? 'true' : 'false');
    });
  };
  [articleScroller, scrollContainer].forEach(el => {
    if (!el) return;
    let rafPending = false;
    el.addEventListener('scroll', () => {
      if (rafPending) return;
      rafPending = true;
      requestAnimationFrame(() => {
        rafPending = false;
        syncProgress(el);
      });
    }, { passive: true });
    el.addEventListener('scrollend', syncNativeScrollspyAria);
  });
}

// ==================== 資料載入 ====================
async function loadBriefingsData(forceBust = true) {
  try {
    const url = `data/briefings.json?t=${Date.now()}`;
    const fetchOpts = typeof AbortSignal !== 'undefined' && 'timeout' in AbortSignal
      ? { signal: AbortSignal.timeout(15000) }
      : {};
    const res = await fetch(url, fetchOpts);
    if (!res.ok) throw new Error(`HTTP error! status: ${res.status}`);
    
    allBriefingsData = await res.json();
    
    // 更新頂部 HUD 資訊
    const lastSyncEl = document.getElementById('last-sync-time');
    if (lastSyncEl) {
      const icon = document.createElement('i');
      icon.setAttribute('data-lucide', 'satellite');
      icon.setAttribute('aria-hidden', 'true');
      icon.className = 'w-3.5 h-3.5 text-emerald-400';
      lastSyncEl.replaceChildren(icon, document.createTextNode(` 最後同步: ${allBriefingsData.generated_at} (Taipei)`));
    }
    
    const countBadge = document.getElementById('channel-count-badge');
    if (countBadge) {
      countBadge.textContent = `${allBriefingsData.total_channels} 檔情報 (${allBriefingsData.target_date})`;
    }

    // 動態更新分類統計數量
    updateCategoryCounts();

    applyFiltersAndRender();
  } catch (err) {
    console.error('載入情報資料失敗:', err);
    document.getElementById('briefings-grid').innerHTML = `
      <div class="col-span-full py-16 text-center text-red-400 font-mono">
        <i data-lucide="alert-triangle" aria-hidden="true" class="w-10 h-10 mx-auto mb-3"></i>
        情報檔案讀取失敗，請確認 data/briefings.json 是否已生成。<br>
        <span class="text-xs text-slate-500 mt-2 block">${escapeHtml(err.message)}</span>
      </div>
    `;
    renderIcons();
  }
}

// 動態更新分類統計數量
function updateCategoryCounts() {
  if (!allBriefingsData || !allBriefingsData.channels) return;
  const channels = allBriefingsData.channels;
  
  const counts = {
    all: channels.length,
    ai: channels.filter(c => c.category === 'ai').length,
    business: channels.filter(c => c.category === 'business').length,
    finance: channels.filter(c => c.category === 'finance').length,
    tech: channels.filter(c => c.category === 'tech').length,
    macro: channels.filter(c => c.category === 'macro').length
  };

  const labels = {
    all: '全部情報',
    ai: 'AI 與前沿',
    business: '實業營運',
    finance: '金融與投資',
    tech: '前瞻硬體',
    macro: '總經與生態'
  };

  document.querySelectorAll('#category-filters .filter-btn').forEach(btn => {
    const cat = btn.dataset.cat;
    if (counts[cat] !== undefined) {
      btn.textContent = `${labels[cat] || cat} (${counts[cat]})`;
    }
  });
}

// ==================== 篩選與渲染卡片矩陣 ====================
function applyFiltersAndRender() {
  if (!allBriefingsData || !allBriefingsData.channels) return;
  
  currentFilteredChannels = allBriefingsData.channels.filter(ch => {
    // 類別過濾
    if (currentCategory !== 'all' && ch.category !== currentCategory) return false;
    
    // 型態過濾 (daily / weekly)
    if (currentType !== 'all' && ch.type !== currentType) return false;
    
    // 搜尋關鍵字過濾
    if (currentSearchQuery) {
      const q = currentSearchQuery;
      const matchName = ch.name.toLowerCase().includes(q);
      const matchCat = ch.category_name.toLowerCase().includes(q);
      const latest = ch.latest;
      let matchTitle = false;
      let matchBullets = false;
      let matchTags = false;
      
      if (latest) {
        matchTitle = (latest.title || '').toLowerCase().includes(q);
        matchBullets = (latest.summary_bullets || []).some(b => b.toLowerCase().includes(q));
        matchTags = (latest.tags || []).some(t => t.toLowerCase().includes(q));
      }
      
      if (!matchName && !matchCat && !matchTitle && !matchBullets && !matchTags) {
        return false;
      }
    }
    
    return true;
  });

  renderBriefingCards(currentFilteredChannels);
}

function renderBriefingCards(channels) {
  const container = document.getElementById('briefings-grid');
  if (!channels || channels.length === 0) {
    container.innerHTML = `
      <div class="col-span-full py-20 text-center text-slate-500 font-mono">
        <i data-lucide="search-x" class="w-10 h-10 mx-auto mb-3 text-slate-600"></i>
        未搜尋到符合目前篩選條件的情報頻道
      </div>
    `;
    lucide.createIcons();
    return;
  }

  container.innerHTML = channels.map((ch) => {
    const latest = ch.latest;
    const hasToday = ch.has_today;
    const bullets = latest ? latest.summary_bullets || [] : [];
    
    // 格式化摘要條列（醒目標示 [5★], [4★], [3★]）
    const formattedBullets = bullets.slice(0, 4).map(b => {
      let text = escapeHtml(b);
      text = text.replace(/\[5★\]/g, '<span class="badge-5star">5★</span>');
      text = text.replace(/\[4★\]/g, '<span class="badge-4star">4★</span>');
      text = text.replace(/\[3★\]/g, '<span class="badge-3star">3★</span>');
      return `<li class="flex items-start gap-2.5 line-clamp-2">
        <span class="text-cyan-400 select-none font-bold text-xs mt-0.5">▸</span>
        <span class="flex-1 leading-relaxed">${text}</span>
      </li>`;
    }).join('');

    const statusBadge = hasToday 
      ? `<span class="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[10px] font-mono font-bold bg-emerald-950/90 text-emerald-300 border border-emerald-500/50 shadow-sm shadow-emerald-500/20">
           <span class="w-1.5 h-1.5 rounded-full bg-emerald-400 radar-live"></span> 今日已落盤
         </span>`
      : `<span class="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[10px] font-mono text-cyan-300 bg-cyan-950/70 border border-cyan-500/40 shadow-sm shadow-cyan-500/10">
           <span class="w-1.5 h-1.5 rounded-full bg-cyan-400"></span> 最新刊號
         </span>`;

    return `
      <article class="glass-panel spotlight-card rounded-2xl p-5 sm:p-6 flex flex-col justify-between cursor-pointer group tactical-bracket"
           data-channel-id="${escapeHtml(ch.id)}"
           tabindex="0"
           role="button"
           aria-label="開啟「${escapeHtml(ch.name)}」作戰閱覽"
           style="border-top: 3px solid ${ch.accent_color};">
        
        <!-- Card Top Section -->
        <div>
          <!-- Meta Header -->
          <div class="flex items-center justify-between gap-2 mb-3.5">
            <div class="flex items-center space-x-2">
              <span class="px-2.5 py-0.5 rounded-md text-[11px] font-mono font-bold bg-slate-950 border border-slate-700 text-slate-300 shadow-inner">
                ${escapeHtml(ch.badge)}
              </span>
              <span class="text-xs text-slate-400 font-mono tracking-wide">${escapeHtml(ch.category_name)}</span>
            </div>
            <div>${statusBadge}</div>
          </div>

          <!-- Channel Name & Title -->
          <h2 class="text-base font-extrabold text-slate-100 group-hover:text-cyan-300 transition-colors flex items-center gap-2.5">
            <span class="p-1.5 rounded-lg bg-slate-900/90 border border-slate-800 text-cyan-400 shadow-sm group-hover:border-cyan-400/50 group-hover:shadow-cyan-400/20 transition-all flex-shrink-0">
              <i data-lucide="${escapeHtml(ch.icon)}" aria-hidden="true" class="w-4 h-4"></i>
            </span>
            <span class="truncate tracking-tight">${escapeHtml(ch.name)}</span>
          </h2>

          <div class="text-xs text-slate-400 font-mono mt-1.5 mb-3.5 flex items-center gap-2 truncate">
            <span class="text-cyan-400/80 font-bold">${latest ? escapeHtml(latest.date) : '尚未生成'}</span>
            <span class="text-slate-600" aria-hidden="true">·</span>
            <span class="truncate text-slate-300">${latest ? escapeHtml(latest.title) : '暫無報告'}</span>
          </div>

          <!-- 30-Second Summary Bullets (精簡摘要) -->
          <div class="p-3.5 rounded-xl bg-slate-950/70 border border-slate-800/80 mb-4 min-h-[105px] shadow-inner">
            <div class="text-[11px] font-mono text-cyan-400/90 mb-2 flex items-center gap-1.5 font-bold">
              <i data-lucide="zap" aria-hidden="true" class="w-3.5 h-3.5 text-amber-400"></i> 30 秒作戰精華速覽:
            </div>
            <ul class="text-xs text-slate-300 space-y-2">
              ${formattedBullets || '<li class="text-slate-500 text-[11px]">暫無條列精華，請點擊開啟全文。</li>'}
            </ul>
          </div>
        </div>

        <!-- Card Bottom Section -->
        <div class="pt-3.5 border-t border-slate-800/70 flex items-center justify-between text-xs font-mono text-slate-400">
          <div class="flex items-center space-x-3">
            <span class="text-slate-300">${latest ? (latest.word_count).toLocaleString() + ' 字' : '0 字'}</span>
            <span class="text-slate-600" aria-hidden="true">·</span>
            <span class="text-slate-400">~${latest ? latest.read_time_minutes : 0} 分鐘</span>
          </div>
          <span class="text-cyan-400 group-hover:text-cyan-300 group-hover:translate-x-1.5 transition-all flex items-center gap-1.5 font-bold font-mono">
            作戰閱覽 <i data-lucide="arrow-right" aria-hidden="true" class="w-3.5 h-3.5"></i>
          </span>
        </div>

      </article>
    `;
  }).join('');

  initSpotlightEffect();
  renderIcons();
}

// 游標聚光燈座標動態計算
function initSpotlightEffect() {
  document.querySelectorAll('.spotlight-card').forEach(card => {
    card.addEventListener('mousemove', (e) => {
      const rect = card.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      card.style.setProperty('--mouse-x', `${x}px`);
      card.style.setProperty('--mouse-y', `${y}px`);
    });
  });
}

// ==================== 內嵌作戰閱覽器 (TERMINAL READER) ====================
function openReaderByChannelId(channelId) {
  if (!allBriefingsData || !allBriefingsData.channels) return;
  
  const chIndex = currentFilteredChannels.findIndex(c => c.id === channelId);
  const ch = chIndex !== -1 
    ? currentFilteredChannels[chIndex] 
    : allBriefingsData.channels.find(c => c.id === channelId);
    
  if (!ch || !ch.latest) return;
  
  // 清空單篇下鑽堆疊與麵包屑
  readerHistoryStack = [];
  updateReaderBreadcrumb();

  activeChannelIndex = chIndex !== -1 ? chIndex : 0;
  activeChannel = ch;
  activeEdition = ch.latest;
  
  // 更新 URL hash
  window.location.hash = ch.id;
  
  // 填充歷史版本下拉選單（使用 DocumentFragment + replaceChildren 避免反覆 innerHTML 重解析）
  const historySelect = document.getElementById('reader-history-select');
  populateHistorySelect(historySelect, ch, 'latest');

  renderReaderContent(ch, activeEdition);

  // 開啟 Centered Tactical Cinema Modal (不破壞 body overflow，改以 inert + overscroll-behavior: contain 鎖定背景)
  const overlay = document.getElementById('reader-overlay');
  const panel = document.getElementById('reader-panel');
  const mainWrapper = document.getElementById('main-content-wrapper');
  const wasClosed = overlay.classList.contains('hidden');
  if (wasClosed) {
    lastFocusedBeforeReader = document.activeElement;
  }
  if (mainWrapper) mainWrapper.inert = true;

  overlay.classList.remove('hidden');
  requestAnimationFrame(() => {
    overlay.classList.remove('opacity-0');
    panel.classList.remove('scale-95', 'opacity-0');
    panel.classList.add('scale-100', 'opacity-100');
    if (wasClosed) {
      document.getElementById('btn-close-reader')?.focus({ preventScroll: true });
    }
  });
}

// 輔助函式：轉換 Obsidian [[Wiki Links]] 為 Markdown 錨點超連結
function parseObsidianWikiLinks(rawMarkdown) {
  if (!rawMarkdown) return '';
  return rawMarkdown.replace(/\[\[(.*?)\]\]/g, (match, inner) => {
    let target = inner;
    let label = inner;
    if (inner.includes('|')) {
      const parts = inner.split('|');
      target = parts[0].trim();
      label = parts.slice(1).join('|').trim();
    } else {
      target = target.trim();
      label = target;
    }
    return `[${label}](#wikilink:${encodeURIComponent(target)})`;
  });
}

function bindWikiLinkHandlers(container) {
  if (!container) return;
  container.querySelectorAll('a[href^="#wikilink:"]').forEach(a => {
    a.classList.add('wiki-link');
    const hrefVal = a.getAttribute('href') || '';
    const rawTarget = decodeURIComponent(hrefVal.replace('#wikilink:', ''));
    a.setAttribute('data-wikitarget', rawTarget);
    a.addEventListener('click', (e) => {
      e.preventDefault();
      openLinkedDoc(rawTarget);
    });
  });
}

function renderReaderContent(ch, edition) {
  if (!ch || !edition) return;
  
  // 頂部資訊
  document.getElementById('reader-badge').textContent = ch.badge;
  document.getElementById('reader-channel-name').textContent = `${ch.name} · ${ch.category_name}`;
  document.getElementById('reader-title').textContent = edition.title || ch.name;
  document.getElementById('reader-date').textContent = edition.date;
  document.getElementById('reader-word-count').textContent = `${edition.word_count.toLocaleString()} 字`;
  document.getElementById('reader-read-time').textContent = `預估 ~${Math.max(1, Math.round(edition.word_count / 450))} 分鐘`;

  // 標籤（純 DOM 節點與 replaceChildren 防 XSS）
  renderReaderTags(edition.tags || []);

  // 30 秒重點精華盒子
  const summaryBox = document.getElementById('reader-summary-box');
  const summaryList = document.getElementById('reader-summary-list');
  const bullets = edition.summary_bullets || [];
  if (bullets.length > 0) {
    summaryBox.classList.remove('hidden');
    summaryList.innerHTML = bullets.map(b => {
      let text = escapeHtml(b);
      text = text.replace(/\[5★\]/g, '<span class="badge-5star">5★</span>');
      text = text.replace(/\[4★\]/g, '<span class="badge-4star">4★</span>');
      text = text.replace(/\[3★\]/g, '<span class="badge-3star">3★</span>');
      return `<li class="flex items-start gap-2.5"><span class="text-amber-400 font-bold text-sm select-none" aria-hidden="true">▸</span><span class="leading-relaxed">${text}</span></li>`;
    }).join('');
  } else {
    summaryBox.classList.add('hidden');
  }

  // Markdown 全文渲染（含 Wiki Links 支援）
  const contentEl = document.getElementById('reader-content');
  let cleanMarkdown = edition.content || '無內文資料';
  cleanMarkdown = parseObsidianWikiLinks(cleanMarkdown);
  
  // 設定 marked
  marked.setOptions({
    gfm: true,
    breaks: true
  });
  
  safeSetHTML(contentEl, marked.parse(cleanMarkdown));

  // 為可捲動程式碼區塊加上鍵盤焦點無障礙屬性 (html guide)
  makeCodeBlocksAccessible(contentEl);

  // 綁定 Wiki Links 點擊下鑽事件
  bindWikiLinkHandlers(contentEl);

  // 動態生成左側大綱目錄 (TOC)
  buildTableOfContents(contentEl);

  // 清空或更新麵包屑
  updateReaderBreadcrumb();

  // 回到頂部重設進度
  const scrollContainer = document.getElementById('reader-scroll-container');
  const articleScroller = document.getElementById('reader-article-scroll');
  if (scrollContainer) scrollContainer.scrollTop = 0;
  if (articleScroller) articleScroller.scrollTop = 0;
  const bar = document.getElementById('reader-progress-bar');
  if (bar) bar.style.width = '0%';
  
  renderIcons();
}

// 點擊 Wiki Link 下鑽開啟單篇詳細筆記 (Drill-down to Linked Note)
function openLinkedDoc(targetKey) {
  if (!allBriefingsData) return;
  
  const linkedDocs = allBriefingsData.linked_docs || {};
  
  // 1. 精準比對
  let doc = linkedDocs[targetKey];
  let docKey = targetKey;

  // 2. 模糊比對（容錯標題、去底線、包含比對）
  if (!doc) {
    const keys = Object.keys(linkedDocs);
    const foundKey = keys.find(k => {
      if (k === targetKey || k.includes(targetKey) || targetKey.includes(k)) return true;
      const d = linkedDocs[k];
      if (d && d.title && (d.title.includes(targetKey) || targetKey.includes(d.title))) return true;
      return false;
    });
    if (foundKey) {
      doc = linkedDocs[foundKey];
      docKey = foundKey;
    }
  }

  // 3. 若目標是頻道而非單篇筆記，嘗試切換至該頻道
  if (!doc) {
    const targetChannel = allBriefingsData.channels.find(c => 
      c.id === targetKey || c.name === targetKey || c.name.includes(targetKey) || targetKey.includes(c.name)
    );
    if (targetChannel) {
      openReaderByChannelId(targetChannel.id);
      return;
    }
    
    // 4. 若快取中無此單篇筆記，給予戰情提示
    showTacticalToast(`《${targetKey}》單篇情報未在快取中（可能為外部索引筆記或尚未抓取）。`);
    return;
  }

  // 將當前狀態推進導航堆疊 (Breadcrumb History Stack)
  const scrollContainer = document.getElementById('reader-scroll-container');
  readerHistoryStack.push({
    channel: activeChannel,
    edition: activeEdition,
    scrollPos: scrollContainer ? scrollContainer.scrollTop : 0
  });

  // 渲染 Linked Doc 單篇內容
  renderLinkedDocView(doc, docKey);
}

// 渲染單篇深度筆記視圖
function renderLinkedDocView(doc, docKey) {
  // 頂部 HUD 資訊
  document.getElementById('reader-badge').textContent = '🎬 影音單篇詳報';
  document.getElementById('reader-channel-name').textContent = `${activeChannel ? activeChannel.name : 'YouTube 頻道監控'} · 單篇深度情報`;
  document.getElementById('reader-title').textContent = doc.title || docKey;
  document.getElementById('reader-date').textContent = doc.date || (activeEdition ? activeEdition.date : '');
  document.getElementById('reader-word-count').textContent = `${(doc.word_count || 0).toLocaleString()} 字`;
  document.getElementById('reader-read-time').textContent = `預估 ~${doc.read_time_minutes || Math.max(1, Math.round((doc.word_count || 0) / 450))} 分鐘`;

  // 標籤（純 DOM 節點與 replaceChildren 防 XSS）
  renderReaderTags(doc.tags || []);

  // 歷期選單切換為單篇說明
  const historySelect = document.getElementById('reader-history-select');
  if (historySelect) {
    const opt = document.createElement('option');
    opt.value = 'linked';
    opt.textContent = '單篇專題詳報';
    historySelect.replaceChildren(opt);
  }

  // 30 秒重點精華盒子
  const summaryBox = document.getElementById('reader-summary-box');
  const summaryList = document.getElementById('reader-summary-list');
  const bullets = doc.summary_bullets || [];
  if (bullets.length > 0) {
    summaryBox.classList.remove('hidden');
    summaryList.innerHTML = bullets.map(b => {
      let text = escapeHtml(b);
      text = text.replace(/\[5★\]/g, '<span class="badge-5star">5★</span>');
      text = text.replace(/\[4★\]/g, '<span class="badge-4star">4★</span>');
      text = text.replace(/\[3★\]/g, '<span class="badge-3star">3★</span>');
      return `<li class="flex items-start gap-2.5"><span class="text-amber-400 font-bold text-sm select-none" aria-hidden="true">▸</span><span class="leading-relaxed">${text}</span></li>`;
    }).join('');
  } else {
    summaryBox.classList.add('hidden');
  }

  // Markdown 全文渲染（含 Wiki Links 支援）
  const contentEl = document.getElementById('reader-content');
  let cleanMarkdown = doc.content || '無內文資料';
  cleanMarkdown = parseObsidianWikiLinks(cleanMarkdown);

  marked.setOptions({
    gfm: true,
    breaks: true
  });
  
  safeSetHTML(contentEl, marked.parse(cleanMarkdown));

  // 為可捲動程式碼區塊加上鍵盤焦點無障礙屬性
  makeCodeBlocksAccessible(contentEl);

  // 綁定 Wiki Links 點擊下鑽事件
  bindWikiLinkHandlers(contentEl);

  // 動態生成左側大綱目錄 (TOC)
  buildTableOfContents(contentEl);

  // 更新麵包屑導航
  updateReaderBreadcrumb(doc.title || docKey);

  // 滾動回頂部
  const scrollContainer = document.getElementById('reader-scroll-container');
  const articleScroller = document.getElementById('reader-article-scroll');
  if (scrollContainer) scrollContainer.scrollTop = 0;
  if (articleScroller) articleScroller.scrollTop = 0;
  const bar = document.getElementById('reader-progress-bar');
  if (bar) bar.style.width = '0%';
  
  renderIcons();
}

// 麵包屑導航更新與返回
function updateReaderBreadcrumb(currentDocTitle) {
  const breadcrumbEl = document.getElementById('reader-breadcrumb');
  if (!breadcrumbEl) return;
  
  if (readerHistoryStack.length === 0 || !currentDocTitle) {
    breadcrumbEl.classList.add('hidden');
    breadcrumbEl.replaceChildren();
    return;
  }
  
  const parent = readerHistoryStack[readerHistoryStack.length - 1];
  const parentName = parent.channel ? parent.channel.name : '上一層晨報';
  
  breadcrumbEl.innerHTML = `
    <button type="button" id="btn-reader-breadcrumb-back" class="flex items-center gap-1 text-cyan-400 hover:text-cyan-200 transition-colors font-bold group">
      <i data-lucide="arrow-left" class="w-3.5 h-3.5 group-hover:-translate-x-0.5 transition-transform"></i>
      <span>返回 ${escapeHtml(parentName)}</span>
    </button>
    <span class="text-slate-600">/</span>
    <span class="text-slate-300 truncate max-w-[200px] sm:max-w-[320px]" title="${escapeHtml(currentDocTitle)}">
      ${escapeHtml(currentDocTitle)}
    </span>
  `;
  breadcrumbEl.classList.remove('hidden');
  
  const backBtn = document.getElementById('btn-reader-breadcrumb-back');
  if (backBtn) {
    backBtn.onclick = (e) => {
      e.preventDefault();
      navigateBackToParentBriefing();
    };
  }
  lucide.createIcons();
}

// 從單篇深度筆記返回上一層晨報
function navigateBackToParentBriefing() {
  if (readerHistoryStack.length === 0) return;
  const prev = readerHistoryStack.pop();
  
  activeChannel = prev.channel;
  activeEdition = prev.edition;

  // 恢復歷期選單
  const historySelect = document.getElementById('reader-history-select');
  if (historySelect && activeChannel) {
    const selected = activeEdition && activeChannel.latest && activeEdition.date === activeChannel.latest.date
      ? 'latest'
      : (activeEdition ? activeEdition.date : 'latest');
    populateHistorySelect(historySelect, activeChannel, selected);
  }

  renderReaderContent(activeChannel, activeEdition);
  updateReaderBreadcrumb();

  if (prev.scrollPos) {
    setTimeout(() => {
      const scrollContainer = document.getElementById('reader-scroll-container');
      if (scrollContainer) scrollContainer.scrollTop = prev.scrollPos;
    }, 50);
  }
}

// 戰情 HUD Toast 提示訊息（使用固定 aria-live 區域與安全 DOM API）
function showTacticalToast(message) {
  const region = document.getElementById('toast-region');
  if (!region) return;

  const toast = document.createElement('div');
  toast.className = 'pointer-events-auto px-4 py-3 rounded-xl bg-slate-900/95 border border-cyan-500/50 text-cyan-300 font-mono text-xs shadow-2xl shadow-cyan-950/60 transition-opacity duration-300 opacity-0 flex items-center gap-2.5';

  const icon = document.createElement('i');
  icon.setAttribute('data-lucide', 'info');
  icon.setAttribute('aria-hidden', 'true');
  icon.className = 'w-4 h-4 text-cyan-400 flex-shrink-0';

  const msgSpan = document.createElement('span');
  msgSpan.textContent = message;

  toast.replaceChildren(icon, msgSpan);
  region.replaceChildren(toast);
  renderIcons();

  requestAnimationFrame(() => toast.classList.remove('opacity-0'));
  setTimeout(() => {
    toast.classList.add('opacity-0');
    setTimeout(() => toast.remove(), 300);
  }, 3500);
}

function buildTableOfContents(contentEl) {
  const tocEl = document.getElementById('reader-toc');
  if (!tocEl) return;
  tocEl.replaceChildren();
  
  const headers = contentEl.querySelectorAll('h1, h2, h3');
  if (!headers || headers.length === 0) {
    const emptySpan = document.createElement('span');
    emptySpan.className = 'text-slate-600';
    emptySpan.textContent = '無章節標題';
    tocEl.replaceChildren(emptySpan);
    return;
  }

  headers.forEach((h, idx) => {
    const id = `toc-heading-${idx}`;
    h.id = id;
    h.setAttribute('tabindex', '-1');
    const text = h.innerText.replace(/^[#\s]+/, '').trim();
    const tag = h.tagName.toLowerCase();
    
    let indentClass = 'pl-1 font-bold text-slate-200 text-xs';
    if (tag === 'h2') indentClass = 'pl-2 text-cyan-400/90 text-xs font-semibold';
    if (tag === 'h3') indentClass = 'pl-4 text-slate-400 text-[11px]';

    const a = document.createElement('a');
    a.href = `#${id}`;
    a.className = `toc-link block py-1.5 px-2 hover:text-cyan-300 transition-colors truncate rounded ${indentClass}`;
    a.textContent = text;
    a.onclick = (e) => {
      e.preventDefault();
      h.scrollIntoView({ behavior: 'smooth', block: 'start' });
      h.focus({ preventScroll: true });
    };
    tocEl.appendChild(a);
  });

  // 清除前一次 IntersectionObserver，並僅在瀏覽器不支援原生 scroll-target-group 時啟用降級監測
  if (tocScrollObserver) {
    tocScrollObserver.disconnect();
    tocScrollObserver = null;
  }

  const supportsScrollTargetGroup = typeof CSS !== 'undefined' && CSS.supports && CSS.supports('scroll-target-group: auto');
  if (!supportsScrollTargetGroup && typeof IntersectionObserver !== 'undefined') {
    const scrollRoot = document.getElementById('reader-article-scroll') || document.getElementById('reader-scroll-container');
    tocScrollObserver = new IntersectionObserver((entries) => {
      entries.forEach(entry => {
        if (entry.isIntersecting) {
          const activeId = entry.target.id;
          tocEl.querySelectorAll('a').forEach(link => {
            const isActive = link.getAttribute('href') === `#${activeId}`;
            link.classList.toggle('is-active', isActive);
            link.setAttribute('aria-current', String(isActive));
          });
        }
      });
    }, { root: scrollRoot, rootMargin: '-10% 0px -75% 0px', threshold: 0 });
    headers.forEach(h => tocScrollObserver.observe(h));
  } else if (supportsScrollTargetGroup) {
    requestAnimationFrame(() => {
      const currentLink = tocEl.querySelector('a:target-current');
      tocEl.querySelectorAll('a').forEach(link => {
        link.setAttribute('aria-current', link === currentLink ? 'true' : 'false');
      });
    });
  }
}

function closeReader() {
  readerHistoryStack = [];
  updateReaderBreadcrumb();

  const overlay = document.getElementById('reader-overlay');
  const panel = document.getElementById('reader-panel');
  const mainWrapper = document.getElementById('main-content-wrapper');
  const authModal = document.getElementById('auth-modal');

  overlay.classList.add('opacity-0');
  panel.classList.remove('scale-100', 'opacity-100');
  panel.classList.add('scale-95', 'opacity-0');

  const isAuthLocked = authModal && !authModal.classList.contains('auth-hidden');
  if (mainWrapper && !isAuthLocked) {
    mainWrapper.inert = false;
  }
  
  setTimeout(() => {
    overlay.classList.add('hidden');
    if (!isAuthLocked && lastFocusedBeforeReader && typeof lastFocusedBeforeReader.focus === 'function') {
      lastFocusedBeforeReader.focus({ preventScroll: true });
      lastFocusedBeforeReader = null;
    }
  }, 250);

  // 清除 URL hash
  history.replaceState(null, null, window.location.pathname + window.location.search);
}

function navigatePrevChannel() {
  if (currentFilteredChannels.length === 0) return;
  activeChannelIndex = (activeChannelIndex - 1 + currentFilteredChannels.length) % currentFilteredChannels.length;
  const target = currentFilteredChannels[activeChannelIndex];
  openReaderByChannelId(target.id);
}

function navigateNextChannel() {
  if (currentFilteredChannels.length === 0) return;
  activeChannelIndex = (activeChannelIndex + 1) % currentFilteredChannels.length;
  const target = currentFilteredChannels[activeChannelIndex];
  openReaderByChannelId(target.id);
}

function handleHashNavigation() {
  const hash = window.location.hash.replace('#', '').trim();
  if (hash && allBriefingsData && allBriefingsData.channels) {
    const found = allBriefingsData.channels.find(c => c.id === hash);
    if (found) {
      openReaderByChannelId(found.id);
    }
  }
}

// 輔助函式：HTML 轉義
function escapeHtml(str) {
  if (!str) return '';
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

// 現代化安全 HTML 注入（符合 Modern Web Guidance 1.0 - sanitize-untrusted-html）
function safeSetHTML(element, dirtyHtml) {
  if (!element) return;
  if ('setHTML' in Element.prototype) {
    element.setHTML(dirtyHtml);
  } else if (typeof DOMPurify !== 'undefined' && DOMPurify.sanitize) {
    element.innerHTML = DOMPurify.sanitize(dirtyHtml);
  } else {
    element.textContent = dirtyHtml;
  }
}

// 輔助函式：以 DocumentFragment + replaceChildren 填充歷期選單 (js guide)
function populateHistorySelect(historySelect, channel, selectedVal = 'latest') {
  if (!historySelect || !channel || !channel.latest) return;
  const frag = document.createDocumentFragment();
  const latestOpt = document.createElement('option');
  latestOpt.value = 'latest';
  latestOpt.textContent = `今日最新刊 (${channel.latest.date})`;
  frag.appendChild(latestOpt);

  if (channel.history && channel.history.length > 0) {
    channel.history.forEach(h => {
      const opt = document.createElement('option');
      opt.value = h.date;
      opt.textContent = `歷期: ${h.date} (${h.word_count.toLocaleString()} 字)`;
      frag.appendChild(opt);
    });
  }
  historySelect.replaceChildren(frag);
  historySelect.value = selectedVal;
}

// 輔助函式：安全渲染閱覽器標籤 (避免未轉義 innerHTML)
function renderReaderTags(tags) {
  const tagsContainer = document.getElementById('reader-tags');
  if (!tagsContainer) return;
  const frag = document.createDocumentFragment();
  tags.forEach(t => {
    const span = document.createElement('span');
    span.className = 'px-2.5 py-0.5 rounded-md bg-slate-900 border border-slate-800 text-[10px] text-slate-300 font-mono';
    span.textContent = `#${t}`;
    frag.appendChild(span);
  });
  tagsContainer.replaceChildren(frag);
}

// 輔助函式：讓可捲動程式碼區塊支援鍵盤導航 (html guide §2)
function makeCodeBlocksAccessible(container) {
  if (!container) return;
  container.querySelectorAll('pre').forEach(pre => {
    pre.setAttribute('tabindex', '0');
    pre.setAttribute('role', 'region');
    pre.setAttribute('aria-label', '程式碼區塊');
  });
}

// 輔助函式：複製連結（符合 copy-button 規範，含降級方案與無障礙即時回饋）
async function copyShareLink(button) {
  if (!activeChannel || !button) return;
  const url = `${window.location.origin}${window.location.pathname}#${activeChannel.id}`;
  let ok = false;
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(url);
      ok = true;
    } else {
      ok = legacyCopy(url);
    }
  } catch {
    ok = legacyCopy(url);
  }
  reportCopyFeedback(button, ok);
}

function legacyCopy(text) {
  const previousFocus = document.activeElement;
  const field = Object.assign(document.createElement('textarea'), { value: text });
  field.setAttribute('readonly', '');
  field.style.cssText = 'position:fixed;inset-block-start:0;opacity:0';
  document.body.append(field);
  field.select();
  try {
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    field.remove();
    previousFocus?.focus({ preventScroll: true });
  }
}

function reportCopyFeedback(button, ok) {
  const tip = document.getElementById('copy-link-tip');
  clearTimeout(copyFeedbackTimers.get(button));
  button.removeAttribute('data-copied');
  button.removeAttribute('data-failed');

  let message = ok ? '已複製連結' : '複製失敗';
  if (message === lastCopyAnnouncement) message += '\u00A0';
  lastCopyAnnouncement = message;

  if (tip) tip.textContent = '';
  void button.offsetWidth;
  button.setAttribute(ok ? 'data-copied' : 'data-failed', '');
  swapButtonIcon(button, ok ? 'check' : 'x');
  if (tip) {
    requestAnimationFrame(() => {
      tip.textContent = message;
    });
  }

  copyFeedbackTimers.set(button, setTimeout(() => {
    button.removeAttribute('data-copied');
    button.removeAttribute('data-failed');
    if (tip) tip.textContent = '';
    swapButtonIcon(button, 'link');
  }, 2000));
}

// ==================== TACTICAL AUTH & ACCESS CONTROL SYSTEM ====================

function setupAuthSystem() {
  const authModal = document.getElementById('auth-modal');
  const authForm = document.getElementById('auth-form');
  const alertBox = document.getElementById('auth-alert');
  const alertMsg = document.getElementById('auth-alert-msg');
  const passcodeEl = document.getElementById('auth-passcode');
  const rememberEl = document.getElementById('auth-remember');
  const btnLogout = document.getElementById('btn-logout');

  // 表單送出 (通行密碼驗證)
  if (authForm) {
    authForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const code = passcodeEl ? passcodeEl.value : '';
      const remember = rememberEl ? rememberEl.checked : true;
      
      const res = await window.tacticalAuth.loginWithPassword('指揮官', code, remember);
      if (res.success) {
        hideAuthAlert();
        unlockTerminal(res.user);
        if (!allBriefingsData) {
          await loadBriefingsData();
          handleHashNavigation();
        }
      } else {
        showAuthAlert(res.message);
        triggerAuthShake();
      }
    });
  }

  // 登出 / 鎖定按鈕
  if (btnLogout) {
    btnLogout.addEventListener('click', () => {
      if (confirm('確認鎖定戰情終端並安全登出？')) {
        window.tacticalAuth.logout();
        lockTerminal();
        // 如果正在開閱讀器，順便關閉
        closeReader();
      }
    });
  }
}

// 解鎖終端
function unlockTerminal(user) {
  const authModal = document.getElementById('auth-modal');
  const mainWrapper = document.getElementById('main-content-wrapper');
  const commanderBadge = document.getElementById('commander-badge');
  const commanderName = document.getElementById('commander-name');
  const commanderAvatar = document.getElementById('commander-avatar');
  const commanderDefaultIcon = document.getElementById('commander-default-icon');
  const btnLogout = document.getElementById('btn-logout');

  // 隱藏登入 Modal
  if (authModal) {
    authModal.classList.add('auth-hidden');
  }

  // 移除主介面模糊與 inert 鎖定
  if (mainWrapper) {
    mainWrapper.classList.remove('auth-locked');
    const readerOverlay = document.getElementById('reader-overlay');
    const readerOpen = readerOverlay && !readerOverlay.classList.contains('hidden');
    mainWrapper.inert = Boolean(readerOpen);
  }

  // 顯示指揮官徽章與登出按鈕
  if (commanderBadge && user) {
    commanderBadge.classList.remove('hidden');
    commanderBadge.classList.add('flex');
    if (commanderName) commanderName.textContent = user.name || '廖英男';

    if (user.avatar && commanderAvatar) {
      commanderAvatar.src = user.avatar;
      commanderAvatar.classList.remove('hidden');
      if (commanderDefaultIcon) commanderDefaultIcon.classList.add('hidden');
    } else {
      if (commanderAvatar) commanderAvatar.classList.add('hidden');
      if (commanderDefaultIcon) commanderDefaultIcon.classList.remove('hidden');
    }
  }

  if (btnLogout) {
    btnLogout.classList.remove('hidden');
  }

  renderIcons();
}

// 鎖定終端
function lockTerminal() {
  const authModal = document.getElementById('auth-modal');
  const mainWrapper = document.getElementById('main-content-wrapper');
  const commanderBadge = document.getElementById('commander-badge');
  const btnLogout = document.getElementById('btn-logout');
  const passcodeEl = document.getElementById('auth-passcode');

  // 顯示登入 Modal
  if (authModal) {
    authModal.classList.remove('auth-hidden');
  }

  // 模糊主畫面並以原生 inert 阻止鍵盤與輔助科技穿透
  if (mainWrapper) {
    mainWrapper.classList.add('auth-locked');
    mainWrapper.inert = true;
  }

  // 隱藏指揮官徽章與登出按鈕
  if (commanderBadge) {
    commanderBadge.classList.add('hidden');
    commanderBadge.classList.remove('flex');
  }
  if (btnLogout) {
    btnLogout.classList.add('hidden');
  }

  if (passcodeEl) {
    passcodeEl.value = '';
    passcodeEl.focus({ preventScroll: true });
  }

  hideAuthAlert();
  renderIcons();
}

// 顯示錯誤警報
function showAuthAlert(msg) {
  const alertBox = document.getElementById('auth-alert');
  const alertMsg = document.getElementById('auth-alert-msg');
  if (alertBox && alertMsg) {
    alertMsg.textContent = msg;
    alertBox.classList.remove('hidden');
    lucide.createIcons();
  }
}

// 隱藏警報
function hideAuthAlert() {
  const alertBox = document.getElementById('auth-alert');
  if (alertBox) {
    alertBox.classList.add('hidden');
  }
}

// 錯誤震動動畫
function triggerAuthShake() {
  const modalBox = document.querySelector('#auth-modal > div');
  if (modalBox) {
    modalBox.classList.remove('auth-shake');
    void modalBox.offsetWidth; // 強制重繪
    modalBox.classList.add('auth-shake');
  }
}

// 全域 Google GIS 回調函式
window.handleGoogleSignIn = async function(response) {
  if (!response || !response.credential) {
    showAuthAlert('Google 驗證憑證傳遞失敗');
    return;
  }

  const res = window.tacticalAuth.handleGoogleCredential(response.credential);
  if (res.success) {
    hideAuthAlert();
    unlockTerminal(res.user);
    if (!allBriefingsData) {
      await loadBriefingsData();
      handleHashNavigation();
    }
  } else {
    showAuthAlert(res.message);
    triggerAuthShake();
  }
};

