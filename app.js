/**
 * app.js — Dijital Kütüphane & Gerçekçi Flipbook PDF Okuyucu Motoru
 */

// PDF.js Worker Yapılandırması
pdfjsLib.GlobalWorkerOptions.workerSrc =
  'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';

const AppState = {
  books: [],
  filter: 'all',
  sort: 'recent',
  searchQuery: '',
  uiTheme: localStorage.getItem('lib_ui_theme') || 'light',
  readerTheme: localStorage.getItem('lib_reader_theme') || 'paper',
  soundEnabled: localStorage.getItem('lib_sound') !== 'false',

  // Aktif Okuyucu Durumu
  activeBook: null,
  pdfDoc: null,
  pageFlip: null,
  renderedPages: new Set(),
  renderingPages: new Set(),
  zoomLevel: 1.0,
  currentPage: 1,
  totalPages: 0
};

// ==================== BAŞLATMA ====================
document.addEventListener('DOMContentLoaded', async () => {
  lucide.createIcons();
  applyUITheme(AppState.uiTheme);
  applyReaderTheme(AppState.readerTheme);
  updateSoundButtonUI();

  await LibraryDB.openDB();
  await refreshLibrary();
  bindEvents();
});

// ==================== KÜTÜPHANE YÖNETİMİ ====================
async function refreshLibrary() {
  AppState.books = await LibraryDB.getAllBooks();
  renderBooksGrid();
}

function getFilteredAndSortedBooks() {
  let list = [...AppState.books];

  // 1. Arama Filtresi
  if (AppState.searchQuery.trim() !== '') {
    const q = AppState.searchQuery.toLowerCase();
    list = list.filter(
      (b) =>
        b.title.toLowerCase().includes(q) ||
        (b.author && b.author.toLowerCase().includes(q))
    );
  }

  // 2. Durum Filtresi
  if (AppState.filter === 'reading') {
    list = list.filter((b) => b.currentPage > 1 && b.currentPage < b.totalPages);
  } else if (AppState.filter === 'unread') {
    list = list.filter((b) => !b.currentPage || b.currentPage <= 1);
  } else if (AppState.filter === 'finished') {
    list = list.filter((b) => b.totalPages > 0 && b.currentPage >= b.totalPages);
  }

  // 3. Sıralama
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

  countLabel.textContent = `${AppState.books.length} kitap kayıtlı`;
  const filtered = getFilteredAndSortedBooks();

  if (AppState.books.length === 0) {
    grid.innerHTML = '';
    emptyState.classList.remove('hidden');
    return;
  }

  emptyState.classList.add('hidden');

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

  lucide.createIcons();
}

// ==================== PDF YÜKLEME & OTOMATİK KAPAK OLUŞTURMA ====================
async function handleFilesUpload(fileList) {
  const pdfFiles = Array.from(fileList).filter(
    (f) => f.type === 'application/pdf' || f.name.toLowerCase().endsWith('.pdf')
  );
  if (pdfFiles.length === 0) return;

  const banner = document.getElementById('processing-banner');
  const bannerText = document.getElementById('processing-text');
  banner.classList.remove('hidden');

  for (let i = 0; i < pdfFiles.length; i++) {
    const file = pdfFiles[i];
    bannerText.textContent = `(${i + 1}/${pdfFiles.length}) "${file.name}" işleniyor ve kapak oluşturuluyor...`;

    try {
      const arrayBuffer = await file.arrayBuffer();
      // PDF.js dokümanı yüklerken buffer'ı kopyalayarak veriyoruz (IndexedDB'ye temiz kaydedilsin)
      const pdfDoc = await pdfjsLib.getDocument({ data: arrayBuffer.slice(0) }).promise;
      const totalPages = pdfDoc.numPages;

      // PDF Meta Verisinden Yazar / Başlık Okuma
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

      // 1. Sayfadan Kapak Önizlemesi Çizme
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
      alert(`"${file.name}" yüklenirken bir hata oluştu. Dosya şifreli veya bozuk olabilir.`);
    }
  }

  banner.classList.add('hidden');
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

// ==================== GERÇEKÇİ FLIPBOOK OKUYUCU ====================
async function openBookReader(bookId) {
  const book = await LibraryDB.getBookMeta(bookId);
  const fileBuffer = await LibraryDB.getBookFile(bookId);

  if (!book || !fileBuffer) {
    alert('Kitap dosyası bulunamadı.');
    return;
  }

  AppState.activeBook = book;
  AppState.renderedPages.clear();
  AppState.renderingPages.clear();
  AppState.zoomLevel = 1.0;
  updateZoomUI();

  // Üst/Alt Arayüz Bilgilerini Doldur
  document.getElementById('reader-book-title').textContent = book.title;
  document.getElementById('reader-book-author').textContent = book.author || 'Bilinmeyen Yazar';
  document.getElementById('reader-view').classList.remove('hidden');
  document.getElementById('reader-loading').classList.remove('hidden');
  document.getElementById('notes-sidebar').classList.add('hidden');
  document.body.style.overflow = 'hidden';

  // PDF Dokümanını Aç
  AppState.pdfDoc = await pdfjsLib.getDocument({ data: fileBuffer.slice(0) }).promise;
  AppState.totalPages = AppState.pdfDoc.numPages;
  AppState.currentPage = Math.min(Math.max(1, book.currentPage || 1), AppState.totalPages);

  document.getElementById('total-pages-label').textContent = AppState.totalPages;
  const slider = document.getElementById('page-slider');
  slider.max = AppState.totalPages;
  slider.value = AppState.currentPage;
  document.getElementById('page-number-input').max = AppState.totalPages;
  document.getElementById('page-number-input').value = AppState.currentPage;

  await initFlipbookInstance();
  renderBookmarksAndNotes();
  updateBookmarkButtonState();
}

async function initFlipbookInstance() {
  const container = document.getElementById('flipbook-container');
  const stage = document.getElementById('book-stage');

  if (AppState.pageFlip) {
    AppState.pageFlip.destroy();
    AppState.pageFlip = null;
  }
  container.innerHTML = '';

  // İlk sayfanın en/boy oranını al
  const firstPage = await AppState.pdfDoc.getPage(1);
  const vp = firstPage.getViewport({ scale: 1 });
  const aspectRatio = vp.width / vp.height;

  const isMobile = window.innerWidth < 820;
  const maxStageHeight = stage.clientHeight - 24;
  const maxStageWidth = stage.clientWidth - 24;

  let pageHeight = Math.min(maxStageHeight, 760);
  let pageWidth = Math.round(pageHeight * aspectRatio);

  // Çift sayfa veya tek sayfa genişlik sığdırma hesabı
  const spreadFactor = isMobile ? 1 : 2;
  if (pageWidth * spreadFactor > maxStageWidth) {
    pageWidth = Math.floor(maxStageWidth / spreadFactor);
    pageHeight = Math.round(pageWidth / aspectRatio);
  }

  // Tüm sayfa iskeletlerini DOM'a ekle (Canvas'lar ihtiyaç duyuldukça çizilecek)
  const fragment = document.createDocumentFragment();
  for (let i = 1; i <= AppState.totalPages; i++) {
    const pageDiv = document.createElement('div');
    pageDiv.className = 'book-page';
    pageDiv.dataset.pageNum = i;

    const canvas = document.createElement('canvas');
    canvas.id = `pdf-canvas-${i}`;
    pageDiv.appendChild(canvas);

    const footerNum = document.createElement('span');
    footerNum.className = 'page-footer-num';
    footerNum.textContent = i;
    pageDiv.appendChild(footerNum);

    fragment.appendChild(pageDiv);
  }
  container.appendChild(fragment);

  // Başlangıç sayfası ve çevresini öncelikli olarak render et
  await renderVisiblePageRange(AppState.currentPage);
  document.getElementById('reader-loading').classList.add('hidden');

  // StPageFlip Başlat
  AppState.pageFlip = new St.PageFlip(container, {
    width: pageWidth,
    height: pageHeight,
    size: 'fixed',
    minWidth: 260,
    maxWidth: 900,
    minHeight: 360,
    maxHeight: 1100,
    showCover: true,
    usePortrait: isMobile,
    mobileScrollSupport: false,
    drawShadow: true,
    flippingTime: 650,
    maxShadowOpacity: 0.45,
    startPage: AppState.currentPage - 1
  });

  AppState.pageFlip.loadFromHTML(document.querySelectorAll('.book-page'));

  // Sayfa çevrildiğinde tetiklenir
  AppState.pageFlip.on('flip', async (e) => {
    const newPage = e.data + 1;
    AppState.currentPage = newPage;

    document.getElementById('page-slider').value = newPage;
    document.getElementById('page-number-input').value = newPage;

    playPageFlipSound();
    updateBookmarkButtonState();
    await renderVisiblePageRange(newPage);
    await persistReadingProgress(newPage);
  });
}

/**
 * Aktif sayfanın -2 ile +4 komşularını yüksek DPI kalitesinde çizer (Bellek dostu)
 */
async function renderVisiblePageRange(centerPage) {
  const start = Math.max(1, centerPage - 2);
  const end = Math.min(AppState.totalPages, centerPage + 4);

  const tasks = [];
  for (let p = start; p <= end; p++) {
    if (!AppState.renderedPages.has(p) && !AppState.renderingPages.has(p)) {
      tasks.push(renderSinglePDFPage(p));
    }
  }
  await Promise.all(tasks);
}

async function renderSinglePDFPage(pageNum) {
  if (!AppState.pdfDoc) return;
  AppState.renderingPages.add(pageNum);

  try {
    const page = await AppState.pdfDoc.getPage(pageNum);
    const canvas = document.getElementById(`pdf-canvas-${pageNum}`);
    if (!canvas) return;

    // Net yazı kalitesi için yüksek ölçek (2x)
    const viewport = page.getViewport({ scale: 2.0 });
    canvas.width = viewport.width;
    canvas.height = viewport.height;

    const ctx = canvas.getContext('2d');
    await page.render({ canvasContext: ctx, viewport }).promise;

    AppState.renderedPages.add(pageNum);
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

  document.getElementById('reader-view').classList.add('hidden');
  document.body.style.overflow = '';
  await refreshLibrary();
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
  const isBookmarked = (AppState.activeBook.bookmarks || []).includes(AppState.currentPage);
  btn.classList.toggle('active', isBookmarked);
}

async function addNoteToCurrentPage() {
  if (!AppState.activeBook) return;
  const input = document.getElementById('new-note-input');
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

  // Yer İmleri Listesi
  const bmList = document.getElementById('bookmarks-list');
  const bookmarks = AppState.activeBook.bookmarks || [];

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

  // Notlar Listesi
  const notesList = document.getElementById('notes-list');
  const notes = AppState.activeBook.notes || [];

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

  lucide.createIcons();
}

async function jumpToPage(targetPage) {
  const clamped = Math.min(Math.max(1, parseInt(targetPage, 10) || 1), AppState.totalPages);
  await renderVisiblePageRange(clamped);
  if (AppState.pageFlip) {
    AppState.pageFlip.turnToPage(clamped - 1);
  }
}

// ==================== GERÇEKÇİ SAYFA ÇEVİRME SESİ (WEB AUDIO API) ====================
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

// ==================== TEMA, ZOOM & MODALLAR ====================
function applyUITheme(theme) {
  AppState.uiTheme = theme;
  document.documentElement.setAttribute('data-theme', theme);
  localStorage.setItem('lib_ui_theme', theme);

  const icon = document.getElementById('theme-icon');
  if (icon) {
    icon.setAttribute('data-lucide', theme === 'dark' ? 'sun' : 'moon');
    lucide.createIcons();
  }
}

function applyReaderTheme(rTheme) {
  AppState.readerTheme = rTheme;
  document.getElementById('reader-view').setAttribute('data-reader-theme', rTheme);
  localStorage.setItem('lib_reader_theme', rTheme);

  document.querySelectorAll('.r-theme-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.rtheme === rTheme);
  });
}

function updateSoundButtonUI() {
  const btn = document.getElementById('sound-toggle-btn');
  const icon = document.getElementById('sound-icon');
  btn.classList.toggle('active', AppState.soundEnabled);
  icon.setAttribute('data-lucide', AppState.soundEnabled ? 'volume-2' : 'volume-x');
  lucide.createIcons();
}

function updateZoomUI() {
  const stage = document.getElementById('book-stage');
  stage.style.transform = `scale(${AppState.zoomLevel})`;
  document.getElementById('zoom-level-label').textContent = `%${Math.round(AppState.zoomLevel * 100)}`;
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

// ==================== OLAY DİNLEYİCİLERİ (EVENTS) ====================
function bindEvents() {
  // Dosya Seçme ve Sürükle-Bırak
  const fileInput = document.getElementById('pdf-upload-input');
  fileInput.addEventListener('change', (e) => {
    handleFilesUpload(e.target.files);
    e.target.value = '';
  });

  const dropZone = document.getElementById('drop-zone');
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

  // Arama, Filtre ve Sıralama
  document.getElementById('search-input').addEventListener('input', (e) => {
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

  document.getElementById('sort-select').addEventListener('change', (e) => {
    AppState.sort = e.target.value;
    renderBooksGrid();
  });

  // Arayüz Teması Değiştir
  document.getElementById('theme-toggle-btn').addEventListener('click', () => {
    applyUITheme(AppState.uiTheme === 'dark' ? 'light' : 'dark');
  });

  // Okuyucu Kontrolleri
  document.getElementById('close-reader-btn').addEventListener('click', closeBookReader);

  document.getElementById('prev-page-btn').addEventListener('click', () => {
    AppState.pageFlip?.flipPrev();
  });

  document.getElementById('next-page-btn').addEventListener('click', () => {
    AppState.pageFlip?.flipNext();
  });

  document.getElementById('page-slider').addEventListener('change', (e) => {
    jumpToPage(e.target.value);
  });

  document.getElementById('page-number-input').addEventListener('change', (e) => {
    jumpToPage(e.target.value);
  });

  // Okuma Temaları (Gündüz / Sepya / Gece)
  document.querySelectorAll('.r-theme-btn').forEach((btn) => {
    btn.addEventListener('click', () => applyReaderTheme(btn.dataset.rtheme));
  });

  // Sayfa Çevirme Sesi
  document.getElementById('sound-toggle-btn').addEventListener('click', () => {
    AppState.soundEnabled = !AppState.soundEnabled;
    localStorage.setItem('lib_sound', AppState.soundEnabled);
    updateSoundButtonUI();
  });

  // Yer İmi ve Notlar Paneli
  document.getElementById('bookmark-page-btn').addEventListener('click', toggleBookmarkCurrentPage);
  document.getElementById('toggle-notes-btn').addEventListener('click', () => {
    document.getElementById('notes-sidebar').classList.toggle('hidden');
  });
  document.getElementById('close-sidebar-btn').addEventListener('click', () => {
    document.getElementById('notes-sidebar').classList.add('hidden');
  });
  document.getElementById('save-note-btn').addEventListener('click', addNoteToCurrentPage);

  // Yakınlaştırma (Zoom) & Tam Ekran
  document.getElementById('zoom-in-btn').addEventListener('click', () => {
    AppState.zoomLevel = Math.min(1.6, +(AppState.zoomLevel + 0.15).toFixed(2));
    updateZoomUI();
  });
  document.getElementById('zoom-out-btn').addEventListener('click', () => {
    AppState.zoomLevel = Math.max(0.7, +(AppState.zoomLevel - 0.15).toFixed(2));
    updateZoomUI();
  });
  document.getElementById('fullscreen-btn').addEventListener('click', () => {
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen().catch(() => {});
    } else {
      document.exitFullscreen().catch(() => {});
    }
  });

  // Klavye Kısayolları (Ok tuşları & ESC)
  document.addEventListener('keydown', (e) => {
    if (document.getElementById('reader-view').classList.contains('hidden')) return;
    if (['INPUT', 'TEXTAREA'].includes(document.activeElement?.tagName)) return;

    if (e.key === 'ArrowRight') AppState.pageFlip?.flipNext();
    if (e.key === 'ArrowLeft') AppState.pageFlip?.flipPrev();
    if (e.key === 'Escape') closeBookReader();
  });

  // Düzenleme Formu & Modallar
  document.getElementById('edit-book-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const id = document.getElementById('edit-book-id').value;
    const title = document.getElementById('edit-title-input').value.trim();
    const author = document.getElementById('edit-author-input').value.trim();

    if (title) {
      await LibraryDB.updateBookMeta(id, { title, author: author || 'Bilinmeyen Yazar' });
      document.getElementById('edit-modal').classList.add('hidden');
      await refreshLibrary();
    }
  });

  document.getElementById('backup-btn').addEventListener('click', () => {
    document.getElementById('backup-modal').classList.remove('hidden');
  });

  document.getElementById('export-json-btn').addEventListener('click', async () => {
    const jsonStr = await LibraryDB.exportMetadataJSON();
    const blob = new Blob([jsonStr], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `kutuphane-yedek-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  });

  document.getElementById('import-json-input').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const count = await LibraryDB.importMetadataJSON(text);
      alert(`${count} kitabın ilerleme ve not verileri başarıyla geri yüklendi.`);
      document.getElementById('backup-modal').classList.add('hidden');
      await refreshLibrary();
    } catch (err) {
      alert('Yedek dosyası okunamadı: ' + err.message);
    }
    e.target.value = '';
  });

  document.querySelectorAll('.close-modal-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.getElementById(btn.dataset.modal).classList.add('hidden');
    });
  });
}
