(function () {
  'use strict';
  window.Game = window.Game || {};

  // Deterministic PRNG (mulberry32). No unseeded Math.random() anywhere.
  function mulberry32(seed) {
    var t = seed >>> 0;
    return function () {
      t = (t + 0x6D2B79F5) >>> 0;
      var r = Math.imul(t ^ (t >>> 15), t | 1);
      r ^= r + Math.imul(r ^ (r >>> 7), r | 61);
      return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
    };
  }

  function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }
  function lerp(a, b, t) { return a + (b - a) * t; }

  function parseHex(c) {
    if (typeof c === 'number') return c >>> 0;
    if (typeof c === 'string') {
      var s = c.replace(/^#/, '');
      if (/^[0-9a-fA-F]{6}$/.test(s)) return parseInt(s, 16) >>> 0;
      if (/^[0-9a-fA-F]{3}$/.test(s)) {
        return parseInt(s[0] + s[0] + s[1] + s[1] + s[2] + s[2], 16) >>> 0;
      }
    }
    return 0x808080;
  }
  function hexToRgb(hex) {
    var h = parseHex(hex);
    return { r: (h >> 16) & 255, g: (h >> 8) & 255, b: h & 255 };
  }
  function cssHex(hex) {
    var s = (parseHex(hex) >>> 0).toString(16);
    while (s.length < 6) s = '0' + s;
    return '#' + s;
  }
  function mixRgb(a, b, t) {
    return { r: lerp(a.r, b.r, t), g: lerp(a.g, b.g, t), b: lerp(a.b, b.b, t) };
  }

  function hash2(x, y, seed) {
    var n = Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263) + Math.imul(seed | 0, 1442695041);
    n = (n ^ (n >>> 13)) >>> 0;
    n = Math.imul(n, 1274126177) >>> 0;
    return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
  }
  function valueNoise(x, y, seed) {
    var x0 = Math.floor(x), y0 = Math.floor(y);
    var sx = x - x0, sy = y - y0;
    sx = sx * sx * (3 - 2 * sx);
    sy = sy * sy * (3 - 2 * sy);
    var n00 = hash2(x0, y0, seed);
    var n10 = hash2(x0 + 1, y0, seed);
    var n01 = hash2(x0, y0 + 1, seed);
    var n11 = hash2(x0 + 1, y0 + 1, seed);
    return lerp(lerp(n00, n10, sx), lerp(n01, n11, sx), sy);
  }
  function fbm(x, y, seed, octaves) {
    var v = 0, amp = 0.5, freq = 1, sum = 0;
    for (var i = 0; i < octaves; i++) {
      v += amp * valueNoise(x * freq, y * freq, seed + i * 1013);
      sum += amp;
      amp *= 0.5;
      freq *= 2.0;
    }
    return v / (sum || 1);
  }
  // Periodic fbm in [0,1) x [0,1) -> seamless tiling textures.
  function tileNoise(x, y, per, seed) {
    var x0 = Math.floor(x), y0 = Math.floor(y);
    var sx = x - x0, sy = y - y0;
    sx = sx * sx * (3 - 2 * sx);
    sy = sy * sy * (3 - 2 * sy);
    var px = Math.max(1, per | 0), py = Math.max(1, per | 0);
    var ax0 = ((x0 % px) + px) % px, ax1 = (ax0 + 1) % px;
    var ay0 = ((y0 % py) + py) % py, ay1 = (ay0 + 1) % py;
    var n00 = hash2(ax0, ay0, seed);
    var n10 = hash2(ax1, ay0, seed);
    var n01 = hash2(ax0, ay1, seed);
    var n11 = hash2(ax1, ay1, seed);
    return lerp(lerp(n00, n10, sx), lerp(n01, n11, sx), sy);
  }
  function fbmTile(u, v, per, seed, octaves) {
    var val = 0, amp = 0.5, p = per, sum = 0;
    for (var i = 0; i < octaves; i++) {
      val += amp * tileNoise(u * p, v * p, p, seed + i * 1013);
      sum += amp;
      amp *= 0.5;
      p *= 2;
    }
    return val / (sum || 1);
  }

  function makeCanvas(w, h) {
    var c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    return c;
  }
  function finalizeTexture(tex, opts) {
    opts = opts || {};
    if (opts.srgb) tex.encoding = THREE.sRGBEncoding;
    tex.wrapS = opts.clampS ? THREE.ClampToEdgeWrapping : (opts.wrapS || THREE.RepeatWrapping);
    tex.wrapT = opts.clampT ? THREE.ClampToEdgeWrapping : (opts.wrapT || THREE.RepeatWrapping);
    tex.anisotropy = opts.anisotropy || 4;
    tex.needsUpdate = true;
    return tex;
  }
  function makeTexture(w, h, drawFn, opts) {
    var c = makeCanvas(w, h);
    drawFn(c.getContext('2d'), w, h);
    return finalizeTexture(new THREE.CanvasTexture(c), opts);
  }

  function fillNoise(ctx, w, h, baseHex, spread, seed, alpha) {
    var base = hexToRgb(baseHex);
    var img = ctx.createImageData(w, h);
    var d = img.data;
    for (var y = 0; y < h; y++) {
      var v = y / h;
      for (var x = 0; x < w; x++) {
        var u = x / w;
        var n = fbmTile(u, v, 8, seed, 4);
        var n2 = fbmTile(u, v, 32, seed + 77, 2);
        var delta = (n - 0.5) * spread + (n2 - 0.5) * (spread * 0.35);
        var i = (y * w + x) * 4;
        d[i] = clamp(base.r + delta, 0, 255);
        d[i + 1] = clamp(base.g + delta * 0.96, 0, 255);
        d[i + 2] = clamp(base.b + delta * 0.90, 0, 255);
        d[i + 3] = alpha == null ? 255 : alpha;
      }
    }
    ctx.putImageData(img, 0, 0);
  }

  function scatterSpeckles(ctx, w, h, rand, count, color, minA, maxA, minR, maxR) {
    for (var i = 0; i < count; i++) {
      var x = rand() * w, y = rand() * h;
      var r = minR + rand() * (maxR - minR);
      ctx.fillStyle = 'rgba(' + color.r + ',' + color.g + ',' + color.b + ',' +
        (minA + rand() * (maxA - minA)).toFixed(3) + ')';
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  function drawFibers(ctx, w, h, rand, count, color, alpha, widthMin, widthMax) {
    ctx.save();
    ctx.strokeStyle = 'rgba(' + color.r + ',' + color.g + ',' + color.b + ',' + alpha + ')';
    for (var i = 0; i < count; i++) {
      var x = rand() * w, y = rand() * h;
      var len = 10 + rand() * 60;
      var ang = rand() * Math.PI * 2;
      ctx.lineWidth = widthMin + rand() * (widthMax - widthMin);
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x + Math.cos(ang) * len, y + Math.sin(ang) * len * 0.35);
      ctx.stroke();
    }
    ctx.restore();
  }

  // ---------------------------------------------------------------------------
  // Base material textures
  // ---------------------------------------------------------------------------
  function makeSandTexture() {
    return makeTexture(512, 512, function (ctx, w, h) {
      // Light base: multiplied with terrain vertexColors, must not darken them.
      fillNoise(ctx, w, h, 0xE8D9BE, 24, 101, 255);
      var rand = mulberry32(1101);
      scatterSpeckles(ctx, w, h, rand, 4200, { r: 120, g: 95, b: 65 }, 0.02, 0.07, 0.3, 1.5);
      scatterSpeckles(ctx, w, h, rand, 1800, { r: 255, g: 248, b: 232 }, 0.02, 0.07, 0.4, 2.0);
      // Soft seamless wind ripples (periodic sine waves)
      ctx.save();
      ctx.globalAlpha = 0.07;
      for (var i = 0; i < 26; i++) {
        var y0 = (i / 26) * h;
        ctx.strokeStyle = (i % 2 === 0) ? '#c9ae87' : '#fff5e2';
        ctx.lineWidth = 1.0 + rand() * 1.6;
        ctx.beginPath();
        for (var x = 0; x <= w; x += 16) {
          var yy = y0 + Math.sin((x / w) * Math.PI * 4 + i * 0.9) * (3 + rand() * 1.2);
          if (x === 0) ctx.moveTo(x, yy); else ctx.lineTo(x, yy);
        }
        ctx.stroke();
      }
      ctx.restore();
    }, { srgb: true });
  }

  function makeRockTexture() {
    return makeTexture(512, 512, function (ctx, w, h) {
      fillNoise(ctx, w, h, 0x968776, 40, 202, 255);
      var rand = mulberry32(2202);
      var img = ctx.getImageData(0, 0, w, h);
      var d = img.data;
      for (var y = 0; y < h; y++) {
        var v = y / h;
        var band = Math.sin(v * Math.PI * 22 + fbmTile(0.1, v, 4, 209, 2) * 5.0) * 12;
        for (var x = 0; x < w; x++) {
          var u = x / w;
          var strata = band + (fbmTile(u, v, 12, 215, 3) - 0.5) * 24;
          var i = (y * w + x) * 4;
          d[i] = clamp(d[i] + strata, 0, 255);
          d[i + 1] = clamp(d[i + 1] + strata * 0.94, 0, 255);
          d[i + 2] = clamp(d[i + 2] + strata * 0.86, 0, 255);
        }
      }
      ctx.putImageData(img, 0, 0);
      ctx.save();
      for (var k = 0; k < 110; k++) {
        var cx = rand() * w, cy = rand() * h;
        var len = 18 + rand() * 100;
        var ang = (rand() - 0.5) * 0.5; // mainly horizontal fracture lines
        ctx.strokeStyle = 'rgba(' + (32 + (rand() * 28 | 0)) + ',' + (28 + (rand() * 24 | 0)) + ',' +
          (22 + (rand() * 20 | 0)) + ',' + (0.06 + rand() * 0.14).toFixed(3) + ')';
        ctx.lineWidth = 0.5 + rand() * 2.0;
        ctx.beginPath();
        ctx.moveTo(cx, cy);
        ctx.quadraticCurveTo(cx + Math.cos(ang) * len * 0.5, cy + Math.sin(ang) * len * 0.5 + (rand() - 0.5) * 12,
          cx + Math.cos(ang) * len, cy + Math.sin(ang) * len);
        ctx.stroke();
      }
      ctx.restore();
      scatterSpeckles(ctx, w, h, rand, 4200, { r: 185, g: 170, b: 148 }, 0.03, 0.09, 0.3, 1.8);
      scatterSpeckles(ctx, w, h, rand, 2400, { r: 55, g: 48, b: 40 }, 0.03, 0.10, 0.3, 1.7);
    }, { srgb: true });
  }

  function makeRoadTexture() {
    // V runs along road length (repeats), U across road width (clamped).
    // Two dark wheel ruts near u=0.28 and u=0.72; alpha=0 at u=0 and u=1.
    return makeTexture(512, 512, function (ctx, w, h) {
      var img = ctx.createImageData(w, h);
      var d = img.data;
      for (var y = 0; y < h; y++) {
        var v = y / (h - 1);
        for (var x = 0; x < w; x++) {
          var u = x / (w - 1);
          var n = fbm(u * 3, v * 12, 303, 4);
          var n2 = fbm(u * 11, v * 42, 307, 2);
          var base = 172 + (n - 0.5) * 26 + (n2 - 0.5) * 12;
          var rut = Math.exp(-Math.pow((u - 0.28) / 0.055, 2)) +
                    Math.exp(-Math.pow((u - 0.72) / 0.055, 2));
          var wobble = 0.78 + 0.22 * Math.sin(v * Math.PI * 8 + fbm(u * 2, v * 8, 311, 2) * 5);
          var dark = rut * 24 * wobble;
          var r = base + 10 - dark;
          var g = base - 6 - dark;
          var b = base - 24 - dark;
          var speck = fbm(u * 30, v * 90, 319, 2);
          if (speck > 0.76) { r += 12; g += 10; b += 8; }
          if (speck < 0.20) { r -= 10; g -= 10; b -= 9; }
          // Smooth alpha fade from 0 at edges to 1 at 10% width
          var edge = Math.min(u, 1 - u);
          var alpha = clamp(edge / 0.09, 0, 1);
          alpha = alpha * alpha * (3 - 2 * alpha);
          alpha *= clamp(0.84 + fbm(1.7, v * 9, 331, 3) * 0.32, 0, 1);
          var i = (y * w + x) * 4;
          d[i] = clamp(r, 0, 255);
          d[i + 1] = clamp(g, 0, 255);
          d[i + 2] = clamp(b, 0, 255);
          d[i + 3] = Math.round(clamp(alpha, 0, 1) * 255);
        }
      }
      ctx.putImageData(img, 0, 0);
      var rand = mulberry32(3301);
      ctx.save();
      ctx.globalAlpha = 0.05;
      for (var k = 0; k < 100; k++) {
        var x = rand() * w;
        ctx.strokeStyle = rand() > 0.5 ? '#6d5842' : '#d0ba98';
        ctx.lineWidth = 0.5 + rand() * 1.6;
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x + (rand() - 0.5) * 10, h);
        ctx.stroke();
      }
      ctx.restore();
    }, { srgb: true, clampS: true, wrapT: THREE.RepeatWrapping });
  }

  function makeConcreteTexture() {
    return makeTexture(256, 256, function (ctx, w, h) {
      fillNoise(ctx, w, h, 0xB0AAA0, 26, 404, 255);
      var rand = mulberry32(4404);
      ctx.save();
      for (var i = 0; i < 10; i++) {
        var y = (i / 10) * h + (rand() - 0.5) * 8;
        ctx.strokeStyle = 'rgba(65,60,55,' + (0.05 + rand() * 0.06).toFixed(3) + ')';
        ctx.lineWidth = 1 + rand() * 1.6;
        ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y + (rand() - 0.5) * 6); ctx.stroke();
      }
      for (var k = 0; k < 120; k++) {
        ctx.fillStyle = 'rgba(' + (80 + (rand() * 40 | 0)) + ',' + (76 + (rand() * 35 | 0)) + ',' +
          (70 + (rand() * 30 | 0)) + ',' + (0.04 + rand() * 0.10).toFixed(3) + ')';
        ctx.fillRect(rand() * w, rand() * h, 2 + rand() * 10, 1 + rand() * 6);
      }
      ctx.restore();
      scatterSpeckles(ctx, w, h, rand, 2000, { r: 145, g: 140, b: 130 }, 0.02, 0.06, 0.3, 1.3);
    }, { srgb: true });
  }

  function makeWoodTexture() {
    return makeTexture(256, 256, function (ctx, w, h) {
      fillNoise(ctx, w, h, 0x8E6844, 20, 505, 255);
      var rand = mulberry32(5505);
      ctx.save();
      for (var i = 0; i < 64; i++) {
        var y = (i / 64) * h + (rand() - 0.5) * 6;
        var amp = 2 + rand() * 7;
        var phase = rand() * Math.PI * 2;
        ctx.strokeStyle = 'rgba(' + (48 + (rand() * 32 | 0)) + ',' + (30 + (rand() * 18 | 0)) + ',' +
          (16 + (rand() * 12 | 0)) + ',' + (0.06 + rand() * 0.10).toFixed(3) + ')';
        ctx.lineWidth = 0.6 + rand() * 1.8;
        ctx.beginPath();
        for (var x = 0; x <= w; x += 8) {
          var yy = y + Math.sin((x / w) * Math.PI * 4 + phase) * amp;
          if (x === 0) ctx.moveTo(x, yy); else ctx.lineTo(x, yy);
        }
        ctx.stroke();
      }
      for (var k = 0; k < 3; k++) {
        var kx = 40 + rand() * (w - 80), ky = 40 + rand() * (h - 80);
        for (var r = 18; r > 2; r -= 3) {
          ctx.strokeStyle = 'rgba(42,26,14,' + (0.04 + (1 - r / 18) * 0.07).toFixed(3) + ')';
          ctx.lineWidth = 1.1;
          ctx.beginPath();
          ctx.ellipse(kx, ky, r * 1.25, r * 0.6, 0, 0, Math.PI * 2);
          ctx.stroke();
        }
      }
      ctx.restore();
    }, { srgb: true });
  }

  function makeRustTexture() {
    return makeTexture(256, 256, function (ctx, w, h) {
      fillNoise(ctx, w, h, 0x945238, 36, 606, 255);
      var rand = mulberry32(6606);
      scatterSpeckles(ctx, w, h, rand, 2600, { r: 62, g: 32, b: 18 }, 0.03, 0.12, 0.4, 3.0);
      scatterSpeckles(ctx, w, h, rand, 1400, { r: 180, g: 105, b: 52 }, 0.03, 0.10, 0.4, 2.4);
      scatterSpeckles(ctx, w, h, rand, 600, { r: 125, g: 122, b: 114 }, 0.02, 0.06, 0.8, 4.0);
      ctx.save();
      for (var i = 0; i < 50; i++) {
        var x = rand() * w;
        ctx.strokeStyle = 'rgba(40,20,12,' + (0.04 + rand() * 0.08).toFixed(3) + ')';
        ctx.lineWidth = 0.5 + rand() * 2.0;
        ctx.beginPath();
        ctx.moveTo(x, rand() * h);
        ctx.lineTo(x + (rand() - 0.5) * 20, rand() * h);
        ctx.stroke();
      }
      ctx.restore();
    }, { srgb: true });
  }

  function makeCharredTexture() {
    return makeTexture(256, 256, function (ctx, w, h) {
      fillNoise(ctx, w, h, 0x342E29, 28, 707, 255);
      var rand = mulberry32(7707);
      scatterSpeckles(ctx, w, h, rand, 2200, { r: 12, g: 11, b: 10 }, 0.04, 0.16, 0.4, 3.0);
      scatterSpeckles(ctx, w, h, rand, 700, { r: 118, g: 60, b: 32 }, 0.03, 0.11, 0.5, 2.4);
      scatterSpeckles(ctx, w, h, rand, 450, { r: 135, g: 128, b: 118 }, 0.02, 0.06, 0.5, 1.8);
      ctx.save();
      for (var i = 0; i < 30; i++) {
        var x = rand() * w, y = rand() * h;
        ctx.strokeStyle = 'rgba(95,40,22,' + (0.04 + rand() * 0.07).toFixed(3) + ')';
        ctx.lineWidth = 0.8 + rand() * 2.0;
        ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + (rand() - 0.5) * 50, y + (rand() - 0.5) * 50); ctx.stroke();
      }
      ctx.restore();
    }, { srgb: true });
  }

  function makeSandbagTexture() {
    return makeTexture(256, 256, function (ctx, w, h) {
      fillNoise(ctx, w, h, 0xBCA884, 22, 808, 255);
      var rand = mulberry32(8808);
      ctx.save();
      ctx.globalAlpha = 0.18;
      for (var y = 0; y < h; y += 4) {
        ctx.strokeStyle = (y % 8 === 0) ? '#766044' : '#d8c39e';
        ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(0, y + 0.5); ctx.lineTo(w, y + 0.5); ctx.stroke();
      }
      for (var x = 0; x < w; x += 4) {
        ctx.strokeStyle = (x % 8 === 0) ? '#766044' : '#d8c39e';
        ctx.beginPath(); ctx.moveTo(x + 0.5, 0); ctx.lineTo(x + 0.5, h); ctx.stroke();
      }
      ctx.restore();
      for (var i = 0; i < 26; i++) {
        var cx = rand() * w, cy = rand() * h, rr = 8 + rand() * 22;
        var grd = ctx.createRadialGradient(cx, cy, 1, cx, cy, rr);
        grd.addColorStop(0, 'rgba(66,50,32,' + (0.05 + rand() * 0.07).toFixed(3) + ')');
        grd.addColorStop(1, 'rgba(66,50,32,0)');
        ctx.fillStyle = grd;
        ctx.fillRect(cx - rr, cy - rr, rr * 2, rr * 2);
      }
      scatterSpeckles(ctx, w, h, rand, 1200, { r: 85, g: 68, b: 48 }, 0.02, 0.06, 0.3, 1.3);
    }, { srgb: true });
  }

  function makeCanvasClothTexture() {
    return makeTexture(256, 256, function (ctx, w, h) {
      fillNoise(ctx, w, h, 0x9F916F, 20, 909, 255);
      var rand = mulberry32(9909);
      ctx.save();
      ctx.globalAlpha = 0.16;
      for (var y = 0; y < h; y += 3) {
        ctx.strokeStyle = '#645840';
        ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke();
      }
      for (var x = 0; x < w; x += 3) {
        ctx.strokeStyle = '#c4b08b';
        ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h); ctx.stroke();
      }
      ctx.restore();
      scatterSpeckles(ctx, w, h, rand, 900, { r: 70, g: 60, b: 44 }, 0.03, 0.08, 0.4, 1.6);
    }, { srgb: true });
  }

  function makeGhillieTexture() {
    return makeTexture(256, 256, function (ctx, w, h) {
      fillNoise(ctx, w, h, 0x8C8A62, 20, 1001, 255);
      var rand = mulberry32(10101);
      var colors = ['#69754a', '#a39a72', '#5a6142', '#b5a984', '#7d6c50'];
      for (var i = 0; i < 130; i++) {
        var cx = rand() * w, cy = rand() * h;
        var rx = 8 + rand() * 26, ry = 5 + rand() * 16;
        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate(rand() * Math.PI);
        ctx.fillStyle = colors[(rand() * colors.length) | 0];
        ctx.globalAlpha = 0.22 + rand() * 0.22;
        ctx.beginPath();
        ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
      drawFibers(ctx, w, h, rand, 1000, { r: 60, g: 66, b: 40 }, 0.14, 0.4, 1.4);
      drawFibers(ctx, w, h, rand, 450, { r: 140, g: 128, b: 90 }, 0.12, 0.4, 1.2);
    }, { srgb: true });
  }

  function makeCamoTexture() {
    return makeTexture(256, 256, function (ctx, w, h) {
      ctx.fillStyle = '#CBB68E';
      ctx.fillRect(0, 0, w, h);
      var rand = mulberry32(11111);
      var cols = ['#6B7750', '#9DA47D', '#5A6342', '#7E6C4E'];
      for (var i = 0; i < 190; i++) {
        ctx.fillStyle = cols[(rand() * cols.length) | 0];
        ctx.globalAlpha = 0.50 + rand() * 0.35;
        var x = rand() * w, y = rand() * h;
        var rw = 10 + rand() * 46, rh = 8 + rand() * 32;
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(x + rw, y + rand() * 10);
        ctx.lineTo(x + rw * 0.7, y + rh);
        ctx.lineTo(x - rw * 0.1, y + rh * 0.7);
        ctx.closePath();
        ctx.fill();
      }
      ctx.globalAlpha = 1;
    }, { srgb: true });
  }

  function makeMudWallTexture() {
    return makeTexture(256, 256, function (ctx, w, h) {
      fillNoise(ctx, w, h, 0xB99C76, 30, 1212, 255);
      var rand = mulberry32(12121);
      for (var i = 0; i < 80; i++) {
        var y = rand() * h;
        ctx.fillStyle = 'rgba(' + (85 + (rand() * 45 | 0)) + ',' + (68 + (rand() * 35 | 0)) + ',' +
          (50 + (rand() * 25 | 0)) + ',' + (0.03 + rand() * 0.07).toFixed(3) + ')';
        ctx.fillRect(0, y, w, 2 + rand() * 8);
      }
      ctx.save();
      for (var c = 0; c < 60; c++) {
        var x = rand() * w, yy = rand() * h;
        ctx.strokeStyle = 'rgba(45,32,22,' + (0.05 + rand() * 0.10).toFixed(3) + ')';
        ctx.lineWidth = 0.4 + rand() * 1.6;
        ctx.beginPath(); ctx.moveTo(x, yy);
        ctx.lineTo(x + (rand() - 0.5) * 45, yy + (rand() - 0.5) * 24);
        ctx.stroke();
      }
      drawFibers(ctx, w, h, rand, 220, { r: 185, g: 160, b: 112 }, 0.12, 0.5, 1.2);
      ctx.restore();
      scatterSpeckles(ctx, w, h, rand, 1500, { r: 112, g: 92, b: 68 }, 0.02, 0.06, 0.3, 1.4);
    }, { srgb: true });
  }

  // ---------------------------------------------------------------------------
  // Sprite / mask textures (RGBA)
  // ---------------------------------------------------------------------------
  function makeSoftPuffTexture() {
    // White cloud sprite with irregular soft alpha; alpha strictly 0 at circle radius 0.5.
    return makeTexture(128, 128, function (ctx, w, h) {
      var rand = mulberry32(14141);
      ctx.clearRect(0, 0, w, h);
      var lobes = [{ x: 0.5, y: 0.5, r: 0.44, a: 0.92 }];
      for (var i = 0; i < 6; i++) {
        var ang = (i / 6) * Math.PI * 2 + rand() * 0.5;
        var d = 0.08 + rand() * 0.12;
        lobes.push({ x: 0.5 + Math.cos(ang) * d, y: 0.5 + Math.sin(ang) * d, r: 0.26 + rand() * 0.14, a: 0.45 + rand() * 0.25 });
      }
      var img = ctx.createImageData(w, h);
      var d = img.data;
      for (var y = 0; y < h; y++) {
        for (var x = 0; x < w; x++) {
          var u = (x + 0.5) / w, v = (y + 0.5) / h;
          var rr = Math.sqrt((u - 0.5) * (u - 0.5) + (v - 0.5) * (v - 0.5));
          var a = 0;
          if (rr < 0.5) {
            for (var j = 0; j < lobes.length; j++) {
              var L = lobes[j];
              var dr = Math.sqrt((u - L.x) * (u - L.x) + (v - L.y) * (v - L.y)) / L.r;
              if (dr < 1) {
                var t = 1 - dr;
                a = Math.max(a, L.a * t * t * (3 - 2 * t));
              }
            }
            // Guarantee strict zero at the 0.5 circle boundary and soft outer falloff
            var edge = clamp((0.5 - rr) / 0.075, 0, 1);
            a *= edge * edge * (3 - 2 * edge);
          }
          var idx = (y * w + x) * 4;
          d[idx] = 255; d[idx + 1] = 255; d[idx + 2] = 255;
          d[idx + 3] = clamp(Math.round(a * 255), 0, 255);
        }
      }
      ctx.putImageData(img, 0, 0);
    }, { srgb: false, clampS: true, clampT: true });
  }

  function makeGlowTexture() {
    return makeTexture(64, 64, function (ctx, w, h) {
      var img = ctx.createImageData(w, h);
      var d = img.data;
      for (var y = 0; y < h; y++) {
        for (var x = 0; x < w; x++) {
          var u = (x + 0.5) / w, v = (y + 0.5) / h;
          var rr = Math.sqrt((u - 0.5) * (u - 0.5) + (v - 0.5) * (v - 0.5)) / 0.5;
          var a = rr < 1 ? Math.exp(-rr * rr * 4.2) * (1 - rr * rr) : 0;
          var core = Math.max(0, 1 - rr * 2.2);
          var idx = (y * w + x) * 4;
          d[idx] = 255; d[idx + 1] = 255; d[idx + 2] = 255;
          d[idx + 3] = clamp(Math.round((a * 0.9 + core * 0.35) * 255), 0, 255);
        }
      }
      ctx.putImageData(img, 0, 0);
    }, { srgb: false, clampS: true, clampT: true });
  }

  function makeBushTexture() {
    return makeTexture(256, 256, function (ctx, w, h) {
      ctx.clearRect(0, 0, w, h);
      var rand = mulberry32(15151);
      function branch(x, y, len, ang, width, depth) {
        if (depth <= 0 || len < 4) return;
        var x2 = x + Math.cos(ang) * len;
        var y2 = y + Math.sin(ang) * len;
        var tone = (rand() * 3) | 0;
        var col = tone === 0 ? '84,68,44' : (tone === 1 ? '92,91,60' : '112,98,72');
        ctx.strokeStyle = 'rgba(' + col + ',' + (0.60 + rand() * 0.32).toFixed(3) + ')';
        ctx.lineWidth = width;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.quadraticCurveTo((x + x2) * 0.5 + (rand() - 0.5) * 8,
          (y + y2) * 0.5 + (rand() - 0.5) * 8, x2, y2);
        ctx.stroke();
        if (depth < 4) {
          for (var i = 0; i < 2; i++) {
            var r = 1.6 + rand() * 3.6;
            ctx.fillStyle = 'rgba(' + (76 + (rand() * 55 | 0)) + ',' + (82 + (rand() * 50 | 0)) + ',' +
              (38 + (rand() * 28 | 0)) + ',' + (0.32 + rand() * 0.35).toFixed(3) + ')';
            ctx.beginPath();
            ctx.ellipse(x2 + (rand() - 0.5) * 8, y2 + (rand() - 0.5) * 8, r * 1.4, r * 0.65,
              rand() * Math.PI, 0, Math.PI * 2);
            ctx.fill();
          }
        }
        var n = 2 + ((rand() * 2) | 0);
        for (var j = 0; j < n; j++) {
          var t = 0.45 + rand() * 0.45;
          branch(x + (x2 - x) * t, y + (y2 - y) * t, len * (0.55 + rand() * 0.2),
            ang + (rand() - 0.5) * 1.1, width * 0.68, depth - 1);
        }
      }
      var baseX = w * 0.5, baseY = h * 0.90;
      for (var k = 0; k < 12; k++) {
        var ang = -Math.PI * 0.5 + (rand() - 0.5) * 1.35;
        branch(baseX + (rand() - 0.5) * 26, baseY + rand() * 6,
          32 + rand() * 34, ang, 2.0 + rand() * 1.6, 5);
      }
      for (var m = 0; m < 120; m++) {
        var px = baseX + (rand() - 0.5) * 130;
        var py = h * 0.52 + (rand() - 0.5) * 90;
        var dx = (px - baseX) / 75, dy = (py - h * 0.56) / 62;
        if (dx * dx + dy * dy > 1.1) continue;
        ctx.fillStyle = 'rgba(' + (74 + (rand() * 50 | 0)) + ',' + (80 + (rand() * 48 | 0)) + ',' +
          (36 + (rand() * 26 | 0)) + ',' + (0.10 + rand() * 0.24).toFixed(3) + ')';
        ctx.beginPath();
        ctx.ellipse(px, py, 3 + rand() * 9, 1.8 + rand() * 5, rand() * Math.PI, 0, Math.PI * 2);
        ctx.fill();
      }
    }, { srgb: true, clampS: true, clampT: true });
  }

  function makeGrassTexture() {
    return makeTexture(128, 128, function (ctx, w, h) {
      ctx.clearRect(0, 0, w, h);
      var rand = mulberry32(16161);
      for (var i = 0; i < 78; i++) {
        var x = 10 + rand() * (w - 20);
        var baseY = h - 4 - rand() * 8;
        var topX = x + (rand() - 0.5) * 22;
        var topY = 12 + rand() * 52;
        var midX = (x + topX) * 0.5 + (rand() - 0.5) * 10;
        var g = 125 + ((rand() * 58) | 0);
        var r = 155 + ((rand() * 55) | 0);
        var b = 88 + ((rand() * 42) | 0);
        ctx.strokeStyle = 'rgba(' + r + ',' + g + ',' + b + ',' + (0.45 + rand() * 0.45).toFixed(3) + ')';
        ctx.lineWidth = 0.7 + rand() * 1.4;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(x, baseY);
        ctx.quadraticCurveTo(midX, (baseY + topY) * 0.5, topX, topY);
        ctx.stroke();
        if (rand() > 0.5) {
          ctx.beginPath();
          ctx.moveTo(x + (rand() - 0.5) * 2, baseY);
          ctx.quadraticCurveTo(midX + (rand() - 0.5) * 8, (baseY + topY) * 0.5,
            topX + (rand() - 0.5) * 10, topY + (rand() - 0.5) * 10);
          ctx.stroke();
        }
      }
    }, { srgb: true, clampS: true, clampT: true });
  }

  // ---------------------------------------------------------------------------
  // Cached parametric textures (max 24 variants each)
  // ---------------------------------------------------------------------------
  var MAX_CACHE = 24;
  var _paintCache = {};
  var _paintOrder = [];
  var _camoCache = {};
  var _camoOrder = [];

  function cachePut(cache, order, key, tex) {
    cache[key] = tex;
    order.push(key);
    while (order.length > MAX_CACHE) {
      var old = order.shift();
      var t = cache[old];
      if (t && t.dispose) { try { t.dispose(); } catch (e) {} }
      delete cache[old];
    }
  }
  function cacheGet(cache, key) { return cache[key] || null; }

  function paintTexture(hexColor, rustAmount) {
    var base = parseHex(hexColor);
    var rust = clamp(+rustAmount || 0, 0, 1);
    var key = base.toString(16) + ':' + Math.round(rust * 20).toString();
    var hit = cacheGet(_paintCache, key);
    if (hit) return hit;
    var baseRgb = hexToRgb(base);
    var rustA = hexToRgb(0x9A4E2B), rustB = hexToRgb(0x5A2F1A);
    var seed = (base ^ (Math.round(rust * 1000) * 131)) >>> 0;
    var rand = mulberry32(seed || 17);
    var tex = makeTexture(256, 256, function (ctx, w, h) {
      fillNoise(ctx, w, h, base, 20, seed || 1, 255);
      var img = ctx.getImageData(0, 0, w, h);
      var d = img.data;
      for (var y = 0; y < h; y++) {
        var v = y / h;
        for (var x = 0; x < w; x++) {
          var u = x / w;
          var i = (y * w + x) * 4;
          var n = fbm(u * 6, v * 6, seed + 33, 3);
          var n2 = fbm(u * 20, v * 20, seed + 91, 2);
          // Rust patina patches
          if (rust > 0.001) {
            var mask = clamp((n * 0.75 + n2 * 0.25 - (1 - rust) * 0.85) / (rust * 0.9 + 0.15), 0, 1);
            var rc = mixRgb(rustA, rustB, n2);
            var k = mask * (0.35 + rust * 0.55);
            d[i] = clamp(lerp(d[i], rc.r, k), 0, 255);
            d[i + 1] = clamp(lerp(d[i + 1], rc.g, k), 0, 255);
            d[i + 2] = clamp(lerp(d[i + 2], rc.b, k), 0, 255);
          }
          // Paint chips and dust at bottom
          var dirt = clamp((v - 0.68) / 0.32, 0, 1) * (0.16 + rust * 0.22) * (0.6 + n * 0.8);
          d[i] = clamp(lerp(d[i], 92, dirt), 0, 255);
          d[i + 1] = clamp(lerp(d[i + 1], 78, dirt), 0, 255);
          d[i + 2] = clamp(lerp(d[i + 2], 62, dirt), 0, 255);
          var wear = Math.max(0, n2 - 0.72) * 55;
          d[i] = clamp(d[i] + wear, 0, 255);
          d[i + 1] = clamp(d[i + 1] + wear, 0, 255);
          d[i + 2] = clamp(d[i + 2] + wear * 0.9, 0, 255);
        }
      }
      ctx.putImageData(img, 0, 0);
      // Rust streaks running downwards
      for (var s = 0; s < 10; s++) {
        var sx = rand() * w, sy = rand() * h * 0.6, slen = 20 + rand() * 110;
        ctx.strokeStyle = 'rgba(110,48,24,' + (rust * (0.08 + rand() * 0.18)).toFixed(3) + ')';
        ctx.lineWidth = 1 + rand() * 4;
        ctx.beginPath(); ctx.moveTo(sx, sy); ctx.lineTo(sx + (rand() - 0.5) * 6, sy + slen); ctx.stroke();
      }
      scatterSpeckles(ctx, w, h, rand, 600, { r: 40, g: 32, b: 26 }, 0.02, 0.08 * (0.5 + rust), 0.3, 1.8);
      scatterSpeckles(ctx, w, h, rand, 350, { r: 200, g: 190, b: 170 }, 0.015, 0.05, 0.3, 1.4);
    }, { srgb: true });
    cachePut(_paintCache, _paintOrder, key, tex);
    return tex;
  }

  function camoTexture(baseHex, spotHex1, spotHex2) {
    var base = parseHex(baseHex), s1 = parseHex(spotHex1), s2 = parseHex(spotHex2);
    var key = base.toString(16) + ':' + s1.toString(16) + ':' + s2.toString(16);
    var hit = cacheGet(_camoCache, key);
    if (hit) return hit;
    var c1 = hexToRgb(s1), c2 = hexToRgb(s2);
    var seed = (base ^ Math.imul(s1, 3) ^ Math.imul(s2, 7)) >>> 0;
    var rand = mulberry32(seed || 2222);
    var tex = makeTexture(256, 256, function (ctx, w, h) {
      ctx.fillStyle = cssHex(base);
      ctx.fillRect(0, 0, w, h);
      function blob(color, count, minR, maxR, aMin, aMax) {
        for (var i = 0; i < count; i++) {
          var x = rand() * w, y = rand() * h;
          var rx = minR + rand() * (maxR - minR);
          var ry = minR + rand() * (maxR - minR) * 0.75;
          ctx.save();
          ctx.translate(x, y);
          ctx.rotate(rand() * Math.PI);
          ctx.fillStyle = 'rgba(' + color.r + ',' + color.g + ',' + color.b + ',' +
            (aMin + rand() * (aMax - aMin)).toFixed(3) + ')';
          ctx.beginPath();
          var pts = 6 + ((rand() * 4) | 0);
          for (var p = 0; p <= pts; p++) {
            var ang = (p / pts) * Math.PI * 2;
            var px = Math.cos(ang) * rx * (0.7 + rand() * 0.45);
            var py = Math.sin(ang) * ry * (0.7 + rand() * 0.45);
            if (p === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
          }
          ctx.closePath();
          ctx.fill();
          ctx.restore();
        }
      }
      blob(c1, 36, 10, 42, 0.40, 0.78);
      blob(c2, 30, 8, 34, 0.32, 0.70);
      var img = ctx.getImageData(0, 0, w, h);
      var d = img.data;
      for (var y = 0; y < h; y++) {
        for (var x = 0; x < w; x++) {
          var n = (fbm(x / 18, y / 18, seed + 55, 2) - 0.5) * 16;
          var i = (y * w + x) * 4;
          d[i] = clamp(d[i] + n, 0, 255);
          d[i + 1] = clamp(d[i + 1] + n, 0, 255);
          d[i + 2] = clamp(d[i + 2] + n, 0, 255);
        }
      }
      ctx.putImageData(img, 0, 0);
    }, { srgb: true });
    cachePut(_camoCache, _camoOrder, key, tex);
    return tex;
  }

  var Tex = {
    textures: {},
    sand: null, rock: null, road: null, concrete: null, wood: null,
    rust: null, charred: null, sandbag: null, canvasCloth: null,
    ghillie: null, camo: null, mudwall: null,
    softPuff: null, glow: null, bush: null, grass: null,

    init: function () {
      if (this._initialized) return this;
      this.sand = makeSandTexture();
      this.rock = makeRockTexture();
      this.road = makeRoadTexture();
      this.concrete = makeConcreteTexture();
      this.wood = makeWoodTexture();
      this.rust = makeRustTexture();
      this.charred = makeCharredTexture();
      this.sandbag = makeSandbagTexture();
      this.canvasCloth = makeCanvasClothTexture();
      this.ghillie = makeGhillieTexture();
      this.camo = makeCamoTexture();
      this.mudwall = makeMudWallTexture();
      this.softPuff = makeSoftPuffTexture();
      this.glow = makeGlowTexture();
      this.bush = makeBushTexture();
      this.grass = makeGrassTexture();
      var names = ['sand', 'rock', 'road', 'concrete', 'wood', 'rust', 'charred', 'sandbag',
        'canvasCloth', 'ghillie', 'camo', 'mudwall', 'softPuff', 'glow', 'bush', 'grass'];
      for (var i = 0; i < names.length; i++) {
        this.textures[names[i]] = this[names[i]];
      }
      this._initialized = true;
      return this;
    },

    paintTexture: paintTexture,
    camoTexture: camoTexture
  };

  window.Game.Tex = Tex;
})();
