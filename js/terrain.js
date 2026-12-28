(function () {
  'use strict';
  window.Game = window.Game || {};

  // =========================================================================
  // Constants (SPEC section 5 / task_C_terrain.md)
  // =========================================================================
  const LEDGE_Y = 80;
  const SNIPER_POS = new THREE.Vector3(0, LEDGE_Y + 1.35, 0);
  const ROAD_HALF_W = 4.8;

  // Deterministic PRNG for world placement (never Math.random in world math)
  let _seed = 246813579;
  function rnd() {
    _seed = (_seed * 1664525 + 1013904223) >>> 0;
    return _seed / 4294967296;
  }

  function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }
  function smoothstep(t) { t = clamp(t, 0, 1); return t * t * (3 - 2 * t); }
  function lerp(a, b, t) { return a + (b - a) * t; }

  // =========================================================================
  // Road geometry
  // =========================================================================
  function roadZ(x) {
    return -340 + 38 * Math.sin(x * 0.0028) + 22 * Math.sin(x * 0.0065 + 1.3);
  }

  function roadY(x) {
    return 3 + 1.4 * Math.sin(x * 0.004) + 0.8 * Math.cos(x * 0.009);
  }

  // =========================================================================
  // Deterministic noise (value noise + fbm + ridge noise)
  // =========================================================================
  function hash2(ix, iz) {
    const n = Math.sin(ix * 127.1 + iz * 311.7) * 43758.5453123;
    return n - Math.floor(n);
  }

  function valueNoise(x, z) {
    const ix = Math.floor(x), iz = Math.floor(z);
    const fx = x - ix, fz = z - iz;
    const ux = fx * fx * (3 - 2 * fx), uz = fz * fz * (3 - 2 * fz);
    const a = hash2(ix, iz), b = hash2(ix + 1, iz);
    const c = hash2(ix, iz + 1), d = hash2(ix + 1, iz + 1);
    return (a * (1 - ux) + b * ux) * (1 - uz) + (c * (1 - ux) + d * ux) * uz;
  }

  function fbm(x, z, octaves) {
    let sum = 0, amp = 0.5, freq = 1, norm = 0;
    for (let i = 0; i < octaves; i++) {
      sum += amp * (valueNoise(x * freq, z * freq) * 2 - 1);
      norm += amp;
      amp *= 0.5;
      freq *= 2.03;
    }
    return sum / norm; // -1..1
  }

  function ridgeFbm(x, z) {
    let sum = 0, amp = 0.55, freq = 1, norm = 0;
    for (let i = 0; i < 4; i++) {
      const n = 1 - Math.abs(valueNoise(x * freq, z * freq) * 2 - 1);
      sum += amp * n * n;
      norm += amp;
      amp *= 0.5;
      freq *= 2.07;
    }
    return sum / norm; // 0..1
  }

  function ridgeZ(x) {
    return 3.5 * Math.sin(x * 0.0031) +
           2.0 * (Math.sin(x * 0.0079 + 0.7) - Math.sin(0.7));
  }

  const _crestNoise0 = fbm(0, 0.3, 3);
  function crestY(x) {
    return 80 +
      17 * Math.sin(x * 0.0022) +
      11 * (Math.cos(x * 0.0047) - 1) +
      8 * (Math.sin(x * 0.0011 + 0.5) - Math.sin(0.5)) +
      4 * (fbm(x * 0.004, 0.3, 3) - _crestNoise0);
  }

  function baseHeight(x, z) {
    const rzLine = ridgeZ(x);
    const cy = crestY(x);
    const valleyY = 5 + 3.2 * fbm(x * 0.003, z * 0.003, 3) +
      1.2 * Math.sin(x * 0.01 + z * 0.012);
    const d = rzLine - z; // > 0 north of the ridge crest (towards the valley)
    let h;
    if (d >= 0) {
      // Steep rocky northern face of the ridge
      const prof = Math.exp(-d / 46);
      h = valleyY + (cy - valleyY) * prof;
      h += 2.6 * fbm(x * 0.018, z * 0.018, 3) *
        smoothstep(d / 12) * smoothstep((150 - d) / 40);
    } else {
      // Southern high plateau behind the sniper, descending slowly
      const s = -d;
      h = valleyY + (cy - valleyY) * Math.exp(-s / 150) +
        6 * smoothstep(s / 80) + 5 * fbm(x * 0.008, z * 0.008, 3) * smoothstep(s / 15);
    }
    // Desert dunes in the valley (suppressed near the ridge)
    const duneAmp = 2.0 + 7.5 * smoothstep((-z - 90) / 120);
    const dunes = duneAmp * (
      0.55 * Math.sin(x * 0.011 + z * 0.017) +
      0.35 * Math.cos(x * 0.023 - z * 0.008) +
      0.25 * fbm(x * 0.006, z * 0.006, 2)
    );
    h += dunes * smoothstep(Math.max(0, d - 35) / 60);
    return h;
  }

  // Visibility cone cap: solve for the road point (xr, roadZ(xr)) lying on the
  // ray from SNIPER_POS through (x, z), then limit terrain to 1.8 m under it.
  function losCap(x, z, r) {
    const q = x / Math.max(1, -z);
    let lo = -1200, hi = 1200;
    for (let i = 0; i < 14; i++) {
      const mid = 0.5 * (lo + hi);
      if (mid + q * roadZ(mid) > 0) hi = mid; else lo = mid;
    }
    const xr = 0.5 * (lo + hi);
    const tz = roadZ(xr);
    const ty = roadY(xr);
    const distT = Math.sqrt(xr * xr + tz * tz);
    const k = (SNIPER_POS.y - ty) / distT;
    return SNIPER_POS.y - k * r - 1.8;
  }

  function getHeight(x, z) {
    const r = Math.sqrt(x * x + z * z);
    // Flat rock ledge around the sniper: exactly LEDGE_Y inside radius 6 m
    if (r <= 6) return LEDGE_Y;

    let plateauMix = 0;
    if (r < 22) plateauMix = 1 - smoothstep((r - 6) / 16);
    let h = baseHeight(x, z);
    if (plateauMix > 0) h = LEDGE_Y * plateauMix + h * (1 - plateauMix);

    // Road bed and shoulders
    const rdz = roadZ(x);
    const dz = Math.abs(z - rdz);
    if (dz < 28) {
      const w = smoothstep((dz - 12) / 16);
      const rut = 0.14 * Math.exp(-Math.pow((dz - 2.0) / 0.9, 2));
      h = (roadY(x) - rut) * (1 - w) + h * w;
    }

    // Enforce the visibility corridor between the ledge and the road:
    // full strength from ~8 m south of the road centreline outwards, so no
    // dune or ridge bulge can rise into any shooter->road sightline.
    if (z < -3 && z > rdz + 6 && r < 1350) {
      const capW = smoothstep((r - 6) / 2) * smoothstep((z - (rdz + 6)) / 2);
      if (capW > 0) {
        const cap = losCap(x, z, r);
        if (h > cap) h = h * (1 - capW) + cap * capW;
      }
    }
    return h;
  }

  function getNormal(x, z, outVec) {
    const eps = 1.5;
    const hL = getHeight(x - eps, z);
    const hR = getHeight(x + eps, z);
    const hD = getHeight(x, z - eps);
    const hU = getHeight(x, z + eps);
    outVec.set(hL - hR, 2 * eps, hD - hU).normalize();
    return outVec;
  }

  // =========================================================================
  // Shared world state
  // =========================================================================
  const collidables = [];
  const covers = [];
  const fireHandles = [];
  const wreckFireSpots = [];
  let _firesStarted = false;
  let runtimeBirds = null;
  let dustTimer = 0;
  const debugChecks = { losBlockedCount: 0, rockBlockedCount: 0, coverCount: 0 };

  // Solid obstacle footprints for clearance checks around crouchPos / peekPos
  const solids = []; // { cx, cz, hx, hz } or { cx, cz, radius }
  const losCheckRocks = []; // { pos: Vector3, radius: number }

  function addSolidBox(cx, cz, hx, hz) { solids.push({ cx: cx, cz: cz, hx: hx, hz: hz }); }
  function addSolidCircle(cx, cz, radius) { solids.push({ cx: cx, cz: cz, radius: radius }); }

  function isClearOfSolids(x, z, clearance, ignoreAt) {
    const r = clearance === undefined ? 0.6 : clearance;
    for (let i = 0; i < solids.length; i++) {
      const s = solids[i];
      // Ignore the cover's own obstacle footprint when checking its center
      if (ignoreAt && Math.abs(s.cx - ignoreAt.x) < 0.02 && Math.abs(s.cz - ignoreAt.z) < 0.02) continue;
      if (s.radius !== undefined) {
        const dx = x - s.cx, dz = z - s.cz;
        if (dx * dx + dz * dz < (s.radius + r) * (s.radius + r)) return false;
      } else {
        if (Math.abs(x - s.cx) < s.hx + r && Math.abs(z - s.cz) < s.hz + r) return false;
      }
    }
    return true;
  }

  function isSlopeOk(x, z) {
    const n = getNormal(x, z, new THREE.Vector3());
    return n.y > 0.906; // <= 25 degrees
  }

  // Check that a bounding sphere does not intersect any shooter->road ray
  function losClearForSphere(cx, cy, cz, radius) {
    const ax = SNIPER_POS.x, ay = SNIPER_POS.y, az = SNIPER_POS.z;
    for (let tx = -1000; tx <= 1000; tx += 50) {
      const bx = tx, by = roadY(tx), bz = roadZ(tx);
      const abx = bx - ax, aby = by - ay, abz = bz - az;
      const ab2 = abx * abx + aby * aby + abz * abz;
      let t = ((cx - ax) * abx + (cy - ay) * aby + (cz - az) * abz) / ab2;
      t = clamp(t, 0, 0.96);
      const dx = cx - (ax + abx * t);
      const dy = cy - (ay + aby * t);
      const dz = cz - (az + abz * t);
      if (dx * dx + dy * dy + dz * dz < (radius + 0.5) * (radius + 0.5)) return false;
    }
    return true;
  }

  // Obstacle axis-aligned footprint derived from a rotated box
  function rotatedBoxFootprint(cx, cz, sx, sz, yaw) {
    const c = Math.abs(Math.cos(yaw)), s = Math.abs(Math.sin(yaw));
    return { hx: 0.5 * (sx * c + sz * s), hz: 0.5 * (sx * s + sz * c) };
  }

  function getCoverNear(pos, maxDist, excludeId) {
    let best = null;
    let bestDist = maxDist;
    for (let i = 0; i < covers.length; i++) {
      const c = covers[i];
      if (excludeId !== undefined && excludeId !== null && c.id === excludeId) continue;
      if (c.occupiedBy !== null && c.occupiedBy !== undefined && c.occupiedBy !== excludeId) continue;
      const dx = c.pos.x - pos.x, dz = c.pos.z - pos.z;
      const d = Math.sqrt(dx * dx + dz * dz);
      if (d < bestDist) { bestDist = d; best = c; }
    }
    return best;
  }

  function startAmbientFires() {
    if (_firesStarted) return;
    if (!(window.Game && Game.FX && Game.FX.addFire)) return;
    for (let i = 0; i < wreckFireSpots.length; i++) {
      const spot = wreckFireSpots[i];
      const h = Game.FX.addFire(spot.pos, spot.scale);
      if (h) fireHandles.push(h);
    }
    _firesStarted = true;
  }

  function stopAmbientFires() {
    for (let i = 0; i < fireHandles.length; i++) {
      const h = fireHandles[i];
      if (h && typeof h.stop === 'function') h.stop();
    }
    fireHandles.length = 0;
    _firesStarted = false;
  }

  function tagWorldSurface(obj, surface) {
    obj.userData.worldSurface = surface;
    return obj;
  }

  // =========================================================================
  // Geometry / texture builders
  // =========================================================================
  function makeAxis(segments) {
    const out = [];
    for (let s = 0; s < segments.length; s++) {
      const a = segments[s][0], b = segments[s][1], step = segments[s][2];
      const n = Math.max(1, Math.round((b - a) / step));
      for (let i = s === 0 ? 0 : 1; i <= n; i++) out.push(a + (b - a) * i / n);
    }
    return out;
  }

  function makeSkyTexture() {
    const canvas = document.createElement('canvas');
    canvas.width = 1024;
    canvas.height = 512;
    const ctx = canvas.getContext('2d');
    const grad = ctx.createLinearGradient(0, 0, 0, 512);
    grad.addColorStop(0.00, '#3E78C4');
    grad.addColorStop(0.22, '#5C93D6');
    grad.addColorStop(0.44, '#8CBFE6');
    grad.addColorStop(0.52, '#E6D5BC');
    grad.addColorStop(1.00, '#D8C3A4');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 1024, 512);

    // Soft wispy cirrus clouds (deterministic)
    for (let i = 0; i < 38; i++) {
      const cx = rnd() * 1024;
      const cy = 90 + rnd() * 155;
      const rx = 50 + rnd() * 120;
      const ry = 7 + rnd() * 16;
      const cg = ctx.createRadialGradient(cx, cy, 0, cx, cy, rx);
      cg.addColorStop(0, 'rgba(255,252,245,0.42)');
      cg.addColorStop(0.5, 'rgba(255,252,245,0.18)');
      cg.addColorStop(1, 'rgba(255,252,245,0)');
      ctx.save();
      ctx.translate(cx, cy);
      ctx.scale(1, ry / rx);
      ctx.fillStyle = cg;
      ctx.beginPath();
      ctx.arc(0, 0, rx, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
    const tex = new THREE.CanvasTexture(canvas);
    tex.encoding = THREE.sRGBEncoding;
    return tex;
  }

  function makeSunTexture() {
    const canvas = document.createElement('canvas');
    canvas.width = 128;
    canvas.height = 128;
    const ctx = canvas.getContext('2d');
    const g = ctx.createRadialGradient(64, 64, 2, 64, 64, 64);
    g.addColorStop(0.00, 'rgba(255,255,245,1)');
    g.addColorStop(0.16, 'rgba(255,246,210,0.95)');
    g.addColorStop(0.42, 'rgba(255,224,160,0.35)');
    g.addColorStop(1.00, 'rgba(255,210,140,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 128, 128);
    const tex = new THREE.CanvasTexture(canvas);
    tex.encoding = THREE.sRGBEncoding;
    return tex;
  }

  function makeDeformedRockGeo(seed) {
    const geo = new THREE.IcosahedronGeometry(1, 1);
    const pos = geo.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
      const n = 1 + 0.24 * Math.sin(x * 3.7 + seed * 1.9 + z * 2.3) +
                   0.14 * Math.cos(y * 5.1 - z * 4.2 + seed * 3.1);
      const yy = y < -0.35 ? y * 0.72 : y * 0.82; // flattened base and top
      pos.setXYZ(i, x * n, yy * n, z * n);
    }
    geo.computeVertexNormals();
    return geo;
  }

  // New Jersey concrete barrier: trapezoidal profile extruded along X
  function makeBarrierGeo() {
    const L = 2.6, hw0 = 0.36, hw1 = 0.17, H = 1.15;
    const p = [
      // x = -L/2 bottom/back/front, top/back/front
      -L / 2, 0, -hw0,   -L / 2, 0, hw0,   -L / 2, H, hw1,   -L / 2, H, -hw1,
       L / 2, 0, -hw0,    L / 2, 0, hw0,    L / 2, H, hw1,    L / 2, H, -hw1
    ];
    const quads = [
      [0, 3, 2, 1], [4, 5, 6, 7], // ends
      [0, 1, 5, 4], [3, 7, 6, 2], // bottom, top
      [1, 2, 6, 5], [0, 4, 7, 3]  // side slopes
    ];
    const positions = [], uvs = [], indices = [];
    for (let q = 0; q < quads.length; q++) {
      const v = quads[q], base = positions.length / 3;
      for (let k = 0; k < 4; k++) {
        const idx = v[k] * 3;
        positions.push(p[idx], p[idx + 1], p[idx + 2]);
        uvs.push(k === 1 || k === 2 ? 1 : 0, k >= 2 ? 1 : 0);
      }
      indices.push(base, base + 2, base + 1, base, base + 3, base + 2);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    return geo;
  }

  // =========================================================================
  // init(): lighting, sky, terrain, road, props, covers, wrecks, checks
  // =========================================================================
  function init(scene, renderer) {
    const Tex = (window.Game && Game.Tex) || {};
    const Models = (window.Game && Game.Models) || {};
    const hitMat = Models.hitMat || new THREE.MeshBasicMaterial({
      transparent: true, opacity: 0, depthWrite: false, colorWrite: false
    });

    // ---------------------------------------------------------------------
    // 1. Lighting & atmosphere (sun from south/southwest -> illuminates the
    //    ridge slopes and vehicle sides facing the sniper)
    // ---------------------------------------------------------------------
    scene.fog = new THREE.Fog(0xdcc8a8, 950, 4200);
    scene.background = new THREE.Color(0x8cbfe6);

    const sun = new THREE.DirectionalLight(0xfff1d6, 1.45);
    sun.position.set(420, 560, 380);
    sun.target.position.set(0, 0, -250);
    scene.add(sun.target);
    sun.castShadow = true;
    sun.shadow.mapSize.width = 2048;
    sun.shadow.mapSize.height = 2048;
    sun.shadow.camera.near = 100;
    sun.shadow.camera.far = 2200;
    sun.shadow.camera.left = -920;
    sun.shadow.camera.right = 920;
    sun.shadow.camera.top = 920;
    sun.shadow.camera.bottom = -920;
    sun.shadow.bias = -0.0004;
    sun.shadow.normalBias = 0.04;
    scene.add(sun);

    const hemi = new THREE.HemisphereLight(0xcfe3f7, 0x9c8058, 0.85);
    scene.add(hemi);
    const amb = new THREE.AmbientLight(0xffe8c8, 0.18);
    scene.add(amb);

    // Sky dome
    const skyGeo = new THREE.SphereGeometry(6000, 32, 16);
    const skyMat = new THREE.MeshBasicMaterial({
      map: makeSkyTexture(), side: THREE.BackSide, fog: false, depthWrite: false
    });
    const sky = new THREE.Mesh(skyGeo, skyMat);
    sky.renderOrder = -10;
    scene.add(sky);

    const sunDir = new THREE.Vector3(420, 560, 380).normalize();
    const sunGlow = new THREE.Mesh(
      new THREE.PlaneGeometry(1500, 1500),
      new THREE.MeshBasicMaterial({
        map: makeSunTexture(), transparent: true, blending: THREE.AdditiveBlending,
        depthWrite: false, fog: false, side: THREE.DoubleSide
      })
    );
    sunGlow.position.copy(sunDir).multiplyScalar(5400);
    sunGlow.lookAt(0, 0, 0);
    sunGlow.renderOrder = -9;
    scene.add(sunGlow);

    // ---------------------------------------------------------------------
    // 2. Main adaptive terrain mesh
    // ---------------------------------------------------------------------
    const xs = makeAxis([
      [-1750, -1050, 22], [-1050, -450, 12], [-450, 450, 5],
      [450, 1050, 12], [1050, 1750, 22]
    ]);
    const zs = makeAxis([
      [-1500, -850, 25], [-850, -500, 12], [-500, -30, 5],
      [-30, 18, 3], [18, 110, 8], [110, 550, 25]
    ]);
    const nx = xs.length, nz = zs.length;
    const heights = new Float32Array(nx * nz);
    const tPos = new Float32Array(nx * nz * 3);
    const tUv = new Float32Array(nx * nz * 2);
    const tCol = new Float32Array(nx * nz * 3);

    for (let iz = 0; iz < nz; iz++) {
      for (let ix = 0; ix < nx; ix++) {
        const k = iz * nx + ix;
        const x = xs[ix], z = zs[iz], y = getHeight(x, z);
        heights[k] = y;
        tPos[k * 3] = x;
        tPos[k * 3 + 1] = y;
        tPos[k * 3 + 2] = z;
        tUv[k * 2] = x / 45;
        tUv[k * 2 + 1] = z / 45;
      }
    }

    for (let iz = 0; iz < nz; iz++) {
      const iz0 = Math.max(0, iz - 1), iz1 = Math.min(nz - 1, iz + 1);
      for (let ix = 0; ix < nx; ix++) {
        const ix0 = Math.max(0, ix - 1), ix1 = Math.min(nx - 1, ix + 1);
        const k = iz * nx + ix;
        const dhdx = (heights[iz * nx + ix1] - heights[iz * nx + ix0]) / (xs[ix1] - xs[ix0]);
        const dhdz = (heights[iz1 * nx + ix] - heights[iz0 * nx + ix]) / (zs[iz1] - zs[iz0]);
        const nY = 1 / Math.sqrt(1 + dhdx * dhdx + dhdz * dhdz);
        const slope = 1 - nY;
        const x = xs[ix], z = zs[iz], y = heights[k];
        const tint = fbm(x * 0.013, z * 0.013, 2);
        const dzRoad = Math.abs(z - roadZ(x));

        // Vertex colors are bright (0.78..1.0) so multiplying by the sand
        // map keeps the desert light #D8B88E..#E8D9BE rather than muddy.
        const rockMix = clamp(
          0.65 * smoothstep((y - 26) / 34) + 0.95 * smoothstep((slope - 0.11) / 0.24),
          0, 1
        );
        let r = lerp(1.00, 0.84, rockMix) + tint * 0.035;
        let g = lerp(0.97, 0.81, rockMix) + tint * 0.030;
        let b = lerp(0.91, 0.77, rockMix) + tint * 0.025;
        if (dzRoad < 12) {
          const dusty = 1 - smoothstep((dzRoad - 7) / 5);
          r = lerp(r, 0.90, dusty);
          g = lerp(g, 0.82, dusty);
          b = lerp(b, 0.70, dusty);
        }
        tCol[k * 3] = clamp(r, 0.6, 1.0);
        tCol[k * 3 + 1] = clamp(g, 0.6, 1.0);
        tCol[k * 3 + 2] = clamp(b, 0.55, 1.0);
      }
    }

    const tIdx = [];
    for (let iz = 0; iz < nz - 1; iz++) {
      for (let ix = 0; ix < nx - 1; ix++) {
        const a = iz * nx + ix, b = a + 1, c = a + nx, d = c + 1;
        tIdx.push(a, c, b, b, c, d);
      }
    }
    const terrainGeo = new THREE.BufferGeometry();
    terrainGeo.setAttribute('position', new THREE.BufferAttribute(tPos, 3));
    terrainGeo.setAttribute('uv', new THREE.BufferAttribute(tUv, 2));
    terrainGeo.setAttribute('color', new THREE.BufferAttribute(tCol, 3));
    terrainGeo.setIndex(tIdx);
    terrainGeo.computeVertexNormals();

    const terrainMat = new THREE.MeshLambertMaterial({
      map: Tex.sand || null,
      vertexColors: true,
      color: 0xffffff
    });
    const terrainMesh = new THREE.Mesh(terrainGeo, terrainMat);
    terrainMesh.receiveShadow = true;
    terrainMesh.castShadow = false;
    tagWorldSurface(terrainMesh, 'dirt');
    scene.add(terrainMesh);
    collidables.push(terrainMesh);

    // ---------------------------------------------------------------------
    // 3. Distant mountains (north & flanks), fading into dust haze
    // ---------------------------------------------------------------------
    function buildFarRing(x0, x1, z0, z1, stepX, stepZ, heightFn) {
      const ax = makeAxis([[x0, x1, stepX]]);
      const az = makeAxis([[z0, z1, stepZ]]);
      const m = ax.length, n = az.length;
      const pos = new Float32Array(m * n * 3);
      const uv = new Float32Array(m * n * 2);
      const col = new Float32Array(m * n * 3);
      for (let j = 0; j < n; j++) {
        for (let i = 0; i < m; i++) {
          const k = j * m + i, x = ax[i], z = az[j], y = heightFn(x, z);
          pos[k * 3] = x; pos[k * 3 + 1] = y; pos[k * 3 + 2] = z;
          uv[k * 2] = x / 120; uv[k * 2 + 1] = z / 120;
          const v = 0.76 + 0.12 * ridgeFbm(x * 0.0012, z * 0.0012);
          col[k * 3] = v; col[k * 3 + 1] = v * 0.94; col[k * 3 + 2] = v * 0.86;
        }
      }
      const idx = [];
      for (let j = 0; j < n - 1; j++) {
        for (let i = 0; i < m - 1; i++) {
          const a = j * m + i, b = a + 1, c = a + m, d = c + 1;
          idx.push(a, c, b, b, c, d);
        }
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
      g.setAttribute('color', new THREE.BufferAttribute(col, 3));
      g.setIndex(idx);
      g.computeVertexNormals();
      const mesh = new THREE.Mesh(g, new THREE.MeshLambertMaterial({
        map: Tex.rock || null, vertexColors: true, color: 0xffffff
      }));
      mesh.castShadow = false;
      mesh.receiveShadow = false;
      tagWorldSurface(mesh, 'rock');
      return mesh;
    }

    const northMtn = buildFarRing(-5200, 5200, -4800, -1460, 120, 110, function (x, z) {
      const t = smoothstep((-z - 1460) / 950);
      const r = ridgeFbm(x * 0.00075, z * 0.00075);
      const low = 12 + 8 * fbm(x * 0.003, z * 0.003, 2);
      const high = 230 + 360 * r + 70 * Math.sin(x * 0.0013 + z * 0.0009);
      return clamp(lerp(low, high, t), 8, 700);
    });
    scene.add(northMtn);

    const flankMat = function (x, z) {
      const t = smoothstep((Math.abs(x) - 1720) / 1500);
      const r = ridgeFbm(x * 0.0009, z * 0.0009);
      return clamp(lerp(10, 170 + 260 * r, t), 8, 480);
    };
    scene.add(buildFarRing(-5200, -1720, -1500, 550, 110, 120, flankMat));
    scene.add(buildFarRing(1720, 5200, -1500, 550, 110, 120, flankMat));

    // ---------------------------------------------------------------------
    // 4. Road ribbon (alpha-feathered edges, ruts at u ~ 0.28 / 0.72)
    // ---------------------------------------------------------------------
    const roadSegs = 725;
    const rx0 = -1450, rx1 = 1450;
    const rPos = [], rUv = [], rIdx = [];
    const halfRoad = 5.75;
    for (let i = 0; i <= roadSegs; i++) {
      const x = rx0 + (rx1 - rx0) * i / roadSegs;
      const z = roadZ(x);
      const dZdx = 38 * 0.0028 * Math.cos(x * 0.0028) +
                   22 * 0.0065 * Math.cos(x * 0.0065 + 1.3);
      const len = Math.sqrt(1 + dZdx * dZdx);
      const nx = -dZdx / len, nz = 1 / len;
      const ax = x + nx * halfRoad, az = z + nz * halfRoad;
      const bx = x - nx * halfRoad, bz = z - nz * halfRoad;
      rPos.push(ax, getHeight(ax, az) + 0.10, az);
      rPos.push(bx, getHeight(bx, bz) + 0.10, bz);
      const v = x / 18;
      rUv.push(0, v, 1, v);
      if (i < roadSegs) {
        const b = i * 2;
        rIdx.push(b, b + 2, b + 1, b + 1, b + 2, b + 3);
      }
    }
    const roadGeo = new THREE.BufferGeometry();
    roadGeo.setAttribute('position', new THREE.Float32BufferAttribute(rPos, 3));
    roadGeo.setAttribute('uv', new THREE.Float32BufferAttribute(rUv, 2));
    roadGeo.setIndex(rIdx);
    roadGeo.computeVertexNormals();
    const roadMesh = new THREE.Mesh(roadGeo, new THREE.MeshLambertMaterial({
      map: Tex.road || null,
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -4
    }));
    roadMesh.receiveShadow = false;
    roadMesh.castShadow = false;
    tagWorldSurface(roadMesh, 'dirt');
    scene.add(roadMesh);
    collidables.push(roadMesh);

    // ---------------------------------------------------------------------
    // 5. Instance buffers & shared materials for props / hitboxes
    // ---------------------------------------------------------------------
    const hbBuckets = { rock: [], dirt: [], metal: [], wood: [] };
    const hbBoxGeo = new THREE.BoxGeometry(1, 1, 1);
    const dummy = new THREE.Object3D();

    function pushHitbox(surface, x, y, z, sx, sy, sz, yaw) {
      dummy.position.set(x, y, z);
      dummy.rotation.set(0, yaw || 0, 0);
      dummy.scale.set(sx, sy, sz);
      dummy.updateMatrix();
      hbBuckets[surface].push(dummy.matrix.clone());
      const fp = rotatedBoxFootprint(x, z, sx, sz, yaw || 0);
      addSolidBox(x, z, fp.hx, fp.hz);
    }

    const barrierMatrices = [];
    const sandbagMatrices = [];
    const coverRockMatrices = [];
    const poleMatrices = [];
    const crossMatrices = [];
    const insulatorMatrices = [];
    const debrisMatrices = [];
    const wheelMatrices = [];

    function matrixAt(x, y, z, sx, sy, sz, rx, ry, rz) {
      dummy.position.set(x, y, z);
      dummy.rotation.set(rx || 0, ry || 0, rz || 0);
      dummy.scale.set(sx, sy, sz);
      dummy.updateMatrix();
      return dummy.matrix.clone();
    }

    const poleXZ = [];
    const poleWireTops = [];

    // ---------------------------------------------------------------------
    // 6. Telegraph poles and sagging wires along northern road shoulder
    // ---------------------------------------------------------------------
    const poleWoodMat = new THREE.MeshLambertMaterial({ map: Tex.wood || null, color: 0x8c7358 });
    const poleHitSurface = 'wood';
    for (let px = -1240; px <= 1260; px += 55) {
      const pz = roadZ(px) - 8.8;
      const py = getHeight(px, pz);
      poleXZ.push({ x: px, z: pz });
      poleWireTops.push(new THREE.Vector3(px, py + 7.15, pz));

      poleMatrices.push(matrixAt(px, py + 3.75, pz, 0.42, 7.5, 0.42, 0, rnd() * 0.4, 0));
      crossMatrices.push(matrixAt(px, py + 7.0, pz, 0.20, 0.16, 2.5));
      for (let w = 0; w < 4; w++) {
        insulatorMatrices.push(matrixAt(px, py + 7.16, pz - 0.9 + w * 0.6, 0.11, 0.20, 0.11));
      }
      // Invisible thin box hitbox (wood impact effect), never near covers
      pushHitbox(poleHitSurface, px, py + 3.75, pz, 0.50, 7.5, 0.50, 0);
    }

    const wirePoints = [];
    for (let i = 0; i < poleWireTops.length - 1; i++) {
      const a = poleWireTops[i], b = poleWireTops[i + 1];
      for (let w = 0; w < 4; w++) {
        const off = -0.9 + w * 0.6;
        let prev = new THREE.Vector3(a.x, a.y, a.z + off);
        for (let s = 1; s <= 8; s++) {
          const t = s / 8;
          const next = new THREE.Vector3(
            lerp(a.x, b.x, t),
            lerp(a.y, b.y, t) - Math.sin(t * Math.PI) * 0.85,
            lerp(a.z, b.z, t) + off
          );
          wirePoints.push(prev, next);
          prev = next;
        }
      }
    }
    const wireGeo = new THREE.BufferGeometry().setFromPoints(wirePoints);
    const wireLines = new THREE.LineSegments(wireGeo, new THREE.LineBasicMaterial({ color: 0x3b3630 }));
    scene.add(wireLines);

    // ---------------------------------------------------------------------
    // 7. Cover creation helpers (exact geometry from task_C_terrain.md)
    // ---------------------------------------------------------------------
    const COVER_SPEC = {
      barrier: { radius: 1.4, height: 1.15, surface: 'rock' },
      sandbag: { radius: 1.2, height: 1.10, surface: 'dirt' },
      rock:    { radius: 1.5, height: 1.35, surface: 'rock' },
      wall:    { radius: 1.5, height: 1.45, surface: 'dirt' },
      wreck:   { radius: 2.6, height: 1.50, surface: 'metal' }
    };

    let coverIdCounter = 1;
    const coverPositions = []; // all crouchPos & peekPos for clearance checks

    function nearPole(x, z, dist) {
      for (let i = 0; i < poleXZ.length; i++) {
        const p = poleXZ[i];
        const dx = x - p.x, dz = z - p.z;
        if (dx * dx + dz * dz < dist * dist) return true;
      }
      return false;
    }

    function nearCoverPos(x, z, dist) {
      for (let i = 0; i < coverPositions.length; i++) {
        const p = coverPositions[i];
        const dx = x - p.x, dz = z - p.z;
        if (dx * dx + dz * dz < dist * dist) return true;
      }
      return false;
    }

    function nearCoverCenter(x, z, dist) {
      for (let i = 0; i < covers.length; i++) {
        const p = covers[i].pos;
        const dx = x - p.x, dz = z - p.z;
        if (dx * dx + dz * dz < dist * dist) return true;
      }
      return false;
    }

    // Adds a cover only when its soldier positions are free of all obstacles
    function makeCover(type, x, z, opts) {
      if (covers.length >= 142) return null;
      const spec = COVER_SPEC[type];
      if (!spec) return null;
      const radius = (opts && opts.radius) || spec.radius;
      const height = (opts && opts.height) || spec.height;
      const crouchZ = z - (radius + 0.85);
      const peekX = x + radius + 0.75;
      const peekZ = z - radius * 0.3;

      // Clearance of the object center, crouchPos and peekPos
      if (!isClearOfSolids(x, z, 0.55, { x: x, z: z })) return null;
      if (!isClearOfSolids(x, crouchZ, 0.6)) return null;
      if (!isClearOfSolids(peekX, peekZ, 0.6)) return null;
      if (nearPole(x, crouchZ, 2.0) || nearPole(peekX, peekZ, 2.0) || nearPole(x, z, 1.5)) return null;
      if (nearCoverCenter(x, z, 6.2)) return null;
      if (!isSlopeOk(x, crouchZ) || !isSlopeOk(peekX, peekZ)) return null;
      // Keep the soldier out of the carriageway (small shoulder exceptions)
      const roadMargin = (opts && opts.allowShoulder) ? 6.2 : 7.5;
      if (Math.abs(crouchZ - roadZ(x)) < roadMargin) return null;
      if (Math.abs(peekZ - roadZ(peekX)) < roadMargin - 0.8) return null;

      const cy = getHeight(x, crouchZ);
      const py = getHeight(peekX, peekZ);
      const cover = {
        id: coverIdCounter++,
        type: type,
        pos: new THREE.Vector3(x, getHeight(x, z), z),
        crouchPos: new THREE.Vector3(x, cy, crouchZ),
        peekPos: new THREE.Vector3(peekX, py, peekZ),
        standPos: new THREE.Vector3(peekX, py, peekZ),
        yaw: Math.atan2(SNIPER_POS.x - x, SNIPER_POS.z - crouchZ),
        radius: radius,
        height: height,
        occupiedBy: null
      };
      covers.push(cover);
      coverPositions.push(cover.crouchPos, cover.peekPos);
      return cover;
    }

    // Add visual representation + collidable hitbox for a generated cover
    function addCoverGeometry(cover, typeOverride) {
      const type = typeOverride || cover.type;
      const x = cover.pos.x, z = cover.pos.z, y = cover.pos.y;
      if (type === 'barrier') {
        barrierMatrices.push(matrixAt(x, y, z, 1, 1, 1));
        pushHitbox('rock', x, y + cover.height * 0.5, z, 2.45, cover.height, 0.72, 0);
      } else if (type === 'sandbag') {
        // Three staggered rows of sandbags, width ~2.4 m, depth ~0.65 m
        for (let row = 0; row < 3; row++) {
          const count = row === 1 ? 4 : 5;
          for (let k = 0; k < count; k++) {
            const bx = x + (k - (count - 1) / 2) * 0.50;
            const by = y + 0.16 + row * 0.35;
            const bz = z + (row % 2 ? 0.06 : -0.06);
            sandbagMatrices.push(matrixAt(bx, by, bz, 0.54, 0.32, 0.46, 0, (rnd() - 0.5) * 0.12, 0));
          }
        }
        pushHitbox('dirt', x, y + cover.height * 0.5, z, 2.35, cover.height, 0.72, 0);
      } else if (type === 'rock') {
        coverRockMatrices.push(matrixAt(x, y + cover.height * 0.42, z, 1.35, cover.height * 0.75, 1.05, 0, rnd() * Math.PI, 0));
        pushHitbox('rock', x, y + cover.height * 0.5, z, 2.25, cover.height, 1.45, 0);
      }
    }

    const mudwallMat = new THREE.MeshLambertMaterial({ map: Tex.mudwall || null, color: 0xd8c2a6 });
    function addWallBox(x, y, z, sx, sy, sz, regSolid) {
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(sx, sy, sz), mudwallMat);
      mesh.position.set(x, y + sy * 0.5, z);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      tagWorldSurface(mesh, 'dirt');
      scene.add(mesh);
      collidables.push(mesh);
      if (regSolid !== false) addSolidBox(x, z, sx * 0.5, sz * 0.5);
      return mesh;
    }

    // ---------------------------------------------------------------------
    // 8. Mudbrick ruins (3 compounds) + 'wall' covers on solid piers
    // ---------------------------------------------------------------------
    function buildRuinCompound(cx, side) {
      const cz = roadZ(cx) + side * 30;
      const gy = getHeight(cx, cz);
      // Front wall with a doorway between two intact piers (broken edges)
      const fz = cz + 5.0;
      addWallBox(cx - 3.4, getHeight(cx - 3.4, fz), fz, 1.8, 2.7, 0.45);
      addWallBox(cx + 3.4, getHeight(cx + 3.4, fz), fz, 1.8, 2.6, 0.45);
      addWallBox(cx, gy + 1.9, fz, 5.0, 0.8, 0.45); // lintel over doorway
      addWallBox(cx, gy, fz, 5.0, 0.65, 0.45);       // low sill / rubble
      // West side wall with a window
      const wx = cx - 5.0;
      addWallBox(wx, getHeight(wx, cz - 1.6), cz - 1.6, 0.45, 2.5, 2.8);
      addWallBox(wx, getHeight(wx, cz + 2.8), cz + 2.8, 0.45, 2.9, 2.0);
      addWallBox(wx, gy + 1.85, cz + 0.6, 0.45, 0.7, 1.8);
      // Broken rear wall
      addWallBox(cx - 1.5, getHeight(cx - 1.5, cz - 5.0), cz - 5.0, 3.4, 1.9, 0.45);
      addWallBox(cx + 3.2, getHeight(cx + 3.2, cz - 5.0), cz - 5.0, 2.0, 1.4, 0.45);
      // Cover behind the intact eastern pier (soldier north of the pier)
      makeCover('wall', cx + 3.4, fz, { height: 1.45 });
      // Visible mudbrick rubble at the base, clear of the soldier positions
      for (let k = 0; k < 6; k++) {
        const rx = cx + (rnd() - 0.5) * 9;
        const rz = cz + (rnd() - 0.5) * 9;
        if (nearCoverPos(rx, rz, 1.0)) continue;
        addWallBox(rx, getHeight(rx, rz), rz,
          0.35 + rnd() * 0.35, 0.18 + rnd() * 0.16, 0.28 + rnd() * 0.25, false);
      }
    }

    buildRuinCompound(-420, -1);
    buildRuinCompound(60, 1);
    buildRuinCompound(520, -1);

    // Standalone broken mudwall piers along the road (extra 'wall' covers)
    for (let i = 0; i < 10; i++) {
      const x = -1020 + i * 225 + (rnd() - 0.5) * 30;
      const z = roadZ(x) - (9.5 + rnd() * 3.5);
      if (!isClearOfSolids(x, z, 1.6) || nearPole(x, z, 2.5)) continue;
      if (!isClearOfSolids(x, z - 2.35, 0.8) || !isClearOfSolids(x + 2.25, z - 0.45, 0.8)) continue;
      const gy = getHeight(x, z);
      addWallBox(x, gy, z, 2.3, 1.45, 0.45);
      addWallBox(x - 0.6, gy + 1.45, z, 1.1, 0.45, 0.45, false);
      makeCover('wall', x, z, { height: 1.45 });
    }

    // ---------------------------------------------------------------------
    // 9. Checkpoint (guard booth + raised striped barrier + flags)
    // ---------------------------------------------------------------------
    const cpX = -40;
    const cpZ = roadZ(cpX) - 10.5;
    const cpY = getHeight(cpX, cpZ);
    addWallBox(cpX - 1.15, cpY, cpZ, 0.28, 2.6, 2.5);
    addWallBox(cpX + 1.15, cpY, cpZ, 0.28, 2.6, 2.5);
    addWallBox(cpX, cpY, cpZ - 1.15, 2.5, 2.6, 0.28);
    addWallBox(cpX, cpY + 1.65, cpZ + 1.15, 2.5, 0.95, 0.28); // window lintel (south)
    addWallBox(cpX, cpY, cpZ + 1.15, 2.5, 0.95, 0.28);         // window sill (south)
    const cpRoof = new THREE.Mesh(new THREE.BoxGeometry(2.9, 0.24, 2.9), mudwallMat);
    cpRoof.position.set(cpX, cpY + 2.72, cpZ);
    cpRoof.castShadow = true;
    cpRoof.receiveShadow = true;
    tagWorldSurface(cpRoof, 'dirt');
    scene.add(cpRoof);

    // Two checkpoint covers beside the booth
    makeCover('wall', cpX - 4.8, cpZ - 1.0, { height: 1.45 });
    makeCover('barrier', cpX + 3.6, cpZ + 1.5, { height: 1.15, allowShoulder: true });
    // Add geometry for these two covers via their type
    for (let i = 0; i < covers.length; i++) {
      if (covers[i].pos.x > cpX - 7 && covers[i].pos.x < cpX + 6 &&
          Math.abs(covers[i].pos.z - cpZ) < 5 && covers[i].type !== 'wall') {
        addCoverGeometry(covers[i], 'barrier');
      } else if (covers[i].type === 'wall' && Math.abs(covers[i].pos.x - (cpX - 4.8)) < 0.1) {
        addWallBox(covers[i].pos.x, covers[i].pos.y, covers[i].pos.z, 2.2, 1.45, 0.45);
      }
    }

    // Raised boom barrier (60 deg open so the convoy drives underneath)
    const boomBaseZ = roadZ(cpX) + 6.6;
    const boomBaseY = getHeight(cpX, boomBaseZ);
    const boomPost = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.13, 1.3, 8), poleWoodMat);
    boomPost.position.set(cpX, boomBaseY + 0.65, boomBaseZ);
    boomPost.castShadow = true;
    tagWorldSurface(boomPost, 'wood');
    scene.add(boomPost);
    const boom = new THREE.Group();
    boom.position.set(cpX, boomBaseY + 1.15, boomBaseZ);
    boom.rotation.z = Math.PI / 3;
    for (let k = 0; k < 10; k++) {
      const seg = new THREE.Mesh(
        new THREE.BoxGeometry(0.62, 0.12, 0.12),
        new THREE.MeshLambertMaterial({ color: k % 2 ? 0xf0ece0 : 0xb3382b })
      );
      seg.position.set(0.31 + k * 0.62, 0, 0);
      boom.add(seg);
    }
    scene.add(boom);

    // ---------------------------------------------------------------------
    // 10. Burnt truck wrecks: ONE custom hull hitbox, no truck.hitMeshes
    // ---------------------------------------------------------------------
    const wreckXs = [-920, -700, -470, -230, -95, 160, 310, 610, 840, 1030];
    const wreckCenters = [];
    const wreckDebrisSpots = [];

    for (let i = 0; i < wreckXs.length; i++) {
      const wx = wreckXs[i];
      const onRoad = (i === 3 || i === 7);
      const off = onRoad ? (i === 3 ? -2.8 : 2.6) : (i % 2 === 0 ? 8.5 + rnd() * 2.5 : -8.0 - rnd() * 2.5);
      const wz = roadZ(wx) + off;
      const wy = getHeight(wx, wz);
      const slopeX = 38 * 0.0028 * Math.cos(wx * 0.0028) +
                     22 * 0.0065 * Math.cos(wx * 0.0065 + 1.3);
      const yaw = Math.atan2(-slopeX, 1) + (rnd() - 0.5) * 0.18;
      const isCargo = (i % 2 === 0);
      wreckCenters.push({ x: wx, z: wz, y: wy, yaw: yaw });

      if (Models && Models.createTruck) {
        const truck = Models.createTruck({ type: isCargo ? 'cargo' : 'technical', burnt: true });
        if (truck && truck.group) {
          // Offset the visual hull slightly so neither crouchPos nor peekPos
          // of the wreck cover sits inside the truck body.
          truck.group.position.set(wx - 1.6, wy, wz + 1.0);
          truck.group.rotation.y = yaw;
          if (i === 2 || i === 8) truck.group.rotation.z = 1.35; // lying on its side
          // Remove the truck's moving-entity hitboxes from the world raycast
          if (truck.hitMeshes) {
            for (let h = 0; h < truck.hitMeshes.length; h++) {
              const hm = truck.hitMeshes[h];
              if (hm && hm.parent) hm.parent.remove(hm);
            }
            truck.hitMeshes.length = 0;
          }
          scene.add(truck.group);
        }
      }

      // One static invisible metal hull hitbox around the cover centre,
      // sized to stay >= 0.6 m clear of crouchPos and peekPos.
      const hx = 2.2;
      const hy = isCargo ? 1.70 : 1.50;
      const hz = 1.7;
      pushHitbox('metal', wx, wy + hy * 0.5, wz, hx, hy, hz, yaw);

      const cover = makeCover('wreck', wx, wz, { height: 1.5 });
      if (cover) {
        // One main fire per wreck (plus extra spots below)
        wreckFireSpots.push({ pos: new THREE.Vector3(wx, wy + 0.95, wz), scale: 1.3 + (i % 3) * 0.25 });
        wreckDebrisSpots.push({ x: wx, z: wz, y: wy, yaw: yaw });
      }
    }

    // ---------------------------------------------------------------------
    // 11. Main distribution of static covers along the entire road
    // ---------------------------------------------------------------------
    const coverMix = [
      'barrier', 'barrier', 'sandbag', 'barrier', 'rock',
      'sandbag', 'barrier', 'wall', 'barrier', 'sandbag',
      'barrier', 'rock', 'barrier'
    ];
    for (let i = 0; i < 135; i++) {
      let x = -1130 + i * (2260 / 134) + (rnd() - 0.5) * 4.0;
      const south = (i % 4 === 3);
      // Keep northern covers (and their peekPos) at least 2 m from poles
      if (!south) {
        for (let p = 0; p < poleXZ.length; p++) {
          if (Math.abs(x - poleXZ[p].x) < 6.0) { x = poleXZ[p].x + 6.2; break; }
        }
      }
      const z = roadZ(x) + (south ? (10.2 + rnd() * 3.2) : -(7.8 + rnd() * 3.6));
      const type = coverMix[i % coverMix.length];
      const cov = makeCover(type, x, z, {
        allowShoulder: (type === 'barrier')
      });
      if (!cov) continue;
      if (type === 'wall') {
        addWallBox(x, cov.pos.y, z, 2.3, cov.height, 0.45);
        addWallBox(x + 0.45, cov.pos.y + cov.height, z, 0.95, 0.35, 0.45, false);
      } else {
        addCoverGeometry(cov, type);
      }
    }

    // ---------------------------------------------------------------------
    // 12. Commit instanced visual meshes & invisible raycast hitboxes
    // ---------------------------------------------------------------------
    function buildInstanced(matrices, geo, mat, surface, shadow, receive, collidable) {
      if (!matrices.length) return null;
      const im = new THREE.InstancedMesh(geo, mat, matrices.length);
      for (let i = 0; i < matrices.length; i++) im.setMatrixAt(i, matrices[i]);
      im.instanceMatrix.needsUpdate = true;
      im.castShadow = !!shadow;
      im.receiveShadow = !!receive;
      tagWorldSurface(im, surface);
      scene.add(im);
      if (collidable) collidables.push(im);
      return im;
    }

    buildInstanced(barrierMatrices, makeBarrierGeo(), new THREE.MeshLambertMaterial({
      map: Tex.concrete || null, color: 0xffffff
    }), 'rock', true, true, false);

    buildInstanced(sandbagMatrices, new THREE.BoxGeometry(0.54, 0.32, 0.46), new THREE.MeshLambertMaterial({
      map: Tex.sandbag || null, color: 0xf2e6cf
    }), 'dirt', true, true, false);

    const rockGeos = [
      makeDeformedRockGeo(0), makeDeformedRockGeo(1), makeDeformedRockGeo(2),
      makeDeformedRockGeo(3), makeDeformedRockGeo(4)
    ];
    const rockMat = new THREE.MeshLambertMaterial({ map: Tex.rock || null, color: 0xd2c4b0 });
    buildInstanced(coverRockMatrices, rockGeos[0], rockMat, 'rock', true, true, false);

    buildInstanced(poleMatrices, new THREE.CylinderGeometry(0.18, 0.22, 7.5, 7), poleWoodMat,
      'wood', true, true, false);
    buildInstanced(crossMatrices, new THREE.BoxGeometry(0.20, 0.16, 2.5), poleWoodMat,
      'wood', true, false, false);
    buildInstanced(insulatorMatrices, new THREE.CylinderGeometry(0.11, 0.11, 0.20, 6),
      new THREE.MeshLambertMaterial({ color: 0xf0ede4 }), 'rock', false, false, false);

    // All invisible hitboxes in 4 draw calls; raycastable via InstancedMesh
    const surfaceNames = ['rock', 'dirt', 'metal', 'wood'];
    for (let s = 0; s < surfaceNames.length; s++) {
      const surf = surfaceNames[s];
      const im = buildInstanced(hbBuckets[surf], hbBoxGeo, hitMat, surf, false, false, true);
      if (im) { im.visible = true; im.frustumCulled = false; }
    }

    // ---------------------------------------------------------------------
    // 13. Rocks: sniper ledge foreground + valley boulders
    // ---------------------------------------------------------------------
    const rockBuckets = [[], [], [], [], []];

    function tryPlaceRock(x, z, sx, sy, sz, allowFlat) {
      if (Math.sqrt(x * x + z * z) < 3.2) return false;
      const gy = getHeight(x, z);
      const cy = gy + sy * 0.34;
      const rad = Math.max(1.15 * Math.max(sx, sz), 1.45 * sy);
      if (nearCoverPos(x, z, rad + 0.9)) return false;
      if (nearPole(x, z, rad + 1.2)) return false;
      if (Math.abs(z - roadZ(x)) < 7.5 + rad) return false;
      if (z < -3 && z > -25 && Math.abs(x) < 60 && !allowFlat) return false;
      if (sy > 0.5 || Math.sqrt(x * x + z * z) < 25) {
        if (!losClearForSphere(x, cy, z, rad)) return false;
      }
      const yaw = rnd() * Math.PI * 2;
      const variant = Math.floor(rnd() * rockGeos.length);
      rockBuckets[variant].push(matrixAt(x, cy, z, sx, sy, sz, (rnd() - 0.5) * 0.25, yaw, (rnd() - 0.5) * 0.2));
      addSolidCircle(x, z, rad * 0.78);
      if (sy > 0.5 || Math.sqrt(x * x + z * z) < 25) {
        losCheckRocks.push({ pos: new THREE.Vector3(x, cy, z), radius: rad });
      }
      return true;
    }

    // Flat stone slabs around the sniper and along the immediate northern lip
    for (let i = 0; i < 60; i++) {
      const ang = rnd() * Math.PI * 2;
      const dist = 2.4 + rnd() * 24;
      const x = Math.cos(ang) * dist, z = Math.sin(ang) * dist;
      const flat = (z < -3 && Math.abs(x) < 60) || dist < 3.5;
      const sx = 0.5 + rnd() * (flat ? 1.3 : 2.4);
      const sy = flat ? (0.08 + rnd() * 0.09) : (0.35 + rnd() * 0.65);
      const sz = 0.45 + rnd() * (flat ? 1.1 : 2.0);
      tryPlaceRock(x, z, sx, sy, sz, flat);
    }

    // Tall crags on the flanks and behind the sniper (LOS-checked)
    for (let i = 0; i < 55; i++) {
      const x = (rnd() < 0.5 ? -1 : 1) * (26 + rnd() * 340);
      const z = -180 + rnd() * 380;
      if (z > -5 && Math.abs(x) < 45) continue;
      const s = 1.2 + rnd() * 3.4;
      tryPlaceRock(x, z, s, s * (0.9 + rnd() * 0.8), s * (0.8 + rnd() * 0.5), false);
    }

    // Valley boulders & rock ridges
    for (let i = 0; i < 230; i++) {
      const x = (rnd() - 0.5) * 2800;
      const z = -30 - rnd() * 1150;
      const s = 0.8 + rnd() * 3.6;
      tryPlaceRock(x, z, s, s * (0.55 + rnd() * 0.6), s * (0.75 + rnd() * 0.5), false);
    }

    for (let v = 0; v < rockGeos.length; v++) {
      buildInstanced(rockBuckets[v], rockGeos[v], rockMat, 'rock', true, true, true);
    }

    // A couple of small local fire spots on the ground beside the wrecks
    let smallFires = 0;
    for (let i = 0; i < wreckCenters.length && smallFires < 2; i++) {
      const w = wreckCenters[i];
      for (let k = 0; k < 2 && smallFires < 2; k++) {
        const ang = rnd() * Math.PI * 2;
        const dist = 3.6 + rnd() * 3.6;
        const fx = w.x + Math.cos(ang) * dist;
        const fz = w.z + Math.sin(ang) * dist;
        if (nearCoverPos(fx, fz, 1.6)) continue;
        wreckFireSpots.push({
          pos: new THREE.Vector3(fx, getHeight(fx, fz) + 0.25, fz),
          scale: 0.42 + rnd() * 0.35
        });
        smallFires++;
      }
    }

    // ---------------------------------------------------------------------
    // 14. Wreck debris: twisted metal plates and detached wheels
    // ---------------------------------------------------------------------
    const debrisMat = new THREE.MeshLambertMaterial({
      map: Tex.charred || Tex.rust || null, color: 0x4c4038
    });
    const wheelGeo = new THREE.CylinderGeometry(0.48, 0.48, 0.26, 10);
    const wheelMat = new THREE.MeshLambertMaterial({
      map: Tex.charred || null, color: 0x262320
    });
    for (let i = 0; i < wreckDebrisSpots.length; i++) {
      const sp = wreckDebrisSpots[i];
      const plates = 3 + Math.floor(rnd() * 4);
      for (let k = 0; k < plates; k++) {
        const ang = rnd() * Math.PI * 2;
        const dist = 2.4 + rnd() * 3.5;
        const x = sp.x + Math.cos(ang) * dist;
        const z = sp.z + Math.sin(ang) * dist;
        if (nearCoverPos(x, z, 1.1)) continue;
        const gy = getHeight(x, z);
        debrisMatrices.push(matrixAt(
          x, gy + 0.05, z,
          0.6 + rnd() * 0.9, 0.08, 0.35 + rnd() * 0.45,
          (rnd() - 0.5) * 0.3, rnd() * Math.PI, (rnd() - 0.5) * 0.35
        ));
        addSolidCircle(x, z, 0.35);
      }
      for (let k = 0; k < 2; k++) {
        const ang = rnd() * Math.PI * 2;
        const dist = 2.6 + rnd() * 3.0;
        const x = sp.x + Math.cos(ang) * dist;
        const z = sp.z + Math.sin(ang) * dist;
        if (nearCoverPos(x, z, 1.1)) continue;
        wheelMatrices.push(matrixAt(x, getHeight(x, z) + 0.14, z, 1, 1, 1,
          (rnd() - 0.5) * 0.25, rnd() * Math.PI, (rnd() - 0.5) * 0.25));
        addSolidCircle(x, z, 0.45);
      }
    }
    buildInstanced(debrisMatrices, new THREE.BoxGeometry(1, 1, 1), debrisMat,
      'metal', true, true, false);
    buildInstanced(wheelMatrices, wheelGeo, wheelMat, 'metal', true, true, false);

    // ---------------------------------------------------------------------
    // 15. Vegetation: crossed alpha-tested quads, instanced (not collidable)
    // ---------------------------------------------------------------------
    const bushMatrices = [];
    for (let i = 0; i < 620; i++) {
      const x = (rnd() - 0.5) * 3000;
      const z = -30 - rnd() * 1170;
      if (Math.abs(z - roadZ(x)) < 7.5) continue;
      if (nearCoverPos(x, z, 1.25) || nearPole(x, z, 1.1)) continue;
      const sc = 0.7 + rnd() * 0.95;
      const gy = getHeight(x, z);
      const yaw = rnd() * Math.PI;
      bushMatrices.push(matrixAt(x, gy + sc * 0.46, z, sc, sc, 1, 0, yaw, 0));
      bushMatrices.push(matrixAt(x, gy + sc * 0.46, z, sc, sc, 1, 0, yaw + Math.PI / 2, 0));
    }
    buildInstanced(bushMatrices, new THREE.PlaneGeometry(1.5, 1.5),
      new THREE.MeshLambertMaterial({
        map: Tex.bush || null, alphaTest: 0.45, side: THREE.DoubleSide, transparent: false
      }), 'dirt', false, false, false);

    const grassMatrices = [];
    for (let i = 0; i < 320; i++) {
      const x = (rnd() - 0.5) * 260;
      const z = -110 + rnd() * 165;
      if (Math.sqrt(x * x + z * z) < 3.5) continue;
      if (nearCoverPos(x, z, 0.9)) continue;
      const sc = 0.45 + rnd() * 0.45;
      const gy = getHeight(x, z);
      const yaw = rnd() * Math.PI;
      grassMatrices.push(matrixAt(x, gy + sc * 0.42, z, sc, sc, 1, 0, yaw, 0));
      grassMatrices.push(matrixAt(x, gy + sc * 0.42, z, sc, sc, 1, 0, yaw + Math.PI / 2, 0));
    }
    buildInstanced(grassMatrices, new THREE.PlaneGeometry(0.55, 0.75),
      new THREE.MeshLambertMaterial({
        map: Tex.grass || null, alphaTest: 0.4, side: THREE.DoubleSide, transparent: false
      }), 'dirt', false, false, false);

    // ---------------------------------------------------------------------
    // 16. Small decor: tire piles, crates/pallets, signal flags
    // ---------------------------------------------------------------------
    const tireGeo = new THREE.TorusGeometry(0.4, 0.16, 8, 16);
    tireGeo.rotateX(Math.PI / 2);
    const tireMat = new THREE.MeshLambertMaterial({ color: 0x232120 });
    const tirePiles = [
      { x: cpX - 6.5, z: roadZ(cpX) - 6.5 },
      { x: -420, z: roadZ(-420) - 20 },
      { x: 520, z: roadZ(520) - 21 }
    ];
    for (let p = 0; p < tirePiles.length; p++) {
      const tp = tirePiles[p];
      if (nearCoverPos(tp.x, tp.z, 1.2)) continue;
      const gy = getHeight(tp.x, tp.z);
      for (let k = 0; k < 4; k++) {
        const tire = new THREE.Mesh(tireGeo, tireMat);
        tire.position.set(tp.x + (k % 2) * 0.35, gy + 0.16 + k * 0.24, tp.z + (k > 1 ? 0.25 : 0));
        tire.rotation.set(k === 3 ? 0.8 : 0, rnd() * Math.PI, 0);
        tire.castShadow = true;
        tire.receiveShadow = true;
        tagWorldSurface(tire, 'metal');
        scene.add(tire);
      }
    }

    const crateMat = new THREE.MeshLambertMaterial({ map: Tex.wood || null, color: 0x9e815e });
    for (let i = 0; i < 8; i++) {
      const cx = [-433, -409, 48, 74, 508, 531][i % 6] + (rnd() - 0.5) * 2;
      const cz = roadZ(cx) + (i % 2 ? -27 : 31);
      if (nearCoverPos(cx, cz, 1.2)) continue;
      const gy = getHeight(cx, cz);
      const crate = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.65, 0.7), crateMat);
      crate.position.set(cx, gy + 0.325, cz);
      crate.rotation.y = rnd() * Math.PI;
      crate.castShadow = true;
      crate.receiveShadow = true;
      tagWorldSurface(crate, 'wood');
      scene.add(crate);
    }

    const flagSpots = [
      { x: cpX - 2.2, z: cpZ + 1.4, color: 0xa8382c },
      { x: cpX + 2.2, z: cpZ + 1.4, color: 0xb8a478 },
      { x: -424, z: roadZ(-424) - 25, color: 0xb8a478 },
      { x: 516, z: roadZ(516) - 25, color: 0xa8382c }
    ];
    for (let i = 0; i < flagSpots.length; i++) {
      const fs = flagSpots[i];
      if (nearCoverPos(fs.x, fs.z, 1.0)) continue;
      const gy = getHeight(fs.x, fs.z);
      const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.04, 3.2, 6), poleWoodMat);
      pole.position.set(fs.x, gy + 1.6, fs.z);
      tagWorldSurface(pole, 'wood');
      scene.add(pole);
      const cloth = new THREE.Mesh(new THREE.PlaneGeometry(0.85, 0.5),
        new THREE.MeshLambertMaterial({ color: fs.color, side: THREE.DoubleSide }));
      cloth.position.set(fs.x + 0.43, gy + 2.85, fs.z);
      scene.add(cloth);
    }

    // ---------------------------------------------------------------------
    // 17. Circling vultures high above the valley
    // ---------------------------------------------------------------------
    const birdGroup = new THREE.Group();
    const birdMat = new THREE.MeshBasicMaterial({ color: 0x2b2622 });
    const birdBodyGeo = new THREE.BoxGeometry(0.45, 0.14, 0.9);
    const birdWingGeo = new THREE.BoxGeometry(1.7, 0.05, 0.42);
    runtimeBirds = [];
    for (let i = 0; i < 6; i++) {
      const bird = new THREE.Group();
      const body = new THREE.Mesh(birdBodyGeo, birdMat);
      const lw = new THREE.Mesh(birdWingGeo, birdMat);
      const rw = new THREE.Mesh(birdWingGeo, birdMat);
      lw.position.set(-1.0, 0, 0);
      rw.position.set(1.0, 0, 0);
      bird.add(body, lw, rw);
      birdGroup.add(bird);
      runtimeBirds.push({
        obj: bird, left: lw, right: rw,
        cx: (i - 3) * 180, cz: -520 - i * 150, y: 175 + i * 11,
        radius: 70 + i * 22, speed: 0.10 + i * 0.014, phase: i * 1.1
      });
    }
    scene.add(birdGroup);

    // ---------------------------------------------------------------------
    // 18. Numeric LOS & rock self-checks
    // ---------------------------------------------------------------------
    let losBlockedCount = 0;
    for (let tx = -1000; tx <= 1000; tx += 50) {
      const bz = roadZ(tx), by = roadY(tx);
      for (let s = 2; s <= 76; s++) {
        const t = s / 80;
        const x = SNIPER_POS.x + (tx - SNIPER_POS.x) * t;
        const z = SNIPER_POS.z + (bz - SNIPER_POS.z) * t;
        const y = SNIPER_POS.y + (by - SNIPER_POS.y) * t;
        if (getHeight(x, z) > y + 0.3) losBlockedCount++;
      }
    }
    let rockBlockedCount = 0;
    for (let i = 0; i < losCheckRocks.length; i++) {
      const r = losCheckRocks[i];
      if (!losClearForSphere(r.pos.x, r.pos.y, r.pos.z, r.radius)) rockBlockedCount++;
    }
    debugChecks.losBlockedCount = losBlockedCount;
    debugChecks.rockBlockedCount = rockBlockedCount;
    debugChecks.coverCount = covers.length;

    const losOk = (losBlockedCount === 0 && rockBlockedCount === 0);
    console.info('[World] covers:', covers.length,
      'collidables:', collidables.length,
      'LOS check:', losOk,
      'debugChecks:', debugChecks);

    startAmbientFires();
  }

  function update(dt, timeSec, camera) {
    if (runtimeBirds) {
      for (let i = 0; i < runtimeBirds.length; i++) {
        const b = runtimeBirds[i];
        const ang = b.phase + timeSec * b.speed;
        b.obj.position.set(
          b.cx + Math.cos(ang) * b.radius,
          b.y + Math.sin(timeSec * 0.6 + b.phase) * 4,
          b.cz + Math.sin(ang) * b.radius
        );
        b.obj.rotation.y = -ang + Math.PI / 2;
        const flap = Math.sin(timeSec * 5.2 + b.phase) * 0.32;
        b.left.rotation.z = flap;
        b.right.rotation.z = -flap;
      }
    }
    dustTimer += dt;
    if (dustTimer > 2.4 && window.Game && Game.FX && Game.FX.dustPuff) {
      dustTimer = 0;
      const k = Math.floor(timeSec / 2.4) % 3;
      const dx = [-700, 350, 1050][k];
      const dz = [-820, -980, -700][k];
      Game.FX.dustPuff(new THREE.Vector3(dx, getHeight(dx, dz) + 1.5, dz), 3.5, 0xd8c3a0);
    }
  }

  window.Game.World = {
    SNIPER_POS: SNIPER_POS,
    LEDGE_Y: LEDGE_Y,
    ROAD_HALF_W: ROAD_HALF_W,
    roadZ: roadZ,
    roadY: roadY,
    getHeight: getHeight,
    getNormal: getNormal,
    init: init,
    update: update,
    getCoverNear: getCoverNear,
    startAmbientFires: startAmbientFires,
    stopAmbientFires: stopAmbientFires,
    collidables: collidables,
    covers: covers,
    fireHandles: fireHandles,
    wreckFireSpots: wreckFireSpots,
    debugChecks: debugChecks
  };

})();
