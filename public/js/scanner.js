import { playSuccessBeep } from './effects.js';

let cameraStream = null;
let cameraScanning = false;
let scanSessionId = 0;

export async function startCameraScanner(onCodeDetected, notify) {
  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
    notify('Camera access requires HTTPS (or localhost). Enter the pickup code manually below.');
    document.querySelector('#verify-input')?.focus();
    return;
  }

  if (!('BarcodeDetector' in window)) {
    notify('Camera QR scanning is not supported in this browser. Enter the pickup code manually below.');
    document.querySelector('#verify-input')?.focus();
    return;
  }

  const modal = document.querySelector('#camera-modal');
  const video = document.querySelector('#scanner-video');
  if (!modal || !video) return;

  stopCameraScanner();
  const sessionId = ++scanSessionId;
  modal.classList.remove('hidden');

  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 720 } }
    });
    if (sessionId !== scanSessionId) {
      stream.getTracks().forEach((t) => t.stop());
      return;
    }
    cameraStream = stream;
    video.srcObject = stream;
    await video.play();
    if (sessionId !== scanSessionId) {
      stopCameraScanner();
      return;
    }
    cameraScanning = true;

    const detector = new BarcodeDetector({ formats: ['qr_code'] });
    const detectLoop = async () => {
      if (!cameraScanning || sessionId !== scanSessionId) return;
      try {
        const barcodes = await detector.detect(video);
        if (sessionId !== scanSessionId || !cameraScanning) return;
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
      if (cameraScanning && sessionId === scanSessionId) requestAnimationFrame(detectLoop);
    };
    requestAnimationFrame(detectLoop);
  } catch (err) {
    if (sessionId !== scanSessionId) return;
    const messages = {
      NotAllowedError: 'Camera permission was denied. Allow camera access in browser settings or enter the code manually.',
      NotFoundError: 'No camera was found on this device. Enter the pickup code manually.',
      NotReadableError: 'The camera is already in use by another app. Enter the pickup code manually.',
      SecurityError: 'Camera access is blocked by browser security policy. Ensure the site is served over HTTPS.'
    };
    notify(messages[err?.name] || `Camera notice: ${err?.message || 'Permission denied'}`);
    stopCameraScanner();
    document.querySelector('#verify-input')?.focus();
  }
}

export function stopCameraScanner() {
  scanSessionId += 1;
  cameraScanning = false;
  if (cameraStream) {
    cameraStream.getTracks().forEach((t) => t.stop());
    cameraStream = null;
  }
  const video = document.querySelector('#scanner-video');
  if (video) video.srcObject = null;
  const modal = document.querySelector('#camera-modal');
  if (modal) modal.classList.add('hidden');
}
