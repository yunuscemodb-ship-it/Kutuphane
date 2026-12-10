function applyZoomToReader() {
  const stage = document.getElementById('book-stage');
  const wrapper = document.getElementById('flipbook-wrapper');
  const container = document.getElementById('flipbook-container');
  const label = document.getElementById('zoom-level-label');

  label.textContent = `%${Math.round(AppState.zoomLevel * 100)}`;

  if (AppState.zoomLevel > 1.0) {
    stage.classList.add('is-zoomed');
  } else {
    stage.classList.remove('is-zoomed');
  }

  if (!AppState.basePageWidth || !AppState.basePageHeight) return;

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
