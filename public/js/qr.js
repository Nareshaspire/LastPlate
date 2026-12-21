export function generateQRMatrix(text) {
  const size = 21;
  const grid = Array.from({ length: size }, () => Array(size).fill(null));
  const reserved = Array.from({ length: size }, () => Array(size).fill(false));

  function setModule(r, c, val, isRes = true) {
    grid[r][c] = val ? 1 : 0;
    if (isRes) reserved[r][c] = true;
  }

  function addFinder(r0, c0) {
    for (let r = -1; r <= 7; r++) {
      for (let c = -1; c <= 7; c++) {
        const nr = r0 + r;
        const nc = c0 + c;
        if (nr < 0 || nr >= size || nc < 0 || nc >= size) continue;
        const isBlack = (r >= 0 && r <= 6 && (c === 0 || c === 6))
          || (c >= 0 && c <= 6 && (r === 0 || r === 6))
          || (r >= 2 && r <= 4 && c >= 2 && c <= 4);
        setModule(nr, nc, isBlack);
      }
    }
  }
  addFinder(0, 0);
  addFinder(0, 14);
  addFinder(14, 0);

  for (let i = 8; i < 13; i++) {
    setModule(6, i, i % 2 === 0);
    setModule(i, 6, i % 2 === 0);
  }
  setModule(13, 8, true);

  for (let i = 0; i < 9; i++) {
    if (i !== 6) {
      reserved[8][i] = true;
      reserved[i][8] = true;
    }
  }
  for (let i = 0; i < 8; i++) {
    reserved[8][size - 1 - i] = true;
    reserved[size - 1 - i][8] = true;
  }

  const bytes = new TextEncoder().encode(String(text || 'LP-SAVED').slice(0, 14));
  const bits = [];
  const pushBits = (val, len) => { for (let i = len - 1; i >= 0; i--) bits.push((val >> i) & 1); };
  pushBits(4, 4);
  pushBits(bytes.length, 8);
  for (const b of bytes) pushBits(b, 8);
  for (let i = 0; i < 4 && bits.length < 128; i++) bits.push(0);
  while (bits.length % 8 !== 0) bits.push(0);
  const pads = [0xec, 0x11];
  let padIdx = 0;
  while (bits.length < 128) {
    pushBits(pads[padIdx % 2], 8);
    padIdx++;
  }

  const dataCodewords = new Uint8Array(16);
  for (let i = 0; i < 16; i++) {
    let byteVal = 0;
    for (let j = 0; j < 8; j++) byteVal = (byteVal << 1) | bits[i * 8 + j];
    dataCodewords[i] = byteVal;
  }

  const GF256 = new Uint8Array(512);
  const LOG256 = new Uint8Array(256);
  for (let i = 0, x = 1; i < 255; i++) {
    GF256[i] = GF256[i + 255] = x;
    LOG256[x] = i;
    x = (x << 1) ^ (x >= 128 ? 0x11d : 0);
  }
  const gfMul = (x, y) => ((x === 0 || y === 0) ? 0 : GF256[LOG256[x] + LOG256[y]]);
  const genPoly = [1, 216, 194, 159, 111, 199, 94, 95, 113, 157, 193];

  const ecCodewords = new Uint8Array(10);
  const fullBytes = new Uint8Array(26);
  fullBytes.set(dataCodewords);
  for (let i = 0; i < 16; i++) {
    const factor = fullBytes[i];
    if (factor !== 0) {
      for (let j = 0; j < genPoly.length; j++) fullBytes[i + j] ^= gfMul(genPoly[j], factor);
    }
  }
  for (let i = 0; i < 10; i++) ecCodewords[i] = fullBytes[16 + i];

  const allBits = [];
  for (const b of dataCodewords) for (let i = 7; i >= 0; i--) allBits.push((b >> i) & 1);
  for (const b of ecCodewords) for (let i = 7; i >= 0; i--) allBits.push((b >> i) & 1);

  let bitIdx = 0;
  let upward = true;
  for (let right = size - 1; right > 0; right -= 2) {
    if (right === 6) right--;
    const rows = upward ? Array.from({ length: size }, (_, i) => size - 1 - i) : Array.from({ length: size }, (_, i) => i);
    for (const r of rows) {
      for (const c of [right, right - 1]) {
        if (!reserved[r][c]) {
          const bit = bitIdx < allBits.length ? allBits[bitIdx++] : 0;
          const mask = ((r + c) % 2 === 0) ? 1 : 0;
          grid[r][c] = bit ^ mask;
        }
      }
    }
    upward = !upward;
  }

  const formatBits = [1, 0, 1, 0, 1, 0, 0, 0, 0, 0, 1, 0, 0, 1, 0];
  const tlCoords = [
    [8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8],
    [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8]
  ];
  for (let i = 0; i < 15; i++) {
    const [r, c] = tlCoords[i];
    grid[r][c] = formatBits[i];
  }
  for (let i = 0; i < 7; i++) grid[size - 1 - i][8] = formatBits[i];
  for (let i = 0; i < 8; i++) grid[8][size - 8 + i] = formatBits[7 + i];

  return grid;
}

export function renderQRCodeSVG(text, size = 130) {
  try {
    const matrix = generateQRMatrix(String(text || 'LP-SAVED'));
    const n = matrix.length;
    const padding = 2;
    const total = n + padding * 2;
    let paths = '';
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        if (matrix[r][c]) paths += `M${c + padding},${r + padding}h1v1h-1z `;
      }
    }
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" width="${size}" height="${size}" class="ticket-qr-svg" role="img" aria-label="QR Code"><rect width="${total}" height="${total}" fill="#fff"/><path d="${paths}" fill="#1d2b22"/></svg>`;
  } catch {
    return '';
  }
}
