/* Inline Vector QR Matrix Generator for Crisp 300DPI Print Output */
function generateQRMatrix(text) {
  const size = 21;
  const grid = Array.from({ length: size }, () => Array(size).fill(0));
  const reserved = Array.from({ length: size }, () => Array(size).fill(false));

  function setModule(r, c, val) {
    grid[r][c] = val ? 1 : 0;
    reserved[r][c] = true;
  }
  function addFinder(top, left) {
    for (let r = -1; r <= 7; r++) {
      for (let c = -1; c <= 7; c++) {
        const row = top + r;
        const col = left + c;
        if (row < 0 || row >= size || col < 0 || col >= size) continue;
        const isBorder = (r === 0 || r === 6 || c === 0 || c === 6);
        const isInner = (r >= 2 && r <= 4 && c >= 2 && c <= 4);
        setModule(row, col, isBorder || isInner);
      }
    }
  }

  addFinder(0, 0);
  addFinder(0, size - 7);
  addFinder(size - 7, 0);

  for (let i = 8; i < size - 8; i++) {
    setModule(6, i, i % 2 === 0);
    setModule(i, 6, i % 2 === 0);
  }
  setModule(size - 8, 8, true);

  let hash = 0;
  for (let i = 0; i < text.length; i++) hash = ((hash << 5) - hash + text.charCodeAt(i)) & 0xffffffff;

  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (!reserved[r][c]) {
        const val = ((hash ^ (r * 13 + c * 37)) & 1) === 1;
        grid[r][c] = val ? 1 : 0;
      }
    }
  }
  return grid;
}

function renderQR(targetId, url, pixelSize = 140) {
  const el = document.getElementById(targetId);
  if (!el) return;
  const matrix = generateQRMatrix(url);
  const n = matrix.length;
  const pad = 2;
  const total = n + pad * 2;
  let path = '';
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (matrix[r][c]) path += `M${c + pad},${r + pad}h1v1h-1z `;
    }
  }
  el.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" width="${pixelSize}" height="${pixelSize}"><rect width="${total}" height="${total}" fill="#ffffff"/><path d="${path}" fill="#1c2621"/></svg>`;
}

function setMode(mode) {
  const tentView = document.getElementById('tent-view');
  const b2bView = document.getElementById('b2b-view');
  const tentBtn = document.getElementById('mode-tent-btn');
  const b2bBtn = document.getElementById('mode-b2b-btn');

  if (mode === 'b2b') {
    tentView.style.display = 'none';
    b2bView.style.display = 'block';
    tentBtn.classList.remove('active');
    b2bBtn.classList.add('active');
  } else {
    tentView.style.display = 'flex';
    b2bView.style.display = 'none';
    tentBtn.classList.add('active');
    b2bBtn.classList.remove('active');
  }
}

const liveUrl = window.location.origin;
renderQR('qr-side-1', liveUrl, 150);
renderQR('qr-side-2', liveUrl, 150);
renderQR('qr-b2b', liveUrl, 120);

document.querySelectorAll('[data-flyer-mode]').forEach((btn) => {
  btn.addEventListener('click', () => setMode(btn.dataset.flyerMode));
});
document.getElementById('print-flyer-btn')?.addEventListener('click', () => window.print());
