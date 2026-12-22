// Real ISO/IEC 18004 Byte-mode single-block QR encoder (V1-M, V2-M, V3-L, V4-L).
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
for (let i = 0, x = 1; i < 255; i++) {
  GF_EXP[i] = GF_EXP[i + 255] = x;
  GF_LOG[x] = i;
  x = (x << 1) ^ (x >= 128 ? 0x11d : 0);
}

const gfMul = (a, b) => (a === 0 || b === 0 ? 0 : GF_EXP[GF_LOG[a] + GF_LOG[b]]);

function rsGeneratorPoly(degree) {
  let poly = [1];
  for (let i = 0; i < degree; i++) {
    const next = new Array(poly.length + 1).fill(0);
    const root = GF_EXP[i];
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], root);
    }
    poly = next;
  }
  return poly;
}

function computeFormatBits(ecBits, mask = 0) {
  const data = (ecBits << 3) | mask;
  let rem = data << 10;
  const gen = 0b10100110111;
  for (let i = 14; i >= 10; i--) {
    if ((rem >> i) & 1) rem ^= gen << (i - 10);
  }
  const combined = ((data << 10) | rem) ^ 0b101010000010010;
  return Array.from({ length: 15 }, (_, i) => (combined >> (14 - i)) & 1);
}

// Single-block specs: [version, size, dataCodewords, ecCodewords, ecLevelBits (L=1, M=0), alignmentCenters]
const QR_SPECS = [
  { version: 1, size: 21, dataCw: 16, ecCw: 10, ecBits: 0b00, align: [] }, // max 14 bytes (V1-M)
  { version: 2, size: 25, dataCw: 28, ecCw: 16, ecBits: 0b00, align: [6, 18] }, // max 26 bytes (V2-M)
  { version: 3, size: 29, dataCw: 55, ecCw: 15, ecBits: 0b01, align: [6, 22] }, // max 53 bytes (V3-L)
  { version: 4, size: 33, dataCw: 80, ecCw: 20, ecBits: 0b01, align: [6, 26] } // max 78 bytes (V4-L)
];

function selectSpec(byteLength) {
  for (const spec of QR_SPECS) {
    // 4-bit mode + 8-bit length = 12 bits -> max byte payload is dataCw - 2
    if (byteLength <= spec.dataCw - 2) return spec;
  }
  return QR_SPECS[QR_SPECS.length - 1];
}

export function generateQRMatrix(text) {
  const fullBytesInput = new TextEncoder().encode(String(text || 'LP-SAVED'));
  const spec = selectSpec(fullBytesInput.length);
  const bytes = fullBytesInput.slice(0, spec.dataCw - 2);
  const { size, dataCw, ecCw, ecBits, align } = spec;

  const grid = Array.from({ length: size }, () => Array(size).fill(0));
  const reserved = Array.from({ length: size }, () => Array(size).fill(false));

  const setModule = (r, c, val, isRes = true) => {
    grid[r][c] = val ? 1 : 0;
    if (isRes) reserved[r][c] = true;
  };

  const addFinder = (r0, c0) => {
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
  };

  addFinder(0, 0);
  addFinder(0, size - 7);
  addFinder(size - 7, 0);

  // Alignment patterns (skip corners overlapping finder patterns)
  for (const ar of align) {
    for (const ac of align) {
      if ((ar === 6 && ac === 6) || (ar === 6 && ac === size - 7) || (ar === size - 7 && ac === 6)) continue;
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const isBlack = Math.max(Math.abs(dr), Math.abs(dc)) !== 1;
          setModule(ar + dr, ac + dc, isBlack);
        }
      }
    }
  }

  // Timing patterns
  for (let i = 8; i < size - 8; i++) {
    setModule(6, i, i % 2 === 0);
    setModule(i, 6, i % 2 === 0);
  }
  // Dark module
  setModule(size - 8, 8, true);

  // Reserve format info cells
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

  // Encode byte-mode payload
  const maxBits = dataCw * 8;
  const bits = [];
  const pushBits = (val, len) => { for (let i = len - 1; i >= 0; i--) bits.push((val >> i) & 1); };
  pushBits(0b0100, 4);
  pushBits(bytes.length, 8);
  for (const b of bytes) pushBits(b, 8);
  for (let i = 0; i < 4 && bits.length < maxBits; i++) bits.push(0);
  while (bits.length % 8 !== 0) bits.push(0);
  const pads = [0xec, 0x11];
  for (let padIdx = 0; bits.length < maxBits; padIdx++) pushBits(pads[padIdx % 2], 8);

  const dataCodewords = new Uint8Array(dataCw);
  for (let i = 0; i < dataCw; i++) {
    let val = 0;
    for (let j = 0; j < 8; j++) val = (val << 1) | bits[i * 8 + j];
    dataCodewords[i] = val;
  }

  // Compute Reed-Solomon EC codewords
  const genPoly = rsGeneratorPoly(ecCw);
  const work = new Uint8Array(dataCw + ecCw);
  work.set(dataCodewords);
  for (let i = 0; i < dataCw; i++) {
    const factor = work[i];
    if (factor !== 0) {
      for (let j = 0; j < genPoly.length; j++) work[i + j] ^= gfMul(genPoly[j], factor);
    }
  }

  const allBits = [];
  for (const b of dataCodewords) for (let i = 7; i >= 0; i--) allBits.push((b >> i) & 1);
  for (let i = 0; i < ecCw; i++) {
    const b = work[dataCw + i];
    for (let j = 7; j >= 0; j--) allBits.push((b >> j) & 1);
  }

  // Place data bits (mask 0: (r + c) % 2 === 0)
  let bitIdx = 0;
  let upward = true;
  for (let right = size - 1; right > 0; right -= 2) {
    if (right === 6) right--;
    const rows = upward
      ? Array.from({ length: size }, (_, i) => size - 1 - i)
      : Array.from({ length: size }, (_, i) => i);
    for (const r of rows) {
      for (const c of [right, right - 1]) {
        if (!reserved[r][c]) {
          const bit = bitIdx < allBits.length ? allBits[bitIdx++] : 0;
          grid[r][c] = bit ^ (((r + c) % 2 === 0) ? 1 : 0);
        }
      }
    }
    upward = !upward;
  }

  // Write BCH format information
  const formatBits = computeFormatBits(ecBits, 0);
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
