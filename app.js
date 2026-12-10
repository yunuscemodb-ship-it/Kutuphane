/**
 * app.js — İki Parmak Pinch-to-Zoom, Tek Dokunuş HUD Gizleme & Hızlı Flipbook Motoru
 */

if (window.pdfjsLib) {
  pdfjsLib.GlobalWorkerOptions.workerSrc =
    'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
}

const AppState = {
  books: [],
  filter: 'all',
  sort: 'recent',
  searchQuery: '',
  uiTheme: localStorage.getItem('lib_ui_theme') || 'light',
  shelfStyle: localStorage.getItem('lib_shelf_style') || 'grid',
  readerTheme: localStorage.getItem('lib_reader_theme') || 'paper',
  soundEnabled: localStorage.getItem('lib_sound') !== 'false',
  singlePageMode: localStorage.getItem('lib_single_page') !== 'false',
  deferredInstallPrompt: null,

  activeBook: null,
  pdfDoc: null,
  pageFlip: null,
  renderedScales: new Map(),
  renderingPages: new Set(),
  basePageWidth: 0,
  basePageHeight: 0,
  zoomLevel: 1.0,
  currentPage: 1,
  totalPages: 0,
  hudHidden: false
};

document.addEventListener('DOMContentLoaded', async () => {
  try {
    if (window.lucide) lucide.createIcons();
    applyUITheme(AppState.uiTheme);
    applyShelfStyle(AppState.shelfStyle);
    applyReaderTheme(AppState.readerTheme);
    updateSoundButtonUI();
    updateSpreadButtonUI();
    registerServiceWorker();

    bindEvents();
    setupTouchGestures();

    if (typeof LibraryDB !== 'undefined') {
      await LibraryDB.openDB();
      await refreshLibrary();
    }
  } catch (err) {
    console.error('Başlatma hatası:', err);
  }
});

function registerServiceWorker() {
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js?v=8').catch(() => {});
  }

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    AppState.deferredInstallPrompt = e;
    const installBtn = document.getElementById('install-pwa-btn');
    if (installBtn) installBtn.classList.remove('hidden');
  });

  window.addEventListener('appinstalled', () => {
    AppState.deferredInstallPrompt = null;
    const installBtn = document.getElementById('install-pwa-btn');
    if (installBtn) installBtn.classList.add('hidden');
  });
}

// ==================== İKİ PARMAK PINCH-TO-ZOOM & TEK DOKUNUŞ HUD GİZLEME ====================
function setupTouchGestures() {
  const stage = document.getElementById('book-stage');
  if (!stage) return;

  let initialPinchDistance = null;
  let initialZoom = 1.0;
  let tapStartX = 0;
  let tapStartY = 0;
  let tapStartTime = 0;
  let isMultiTouch = false;

  const getDistance = (t1, t2) => {
    const dx = t1.clientX - t2.clientX;
    const dy = t1.clientY - t2.clientY;
    return Math.hypot(dx, dy);
  };

  stage.addEventListener(
    'touchstart',
    (e) => {
      if (e.touches.length === 2) {
        isMultiTouch = true;
        initialPinchDistance = getDistance(e.touches[0], e.touches[1]);
        initialZoom = AppState.zoomLevel;
      } else if (e.touches.length === 1) {
        isMultiTouch = false;
        tapStartX = e.touches[0].clientX;
        tapStartY = e.touches[0].clientY;
        tapStartTime = Date.now();
      }
    },
    { passive: true }
  );

  stage.addEventListener(
    'touchmove',
    (e) => {
      if (e.touches.length === 2 && initialPinchDistance) {
        e.preventDefault();
        const currentDistance = getDistance(e.touches[0], e.touches[1]);
        const ratio = currentDistance / initialPinchDistance;
        setZoomLevel(initialZoom * ratio);
      }
    },
    { passive: false }
  );

  stage.addEventListener('touchend', (e) => {
    if (e.touches.length < 2) {
      initialPinchDistance = null;
    }

    // Tek parmakla kısa ve sabit dokunuş -> Üst/alt menüleri gizle veya göster
    if (!isMultiTouch && e.changedTouches.length === 1) {
      const dx = Math.abs(e.changedTouches[0].clientX - tapStartX);
      const dy = Math.abs(e.changedTouches[0].clientY - tapStartY);
      const elapsed = Date.now() - tapStartTime;

      if (dx < 10 && dy < 10 && elapsed < 280) {
        toggleReaderHUD();
      }
    }
  });
}

function toggleReaderHUD(forceState) {
  const readerView = document.getElementById('reader-view');
  if (!readerView || readerView.classList.contains('hidden')) return;

  AppState.hudHidden = typeof forceState === 'boolean' ? forceState : !AppState.hudHidden;
  readerView.classList.toggle('hud-hidden', AppState.hudHidden);

  if (AppState.hudHidden) {
    document.getElementById('notes-sidebar')?.classList.add('hidden');
    document.getElementById('inbook-search-sidebar')?.classList.add('hidden');
  }
}

// ==================== KÜTÜPHANE YÖNETİMİ ====================
async function refreshLibrary() {
  AppState.books = await LibraryDB.getAllBooks();
  renderBooksGrid();
}

function getFilteredAndSortedBooks() {
  let list = [...AppState.books];

  if (AppState.searchQuery.trim() !== '') {
    const q = AppState.searchQuery.toLowerCase();
    list = list.filter(
      (b) =>
        b.title.toLowerCase().includes(q) ||
        (b.author && b.author.toLowerCase().includes(q))
    );
  }

  if (AppState.filter === 'reading') {
    list = list.filter((b) => b.currentPage > 1 && b.currentPage < b.totalPages);
  } else if (AppState.filter === 'unread') {
    list = list.filter((b) => !b.currentPage || b.currentPage <= 1);
  } else if (AppState.filter === 'finished') {
    list = list.filter((b) => b.totalPages > 0 && b.currentPage >= b.totalPages);
  }

  list.sort((a, b) => {
    if (AppState.sort === 'recent') {
      return (b.lastReadAt || b.addedAt) - (a.lastReadAt || a.addedAt);
    }
    if (AppState.sort === 'added') {
      return b.addedAt - a.addedAt;
    }
    if (AppState.sort === 'title') {
      return a.title.localeCompare(b.title, 'tr');
    }
    if (AppState.sort === 'progress') {
      const pA = a.totalPages ? a.currentPage / a.totalPages : 0;
      const pB = b.totalPages ? b.currentPage / b.totalPages : 0;
      return pB - pA;
    }
    return 0;
  });

  return list;
}

function renderBooksGrid() {
  const grid = document.getElementById('books-grid');
  const emptyState = document.getElementById('empty-state');
  const countLabel = document.getElementById('book-count-label');
  if (!grid) return;

  if (countLabel) countLabel.textContent = `${AppState.books.length} kitap kayıtlı`;
  const filtered = getFilteredAndSortedBooks();

  if (AppState.books.length === 0) {
    grid.innerHTML = '';
    if (emptyState) emptyState.classList.remove('hidden');
    return;
  }

  if (emptyState) emptyState.classList.add('hidden');

  if (filtered.length === 0) {
    grid.innerHTML = `<p style="grid-column: 1/-1; text-align:center; color: var(--text-secondary); padding: 40px 0;">Arama veya filtre kriterine uygun kitap bulunamadı.</p>`;
    return;
  }

  grid.innerHTML = filtered
    .map((book) => {
      const percent = book.totalPages
        ? Math.min(100, Math.round((book.currentPage / book.totalPages) * 100))
        : 0;
      const isFinished = percent >= 100;
      const isStarted = book.currentPage > 1 && !isFinished;

      let badgeHtml = '';
      if (isFinished) {
        badgeHtml = `<span class="book-badge finished">Tamamlandı</span>`;
      } else if (isStarted) {
        badgeHtml = `<span class="book-badge">%${percent} okundu</span>`;
      } else {
        badgeHtml = `<span class="book-badge">Yeni</span>`;
      }

      const actionText = isFinished
        ? 'Tekrar Oku'
        : isStarted
        ? 'Okumaya Devam Et'
        : 'Okumaya Başla';

      return `
        <article class="book-card" data-id="${book.id}">
          <div class="book-cover-wrapper" onclick="openBookReader('${book.id}')">
            ${badgeHtml}
            <img class="book-cover-img" src="${book.coverDataUrl}" alt="${escapeHtml(book.title)}" loading="lazy" />
          </div>
          <div class="book-info">
            <h3 class="book-title" onclick="openBookReader('${book.id}')" title="${escapeHtml(book.title)}">
              ${escapeHtml(book.title)}
            </h3>
            <p class="book-author">${escapeHtml(book.author || 'Bilinmeyen Yazar')}</p>

            <div class="progress-meta">
              <div class="progress-labels">
                <span>Sayfa ${book.currentPage || 1} / ${book.totalPages}</span>
                <span>%${percent}</span>
              </div>
              <div class="progress-track">
                <div class="progress-fill ${isFinished ? 'done' : ''}" style="width: ${percent}%"></div>
              </div>

              <div class="book-card-actions">
                <button class="read-now-btn" onclick="openBookReader('${book.id}')">${actionText}</button>
                <button class="card-mini-btn" onclick="openEditModal('${book.id}')" title="Bilgileri Düzenle">
                  <i data-lucide="pencil" style="width:15px;height:15px;"></i>
                </button>
                <button class="card-mini-btn delete" onclick="handleDeleteBook('${book.id}')" title="Kitabı Sil">
                  <i data-lucide="trash-2" style="width:15px;height:15px;"></i>
                </button>
              </div>
            </div>
          </div>
        </article>
      `;
    })
    .join('');

  if (window.lucide) lucide.createIcons();
}

// ==================== PDF YÜKLEME & OTOMATİK KAPAK OLUŞTURMA ====================
async function handleFilesUpload(fileList) {
  if (!window.pdfjsLib) {
    alert('PDF kütüphanesi henüz yüklenmedi. İnternet bağlantınızı kontrol edip sayfayı yenileyin.');
    return;
  }

  const pdfFiles = Array.from(fileList).filter(
    (f) => f.type === 'application/pdf' || f.name.toLowerCase().endsWith('.pdf')
  );
  if (pdfFiles.length === 0) return;

  const banner = document.getElementById('processing-banner');
  const bannerText = document.getElementById('processing-text');
  if (banner) banner.classList.remove('hidden');

  for (let i = 0; i < pdfFiles.length; i++) {
    const file = pdfFiles[i];
    if (bannerText) {
      bannerText.textContent = `(${i + 1}/${pdfFiles.length}) "${file.name}" işleniyor ve kapak oluşturuluyor...`;
    }

    try {
      const arrayBuffer = await file.arrayBuffer();
      const pdfDoc = await pdfjsLib.getDocument({ data: arrayBuffer.slice(0) }).promise;
      const totalPages = pdfDoc.numPages;

      let metaTitle = file.name.replace(/\.pdf$/i, '').replace(/[_-]+/g, ' ');
      let metaAuthor = 'Bilinmeyen Yazar';
      try {
        const metadata = await pdfDoc.getMetadata();
        if (metadata?.info?.Title && metadata.info.Title.trim().length > 1) {
          metaTitle = metadata.info.Title.trim();
        }
        if (metadata?.info?.Author && metadata.info.Author.trim().length > 1) {
          metaAuthor = metadata.info.Author.trim();
        }
      } catch (_) {}

      const coverDataUrl = await generateCoverThumbnail(pdfDoc);

      const newBook = {
        id: 'book_' + Date.now() + '_' + Math.random().toString(36).substring(2, 7),
        title: metaTitle,
        author: metaAuthor,
        totalPages,
        currentPage: 1,
        coverDataUrl,
        bookmarks: [],
        notes: [],
        addedAt: Date.now(),
        lastReadAt: Date.now()
      };

      await LibraryDB.addBook(newBook, arrayBuffer);
    } catch (err) {
      console.error('PDF işleme hatası:', err);
      alert(`"${file.name}" yüklenirken bir hata oluştu: ${err.message}`);
    }
  }

  if (banner) banner.classList.add('hidden');
  await refreshLibrary();
}

async function generateCoverThumbnail(pdfDoc) {
  const page = await pdfDoc.getPage(1);
  const unscaledViewport = page.getViewport({ scale: 1 });
  const targetWidth = 420;
  const scale = targetWidth / unscaledViewport.width;
  const viewport = page.getViewport({ scale });

  const canvas = document.createElement('canvas');
  canvas.width = viewport.width;
  canvas.height = viewport.height;
  const ctx = canvas.getContext('2d');

  await page.render({ canvasContext: ctx, viewport }).promise;
  return canvas.toDataURL('image/jpeg', 0.82);
}

// ==================== FLIPBOOK OKUYUCU ====================
async function openBookReader(bookId) {
  const book = await LibraryDB.getBookMeta(bookId);
  const fileBuffer = await LibraryDB.getBookFile(bookId);

  if (!book || !fileBuffer) {
    alert('Kitap dosyası bulunamadı.');
    return;
  }

  AppState.activeBook = book;
  AppState.renderedScales.clear();
  AppState.renderingPages.clear();
  AppState.zoomLevel = 1.0;
  toggleReaderHUD(false);

  document.getElementById('reader-book-title').textContent = book.title;
  document.getElementById('reader-book-author').textContent = book.author || 'Bilinmeyen Yazar';
  document.getElementById('reader-view').classList.remove('hidden');
  document.getElementById('reader-loading').classList.remove('hidden');
  document.getElementById('notes-sidebar')?.classList.add('hidden');
  document.getElementById('inbook-search-sidebar')?.classList.add('hidden');
  document.body.style.overflow = 'hidden';

  AppState.pdfDoc = await pdfjsLib.getDocument({ data: fileBuffer.slice(0) }).promise;
  AppState.totalPages = AppState.pdfDoc.numPages;
  AppState.currentPage = Math.min(Math.max(1, book.currentPage || 1), AppState.totalPages);

  document.getElementById('total-pages-label').textContent = AppState.totalPages;
  const slider = document.getElementById('page-slider');
  if (slider) {
    slider.max = AppState.totalPages;
    slider.value = AppState.currentPage;
  }
  const pageInput = document.getElementById('page-number-input');
  if (pageInput) {
    pageInput.max = AppState.totalPages;
    pageInput.value = AppState.currentPage;
  }

  await initFlipbookInstance();
  renderBookmarksAndNotes();
  updateBookmarkButtonState();
}

async function initFlipbookInstance() {
  const container = document.getElementById('flipbook-container');
  const stage = document.getElementById('book-stage');

  const preservedCanvases = new Map();
  if (AppState.renderedScales.size > 0) {
    AppState.renderedScales.forEach((_, pageNum) => {
      const existingCanvas = document.getElementById(`pdf-canvas-${pageNum}`);
      if (existingCanvas && existingCanvas.width > 0) {
        preservedCanvases.set(pageNum, existingCanvas);
      }
    });
  }

  if (AppState.pageFlip) {
    AppState.pageFlip.destroy();
    AppState.pageFlip = null;
  }
  container.innerHTML = '';

  const firstPage = await AppState.pdfDoc.getPage(1);
  const vp = firstPage.getViewport({ scale: 1 });
  const aspectRatio = vp.width / vp.height;

  const isSmallScreen = window.innerWidth < 820;
  const usePortrait = AppState.singlePageMode || isSmallScreen;

  const availableHeight = stage.clientHeight - 28;
  const availableWidth = stage.clientWidth - (isSmallScreen ? 24 : 120);

  let pageHeight = Math.min(availableHeight, 880);
  let pageWidth = Math.round(pageHeight * aspectRatio);

  const spreadFactor = usePortrait ? 1 : 2;
  if (pageWidth * spreadFactor > availableWidth) {
    pageWidth = Math.floor(availableWidth / spreadFactor);
    pageHeight = Math.round(pageWidth / aspectRatio);
  }

  AppState.basePageWidth = pageWidth;
  AppState.basePageHeight = pageHeight;

  const fragment = document.createDocumentFragment();
  for (let i = 1; i <= AppState.totalPages; i++) {
    const pageDiv = document.createElement('div');
    pageDiv.className = 'book-page';
    pageDiv.dataset.pageNum = i;

    const cachedCanvas = preservedCanvases.get(i);
    if (cachedCanvas) {
      pageDiv.appendChild(cachedCanvas);
    } else {
      const canvas = document.createElement('canvas');
      canvas.id = `pdf-canvas-${i}`;
      pageDiv.appendChild(canvas);
    }

    const footerNum = document.createElement('span');
    footerNum.className = 'page-footer-num';
    footerNum.textContent = i;
    pageDiv.appendChild(footerNum);

    fragment.appendChild(pageDiv);
  }
  container.appendChild(fragment);

  const targetScale = getTargetRenderScale();
  const immediateTasks = [renderSinglePDFPage(AppState.currentPage, targetScale)];
  if (!usePortrait && AppState.currentPage + 1 <= AppState.totalPages) {
    immediateTasks.push(renderSinglePDFPage(AppState.currentPage + 1, targetScale));
  }
  await Promise.all(immediateTasks);

  document.getElementById('reader-loading').classList.add('hidden');

  AppState.pageFlip = new St.PageFlip(container, {
    width: pageWidth,
    height: pageHeight,
    size: 'fixed',
    minWidth: 220,
    maxWidth: 1400,
    minHeight: 300,
    maxHeight: 1800,
    showCover: !usePortrait,
    usePortrait: usePortrait,
    useMouseEvents: false,
    mobileScrollSupport: true,
    drawShadow: true,
    flippingTime: 450,
    maxShadowOpacity: 0.38,
    startPage: AppState.currentPage - 1
  });

  AppState.pageFlip.loadFromHTML(document.querySelectorAll('.book-page'));
  applyZoomToReader();

  renderNeighborPagesInBackground(AppState.currentPage);

  AppState.pageFlip.on('flip', (e) => {
    const newPage = e.data + 1;
    AppState.currentPage = newPage;

    const slider = document.getElementById('page-slider');
    const pageInput = document.getElementById('page-number-input');
    if (slider) slider.value = newPage;
    if (pageInput) pageInput.value = newPage;

    playPageFlipSound();
    updateBookmarkButtonState();
    renderNeighborPagesInBackground(newPage);
    persistReadingProgress(newPage);
  });
}

function getTargetRenderScale() {
  return AppState.zoomLevel > 1.25 ? 2.5 : 1.7;
}

function renderNeighborPagesInBackground(centerPage) {
  const targetScale = getTargetRenderScale();
  const start = Math.max(1, centerPage - 1);
  const end = Math.min(AppState.totalPages, centerPage + 3);

  for (let p = start; p <= end; p++) {
    const existingScale = AppState.renderedScales.get(p) || 0;
    if (existingScale < targetScale && !AppState.renderingPages.has(p)) {
      renderSinglePDFPage(p, targetScale);
    }
  }
}

async function renderSinglePDFPage(pageNum, scale = 1.7) {
  if (!AppState.pdfDoc) return;
  const existingScale = AppState.renderedScales.get(pageNum) || 0;
  if (existingScale >= scale) return;
  if (AppState.renderingPages.has(pageNum)) return;

  AppState.renderingPages.add(pageNum);

  try {
    const page = await AppState.pdfDoc.getPage(pageNum);
    const canvas = document.getElementById(`pdf-canvas-${pageNum}`);
    if (!canvas) return;

    const viewport = page.getViewport({ scale });
    canvas.width = viewport.width;
    canvas.height = viewport.height;

    const ctx = canvas.getContext('2d');
    await page.render({ canvasContext: ctx, viewport }).promise;

    AppState.renderedScales.set(pageNum, scale);
  } catch (err) {
    console.warn(`Sayfa ${pageNum} çizilemedi:`, err);
  } finally {
    AppState.renderingPages.delete(pageNum);
  }
}

async function persistReadingProgress(pageNum) {
  if (!AppState.activeBook) return;
  AppState.activeBook.currentPage = pageNum;
  AppState.activeBook.lastReadAt = Date.now();

  await LibraryDB.updateBookMeta(AppState.activeBook.id, {
    currentPage: pageNum,
    lastReadAt: Date.now()
  });
}

async function closeBookReader() {
  if (AppState.pageFlip) {
    AppState.pageFlip.destroy();
    AppState.pageFlip = null;
  }
  AppState.pdfDoc = null;
  AppState.activeBook = null;
  AppState.renderedScales.clear();
  toggleReaderHUD(false);

  document.getElementById('reader-view')?.classList.add('hidden');
  document.body.style.overflow = '';
  await refreshLibrary();
}

// ==================== KAYDIRILABİLİR YAKINLAŞTIRMA (ZOOM) ====================
function setZoomLevel(newZoom) {
  AppState.zoomLevel = Math.min(2.5, Math.max(0.75, +newZoom.toFixed(2)));
  applyZoomToReader();
  if (AppState.pdfDoc && AppState.zoomLevel > 1.25) {
    renderNeighborPagesInBackground(AppState.currentPage);
  }
}

function applyZoomToReader() {
  const stage = document.getElementById('book-stage');
  const wrapper = document.getElementById('flipbook-wrapper');
  const container = document.getElementById('flipbook-container');
  const label = document.getElementById('zoom-level-label');

  if (label) label.textContent = `%${Math.round(AppState.zoomLevel * 100)}`;

  if (stage) {
    if (AppState.zoomLevel > 1.0) {
      stage.classList.add('is-zoomed');
    } else {
      stage.classList.remove('is-zoomed');
    }
  }

  if (!wrapper || !container || !AppState.basePageWidth || !AppState.basePageHeight) return;

  const isSmallScreen = window.innerWidth < 820;
  const usePortrait = AppState.singlePageMode || isSmallScreen;
  const spreadFactor = usePortrait ? 1 : 2;

  const baseTotalW = AppState.basePageWidth * spreadFactor;
  const baseTotalH = AppState.basePageHeight;

  const scaledW = Math.round(baseTotalW * AppState.zoomLevel);
  const scaledH = Math.round(baseTotalH * AppState.zoomLevel);

  wrapper.style.width = `${scaledW}px`;
  wrapper.style.height = `${scaledH}px`;

  container.style.transformOrigin = 'top left';
  container.style.transform = `scale(${AppState.zoomLevel})`;
}

// ==================== TEK SAYFA / ÇİFT SAYFA GEÇİŞİ ====================
let isSwitchingSpread = false;

async function toggleSpreadMode() {
  if (isSwitchingSpread) return;
  isSwitchingSpread = true;

  AppState.singlePageMode = !AppState.singlePageMode;
  localStorage.setItem('lib_single_page', AppState.singlePageMode);
  updateSpreadButtonUI();

  if (AppState.pdfDoc) {
    await initFlipbookInstance();
  }
  isSwitchingSpread = false;
}

function updateSpreadButtonUI() {
  const icon = document.getElementById('spread-icon');
  const label = document.getElementById('spread-label');
  if (!icon || !label) return;

  if (AppState.singlePageMode) {
    icon.setAttribute('data-lucide', 'file');
    label.textContent = 'Tek Sayfa';
  } else {
    icon.setAttribute('data-lucide', 'book-open');
    label.textContent = 'Çift Sayfa';
  }
  if (window.lucide) lucide.createIcons();
}

// ==================== KİTAP İÇİ ARAMA ====================
async function searchInsideActivePDF(query) {
  if (!AppState.pdfDoc || !query.trim()) return;

  const statusEl = document.getElementById('inbook-search-status');
  const resultsEl = document.getElementById('inbook-search-results');
  const cleanQuery = query.trim();
  const lowerQuery = cleanQuery.toLocaleLowerCase('tr-TR');

  if (statusEl) statusEl.textContent = `"${cleanQuery}" tüm sayfalarda aranıyor...`;
  if (resultsEl) resultsEl.innerHTML = '';

  const hits = [];

  for (let pageNum = 1; pageNum <= AppState.totalPages; pageNum++) {
    if (!AppState.pdfDoc) return;
    const page = await AppState.pdfDoc.getPage(pageNum);
    const textContent = await page.getTextContent();
    const fullText = textContent.items.map((item) => item.str).join(' ');
    const lowerText = fullText.toLocaleLowerCase('tr-TR');

    const matchIndex = lowerText.indexOf(lowerQuery);
    if (matchIndex !== -1) {
      const start = Math.max(0, matchIndex - 42);
      const end = Math.min(fullText.length, matchIndex + cleanQuery.length + 58);
      const rawSnippet = fullText.slice(start, end);

      const safeSnippet = escapeHtml(rawSnippet);
      const escapedQ = escapeRegExp(escapeHtml(cleanQuery));
      const highlighted = safeSnippet.replace(
        new RegExp(`(${escapedQ})`, 'gi'),
        '<mark>$1</mark>'
      );

      hits.push({
        pageNum,
        snippet: (start > 0 ? '...' : '') + highlighted + (end < fullText.length ? '...' : '')
      });
    }
  }

  if (hits.length === 0) {
    if (statusEl) statusEl.textContent = `"${cleanQuery}" için eşleşme bulunamadı.`;
    return;
  }

  if (statusEl) statusEl.textContent = `${hits.length} sayfada eşleşme bulundu:`;
  if (resultsEl) {
    resultsEl.innerHTML = hits
      .map(
        (hit) => `
        <div class="search-hit-item" onclick="jumpToPage(${hit.pageNum})">
          <div class="search-hit-page">Sayfa ${hit.pageNum}</div>
          <div class="search-hit-snippet">${hit.snippet}</div>
        </div>
      `
      )
      .join('');
  }
}

function escapeRegExp(string) {
  return string.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// ==================== YER İMLERİ & NOTLAR ====================
async function toggleBookmarkCurrentPage() {
  if (!AppState.activeBook) return;
  const page = AppState.currentPage;
  let bookmarks = [...(AppState.activeBook.bookmarks || [])];

  if (bookmarks.includes(page)) {
    bookmarks = bookmarks.filter((p) => p !== page);
  } else {
    bookmarks.push(page);
    bookmarks.sort((a, b) => a - b);
  }

  AppState.activeBook.bookmarks = bookmarks;
  await LibraryDB.updateBookMeta(AppState.activeBook.id, { bookmarks });

  updateBookmarkButtonState();
  renderBookmarksAndNotes();
}

function updateBookmarkButtonState() {
  if (!AppState.activeBook) return;
  const btn = document.getElementById('bookmark-page-btn');
  if (!btn) return;
  const isBookmarked = (AppState.activeBook.bookmarks || []).includes(AppState.currentPage);
  btn.classList.toggle('active', isBookmarked);
}

async function addNoteToCurrentPage() {
  if (!AppState.activeBook) return;
  const input = document.getElementById('new-note-input');
  if (!input) return;
  const text = input.value.trim();
  if (!text) return;

  const newNote = {
    id: 'note_' + Date.now(),
    page: AppState.currentPage,
    text,
    createdAt: new Date().toLocaleDateString('tr-TR')
  };

  const notes = [newNote, ...(AppState.activeBook.notes || [])];
  AppState.activeBook.notes = notes;
  await LibraryDB.updateBookMeta(AppState.activeBook.id, { notes });

  input.value = '';
  renderBookmarksAndNotes();
}

async function deleteNote(noteId) {
  if (!AppState.activeBook) return;
  const notes = (AppState.activeBook.notes || []).filter((n) => n.id !== noteId);
  AppState.activeBook.notes = notes;
  await LibraryDB.updateBookMeta(AppState.activeBook.id, { notes });
  renderBookmarksAndNotes();
}

function renderBookmarksAndNotes() {
  if (!AppState.activeBook) return;

  const bmList = document.getElementById('bookmarks-list');
  const bookmarks = AppState.activeBook.bookmarks || [];

  if (bmList) {
    if (bookmarks.length === 0) {
      bmList.innerHTML = `<li class="empty-mini">Henüz yer imi eklenmedi.</li>`;
    } else {
      bmList.innerHTML = bookmarks
        .map(
          (page) => `
          <li class="bookmark-chip" onclick="jumpToPage(${page})">
            <span>Sayfa ${page}</span>
          </li>
        `
        )
        .join('');
    }
  }

  const notesList = document.getElementById('notes-list');
  const notes = AppState.activeBook.notes || [];

  if (notesList) {
    if (notes.length === 0) {
      notesList.innerHTML = `<p class="empty-mini">Bu kitap için henüz not almadın.</p>`;
    } else {
      notesList.innerHTML = notes
        .map(
          (note) => `
          <div class="note-item">
            <div class="note-item-header">
              <span style="cursor:pointer;" onclick="jumpToPage(${note.page})">Sayfa ${note.page} • ${note.createdAt}</span>
              <button class="icon-btn" style="padding:2px;" onclick="deleteNote('${note.id}')" title="Notu Sil">
                <i data-lucide="trash-2" style="width:13px;height:13px;"></i>
              </button>
            </div>
            <p>${escapeHtml(note.text)}</p>
          </div>
        `
        )
        .join('');
    }
  }

  if (window.lucide) lucide.createIcons();
}

async function jumpToPage(targetPage) {
  const clamped = Math.min(Math.max(1, parseInt(targetPage, 10) || 1), AppState.totalPages);
  await renderSinglePDFPage(clamped, getTargetRenderScale());
  if (AppState.pageFlip) {
    AppState.pageFlip.turnToPage(clamped - 1);
  }
}

// ==================== SAYFA ÇEVİRME SESİ ====================
function playPageFlipSound() {
  if (!AppState.soundEnabled) return;
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    const ctx = new AudioCtx();
    const duration = 0.14;
    const bufferSize = ctx.sampleRate * duration;
    const buffer = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
    const data = buffer.getChannelData(0);

    for (let i = 0; i < bufferSize; i++) {
      const envelope = Math.sin((i / bufferSize) * Math.PI);
      data[i] = (Math.random() * 2 - 1) * envelope * 0.12;
    }

    const noise = ctx.createBufferSource();
    noise.buffer = buffer;

    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = 1100;

    noise.connect(filter);
    filter.connect(ctx.destination);
    noise.start();
  } catch (_) {}
}

// ==================== TEMA, RAF GÖRÜNÜMÜ & MODALLAR ====================
function applyUITheme(theme) {
  AppState.uiTheme = theme;
  document.documentElement.setAttribute('data-theme', theme);
  localStorage.setItem('lib_ui_theme', theme);

  const icon = document.getElementById('theme-icon');
  if (icon) {
    icon.setAttribute('data-lucide', theme === 'dark' ? 'sun' : 'moon');
    if (window.lucide) lucide.createIcons();
  }
}

function applyShelfStyle(style) {
  AppState.shelfStyle = style;
  localStorage.setItem('lib_shelf_style', style);

  const grid = document.getElementById('books-grid');
  if (grid) grid.setAttribute('data-shelf-style', style);

  document.querySelectorAll('.shelf-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.shelf === style);
  });
}

function applyReaderTheme(rTheme) {
  AppState.readerTheme = rTheme;
  document.getElementById('reader-view')?.setAttribute('data-reader-theme', rTheme);
  localStorage.setItem('lib_reader_theme', rTheme);

  document.querySelectorAll('.r-theme-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.rtheme === rTheme);
  });
}

function updateSoundButtonUI() {
  const btn = document.getElementById('sound-toggle-btn');
  const icon = document.getElementById('sound-icon');
  if (btn) btn.classList.toggle('active', AppState.soundEnabled);
  if (icon) {
    icon.setAttribute('data-lucide', AppState.soundEnabled ? 'volume-2' : 'volume-x');
    if (window.lucide) lucide.createIcons();
  }
}

async function openEditModal(bookId) {
  const book = await LibraryDB.getBookMeta(bookId);
  if (!book) return;

  document.getElementById('edit-book-id').value = book.id;
  document.getElementById('edit-title-input').value = book.title;
  document.getElementById('edit-author-input').value = book.author || '';
  document.getElementById('edit-modal').classList.remove('hidden');
}

async function handleDeleteBook(bookId) {
  if (!confirm('Bu kitabı ve ona ait tüm notları kütüphanenden silmek istediğine emin misin?')) {
    return;
  }
  await LibraryDB.deleteBook(bookId);
  await refreshLibrary();
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// ==================== GÜVENLİ OLAY DİNLEYİCİLERİ (SAFE-BIND) ====================
function on(id, event, handler, options) {
  const el = document.getElementById(id);
  if (el) el.addEventListener(event, handler, options);
}

function bindEvents() {
  on('install-pwa-btn', 'click', async () => {
    if (!AppState.deferredInstallPrompt) return;
    AppState.deferredInstallPrompt.prompt();
    await AppState.deferredInstallPrompt.userChoice;
    AppState.deferredInstallPrompt = null;
  });

  on('pdf-upload-input', 'change', (e) => {
    handleFilesUpload(e.target.files);
    e.target.value = '';
  });

  const dropZone = document.getElementById('drop-zone');
  if (dropZone) {
    ['dragenter', 'dragover'].forEach((evt) => {
      dropZone.addEventListener(evt, (e) => {
        e.preventDefault();
        dropZone.classList.add('drag-over');
      });
    });
    ['dragleave', 'drop'].forEach((evt) => {
      dropZone.addEventListener(evt, (e) => {
        e.preventDefault();
        dropZone.classList.remove('drag-over');
      });
    });
    dropZone.addEventListener('drop', (e) => {
      if (e.dataTransfer?.files) {
        handleFilesUpload(e.dataTransfer.files);
      }
    });
  }

  on('search-input', 'input', (e) => {
    AppState.searchQuery = e.target.value;
    renderBooksGrid();
  });

  document.querySelectorAll('.filter-tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      document.querySelectorAll('.filter-tab').forEach((t) => t.classList.remove('active'));
      tab.classList.add('active');
      AppState.filter = tab.dataset.filter;
      renderBooksGrid();
    });
  });

  document.querySelectorAll('.shelf-btn').forEach((btn) => {
    btn.addEventListener('click', () => applyShelfStyle(btn.dataset.shelf));
  });

  on('sort-select', 'change', (e) => {
    AppState.sort = e.target.value;
    renderBooksGrid();
  });

  on('theme-toggle-btn', 'click', () => {
    applyUITheme(AppState.uiTheme === 'dark' ? 'light' : 'dark');
  });

  // Okuyucu Kontrolleri
  on('close-reader-btn', 'click', closeBookReader);
  on('spread-toggle-btn', 'click', toggleSpreadMode);
  on('prev-page-btn', 'click', () => AppState.pageFlip?.flipPrev());
  on('next-page-btn', 'click', () => AppState.pageFlip?.flipNext());
  on('page-slider', 'change', (e) => jumpToPage(e.target.value));
  on('page-number-input', 'change', (e) => jumpToPage(e.target.value));

  document.querySelectorAll('.r-theme-btn').forEach((btn) => {
    btn.addEventListener('click', () => applyReaderTheme(btn.dataset.rtheme));
  });

  on('sound-toggle-btn', 'click', () => {
    AppState.soundEnabled = !AppState.soundEnabled;
    localStorage.setItem('lib_sound', AppState.soundEnabled);
    updateSoundButtonUI();
  });

  on('toggle-inbook-search-btn', 'click', () => {
    const panel = document.getElementById('inbook-search-sidebar');
    if (!panel) return;
    panel.classList.toggle('hidden');
    if (!panel.classList.contains('hidden')) {
      document.getElementById('inbook-search-input')?.focus();
    }
  });

  on('close-search-sidebar-btn', 'click', () => {
    document.getElementById('inbook-search-sidebar')?.classList.add('hidden');
  });

  on('inbook-search-form', 'submit', (e) => {
    e.preventDefault();
    const query = document.getElementById('inbook-search-input')?.value || '';
    searchInsideActivePDF(query);
  });

  on('bookmark-page-btn', 'click', toggleBookmarkCurrentPage);
  on('toggle-notes-btn', 'click', () => {
    document.getElementById('notes-sidebar')?.classList.toggle('hidden');
  });
  on('close-sidebar-btn', 'click', () => {
    document.getElementById('notes-sidebar')?.classList.add('hidden');
  });
  on('save-note-btn', 'click', addNoteToCurrentPage);

  on('zoom-in-btn', 'click', () => setZoomLevel(AppState.zoomLevel + 0.25));
  on('zoom-out-btn', 'click', () => setZoomLevel(AppState.zoomLevel - 0.25));
  on('zoom-reset-btn', 'click', () => setZoomLevel(1.0));

  on(
    'book-stage',
    'wheel',
    (e) => {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        const delta = e.deltaY < 0 ? 0.15 : -0.15;
        setZoomLevel(AppState.zoomLevel + delta);
      }
    },
    { passive: false }
  );

  on('fullscreen-btn', 'click', () => {
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen().catch(() => {});
    } else {
      document.exitFullscreen().catch(() => {});
    }
  });

  document.addEventListener('keydown', (e) => {
    if (document.getElementById('reader-view')?.classList.contains('hidden')) return;

    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
      e.preventDefault();
      const panel = document.getElementById('inbook-search-sidebar');
      if (panel) {
        panel.classList.remove('hidden');
        document.getElementById('inbook-search-input')?.focus();
      }
      return;
    }

    if (['INPUT', 'TEXTAREA'].includes(document.activeElement?.tagName)) return;

    if (e.key === 'ArrowRight') AppState.pageFlip?.flipNext();
    if (e.key === 'ArrowLeft') AppState.pageFlip?.flipPrev();
    if (e.key === '+' || e.key === '=') setZoomLevel(AppState.zoomLevel + 0.25);
    if (e.key === '-') setZoomLevel(AppState.zoomLevel - 0.25);
    if (e.key === '0') setZoomLevel(1.0);
    if (e.key === 'Escape') closeBookReader();
  });

  on('edit-book-form', 'submit', async (e) => {
    e.preventDefault();
    const id = document.getElementById('edit-book-id').value;
    const title = document.getElementById('edit-title-input').value.trim();
    const author = document.getElementById('edit-author-input').value.trim();

    if (title) {
      await LibraryDB.updateBookMeta(id, { title, author: author || 'Bilinmeyen Yazar' });
      document.getElementById('edit-modal')?.classList.add('hidden');
      await refreshLibrary();
    }
  });

  on('backup-btn', 'click', () => {
    document.getElementById('backup-modal')?.classList.remove('hidden');
  });

  on('export-json-btn', 'click', async () => {
    const jsonStr = await LibraryDB.exportMetadataJSON();
    const blob = new Blob([jsonStr], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `kutuphane-yedek-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  });

  on('import-json-input', 'change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const count = await LibraryDB.importMetadataJSON(text);
      alert(`${count} kitabın ilerleme ve not verileri başarıyla geri yüklendi.`);
      document.getElementById('backup-modal')?.classList.add('hidden');
      await refreshLibrary();
    } catch (err) {
      alert('Yedek dosyası okunamadı: ' + err.message);
    }
    e.target.value = '';
  });

  document.querySelectorAll('.close-modal-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.getElementById(btn.dataset.modal)?.classList.add('hidden');
    });
  });
}
