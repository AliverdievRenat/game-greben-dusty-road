(function () {
  'use strict';
  window.Game = window.Game || {};

  var SMOKE_COUNT = 3600;
  var FIRE_COUNT = 1600;
  var TRACER_COUNT = 32;
  var DEBRIS_COUNT = 64;
  var LIGHT_COUNT = 4;

  var sceneRef = null;
  var initialized = false;
  var viewportH = 720;
  var zoomFactor = 1;
  var uScale = 720 * 0.7;
  var rngState = 0x6D2B79F5 >>> 0;
  var windVec = new THREE.Vector3(2.5, 0, 0.8);

  function rand() {
    rngState = (rngState + 0x6D2B79F5) >>> 0;
    var t = Math.imul(rngState ^ (rngState >>> 15), rngState | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  function rr(a, b) { return a + (b - a) * rand(); }
  function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }

  function groundHeight(x, z) {
    try {
      if (window.Game && window.Game.World && typeof window.Game.World.getHeight === 'function') {
        var h = window.Game.World.getHeight(x, z);
        if (typeof h === 'number' && isFinite(h)) return h;
      }
    } catch (e) {}
    return 0;
  }
  function colorToRgb(hex) {
    var h = (hex == null ? 0xffffff : hex) >>> 0;
    return { r: ((h >> 16) & 255) / 255, g: ((h >> 8) & 255) / 255, b: (h & 255) / 255 };
  }

  var PARTICLE_VERT = [
    'attribute float aSize;',
    'attribute vec3 aColor;',
    'attribute float aAlpha;',
    'attribute float aRot;',
    'uniform float uScale;',
    'varying vec3 vColor;',
    'varying float vAlpha;',
    'varying float vRot;',
    'void main() {',
    '  vColor = aColor;',
    '  vAlpha = aAlpha;',
    '  vRot = aRot;',
    '  vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);',
    '  gl_Position = projectionMatrix * mvPosition;',
    '  gl_PointSize = clamp(aSize * uScale / max(1.0, -mvPosition.z), 0.0, 240.0);',
    '}'
  ].join('\n');

  var PARTICLE_FRAG = [
    'uniform sampler2D uMap;',
    'uniform float uBoost;',
    'varying vec3 vColor;',
    'varying float vAlpha;',
    'varying float vRot;',
    'void main() {',
    '  if (vAlpha <= 0.001) discard;',
    '  vec2 p = gl_PointCoord - vec2(0.5);',
    '  float c = cos(vRot);',
    '  float s = sin(vRot);',
    '  vec2 uv = vec2(p.x * c - p.y * s, p.x * s + p.y * c) + vec2(0.5);',
    '  if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) discard;',
    '  vec4 tex = texture2D(uMap, uv);',
    '  float a = tex.a * vAlpha;',
    '  if (a < 0.004) discard;',
    '  gl_FragColor = vec4(vColor * tex.rgb * uBoost, a);',
    '}'
  ].join('\n');

  function ParticlePool(count, blending, map, boost, renderOrder) {
    this.count = count;
    this.cursor = 0;
    this.pos = new Float32Array(count * 3);
    this.size = new Float32Array(count);
    this.color = new Float32Array(count * 3);
    this.alpha = new Float32Array(count);
    this.rot = new Float32Array(count);
    // CPU simulation state (preallocated, no allocations in update)
    this.vx = new Float32Array(count);
    this.vy = new Float32Array(count);
    this.vz = new Float32Array(count);
    this.age = new Float32Array(count);
    this.life = new Float32Array(count);
    this.size0 = new Float32Array(count);
    this.size1 = new Float32Array(count);
    this.alpha0 = new Float32Array(count);
    this.drag = new Float32Array(count);
    this.grav = new Float32Array(count);
    this.grow = new Float32Array(count);
    this.rotVel = new Float32Array(count);
    this.windMul = new Float32Array(count);
    for (var i = 0; i < count; i++) this.rot[i] = rr(0, 6.2831853);

    var geo = new THREE.BufferGeometry();
    function attr(arr, itemSize) {
      var a = new THREE.BufferAttribute(arr, itemSize);
      a.setUsage(THREE.DynamicDrawUsage);
      return a;
    }
    this.aPos = attr(this.pos, 3);
    this.aSize = attr(this.size, 1);
    this.aColor = attr(this.color, 3);
    this.aAlpha = attr(this.alpha, 1);
    this.aRot = attr(this.rot, 1);
    geo.setAttribute('position', this.aPos);
    geo.setAttribute('aSize', this.aSize);
    geo.setAttribute('aColor', this.aColor);
    geo.setAttribute('aAlpha', this.aAlpha);
    geo.setAttribute('aRot', this.aRot);
    geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, 0), 1e6);

    this.material = new THREE.ShaderMaterial({
      uniforms: {
        uMap: { value: map || null },
        uScale: { value: uScale },
        uBoost: { value: boost || 1.0 }
      },
      vertexShader: PARTICLE_VERT,
      fragmentShader: PARTICLE_FRAG,
      transparent: true,
      depthWrite: false,
      depthTest: true,
      blending: blending
    });
    this.points = new THREE.Points(geo, this.material);
    this.points.frustumCulled = false;
    this.points.renderOrder = renderOrder;
  }

  ParticlePool.prototype.setMap = function (map) {
    if (map) this.material.uniforms.uMap.value = map;
  };

  ParticlePool.prototype.spawn = function (o) {
    // Ring-buffer search for a dead slot; overwrite oldest-ish when full.
    var i = -1;
    for (var k = 0; k < 128; k++) {
      var idx = (this.cursor + k) % this.count;
      if (this.age[idx] >= this.life[idx]) { i = idx; break; }
    }
    if (i < 0) {
      for (var j = 128; j < this.count; j++) {
        var idx2 = (this.cursor + j) % this.count;
        if (this.age[idx2] >= this.life[idx2]) { i = idx2; break; }
      }
    }
    if (i < 0) i = this.cursor;
    this.cursor = (i + 1) % this.count;

    var i3 = i * 3;
    this.pos[i3] = o.x;
    this.pos[i3 + 1] = o.y;
    this.pos[i3 + 2] = o.z;
    var c = colorToRgb(o.color);
    this.color[i3] = c.r;
    this.color[i3 + 1] = c.g;
    this.color[i3 + 2] = c.b;
    this.vx[i] = o.vx || 0;
    this.vy[i] = o.vy || 0;
    this.vz[i] = o.vz || 0;
    this.age[i] = 0;
    this.life[i] = Math.max(0.02, o.life || 1);
    this.size0[i] = o.size0 != null ? o.size0 : (o.size || 1);
    this.size1[i] = o.size1 != null ? o.size1 : this.size0[i];
    this.size[i] = this.size0[i];
    this.alpha0[i] = o.alpha != null ? o.alpha : 0.7;
    this.alpha[i] = 0;
    this.rot[i] = o.rot != null ? o.rot : rr(0, 6.2831853);
    this.rotVel[i] = o.rotVel != null ? o.rotVel : rr(-0.8, 0.8);
    this.drag[i] = o.drag != null ? o.drag : 0.35;
    this.grav[i] = o.grav != null ? o.grav : 0;
    this.grow[i] = o.grow != null ? o.grow : 0;
    this.windMul[i] = o.windMul != null ? o.windMul : 0.35;
    return i;
  };

  ParticlePool.prototype.update = function (dt, wind, camPos) {
    var count = this.count;
    var p = this.pos, s = this.size, a = this.alpha, r = this.rot;
    var vx = this.vx, vy = this.vy, vz = this.vz;
    var age = this.age, life = this.life;
    var size0 = this.size0, size1 = this.size1, alpha0 = this.alpha0;
    var drag = this.drag, grav = this.grav, grow = this.grow;
    var wmul = this.windMul, rv = this.rotVel;
    var wx = wind.x, wy = wind.y, wz = wind.z;
    for (var i = 0; i < count; i++) {
      if (age[i] >= life[i]) {
        a[i] = 0; s[i] = 0;
        continue;
      }
      age[i] += dt;
      var t = age[i] / life[i];
      if (t >= 1) {
        age[i] = life[i];
        a[i] = 0; s[i] = 0;
        continue;
      }
      var i3 = i * 3;
      var d = Math.max(0, 1 - drag[i] * dt);
      vx[i] = vx[i] * d + wx * wmul[i] * dt;
      vz[i] = vz[i] * d + wz * wmul[i] * dt;
      vy[i] = vy[i] * d + (grav[i] + wy * wmul[i]) * dt;
      p[i3] += vx[i] * dt;
      p[i3 + 1] += vy[i] * dt;
      p[i3 + 2] += vz[i] * dt;
      var sz = size0[i] + (size1[i] - size0[i]) * t + grow[i] * age[i];
      s[i] = Math.max(0.01, sz);
      var fadeIn = Math.min(1, age[i] / Math.max(0.015, life[i] * 0.08));
      var fadeOut = 1 - t;
      a[i] = alpha0[i] * fadeIn * fadeOut * fadeOut;
      r[i] += rv[i] * dt;
    }
    this.aPos.needsUpdate = true;
    this.aSize.needsUpdate = true;
    this.aColor.needsUpdate = true;
    this.aAlpha.needsUpdate = true;
    this.aRot.needsUpdate = true;
  };

  ParticlePool.prototype.clear = function () {
    this.alpha.fill(0);
    this.size.fill(0);
    this.age.fill(0);
    this.life.fill(0);
    this.cursor = 0;
    this.aAlpha.needsUpdate = true;
    this.aSize.needsUpdate = true;
  };

  var smokePool = null;
  var firePool = null;
  var tracers = [];
  var debris = [];
  var tracerMesh = null;
  var debrisMesh = null;
  var lights = [];
  var fireHandles = [];
  var debrisCursor = 0;
  var tracerCursor = 0;
  var _dummyObj = new THREE.Object3D();
  var _tmpColor = new THREE.Color();
  var _dir = new THREE.Vector3();
  var _axisX = new THREE.Vector3(1, 0, 0);
  var _quat = new THREE.Quaternion();

  function init(scene) {
    if (initialized) {
      sceneRef = scene || sceneRef;
      return FX;
    }
    sceneRef = scene || null;
    var Tex = window.Game && window.Game.Tex ? window.Game.Tex : {};
    smokePool = new ParticlePool(SMOKE_COUNT, THREE.NormalBlending, Tex.softPuff || null, 1.0, 10);
    firePool = new ParticlePool(FIRE_COUNT, THREE.AdditiveBlending, Tex.glow || null, 1.45, 12);
    if (sceneRef) {
      sceneRef.add(smokePool.points);
      sceneRef.add(firePool.points);
    }

    // Tracers: 32 thin elongated additive boxes, 1 draw call.
    var tracerGeo = new THREE.BoxGeometry(1, 0.05, 0.05);
    var tracerMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      blending: THREE.AdditiveBlending,
      transparent: true,
      opacity: 0.85,
      depthWrite: false
    });
    tracerMesh = new THREE.InstancedMesh(tracerGeo, tracerMat, TRACER_COUNT);
    tracerMesh.frustumCulled = false;
    tracerMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (var i = 0; i < TRACER_COUNT; i++) {
      tracers.push({
        active: false, from: new THREE.Vector3(), to: new THREE.Vector3(),
        elapsed: 0, duration: 0.2, segLen: 14, color: 0xffcc66
      });
      _dummyObj.position.set(0, -99999, 0);
      _dummyObj.quaternion.identity();
      _dummyObj.scale.set(0.001, 0.001, 0.001);
      _dummyObj.updateMatrix();
      tracerMesh.setMatrixAt(i, _dummyObj.matrix);
      _tmpColor.setHex(0xffcc66);
      tracerMesh.setColorAt(i, _tmpColor);
    }
    tracerMesh.instanceMatrix.needsUpdate = true;
    if (tracerMesh.instanceColor) tracerMesh.instanceColor.needsUpdate = true;
    if (sceneRef) sceneRef.add(tracerMesh);

    // Debris & shell casings: 64 instanced boxes, 1 draw call.
    var debrisGeo = new THREE.BoxGeometry(1, 1, 1);
    var debrisMat = new THREE.MeshLambertMaterial({ color: 0xffffff });
    debrisMesh = new THREE.InstancedMesh(debrisGeo, debrisMat, DEBRIS_COUNT);
    debrisMesh.frustumCulled = false;
    debrisMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (var j = 0; j < DEBRIS_COUNT; j++) {
      debris.push({
        active: false, pos: new THREE.Vector3(), vel: new THREE.Vector3(),
        rot: new THREE.Euler(), rotVel: new THREE.Vector3(),
        age: 0, life: 1, sx: 0.1, sy: 0.1, sz: 0.1,
        color: 0x8b7d6b, bounce: 0.25, grav: -15
      });
      _dummyObj.position.set(0, -99999, 0);
      _dummyObj.quaternion.identity();
      _dummyObj.scale.set(0.001, 0.001, 0.001);
      _dummyObj.updateMatrix();
      debrisMesh.setMatrixAt(j, _dummyObj.matrix);
      _tmpColor.setHex(0xffffff);
      debrisMesh.setColorAt(j, _tmpColor);
    }
    debrisMesh.instanceMatrix.needsUpdate = true;
    if (debrisMesh.instanceColor) debrisMesh.instanceColor.needsUpdate = true;
    if (sceneRef) sceneRef.add(debrisMesh);

    // Shared point-light pool (max 4 active lights total)
    for (var l = 0; l < LIGHT_COUNT; l++) {
      var pl = new THREE.PointLight(0xff8833, 0, 90, 1.6);
      pl.position.set(0, -99999, 0);
      if (sceneRef) sceneRef.add(pl);
      lights.push({
        light: pl, flashLife: 0, maxLife: 0, peak: 0,
        flashColor: 0xffaa44, flashDist: 90
      });
    }

    initialized = true;
    applyScale();
    return FX;
  }

  function applyScale() {
    uScale = viewportH * 0.7 * zoomFactor;
    if (smokePool) smokePool.material.uniforms.uScale.value = uScale;
    if (firePool) firePool.material.uniforms.uScale.value = uScale;
  }
  function setViewportHeight(h) {
    if (typeof h === 'number' && isFinite(h) && h > 0) viewportH = h;
    applyScale();
  }
  function setZoomFactor(f) {
    if (typeof f === 'number' && isFinite(f) && f > 0) zoomFactor = f;
    applyScale();
  }
  function setWind(vec3) {
    if (vec3 && typeof vec3.x === 'number') windVec.copy(vec3);
  }
  function refreshTextures() {
    var Tex = window.Game && window.Game.Tex ? window.Game.Tex : {};
    if (smokePool && Tex.softPuff) smokePool.setMap(Tex.softPuff);
    if (firePool && Tex.glow) firePool.setMap(Tex.glow);
  }

  function requestFlash(pos, colorHex, peak, life, distance) {
    if (!lights.length) return;
    var slot = null;
    var minLife = Infinity;
    for (var i = 0; i < lights.length; i++) {
      if (lights[i].flashLife <= 0) { slot = lights[i]; break; }
      if (lights[i].flashLife < minLife) { minLife = lights[i].flashLife; slot = lights[i]; }
    }
    if (!slot) return;
    slot.light.position.copy(pos);
    slot.light.color.setHex(colorHex || 0xffaa44);
    slot.flashDist = distance || 90;
    slot.peak = peak || 3;
    slot.life = Math.max(0.04, life || 0.12);
    slot.maxLife = slot.life;
    slot.flashLife = slot.life;
    slot.light.distance = slot.flashDist;
    slot.light.intensity = slot.peak;
  }

  function spawnDebris(o) {
    if (!initialized) return;
    var d = null;
    for (var k = 0; k < DEBRIS_COUNT; k++) {
      var cand = debris[(debrisCursor + k) % DEBRIS_COUNT];
      if (!cand.active) { d = cand; debrisCursor = (debrisCursor + k + 1) % DEBRIS_COUNT; break; }
    }
    if (!d) { d = debris[debrisCursor]; debrisCursor = (debrisCursor + 1) % DEBRIS_COUNT; }
    initDebris(d, o);
  }
  function initDebris(d, o) {
    d.active = true;
    d.pos.set(o.x, o.y, o.z);
    d.vel.set(o.vx || 0, o.vy || 0, o.vz || 0);
    d.rot.set(rr(0, 6.28), rr(0, 6.28), rr(0, 6.28));
    d.rotVel.set(rr(-8, 8), rr(-8, 8), rr(-8, 8));
    d.age = 0;
    d.life = o.life || rr(1.0, 2.1);
    d.sx = o.sx || rr(0.08, 0.22);
    d.sy = o.sy || rr(0.06, 0.16);
    d.sz = o.sz || rr(0.08, 0.22);
    d.color = o.color != null ? o.color : 0x8b7d6b;
    d.bounce = o.bounce != null ? o.bounce : 0.28;
    d.grav = o.grav != null ? o.grav : -15;
  }

  function spawnTracer(from, to, duration, colorHex) {
    if (!initialized) return;
    var t = null;
    for (var k = 0; k < TRACER_COUNT; k++) {
      var cand = tracers[(tracerCursor + k) % TRACER_COUNT];
      if (!cand.active) { t = cand; tracerCursor = (tracerCursor + k + 1) % TRACER_COUNT; break; }
    }
    if (!t) { t = tracers[tracerCursor]; tracerCursor = (tracerCursor + 1) % TRACER_COUNT; }
    t.active = true;
    t.from.copy(from);
    t.to.copy(to);
    t.duration = Math.max(0.02, duration || 0.12);
    t.elapsed = 0;
    var dist = t.from.distanceTo(t.to);
    t.segLen = Math.min(18, Math.max(3, dist * 0.25));
    t.color = colorHex != null ? colorHex : 0xffcc66;
  }

  function update(dt, windVecArg, camPos) {
    if (!initialized) return;
    dt = clamp(dt || 0, 0, 0.1);
    if (windVecArg && typeof windVecArg.x === 'number') windVec.copy(windVecArg);
    refreshTextures();
    var cam = camPos || (sceneRef && sceneRef.userData && sceneRef.userData.camera) || null;
    updateFireEmitters(dt, cam);
    smokePool.update(dt, windVec, cam);
    firePool.update(dt, windVec, cam);
    updateTracers(dt);
    updateDebris(dt);
    updateLights(dt, cam);
  }

  function updateTracers(dt) {
    for (var i = 0; i < TRACER_COUNT; i++) {
      var t = tracers[i];
      if (!t.active) {
        _dummyObj.position.set(0, -99999, 0);
        _dummyObj.quaternion.identity();
        _dummyObj.scale.set(0.001, 0.001, 0.001);
        _dummyObj.updateMatrix();
        tracerMesh.setMatrixAt(i, _dummyObj.matrix);
        continue;
      }
      t.elapsed += dt;
      if (t.elapsed >= t.duration) {
        t.active = false;
        _dummyObj.position.set(0, -99999, 0);
        _dummyObj.quaternion.identity();
        _dummyObj.scale.set(0.001, 0.001, 0.001);
        _dummyObj.updateMatrix();
        tracerMesh.setMatrixAt(i, _dummyObj.matrix);
        continue;
      }
      var progress = t.elapsed / t.duration;
      _dir.subVectors(t.to, t.from);
      var totalLen = _dir.length();
      if (totalLen < 0.001) { t.active = false; continue; }
      _dir.multiplyScalar(1 / totalLen);
      _quat.setFromUnitVectors(_axisX, _dir);
      var seg = Math.min(t.segLen, Math.max(0.5, totalLen));
      var headDist = progress * (totalLen + seg);
      var centerDist = clamp(headDist - seg * 0.5, 0, totalLen);
      _dummyObj.position.copy(t.from).addScaledVector(_dir, centerDist);
      _dummyObj.quaternion.copy(_quat);
      var fade = 1 - progress * progress;
      _dummyObj.scale.set(seg, 0.65 + fade * 0.55, 0.65 + fade * 0.55);
      _dummyObj.updateMatrix();
      tracerMesh.setMatrixAt(i, _dummyObj.matrix);
      _tmpColor.setHex(t.color).multiplyScalar(0.4 + fade * 0.6);
      tracerMesh.setColorAt(i, _tmpColor);
    }
    tracerMesh.instanceMatrix.needsUpdate = true;
    if (tracerMesh.instanceColor) tracerMesh.instanceColor.needsUpdate = true;
  }

  function updateDebris(dt) {
    for (var i = 0; i < DEBRIS_COUNT; i++) {
      var d = debris[i];
      if (!d.active) {
        _dummyObj.position.set(0, -99999, 0);
        _dummyObj.quaternion.identity();
        _dummyObj.scale.set(0.001, 0.001, 0.001);
        _dummyObj.updateMatrix();
        debrisMesh.setMatrixAt(i, _dummyObj.matrix);
        continue;
      }
      d.age += dt;
      if (d.age >= d.life) {
        d.active = false;
        _dummyObj.position.set(0, -99999, 0);
        _dummyObj.quaternion.identity();
        _dummyObj.scale.set(0.001, 0.001, 0.001);
        _dummyObj.updateMatrix();
        debrisMesh.setMatrixAt(i, _dummyObj.matrix);
        continue;
      }
      d.vel.y += d.grav * dt;
      d.pos.addScaledVector(d.vel, dt);
      var gh = groundHeight(d.pos.x, d.pos.z) + 0.05;
      if (d.pos.y < gh) {
        d.pos.y = gh;
        d.vel.y = Math.abs(d.vel.y) * d.bounce;
        d.vel.x *= 0.62;
        d.vel.z *= 0.62;
        d.rotVel.multiplyScalar(0.55);
      }
      d.rot.x += d.rotVel.x * dt;
      d.rot.y += d.rotVel.y * dt;
      d.rot.z += d.rotVel.z * dt;
      var fade = clamp((d.life - d.age) / Math.min(0.35, d.life * 0.3), 0, 1);
      _dummyObj.position.copy(d.pos);
      _dummyObj.rotation.copy(d.rot);
      _dummyObj.scale.set(d.sx * fade, d.sy * fade, d.sz * fade);
      _dummyObj.updateMatrix();
      debrisMesh.setMatrixAt(i, _dummyObj.matrix);
      _tmpColor.setHex(d.color);
      debrisMesh.setColorAt(i, _tmpColor);
    }
    debrisMesh.instanceMatrix.needsUpdate = true;
    if (debrisMesh.instanceColor) debrisMesh.instanceColor.needsUpdate = true;
  }

  var SMOKE_COLORS = [0x1b1b1b, 0x202020, 0x262626, 0x2d2d2d, 0x303030];
  var FIRE_COLORS = [0xffeeb4, 0xffcf70, 0xffa23a, 0xf06b1c];
  var _flickerClock = 0;

  function spawnEmitterSmoke(h) {
    var p = h.pos;
    var sc = h.scale;
    var rad = 1.6 * sc;
    // Dense black smoke column, 4-6.5 m start growing to 18-30 m, rising 70-130 m.
    var col = SMOKE_COLORS[(rand() * SMOKE_COLORS.length) | 0];
    smokePool.spawn({
      x: p.x + rr(-rad, rad), y: p.y + rr(0.3, 1.4) * sc, z: p.z + rr(-rad, rad),
      vx: rr(-0.5, 0.5), vy: (5.5 + rand() * 4.5) * Math.min(1.7, sc), vz: rr(-0.5, 0.5),
      color: col, life: rr(8.0, 13.5),
      size0: rr(4.0, 6.5) * sc, size1: rr(18, 30) * sc,
      alpha: 0.85, drag: 0.05, grav: 0.55, grow: 0.32, windMul: 0.75
    });
  }
  function spawnEmitterFire(h) {
    var p = h.pos;
    var sc = h.scale;
    var fi = (rand() * FIRE_COLORS.length) | 0;
    firePool.spawn({
      x: p.x + rr(-1.1, 1.1) * sc, y: p.y + rr(0, 0.7) * sc, z: p.z + rr(-1.1, 1.1) * sc,
      vx: rr(-0.35, 0.35), vy: rr(1.6, 3.4) * sc, vz: rr(-0.35, 0.35),
      color: FIRE_COLORS[fi], life: rr(0.45, 0.95),
      size0: rr(2.0, 3.8) * sc, size1: rr(3.0, 5.2) * sc,
      alpha: 0.95, drag: 0.55, grav: 1.8, windMul: 0.2
    });
  }

  function updateFireEmitters(dt, camPos) {
    _flickerClock += dt;
    for (var i = 0; i < fireHandles.length; i++) {
      var h = fireHandles[i];
      if (!h.active) continue;
      var lod = 1, fireLod = 1;
      if (camPos) {
        var dx = h.pos.x - camPos.x, dz = h.pos.z - camPos.z;
        if (dx * dx + dz * dz > 1800 * 1800) { lod = 0.55; fireLod = 0.3; }
      }
      var smokeRate = (h.scale > 1.5 ? 13 : 9.5) * lod;
      var fireRate = 11 * fireLod;
      h.smokeAcc += dt * smokeRate;
      h.fireAcc += dt * fireRate;
      var sGuard = 0, fGuard = 0;
      while (h.smokeAcc >= 1 && sGuard++ < 6) {
        h.smokeAcc -= 1;
        spawnEmitterSmoke(h);
      }
      while (h.fireAcc >= 1 && fGuard++ < 6) {
        h.fireAcc -= 1;
        spawnEmitterFire(h);
      }
      h.intensity = h.scale * (0.85 + 0.15 * Math.sin(_flickerClock * 9.3 + h.seed));
    }
  }

  function updateLights(dt, camPos) {
    var free = [];
    for (var i = 0; i < lights.length; i++) {
      var L = lights[i];
      if (L.flashLife > 0) {
        L.flashLife -= dt;
        if (L.flashLife <= 0) {
          L.flashLife = 0;
          L.light.intensity = 0;
          free.push(L);
        } else {
          var k = L.flashLife / L.maxLife;
          L.light.intensity = L.peak * k * k;
        }
      } else {
        L.light.intensity = 0;
        free.push(L);
      }
    }
    if (!free.length) return;
    var cx = camPos ? camPos.x : 0, cz = camPos ? camPos.z : 0;
    // Assign up to 3 nearest active fires to remaining light slots.
    var chosen = [];
    for (var f = 0; f < fireHandles.length; f++) {
      var h = fireHandles[f];
      if (!h.active || h.scale <= 0.05) continue;
      var dx = h.pos.x - cx, dz = h.pos.z - cz;
      var d2 = dx * dx + dz * dz;
      var worst = -1, worstD2 = -1;
      for (var c = 0; c < chosen.length; c++) {
        if (chosen[c].d2 > worstD2) { worstD2 = chosen[c].d2; worst = c; }
      }
      if (chosen.length < Math.min(3, free.length)) {
        chosen.push({ h: h, d2: d2 });
      } else if (d2 < worstD2) {
        chosen[worst] = { h: h, d2: d2 };
      }
    }
    for (var s = 0; s < chosen.length && s < free.length; s++) {
      var fh = chosen[s].h;
      var slot = free[s];
      var flick = 0.82 + 0.18 * Math.sin(_flickerClock * 11.7 + fh.seed) +
        0.08 * Math.sin(_flickerClock * 23.1 + fh.seed * 2.3);
      slot.light.position.set(fh.pos.x, fh.pos.y + 1.2 * fh.scale, fh.pos.z);
      slot.light.color.setHex(0xff7722);
      slot.light.distance = 55 * clamp(fh.scale, 0.6, 2.2);
      slot.light.intensity = Math.max(0, 2.5 * fh.scale * flick);
    }
  }

  // ---------------------------------------------------------------------------
  // Public effect API
  // ---------------------------------------------------------------------------
  function muzzleFlash(pos, scale) {
    if (!initialized || !pos) return;
    scale = scale || 1.0;
    firePool.spawn({
      x: pos.x, y: pos.y, z: pos.z,
      color: 0xfff0c0, life: 0.055,
      size0: 1.8 * scale, size1: 3.8 * scale,
      alpha: 1.0, drag: 1.0, windMul: 0
    });
    firePool.spawn({
      x: pos.x, y: pos.y, z: pos.z,
      color: 0xffb44d, life: 0.075,
      size0: 2.4 * scale, size1: 4.6 * scale,
      alpha: 0.9, drag: 1.0, windMul: 0
    });
    for (var i = 0; i < 4; i++) {
      smokePool.spawn({
        x: pos.x + rr(-0.25, 0.25), y: pos.y + rr(-0.15, 0.2), z: pos.z + rr(-0.25, 0.25),
        vx: rr(-1.2, 1.2), vy: rr(0.4, 1.8), vz: rr(-1.2, 1.2),
        color: 0xbcb4a4, life: rr(0.45, 0.95),
        size0: 0.7 * scale, size1: 2.4 * scale,
        alpha: 0.42, drag: 1.2, windMul: 0.5
      });
    }
    requestFlash(pos, 0xffbb66, 2.2 * scale, 0.07, 22 * scale);
  }

  function tracer(from, to, duration, colorHex) {
    if (!initialized || !from || !to) return;
    spawnTracer(from, to, duration, colorHex);
  }

  function impactDirt(pos, normal) {
    if (!initialized || !pos) return;
    var nx = normal ? normal.x : 0, ny = normal ? normal.y : 1, nz = normal ? normal.z : 0;
    for (var i = 0; i < 8; i++) {
      smokePool.spawn({
        x: pos.x + rr(-0.35, 0.35), y: pos.y + rr(0, 0.35), z: pos.z + rr(-0.35, 0.35),
        vx: rr(-2.2, 2.2) + nx * 1.5, vy: rr(0.8, 3.2) + ny * 1.5, vz: rr(-2.2, 2.2) + nz * 1.5,
        color: (i % 3 === 0) ? 0x9b7f5c : 0xc2a981, life: rr(0.7, 1.5),
        size0: rr(0.6, 1.3), size1: rr(2.2, 3.6),
        alpha: 0.62, drag: 0.9, grav: -0.4, windMul: 0.5
      });
    }
    for (var j = 0; j < 5; j++) {
      spawnDebris({
        x: pos.x, y: pos.y + 0.1, z: pos.z,
        vx: rr(-3.5, 3.5) + nx * 2, vy: rr(2, 6), vz: rr(-3.5, 3.5) + nz * 2,
        sx: rr(0.06, 0.16), sy: rr(0.05, 0.12), sz: rr(0.06, 0.16),
        color: 0x9b7f5c, life: rr(0.9, 1.8)
      });
    }
  }

  function impactRock(pos, normal) {
    if (!initialized || !pos) return;
    var nx = normal ? normal.x : 0, ny = normal ? normal.y : 1, nz = normal ? normal.z : 0;
    for (var i = 0; i < 7; i++) {
      smokePool.spawn({
        x: pos.x + rr(-0.25, 0.25), y: pos.y + rr(0, 0.3), z: pos.z + rr(-0.25, 0.25),
        vx: rr(-2.5, 2.5) + nx * 2, vy: rr(0.6, 2.6) + ny * 1.6, vz: rr(-2.5, 2.5) + nz * 2,
        color: 0xa89d8e, life: rr(0.5, 1.1),
        size0: rr(0.45, 0.9), size1: rr(1.6, 2.8),
        alpha: 0.58, drag: 1.0, grav: -0.6, windMul: 0.5
      });
    }
    for (var k = 0; k < 7; k++) {
      firePool.spawn({
        x: pos.x, y: pos.y + 0.05, z: pos.z,
        vx: rr(-5, 5) + nx * 3, vy: rr(1, 5) + ny * 2, vz: rr(-5, 5) + nz * 3,
        color: 0xffd070, life: rr(0.08, 0.22),
        size0: 0.18, size1: 0.08, alpha: 1.0, drag: 0.5, grav: -16, windMul: 0.1
      });
    }
    for (var j = 0; j < 6; j++) {
      spawnDebris({
        x: pos.x, y: pos.y + 0.08, z: pos.z,
        vx: rr(-5, 5) + nx * 2, vy: rr(2, 7), vz: rr(-5, 5) + nz * 2,
        sx: rr(0.06, 0.18), sy: rr(0.05, 0.14), sz: rr(0.06, 0.18),
        color: 0x8b7d6b, life: rr(0.9, 1.9)
      });
    }
  }

  function impactMetal(pos) {
    if (!initialized || !pos) return;
    for (var i = 0; i < 14; i++) {
      firePool.spawn({
        x: pos.x, y: pos.y + 0.05, z: pos.z,
        vx: rr(-7, 7), vy: rr(1.5, 7), vz: rr(-7, 7),
        color: (i % 3 === 0) ? 0xfff2c0 : 0xffa63d,
        life: rr(0.10, 0.30), size0: 0.22, size1: 0.07,
        alpha: 1.0, drag: 0.35, grav: -18, windMul: 0.1
      });
    }
    for (var s = 0; s < 4; s++) {
      smokePool.spawn({
        x: pos.x + rr(-0.2, 0.2), y: pos.y + rr(0, 0.25), z: pos.z + rr(-0.2, 0.2),
        vx: rr(-1, 1), vy: rr(0.8, 2), vz: rr(-1, 1),
        color: 0x807d78, life: rr(0.45, 0.9),
        size0: 0.5, size1: 1.8, alpha: 0.45, drag: 0.8, windMul: 0.4
      });
    }
    requestFlash(pos, 0xffd28a, 1.5, 0.055, 16);
  }

  function impactBlood(pos) {
    if (!initialized || !pos) return;
    for (var i = 0; i < 5; i++) {
      smokePool.spawn({
        x: pos.x + rr(-0.25, 0.25), y: pos.y + rr(-0.1, 0.2), z: pos.z + rr(-0.25, 0.25),
        vx: rr(-0.8, 0.8), vy: rr(0.1, 0.9), vz: rr(-0.8, 0.8),
        color: 0x6e1512, life: rr(0.45, 0.65),
        size0: rr(1.6, 2.2), size1: rr(2.6, 3.8),
        alpha: 0.65, drag: 1.4, grav: -1.2, windMul: 0.25
      });
    }
    smokePool.spawn({
      x: pos.x + rr(-0.4, 0.4), y: pos.y - 0.1, z: pos.z + rr(-0.4, 0.4),
      vx: rr(-0.6, 0.6), vy: rr(0.2, 0.8), vz: rr(-0.6, 0.6),
      color: 0xc2a981, life: 0.5, size0: 0.7, size1: 1.6,
      alpha: 0.28, drag: 1.2, windMul: 0.4
    });
  }

  function explosion(pos, scale) {
    if (!initialized || !pos) return;
    scale = scale || 1.0;
    var sc = clamp(scale, 0.4, 3.0);
    requestFlash(pos, 0xffaa44, 6.5 * sc, 0.22, 130 * sc);
    // Fireball: 45 bright rising fire spheres
    for (var i = 0; i < 45; i++) {
      var fi = (rand() * FIRE_COLORS.length) | 0;
      firePool.spawn({
        x: pos.x + rr(-3, 3) * sc, y: pos.y + rr(0, 3.5) * sc, z: pos.z + rr(-3, 3) * sc,
        vx: rr(-8, 8) * sc, vy: rr(3, 13) * sc, vz: rr(-8, 8) * sc,
        color: FIRE_COLORS[fi], life: rr(0.5, 1.5),
        size0: rr(4, 8) * sc, size1: rr(10, 22) * sc,
        alpha: 0.95, drag: 0.8, grav: -2.5, windMul: 0.35
      });
    }
    // Thick black smoke rising 80-140 m, living 8-16 s
    for (var k = 0; k < 75; k++) {
      smokePool.spawn({
        x: pos.x + rr(-4, 4) * sc, y: pos.y + rr(1, 6) * sc, z: pos.z + rr(-4, 4) * sc,
        vx: rr(-5, 5) * sc, vy: rr(7, 16) * Math.min(1.6, sc), vz: rr(-5, 5) * sc,
        color: SMOKE_COLORS[(rand() * SMOKE_COLORS.length) | 0],
        life: rr(8, 16),
        size0: rr(5, 9) * sc, size1: rr(20, 34) * sc,
        alpha: 0.85, drag: 0.10, grav: 0.65, grow: 0.25, windMul: 0.75
      });
    }
    // Low radial dust shockwave
    for (var d = 0; d < 26; d++) {
      var ang = (d / 26) * Math.PI * 2 + rr(-0.2, 0.2);
      var spd = rr(10, 24) * sc;
      smokePool.spawn({
        x: pos.x + Math.cos(ang) * 2 * sc, y: pos.y + rr(0.2, 1.5) * sc, z: pos.z + Math.sin(ang) * 2 * sc,
        vx: Math.cos(ang) * spd, vy: rr(0.5, 2.5), vz: Math.sin(ang) * spd,
        color: 0xc9b08a, life: rr(1.8, 3.6),
        size0: 2.0 * sc, size1: 8.0 * sc,
        alpha: 0.55, drag: 1.3, grav: -0.2, windMul: 0.4
      });
    }
    // Burning debris chunks
    for (var b = 0; b < 20; b++) {
      spawnDebris({
        x: pos.x + rr(-1, 1) * sc, y: pos.y + rr(0.5, 2) * sc, z: pos.z + rr(-1, 1) * sc,
        vx: rr(-12, 12) * sc, vy: rr(5, 16) * sc, vz: rr(-12, 12) * sc,
        sx: rr(0.10, 0.32) * sc, sy: rr(0.06, 0.18) * sc, sz: rr(0.10, 0.28) * sc,
        color: (b % 3 === 0) ? 0x3a2f26 : 0x6b5c4a, life: rr(1.2, 2.6), grav: -17
      });
    }
  }

  function addFire(pos, scale) {
    if (!initialized || !pos) return null;
    scale = scale != null && isFinite(scale) ? clamp(scale, 0.2, 4.0) : 1.0;
    var livePos = pos.clone ? pos.clone() : new THREE.Vector3(pos.x, pos.y, pos.z);
    var handle = {
      pos: livePos,
      scale: scale,
      active: true,
      intensity: scale,
      smokeAcc: 0,
      fireAcc: 0,
      seed: rr(0, 100),
      stop: function () {
        this.active = false;
        this.intensity = 0;
      }
    };
    fireHandles.push(handle);
    // Initial dense base puffs so the column has no gap at the source.
    for (var i = 0; i < 4; i++) {
      spawnEmitterSmoke(handle);
      spawnEmitterFire(handle);
    }
    return handle;
  }

  function dustPuff(pos, scale, colorHex) {
    if (!initialized || !pos) return;
    scale = scale || 1.0;
    var col = colorHex != null ? colorHex : 0xd2b992;
    for (var i = 0; i < 4; i++) {
      smokePool.spawn({
        x: pos.x + rr(-0.6, 0.6) * scale, y: pos.y + rr(0, 0.5) * scale, z: pos.z + rr(-0.6, 0.6) * scale,
        vx: rr(-1.2, 1.2) * scale, vy: rr(0.3, 1.4) * scale, vz: rr(-1.2, 1.2) * scale,
        color: col, life: rr(1.0, 2.0),
        size0: rr(1.0, 2.0) * scale, size1: rr(3.5, 6.0) * scale,
        alpha: 0.42, drag: 1.0, grav: -0.15, windMul: 0.6
      });
    }
  }

  function shellCasing(pos, velVec) {
    if (!initialized || !pos) return;
    spawnDebris({
      x: pos.x, y: pos.y, z: pos.z,
      vx: velVec ? velVec.x : rr(-1, 1),
      vy: velVec ? velVec.y : rr(1, 2),
      vz: velVec ? velVec.z : rr(-1, 1),
      sx: 0.035, sy: 0.035, sz: 0.11,
      color: 0xd4ad45, life: rr(1.4, 2.4), bounce: 0.45, grav: -14
    });
  }

  function reset() {
    fireHandles.length = 0;
    if (smokePool) smokePool.clear();
    if (firePool) firePool.clear();
    for (var i = 0; i < TRACER_COUNT; i++) {
      tracers[i].active = false;
      if (tracerMesh) {
        _dummyObj.position.set(0, -99999, 0);
        _dummyObj.quaternion.identity();
        _dummyObj.scale.set(0.001, 0.001, 0.001);
        _dummyObj.updateMatrix();
        tracerMesh.setMatrixAt(i, _dummyObj.matrix);
      }
    }
    if (tracerMesh) {
      tracerMesh.instanceMatrix.needsUpdate = true;
      if (tracerMesh.instanceColor) tracerMesh.instanceColor.needsUpdate = true;
    }
    for (var j = 0; j < DEBRIS_COUNT; j++) {
      debris[j].active = false;
      if (debrisMesh) {
        _dummyObj.position.set(0, -99999, 0);
        _dummyObj.quaternion.identity();
        _dummyObj.scale.set(0.001, 0.001, 0.001);
        _dummyObj.updateMatrix();
        debrisMesh.setMatrixAt(j, _dummyObj.matrix);
      }
    }
    if (debrisMesh) debrisMesh.instanceMatrix.needsUpdate = true;
    for (var l = 0; l < lights.length; l++) {
      lights[l].flashLife = 0;
      lights[l].light.intensity = 0;
    }
  }

  var FX = {
    smokePoints: null,
    firePoints: null,
    init: init,
    update: update,
    muzzleFlash: muzzleFlash,
    tracer: tracer,
    impactDirt: impactDirt,
    impactRock: impactRock,
    impactMetal: impactMetal,
    impactBlood: impactBlood,
    explosion: explosion,
    addFire: addFire,
    dustPuff: dustPuff,
    shellCasing: shellCasing,
    reset: reset,
    setZoomFactor: setZoomFactor,
    setViewportHeight: setViewportHeight,
    setWind: setWind
  };

  window.Game.FX = FX;
})();
