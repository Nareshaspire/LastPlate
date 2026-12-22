import { renderQRCodeSVG } from './js/qr.js';

function renderTargetQR(targetId, url, pixelSize = 140) {
  const el = document.getElementById(targetId);
  if (!el) return;
  el.innerHTML = renderQRCodeSVG(url, pixelSize);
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
const urlEl = document.getElementById('flyer-live-url');
if (urlEl) urlEl.textContent = `🌐 ${liveUrl}`;
renderTargetQR('qr-side-1', liveUrl, 150);
renderTargetQR('qr-side-2', liveUrl, 150);
renderTargetQR('qr-b2b', liveUrl, 120);

document.querySelectorAll('[data-flyer-mode]').forEach((btn) => {
  btn.addEventListener('click', () => setMode(btn.dataset.flyerMode));
});
document.getElementById('print-flyer-btn')?.addEventListener('click', () => window.print());
