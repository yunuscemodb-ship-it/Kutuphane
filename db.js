/**
 * db.js — Dijital Kütüphane IndexedDB Depolama Katmanı
 * Büyük PDF ikili verilerini (ArrayBuffer/Blob), kapak görsellerini,
 * okuma ilerlemesini, yer imlerini ve kitap notlarını kalıcı olarak saklar.
 */

const LibraryDB = (() => {
  const DB_NAME = 'DigitalLibraryDB_v1';
  const DB_VERSION = 1;
  const STORE_BOOKS = 'books'; // Kitap meta verileri, kapak, ilerleme, notlar
  const STORE_FILES = 'files'; // Ham PDF dosyaları (ArrayBuffer)

  let dbInstance = null;

  /**
   * Veritabanını açar veya ilk kez oluşturur
   */
  function openDB() {
    if (dbInstance) return Promise.resolve(dbInstance);

    return new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION);

      request.onupgradeneeded = (event) => {
        const db = event.target.result;

        if (!db.objectStoreNames.contains(STORE_BOOKS)) {
          const bookStore = db.createObjectStore(STORE_BOOKS, { keyPath: 'id' });
          bookStore.createIndex('lastReadAt', 'lastReadAt', { unique: false });
          bookStore.createIndex('addedAt', 'addedAt', { unique: false });
        }

        if (!db.objectStoreNames.contains(STORE_FILES)) {
          db.createObjectStore(STORE_FILES, { keyPath: 'id' });
        }
      };

      request.onsuccess = (event) => {
        dbInstance = event.target.result;
        resolve(dbInstance);
      };

      request.onerror = (event) => {
        console.error('IndexedDB açılamadı:', event.target.error);
        reject(event.target.error);
      };
    });
  }

  /**
   * Yeni kitap ve PDF dosyasını aynı anda kaydeder
   */
  async function addBook(bookMeta, arrayBuffer) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction([STORE_BOOKS, STORE_FILES], 'readwrite');
      tx.objectStore(STORE_BOOKS).put(bookMeta);
      tx.objectStore(STORE_FILES).put({ id: bookMeta.id, data: arrayBuffer });

      tx.oncomplete = () => resolve(bookMeta);
      tx.onerror = (e) => reject(e.target.error);
    });
  }

  /**
   * Tüm kitapların meta verilerini getirir (PDF dosyalarını belleğe yüklemeden)
   */
  async function getAllBooks() {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_BOOKS, 'readonly');
      const request = tx.objectStore(STORE_BOOKS).getAll();

      request.onsuccess = () => resolve(request.result || []);
      request.onerror = (e) => reject(e.target.error);
    });
  }

  /**
   * Tek bir kitabın meta verisini getirir
   */
  async function getBookMeta(id) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_BOOKS, 'readonly');
      const request = tx.objectStore(STORE_BOOKS).get(id);

      request.onsuccess = () => resolve(request.result || null);
      request.onerror = (e) => reject(e.target.error);
    });
  }

  /**
   * Kitabın ham PDF verisini (ArrayBuffer) getirir
   */
  async function getBookFile(id) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_FILES, 'readonly');
      const request = tx.objectStore(STORE_FILES).get(id);

      request.onsuccess = () => resolve(request.result ? request.result.data : null);
      request.onerror = (e) => reject(e.target.error);
    });
  }

  /**
   * Kitap meta verisini günceller (sayfa ilerlemesi, başlık, yazar, yer imi, notlar)
   */
  async function updateBookMeta(id, updates) {
    const db = await openDB();
    const existing = await getBookMeta(id);
    if (!existing) return null;

    const updated = { ...existing, ...updates };
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_BOOKS, 'readwrite');
      tx.objectStore(STORE_BOOKS).put(updated);

      tx.oncomplete = () => resolve(updated);
      tx.onerror = (e) => reject(e.target.error);
    });
  }

  /**
   * Kitabı hem meta verisi hem de PDF dosyasıyla birlikte siler
   */
  async function deleteBook(id) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction([STORE_BOOKS, STORE_FILES], 'readwrite');
      tx.objectStore(STORE_BOOKS).delete(id);
      tx.objectStore(STORE_FILES).delete(id);

      tx.oncomplete = () => resolve(true);
      tx.onerror = (e) => reject(e.target.error);
    });
  }

  /**
   * Tüm kitapların notlarını, yer imlerini ve ilerlemelerini JSON olarak dışa aktarır
   */
  async function exportMetadataJSON() {
    const books = await getAllBooks();
    // Kapak görselleri hariç hafif yedek objesi oluştur
    const exportData = {
      exportedAt: new Date().toISOString(),
      app: 'Kütüphanem Dijital Kitaplık',
      books: books.map(({ coverDataUrl, ...rest }) => rest)
    };
    return JSON.stringify(exportData, null, 2);
  }

  /**
   * JSON yedeğindeki ilerleme, yer imi ve notları eşleşen kitaplara geri yükler
   */
  async function importMetadataJSON(jsonString) {
    const parsed = JSON.parse(jsonString);
    if (!parsed || !Array.isArray(parsed.books)) {
      throw new Error('Geçersiz yedek dosyası formatı.');
    }

    const existingBooks = await getAllBooks();
    let updatedCount = 0;

    for (const backupBook of parsed.books) {
      // Önce ID ile, yoksa kitap başlığı ile eşleştir
      const match =
        existingBooks.find((b) => b.id === backupBook.id) ||
        existingBooks.find((b) => b.title.toLowerCase() === backupBook.title.toLowerCase());

      if (match) {
        await updateBookMeta(match.id, {
          title: backupBook.title || match.title,
          author: backupBook.author || match.author,
          currentPage: backupBook.currentPage || match.currentPage,
          bookmarks: Array.isArray(backupBook.bookmarks) ? backupBook.bookmarks : match.bookmarks,
          notes: Array.isArray(backupBook.notes) ? backupBook.notes : match.notes,
          lastReadAt: backupBook.lastReadAt || match.lastReadAt
        });
        updatedCount++;
      }
    }

    return updatedCount;
  }

  return {
    openDB,
    addBook,
    getAllBooks,
    getBookMeta,
    getBookFile,
    updateBookMeta,
    deleteBook,
    exportMetadataJSON,
    importMetadataJSON
  };
})();
