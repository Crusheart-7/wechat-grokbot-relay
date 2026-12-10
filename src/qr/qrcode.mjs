/**
 * Offline QR encoder (byte mode) and PNG writer.
 * No network and no npm dependencies. Used to render the iLink login QR locally
 * instead of downloading qrcode_img_content from the WeChat CDN.
 */

import zlib from "node:zlib";

const ALIGN = [
  [],
  [],
  [6, 18],
  [6, 22],
  [6, 26],
  [6, 30],
  [6, 34],
  [6, 22, 38],
  [6, 24, 42],
  [6, 26, 46],
  [6, 28, 50],
  [6, 30, 54],
  [6, 32, 58],
  [6, 34, 62],
  [6, 26, 46, 66],
  [6, 26, 48, 70],
  [6, 26, 50, 74],
  [6, 30, 54, 78],
  [6, 30, 56, 82],
  [6, 30, 58, 86],
  [6, 34, 62, 90],
  [6, 28, 50, 72, 94],
  [6, 26, 50, 74, 98],
  [6, 30, 54, 78, 102],
  [6, 28, 54, 80, 106],
  [6, 32, 58, 84, 110],
  [6, 30, 58, 86, 114],
  [6, 34, 62, 90, 118],
  [6, 26, 50, 74, 98, 122],
  [6, 30, 54, 78, 102, 126],
  [6, 26, 52, 78, 104, 130],
  [6, 30, 56, 82, 108, 134],
  [6, 34, 60, 86, 112, 138],
  [6, 30, 58, 86, 114, 142],
  [6, 34, 62, 90, 118, 146],
  [6, 30, 54, 78, 102, 126, 150],
  [6, 24, 50, 76, 102, 128, 154],
  [6, 28, 54, 80, 106, 132, 158],
  [6, 32, 58, 84, 110, 136, 162],
  [6, 26, 54, 82, 110, 138, 166],
  [6, 30, 58, 86, 114, 142, 170],
];

const REMAINDER = [
  0, 0, 7, 7, 7, 7, 7, 0, 0, 0, 0, 0, 0, 0, 3, 3, 3, 3, 3, 3, 3, 4, 4, 4, 4, 4, 4, 4, 3, 3, 3, 3, 3,
  3, 3, 0, 0, 0, 0, 0, 0,
];

/** [ecc per block, group1 blocks, group1 data, group2 blocks, group2 data] */
export const ECC = {
  L: [
    null,
    [7, 1, 19, 0, 0],
    [10, 1, 34, 0, 0],
    [15, 1, 55, 0, 0],
    [20, 1, 80, 0, 0],
    [26, 1, 108, 0, 0],
    [18, 2, 68, 0, 0],
    [20, 2, 78, 0, 0],
    [24, 2, 97, 0, 0],
    [30, 2, 116, 0, 0],
    [18, 2, 68, 2, 69],
    [20, 4, 81, 0, 0],
    [24, 2, 92, 2, 93],
    [26, 4, 107, 0, 0],
    [30, 3, 115, 1, 116],
    [22, 5, 87, 1, 88],
    [24, 5, 98, 1, 99],
    [28, 1, 107, 5, 108],
    [30, 5, 120, 1, 121],
    [28, 3, 113, 4, 114],
    [28, 3, 107, 5, 108],
    [28, 4, 116, 4, 117],
    [28, 2, 111, 7, 112],
    [30, 4, 121, 5, 122],
    [30, 6, 117, 4, 118],
    [26, 8, 106, 4, 107],
    [28, 10, 114, 2, 115],
    [30, 8, 122, 4, 123],
    [30, 3, 117, 10, 118],
    [30, 7, 116, 7, 117],
    [30, 5, 115, 10, 116],
    [30, 13, 115, 3, 116],
    [30, 17, 115, 0, 0],
    [30, 17, 115, 1, 116],
    [30, 13, 115, 6, 116],
    [30, 12, 121, 7, 122],
    [30, 6, 121, 14, 122],
    [30, 17, 122, 4, 123],
    [30, 4, 122, 18, 123],
    [30, 20, 117, 4, 118],
    [30, 19, 118, 6, 119],
  ],
  M: [
    null,
    [10, 1, 16, 0, 0],
    [16, 1, 28, 0, 0],
    [26, 1, 44, 0, 0],
    [18, 2, 32, 0, 0],
    [24, 2, 43, 0, 0],
    [16, 4, 27, 0, 0],
    [18, 4, 31, 0, 0],
    [22, 2, 38, 2, 39],
    [22, 3, 36, 2, 37],
    [26, 4, 43, 1, 44],
    [30, 1, 50, 4, 51],
    [22, 6, 36, 2, 37],
    [22, 8, 37, 1, 38],
    [24, 4, 40, 5, 41],
    [24, 5, 41, 5, 42],
    [28, 7, 45, 3, 46],
    [28, 10, 46, 1, 47],
    [26, 9, 43, 4, 44],
    [26, 3, 44, 11, 45],
    [26, 3, 41, 13, 42],
    [26, 17, 42, 0, 0],
    [28, 17, 46, 0, 0],
    [28, 4, 47, 14, 48],
    [28, 6, 45, 14, 46],
    [28, 8, 47, 13, 48],
    [28, 19, 46, 4, 47],
    [28, 22, 45, 3, 46],
    [28, 3, 45, 23, 46],
    [28, 21, 45, 7, 46],
    [28, 19, 47, 10, 48],
    [28, 2, 46, 29, 47],
    [28, 10, 46, 23, 47],
    [28, 14, 46, 21, 47],
    [28, 14, 46, 23, 47],
    [28, 12, 47, 26, 48],
    [28, 6, 47, 34, 48],
    [28, 29, 46, 14, 47],
    [28, 13, 46, 32, 47],
    [28, 40, 47, 7, 48],
    [28, 18, 47, 31, 48],
  ],
};

const ECL_BITS = { M: 0, L: 1, H: 2, Q: 3 };

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
{
  let x = 1;
  for (let i = 0; i < 255; i += 1) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i += 1) GF_EXP[i] = GF_EXP[i - 255];
}

function gfMul(a, b) {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGenerator(degree) {
  let poly = [1];
  for (let i = 0; i < degree; i += 1) {
    const next = new Array(poly.length + 1).fill(0);
    for (let j = 0; j < poly.length; j += 1) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], GF_EXP[i]);
    }
    poly = next;
  }
  return poly;
}

function rsRemainder(data, degree) {
  const gen = rsGenerator(degree);
  const res = new Uint8Array(degree);
  for (const value of data) {
    const factor = value ^ res[0];
    res.copyWithin(0, 1);
    res[degree - 1] = 0;
    if (factor !== 0) {
      for (let i = 0; i < degree; i += 1) res[i] ^= gfMul(gen[i + 1], factor);
    }
  }
  return res;
}

export function dataCapacity(version, ecl) {
  const [ec, n1, d1, n2, d2] = ECC[ecl][version];
  return n1 * d1 + n2 * d2;
}

export function totalCodewords(version, ecl) {
  const [ec, n1, d1, n2, d2] = ECC[ecl][version];
  return n1 * d1 + n2 * d2 + ec * (n1 + n2);
}

function sizeOf(version) {
  return 21 + 4 * (version - 1);
}

function formatBits(ecl, mask) {
  const data = (ECL_BITS[ecl] << 3) | mask;
  let rem = data << 10;
  for (let i = 14; i >= 10; i -= 1) {
    if ((rem >>> i) & 1) rem ^= 0x537 << (i - 10);
  }
  return ((data << 10) | (rem & 0x3ff)) ^ 0x5412;
}

function versionBits(version) {
  let rem = version << 12;
  for (let i = 17; i >= 12; i -= 1) {
    if ((rem >>> i) & 1) rem ^= 0x1f25 << (i - 12);
  }
  return (version << 12) | (rem & 0xfff);
}

function chooseVersion(byteLength, ecl) {
  for (let version = 1; version <= 40; version += 1) {
    const ccBits = version <= 9 ? 8 : 16;
    if (4 + ccBits + byteLength * 8 <= dataCapacity(version, ecl) * 8) return version;
  }
  return 0;
}

function encodeData(bytes, version, ecl) {
  const capacity = dataCapacity(version, ecl);
  const ccBits = version <= 9 ? 8 : 16;
  const bits = [];
  const push = (value, n) => {
    for (let i = n - 1; i >= 0; i -= 1) bits.push((value >>> i) & 1);
  };
  push(0b0100, 4);
  push(bytes.length, ccBits);
  for (const b of bytes) push(b, 8);
  const terminator = Math.min(4, capacity * 8 - bits.length);
  for (let i = 0; i < terminator; i += 1) bits.push(0);
  while (bits.length % 8 !== 0) bits.push(0);
  const out = [];
  for (let i = 0; i < bits.length; i += 8) {
    let value = 0;
    for (let j = 0; j < 8; j += 1) value = (value << 1) | bits[i + j];
    out.push(value);
  }
  const pads = [0xec, 0x11];
  let p = 0;
  while (out.length < capacity) {
    out.push(pads[p]);
    p ^= 1;
  }
  return out;
}

function interleave(data, version, ecl) {
  const [ec, n1, d1, n2, d2] = ECC[ecl][version];
  const blocks = [];
  let offset = 0;
  const take = (n, d) => {
    for (let i = 0; i < n; i += 1) {
      const slice = Uint8Array.from(data.slice(offset, offset + d));
      offset += d;
      blocks.push({ data: slice, ecc: rsRemainder(slice, ec) });
    }
  };
  take(n1, d1);
  take(n2, d2);
  const out = [];
  const maxD = Math.max(d1, d2 || 0);
  for (let i = 0; i < maxD; i += 1) {
    for (const block of blocks) if (i < block.data.length) out.push(block.data[i]);
  }
  for (let i = 0; i < ec; i += 1) {
    for (const block of blocks) out.push(block.ecc[i]);
  }
  return Uint8Array.from(out);
}

function emptyMatrix(size) {
  const modules = Array.from({ length: size }, () => Array(size).fill(false));
  const isFunction = Array.from({ length: size }, () => Array(size).fill(false));
  return { modules, isFunction };
}

function setFunc(grid, x, y, dark) {
  grid.modules[y][x] = dark;
  grid.isFunction[y][x] = true;
}

function drawFinder(grid, x0, y0) {
  for (let dy = -1; dy <= 7; dy += 1) {
    for (let dx = -1; dx <= 7; dx += 1) {
      const x = x0 + dx;
      const y = y0 + dy;
      if (x < 0 || y < 0 || x >= grid.modules.length || y >= grid.modules.length) continue;
      const onFinder = dx >= 0 && dx <= 6 && dy >= 0 && dy <= 6;
      const edge = dx === 0 || dx === 6 || dy === 0 || dy === 6;
      const core = dx >= 2 && dx <= 4 && dy >= 2 && dy <= 4;
      setFunc(grid, x, y, onFinder && (edge || core));
    }
  }
}

function drawAlignment(grid, cx, cy) {
  for (let dy = -2; dy <= 2; dy += 1) {
    for (let dx = -2; dx <= 2; dx += 1) {
      const dark = Math.max(Math.abs(dx), Math.abs(dy)) !== 1;
      setFunc(grid, cx + dx, cy + dy, dark);
    }
  }
}

function drawFunctionPatterns(version) {
  const size = sizeOf(version);
  const grid = emptyMatrix(size);
  drawFinder(grid, 0, 0);
  drawFinder(grid, size - 7, 0);
  drawFinder(grid, 0, size - 7);
  const positions = ALIGN[version] ?? [];
  const last = positions.length - 1;
  for (let row = 0; row < positions.length; row += 1) {
    for (let col = 0; col < positions.length; col += 1) {
      const finderCorner =
        (row === 0 && col === 0) || (row === 0 && col === last) || (row === last && col === 0);
      if (finderCorner) continue;
      drawAlignment(grid, positions[col], positions[row]);
    }
  }
  for (let i = 0; i < size; i += 1) {
    if (!grid.isFunction[6][i]) setFunc(grid, i, 6, i % 2 === 0);
    if (!grid.isFunction[i][6]) setFunc(grid, 6, i, i % 2 === 0);
  }
  setFunc(grid, 8, size - 8, true);
  for (let i = 0; i < 9; i += 1) {
    if (!grid.isFunction[8][i]) grid.isFunction[8][i] = true;
    if (!grid.isFunction[i][8]) grid.isFunction[i][8] = true;
  }
  for (let i = 0; i < 8; i += 1) {
    grid.isFunction[8][size - 1 - i] = true;
    grid.isFunction[size - 1 - i][8] = true;
  }
  if (version >= 7) {
    const bits = versionBits(version);
    for (let i = 0; i < 18; i += 1) {
      const bit = ((bits >>> i) & 1) === 1;
      const a = size - 11 + (i % 3);
      const b = Math.floor(i / 3);
      setFunc(grid, a, b, bit);
      setFunc(grid, b, a, bit);
    }
  }
  return grid;
}

function drawCodewords(grid, data) {
  const size = grid.modules.length;
  let i = 0;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < size; vert += 1) {
      for (let j = 0; j < 2; j += 1) {
        const x = right - j;
        const upward = ((right + 1) & 2) === 0;
        const y = upward ? size - 1 - vert : vert;
        if (!grid.isFunction[y][x] && i < data.length * 8) {
          grid.modules[y][x] = ((data[i >>> 3] >>> (7 - (i & 7))) & 1) === 1;
          i += 1;
        }
      }
    }
  }
  return i;
}

function maskOf(mask, x, y) {
  switch (mask) {
    case 0:
      return (x + y) % 2 === 0;
    case 1:
      return y % 2 === 0;
    case 2:
      return x % 3 === 0;
    case 3:
      return (x + y) % 3 === 0;
    case 4:
      return (Math.floor(y / 2) + Math.floor(x / 3)) % 2 === 0;
    case 5:
      return (x * y) % 2 + (x * y) % 3 === 0;
    case 6:
      return ((x * y) % 2 + (x * y) % 3) % 2 === 0;
    case 7:
      return ((x + y) % 2 + (x * y) % 3) % 2 === 0;
    default:
      return false;
  }
}

function applyMask(grid, mask) {
  const size = grid.modules.length;
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      if (!grid.isFunction[y][x] && maskOf(mask, x, y)) grid.modules[y][x] = !grid.modules[y][x];
    }
  }
}

function penalty(modules) {
  const n = modules.length;
  let score = 0;
  const lineScore = (get) => {
    for (let i = 0; i < n; i += 1) {
      let run = 1;
      let prev = get(i, 0);
      for (let j = 1; j < n; j += 1) {
        const value = get(i, j);
        if (value === prev) run += 1;
        else {
          if (run >= 5) score += 3 + (run - 5);
          run = 1;
          prev = value;
        }
      }
      if (run >= 5) score += 3 + (run - 5);
    }
  };
  lineScore((row, col) => modules[row][col]);
  lineScore((col, row) => modules[row][col]);
  for (let y = 0; y < n - 1; y += 1) {
    for (let x = 0; x < n - 1; x += 1) {
      const v = modules[y][x];
      if (v === modules[y][x + 1] && v === modules[y + 1][x] && v === modules[y + 1][x + 1]) score += 3;
    }
  }
  const pattern = [true, false, true, true, true, false, true];
  const scan = (bits) => {
    for (let i = 0; i + 6 < bits.length; i += 1) {
      let match = true;
      for (let k = 0; k < 7; k += 1) {
        if (bits[i + k] !== pattern[k]) {
          match = false;
          break;
        }
      }
      if (!match) continue;
      const before = i >= 4 && bits.slice(i - 4, i).every((b) => !b);
      const after = i + 11 <= bits.length && bits.slice(i + 7, i + 11).every((b) => !b);
      if (before || after) score += 40;
    }
  };
  for (let y = 0; y < n; y += 1) scan(modules[y]);
  for (let x = 0; x < n; x += 1) {
    const col = [];
    for (let y = 0; y < n; y += 1) col.push(modules[y][x]);
    scan(col);
  }
  let dark = 0;
  for (const row of modules) for (const cell of row) if (cell) dark += 1;
  const percent = (dark * 100) / (n * n);
  score += Math.floor(Math.abs(percent - 50) / 5) * 10;
  return score;
}

function drawFormat(grid, ecl, mask) {
  const bits = formatBits(ecl, mask);
  const size = grid.modules.length;
  const bit = (i) => ((bits >>> i) & 1) === 1;
  for (let i = 0; i <= 5; i += 1) setFunc(grid, 8, i, bit(i));
  setFunc(grid, 8, 7, bit(6));
  setFunc(grid, 8, 8, bit(7));
  setFunc(grid, 7, 8, bit(8));
  for (let i = 9; i < 15; i += 1) setFunc(grid, 14 - i, 8, bit(i));
  for (let i = 0; i < 8; i += 1) setFunc(grid, size - 1 - i, 8, bit(i));
  for (let i = 8; i < 15; i += 1) setFunc(grid, 8, size - 15 + i, bit(i));
  setFunc(grid, 8, size - 8, true);
}

function cloneModules(modules) {
  return modules.map((row) => row.slice());
}

export function encodeQr(text, eclPreference = "M") {
  const bytes = Buffer.from(String(text), "utf8");
  let ecl = eclPreference;
  let version = chooseVersion(bytes.length, ecl);
  if (!version && ecl === "M") {
    ecl = "L";
    version = chooseVersion(bytes.length, ecl);
  }
  if (!version) throw new Error("二维码内容过长");
  const data = encodeData(bytes, version, ecl);
  const codewords = interleave(data, version, ecl);
  const grid = drawFunctionPatterns(version);
  let free = 0;
  for (const row of grid.isFunction) for (const cell of row) if (!cell) free += 1;
  const expected = totalCodewords(version, ecl) * 8 + REMAINDER[version];
  if (free !== expected) {
    throw new Error(`QR geometry mismatch version=${version} free=${free} expected=${expected}`);
  }
  drawCodewords(grid, codewords);
  let bestMask = 0;
  let bestScore = Infinity;
  let best = null;
  for (let mask = 0; mask < 8; mask += 1) {
    const trial = {
      modules: cloneModules(grid.modules),
      isFunction: grid.isFunction,
    };
    applyMask(trial, mask);
    drawFormat(trial, ecl, mask);
    const score = penalty(trial.modules);
    if (score < bestScore) {
      bestScore = score;
      bestMask = mask;
      best = trial.modules;
    }
  }
  return {
    modules: best,
    version,
    mask: bestMask,
    ecl,
    size: best.length,
  };
}

function crc32(buf) {
  let c = ~0;
  for (const b of buf) {
    c ^= b;
    for (let k = 0; k < 8; k += 1) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
}

function pngChunk(type, data) {
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc32(body), 8 + data.length);
  return out;
}

export function pngFromModules(modules, { scale = 4, border = 4 } = {}) {
  const n = modules.length;
  const size = (n + border * 2) * scale;
  const raw = Buffer.alloc((size + 1) * size);
  for (let y = 0; y < size; y += 1) {
    const row = y * (size + 1);
    raw[row] = 0;
    const my = Math.floor(y / scale) - border;
    for (let x = 0; x < size; x += 1) {
      const mx = Math.floor(x / scale) - border;
      const dark = my >= 0 && mx >= 0 && my < n && mx < n && modules[my][mx];
      raw[row + 1 + x] = dark ? 0 : 255;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 0;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const idat = zlib.deflateSync(raw);
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([
    signature,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", idat),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

export function encodeQrPng(text, options) {
  const qr = encodeQr(text);
  return { ...qr, png: pngFromModules(qr.modules, options) };
}

export function terminalFromModules(modules, border = 2) {
  const n = modules.length;
  const width = n + border * 2;
  const height = n + border * 2;
  const darkAt = (x, y) => {
    const mx = x - border;
    const my = y - border;
    return mx >= 0 && my >= 0 && mx < n && my < n && modules[my][mx];
  };
  const lines = [];
  for (let y = 0; y < height; y += 1) {
    let line = "";
    for (let x = 0; x < width; x += 1) {
      line += darkAt(x, y) ? "\x1b[40m  \x1b[0m" : "\x1b[47m  \x1b[0m";
    }
    lines.push(line);
  }
  return lines.join("\n");
}

export function renderQrAscii(text) {
  const qr = encodeQr(text);
  return { ...qr, ascii: terminalFromModules(qr.modules) };
}

export function countFreeModules(version) {
  const grid = drawFunctionPatterns(version);
  let free = 0;
  for (const row of grid.isFunction) {
    for (const cell of row) if (!cell) free += 1;
  }
  return free;
}

export { formatBits, versionBits, REMAINDER };
