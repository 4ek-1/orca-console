/*
 * QR Code generator library (MIT License)
 * Copyright (c) Project Nayuki.
 * https://www.nayuki.io/page/qr-code-generator-library
 *
 * Provenance note:
 * public/components/qr-svg.js is an adapted minimal subset (byte mode, EC level M,
 * versions 1-10) derived from Project Nayuki's QR Code generator library. It was
 * first introduced into this repository in commit 89a7a08 without a recorded
 * upstream commit SHA or release version tag.
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */
/*
 * qr-svg.js — ตัวสร้าง SVG QR Code แบบ Offline 100% ในเครื่อง
 *
 * - ไม่เรียก API / CDN / บริการภายนอกใดๆ
 * - รองรับข้อมูลแบบ byte (UTF-8) โหมด M (Medium) เวอร์ชัน 1–10 (สูงสุด 213 ไบต์)
 *   เพียงพอสำหรับ URL จับคู่ เช่น https://<node>.<tailnet>.ts.net/#pair=XXXX-...
 * - ใช้ได้ทั้งในเบราว์เซอร์ (window.OrcaQR) และใน Node (module.exports) เพื่อทดสอบ
 */
(function (global) {
  'use strict';

  var EC_M_FORMAT_BITS = 0; // L=1, M=0, Q=3, H=2

  // [จำนวนบล็อก, จำนวน codewords ทั้งหมดต่อบล็อก, จำนวน data codewords ต่อบล็อก]
  var RS_BLOCKS_M = {
    1: [[1, 26, 16]],
    2: [[1, 44, 28]],
    3: [[1, 70, 44]],
    4: [[2, 50, 32]],
    5: [[2, 67, 43]],
    6: [[4, 43, 27]],
    7: [[4, 49, 31]],
    8: [[2, 60, 38], [2, 61, 39]],
    9: [[3, 58, 36], [2, 59, 37]],
    10: [[4, 69, 43], [1, 70, 44]]
  };

  var ALIGN_POSITIONS = {
    1: [],
    2: [6, 18],
    3: [6, 22],
    4: [6, 26],
    5: [6, 30],
    6: [6, 34],
    7: [6, 22, 38],
    8: [6, 24, 42],
    9: [6, 26, 46],
    10: [6, 28, 50]
  };

  var MAX_VERSION = 10;

  // ---------- GF(256) ----------
  var EXP = new Uint8Array(512);
  var LOG = new Uint8Array(256);
  (function initGf() {
    var x = 1;
    for (var i = 0; i < 255; i++) {
      EXP[i] = x;
      LOG[x] = i;
      x <<= 1;
      if (x & 0x100) x ^= 0x11d;
    }
    for (var j = 255; j < 512; j++) EXP[j] = EXP[j - 255];
  })();

  function gfMul(a, b) {
    if (a === 0 || b === 0) return 0;
    return EXP[LOG[a] + LOG[b]];
  }

  // ---------- Reed–Solomon ----------
  function rsDivisor(degree) {
    var result = new Uint8Array(degree);
    result[degree - 1] = 1;
    var root = 1;
    for (var i = 0; i < degree; i++) {
      for (var j = 0; j < degree; j++) {
        result[j] = gfMul(result[j], root);
        if (j + 1 < degree) result[j] ^= result[j + 1];
      }
      root = gfMul(root, 0x02);
    }
    return result;
  }

  function rsRemainder(data, degree) {
    var divisor = rsDivisor(degree);
    var result = new Uint8Array(data.length + degree);
    result.set(data);
    for (var i = 0; i < data.length; i++) {
      var factor = result[i];
      if (factor !== 0) {
        for (var j = 0; j < degree; j++) {
          result[i + j + 1] ^= gfMul(divisor[j], factor);
        }
      }
    }
    return result.slice(data.length);
  }

  // ---------- Bit buffer ----------
  function BitBuffer() {
    this.bits = [];
  }
  BitBuffer.prototype.append = function (value, length) {
    for (var i = length - 1; i >= 0; i--) this.bits.push((value >>> i) & 1);
  };
  BitBuffer.prototype.length = function () {
    return this.bits.length;
  };
  BitBuffer.prototype.toBytes = function () {
    var bytes = new Uint8Array(Math.ceil(this.bits.length / 8));
    for (var i = 0; i < this.bits.length; i++) {
      if (this.bits[i]) bytes[i >>> 3] |= 0x80 >>> (i & 7);
    }
    return bytes;
  };

  function utf8Bytes(text) {
    if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(String(text));
    // Fallback แบบแมนนวลสำหรับสภาพแวดล้อมเก่ามาก
    var encoded = unescape(encodeURIComponent(String(text)));
    var out = new Uint8Array(encoded.length);
    for (var i = 0; i < encoded.length; i++) out[i] = encoded.charCodeAt(i);
    return out;
  }

  function dataBitCapacity(version) {
    var blocks = RS_BLOCKS_M[version];
    var dataCodewords = 0;
    for (var i = 0; i < blocks.length; i++) dataCodewords += blocks[i][0] * blocks[i][2];
    return dataCodewords * 8;
  }

  function charCountBits(version) {
    return version <= 9 ? 8 : 16;
  }

  function chooseVersion(byteLength) {
    for (var version = 1; version <= MAX_VERSION; version++) {
      var needed = 4 + charCountBits(version) + byteLength * 8;
      if (needed <= dataBitCapacity(version)) return version;
    }
    throw new Error('ข้อมูลยาวเกินกว่าที่ QR Code รองรับในโหมดออฟไลน์ (สูงสุด 213 ไบต์)');
  }

  function buildDataCodewords(bytes, version) {
    var buffer = new BitBuffer();
    buffer.append(4, 4); // byte mode
    buffer.append(bytes.length, charCountBits(version));
    for (var i = 0; i < bytes.length; i++) buffer.append(bytes[i], 8);

    var capacityBits = dataBitCapacity(version);
    var terminator = Math.min(4, capacityBits - buffer.length());
    buffer.append(0, terminator);
    while (buffer.length() % 8 !== 0) buffer.append(0, 1);

    var bytesOut = buffer.toBytes();
    var dataCodewords = capacityBits / 8;
    var pad = 0xec;
    var out = new Uint8Array(dataCodewords);
    out.set(bytesOut);
    for (var j = bytesOut.length; j < dataCodewords; j++) {
      out[j] = pad;
      pad = pad === 0xec ? 0x11 : 0xec;
    }
    return out;
  }

  function addEccAndInterleave(data, version) {
    var blocks = RS_BLOCKS_M[version];
    var dataBlocks = [];
    var eccBlocks = [];
    var offset = 0;
    for (var b = 0; b < blocks.length; b++) {
      var count = blocks[b][0];
      var total = blocks[b][1];
      var dataCount = blocks[b][2];
      var eccCount = total - dataCount;
      for (var n = 0; n < count; n++) {
        var blockData = data.slice(offset, offset + dataCount);
        offset += dataCount;
        dataBlocks.push(blockData);
        eccBlocks.push(rsRemainder(blockData, eccCount));
      }
    }
    var result = [];
    var maxData = 0;
    var maxEcc = 0;
    for (var i = 0; i < dataBlocks.length; i++) {
      maxData = Math.max(maxData, dataBlocks[i].length);
      maxEcc = Math.max(maxEcc, eccBlocks[i].length);
    }
    for (var d = 0; d < maxData; d++) {
      for (var k = 0; k < dataBlocks.length; k++) {
        if (d < dataBlocks[k].length) result.push(dataBlocks[k][d]);
      }
    }
    for (var e = 0; e < maxEcc; e++) {
      for (var m = 0; m < eccBlocks.length; m++) {
        if (e < eccBlocks[m].length) result.push(eccBlocks[m][e]);
      }
    }
    return result;
  }

  // ---------- Matrix ----------
  function Matrix(version) {
    this.version = version;
    this.size = version * 4 + 17;
    this.modules = [];
    this.isFunction = [];
    for (var y = 0; y < this.size; y++) {
      var row = new Array(this.size);
      var fnRow = new Array(this.size);
      for (var x = 0; x < this.size; x++) {
        row[x] = false;
        fnRow[x] = false;
      }
      this.modules.push(row);
      this.isFunction.push(fnRow);
    }
  }

  Matrix.prototype.setFunction = function (x, y, dark) {
    if (x < 0 || y < 0 || x >= this.size || y >= this.size) return;
    this.modules[y][x] = !!dark;
    this.isFunction[y][x] = true;
  };

  Matrix.prototype.drawFunctionPatterns = function () {
    var size = this.size;
    // timing
    for (var i = 0; i < size; i++) {
      this.setFunction(6, i, i % 2 === 0);
      this.setFunction(i, 6, i % 2 === 0);
    }
    // finders + separators
    this.drawFinder(3, 3);
    this.drawFinder(size - 4, 3);
    this.drawFinder(3, size - 4);
    // alignment
    var positions = ALIGN_POSITIONS[this.version];
    var last = positions.length - 1;
    for (var a = 0; a < positions.length; a++) {
      for (var b = 0; b < positions.length; b++) {
        if ((a === 0 && b === 0) || (a === 0 && b === last) || (a === last && b === 0)) continue;
        this.drawAlignment(positions[a], positions[b]);
      }
    }
    // reserve format areas
    for (var f = 0; f <= 8; f++) {
      if (f !== 6) {
        this.setFunction(8, f, false);
        this.setFunction(f, 8, false);
      }
    }
    for (var g = 0; g < 8; g++) {
      this.setFunction(8, size - 1 - g, false);
      this.setFunction(size - 1 - g, 8, false);
    }
    this.setFunction(8, size - 8, true); // dark module
    // version info (v7+)
    if (this.version >= 7) this.drawVersion();
  };

  Matrix.prototype.drawFinder = function (cx, cy) {
    for (var dy = -4; dy <= 4; dy++) {
      for (var dx = -4; dx <= 4; dx++) {
        var dist = Math.max(Math.abs(dx), Math.abs(dy));
        this.setFunction(cx + dx, cy + dy, dist !== 2 && dist !== 4);
      }
    }
  };

  Matrix.prototype.drawAlignment = function (cx, cy) {
    for (var dy = -2; dy <= 2; dy++) {
      for (var dx = -2; dx <= 2; dx++) {
        this.setFunction(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
      }
    }
  };

  Matrix.prototype.drawVersion = function () {
    var rem = this.version;
    for (var i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
    var bits = (this.version << 12) | rem;
    for (var j = 0; j < 18; j++) {
      var bit = ((bits >>> j) & 1) !== 0;
      var a = this.size - 11 + (j % 3);
      var b = Math.floor(j / 3);
      this.setFunction(a, b, bit);
      this.setFunction(b, a, bit);
    }
  };

  Matrix.prototype.drawCodewords = function (codewords) {
    var size = this.size;
    var index = 0;
    var totalBits = codewords.length * 8;
    for (var right = size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (var vert = 0; vert < size; vert++) {
        for (var j = 0; j < 2; j++) {
          var x = right - j;
          var upward = ((right + 1) & 2) === 0;
          var y = upward ? size - 1 - vert : vert;
          if (!this.isFunction[y][x] && index < totalBits) {
            this.modules[y][x] = ((codewords[index >>> 3] >>> (7 - (index & 7))) & 1) !== 0;
            index++;
          }
        }
      }
    }
  };

  Matrix.prototype.clone = function () {
    var copy = Object.create(Matrix.prototype);
    copy.version = this.version;
    copy.size = this.size;
    copy.modules = this.modules.map(function (row) { return row.slice(); });
    copy.isFunction = this.isFunction.map(function (row) { return row.slice(); });
    return copy;
  };

  Matrix.prototype.drawFormat = function (mask) {
    var data = (EC_M_FORMAT_BITS << 3) | mask;
    var rem = data;
    for (var i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
    var bits = ((data << 10) | rem) ^ 0x5412;
    var size = this.size;
    function bit(n) { return ((bits >>> n) & 1) !== 0; }
    for (var a = 0; a <= 5; a++) this.setFunction(8, a, bit(a));
    this.setFunction(8, 7, bit(6));
    this.setFunction(8, 8, bit(7));
    this.setFunction(7, 8, bit(8));
    for (var b = 9; b < 15; b++) this.setFunction(14 - b, 8, bit(b));
    for (var c = 0; c < 8; c++) this.setFunction(size - 1 - c, 8, bit(c));
    for (var d = 8; d < 15; d++) this.setFunction(8, size - 15 + d, bit(d));
    this.setFunction(8, size - 8, true);
  };

  function maskBit(mask, x, y) {
    switch (mask) {
      case 0: return (x + y) % 2 === 0;
      case 1: return y % 2 === 0;
      case 2: return x % 3 === 0;
      case 3: return (x + y) % 3 === 0;
      case 4: return (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0;
      case 5: return ((x * y) % 2) + ((x * y) % 3) === 0;
      case 6: return (((x * y) % 2) + ((x * y) % 3)) % 2 === 0;
      case 7: return (((x + y) % 2) + ((x * y) % 3)) % 2 === 0;
      default: throw new Error('mask ไม่ถูกต้อง');
    }
  }

  Matrix.prototype.applyMask = function (mask) {
    for (var y = 0; y < this.size; y++) {
      for (var x = 0; x < this.size; x++) {
        if (!this.isFunction[y][x] && maskBit(mask, x, y)) this.modules[y][x] = !this.modules[y][x];
      }
    }
  };

  function penaltyScore(modules) {
    var size = modules.length;
    var score = 0;
    var x, y, run, color;

    // Rule 1: runs of 5+ same color in rows/columns
    for (y = 0; y < size; y++) {
      run = 1;
      color = modules[y][0];
      for (x = 1; x < size; x++) {
        if (modules[y][x] === color) { run++; }
        else { if (run >= 5) score += 3 + (run - 5); color = modules[y][x]; run = 1; }
      }
      if (run >= 5) score += 3 + (run - 5);
    }
    for (x = 0; x < size; x++) {
      run = 1;
      color = modules[0][x];
      for (y = 1; y < size; y++) {
        if (modules[y][x] === color) { run++; }
        else { if (run >= 5) score += 3 + (run - 5); color = modules[y][x]; run = 1; }
      }
      if (run >= 5) score += 3 + (run - 5);
    }

    // Rule 2: 2x2 blocks of the same color
    for (y = 0; y < size - 1; y++) {
      for (x = 0; x < size - 1; x++) {
        var c = modules[y][x];
        if (c === modules[y][x + 1] && c === modules[y + 1][x] && c === modules[y + 1][x + 1]) score += 3;
      }
    }

    // Rule 3: finder-like patterns 1011101 with 4 light modules on either side
    var patternA = [1, 0, 1, 1, 1, 0, 1, 0, 0, 0, 0];
    var patternB = [0, 0, 0, 0, 1, 0, 1, 1, 1, 0, 1];
    function matches(get, start, pattern) {
      for (var i = 0; i < 11; i++) {
        if ((get(start + i) ? 1 : 0) !== pattern[i]) return false;
      }
      return true;
    }
    for (y = 0; y < size; y++) {
      for (x = 0; x <= size - 11; x++) {
        if (matches(function (i) { return modules[y][i]; }, x, patternA)) score += 40;
        if (matches(function (i) { return modules[y][i]; }, x, patternB)) score += 40;
      }
    }
    for (x = 0; x < size; x++) {
      for (y = 0; y <= size - 11; y++) {
        if (matches(function (i) { return modules[i][x]; }, y, patternA)) score += 40;
        if (matches(function (i) { return modules[i][x]; }, y, patternB)) score += 40;
      }
    }

    // Rule 4: proportion of dark modules
    var dark = 0;
    for (y = 0; y < size; y++) for (x = 0; x < size; x++) if (modules[y][x]) dark++;
    var percent = (dark * 100) / (size * size);
    score += Math.floor(Math.abs(percent - 50) / 5) * 10;
    return score;
  }

  function encode(text) {
    var bytes = utf8Bytes(text);
    if (bytes.length === 0) throw new Error('ไม่มีข้อมูลสำหรับสร้าง QR Code');
    var version = chooseVersion(bytes.length);
    var data = buildDataCodewords(bytes, version);
    var codewords = addEccAndInterleave(data, version);

    var base = new Matrix(version);
    base.drawFunctionPatterns();
    base.drawCodewords(codewords);

    var best = null;
    var bestScore = Infinity;
    for (var mask = 0; mask < 8; mask++) {
      var candidate = base.clone();
      candidate.applyMask(mask);
      candidate.drawFormat(mask);
      var score = penaltyScore(candidate.modules);
      if (score < bestScore) {
        bestScore = score;
        best = candidate;
        best.mask = mask;
      }
    }
    return { size: best.size, modules: best.modules, version: version, mask: best.mask };
  }

  function escapeXml(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (ch) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
    });
  }

  function toSvg(text, options) {
    var opts = options || {};
    var qr = encode(text);
    var quiet = typeof opts.quietZone === 'number' ? opts.quietZone : 4;
    var dimension = qr.size + quiet * 2;
    var sizePx = typeof opts.size === 'number' ? opts.size : 220;
    var dark = opts.dark || '#0b0f16';
    var light = opts.light || '#ffffff';
    var label = opts.label || 'QR Code';
    var parts = [];
    for (var y = 0; y < qr.size; y++) {
      var runStart = -1;
      for (var x = 0; x <= qr.size; x++) {
        var on = x < qr.size && qr.modules[y][x];
        if (on && runStart < 0) runStart = x;
        else if (!on && runStart >= 0) {
          parts.push('M' + (runStart + quiet) + ' ' + (y + quiet) + 'h' + (x - runStart) + 'v1h-' + (x - runStart) + 'z');
          runStart = -1;
        }
      }
    }
    return '<svg xmlns="http://www.w3.org/2000/svg" class="qr-svg" width="' + sizePx + '" height="' + sizePx +
      '" viewBox="0 0 ' + dimension + ' ' + dimension + '" role="img" aria-label="' + escapeXml(label) +
      '" shape-rendering="crispEdges"><title>' + escapeXml(label) + '</title>' +
      '<rect width="' + dimension + '" height="' + dimension + '" fill="' + escapeXml(light) + '"/>' +
      '<path d="' + parts.join('') + '" fill="' + escapeXml(dark) + '"/></svg>';
  }

  function render(target, text, options) {
    var svg = toSvg(text, options);
    if (typeof target === 'string') {
      var node = typeof document !== 'undefined' ? document.querySelector(target) : null;
      if (node) node.innerHTML = svg;
    } else if (target && typeof target.innerHTML === 'string') {
      target.innerHTML = svg;
    }
    return svg;
  }

  var api = { encode: encode, toSvg: toSvg, render: render };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.OrcaQR = api;
})(typeof window !== 'undefined' ? window : globalThis);
