import { playSuccessBeep } from './effects.js';

let cameraStream = null;
let cameraScanning = false;

export async function startCameraScanner(onCodeDetected, notify) {
  if (!('BarcodeDetector' in window)) {
    notify('Camera QR scanning is not supported in this browser. Enter the pickup code manually below.');
    document.querySelector('#verify-input')?.focus();
    return;
  }

  const modal = document.querySelector('#camera-modal');
  const video = document.querySelector('#scanner-video');
  if (!modal || !video) return;
  modal.classList.remove('hidden');

  try {
    cameraStream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 720 } }
    });
    video.srcObject = cameraStream;
    await video.play();
    cameraScanning = true;

    const detector = new BarcodeDetector({ formats: ['qr_code'] });
    const detectLoop = async () => {
      if (!cameraScanning) return;
      try {
        const barcodes = await detector.detect(video);
        if (barcodes && barcodes.length > 0) {
          const rawValue = barcodes[0].rawValue;
          stopCameraScanner();
          playSuccessBeep();
          onCodeDetected(rawValue);
          return;
        }
      } catch (e) {
        console.debug('Barcode detect loop:', e);
      }
      if (cameraScanning) requestAnimationFrame(detectLoop);
    };
    requestAnimationFrame(detectLoop);
  } catch (err) {
    notify(`Camera notice: ${err.message || 'Permission denied'}`);
    stopCameraScanner();
  }
}

export function stopCameraScanner() {
  cameraScanning = false;
  if (cameraStream) {
    cameraStream.getTracks().forEach((t) => t.stop());
    cameraStream = null;
  }
  const modal = document.querySelector('#camera-modal');
  if (modal) modal.classList.add('hidden');
}
