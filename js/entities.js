(function () {
  'use strict';
  window.Game = window.Game || {};

  // ---------------------------------------------------------------------------
  // Constants & shared scratch vectors
  // ---------------------------------------------------------------------------
  const ESCAPE_X = 1250;
  const DISMOUNT_X = 1150;
  const CONVOY_START_XS = [-680, -530, -395, -255, -115, 55, 230];
  const CONVOY_LANES = [1.9, 1.9, -1.9, 1.9, 1.9, -1.9, 1.9];
  const CONVOY_TYPES = ['cargo', 'technical', 'cargo', 'cargo', 'technical', 'cargo', 'technical'];
  const TRUCK_COLORS = [0x8a563b, 0x4f6d70, 0x6c6a50, 0x935843, 0x7c7162, 0xa68d66, 0x3f556b];
  const BASE_SPEEDS = { easy: 4.4, normal: 5.4, hard: 6.5 };
  const DIFF_PARAMS = {
    easy:   { aim: 1.45, pause: 1.8, accuracy: 0.55, react: 1.4, burst: 0.8, speed: 0.9 },
    normal: { aim: 1.0,  pause: 1.0, accuracy: 1.0,  react: 1.0, burst: 1.0, speed: 1.0 },
    hard:   { aim: 0.7,  pause: 0.72, accuracy: 1.35, react: 0.7, burst: 1.25, speed: 1.1 }
  };

  const _v1 = new THREE.Vector3();
  const _v2 = new THREE.Vector3();
  const _v3 = new THREE.Vector3();
  const _v4 = new THREE.Vector3();
  const _v5 = new THREE.Vector3();
  const _losRay = new THREE.Raycaster();
  const _fallbackSniper = new THREE.Vector3(0, 81.35, 0);

  // ---------------------------------------------------------------------------
  // Module state
  // ---------------------------------------------------------------------------
  let scene = null;
  let hooks = null;
  let difficulty = 'normal';
  let diff = DIFF_PARAMS.normal;

  const enemies = [];
  const trucks = [];
  let remaining = 0;
  let totalTarget = 0;
  let killedCount = 0;
  let convoyProgress = 0;
  let escapeWarning = false;
  let convoyEscaped = false;
  let lastConvoyHalted = false;

  let startLeadX = CONVOY_START_XS[CONVOY_START_XS.length - 1];
  let frozenLeadX = null;
  let nextEnemyId = 1;
  let nextCoverId = 90000;
  let _shootables = [];
  let _shootablesDirty = true;
  let _ownedFires = [];
  let _soundBudget = 12;
  let _globalCalmTimer = 0;
  let _activeShooters = 0;
  let _animClock = 0;

  // ---------------------------------------------------------------------------
  // Small utility helpers (all external calls protected)
  // ---------------------------------------------------------------------------
  function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }
  function lerp(a, b, t) { return a + (b - a) * t; }
  function rand(a, b) { return a + Math.random() * (b - a); }
  function angDiff(a, b) {
    let d = a - b;
    while (d > Math.PI) d -= Math.PI * 2;
    while (d < -Math.PI) d += Math.PI * 2;
    return d;
  }
  function smoothApproach(cur, target, rate, dt) {
    const d = target - cur;
    const step = rate * dt;
    if (Math.abs(d) <= step) return target;
    return cur + Math.sign(d) * step;
  }
  function sniperPos() {
    return (window.Game && Game.World && Game.World.SNIPER_POS) || _fallbackSniper;
  }
  function groundHeight(x, z) {
    if (window.Game && Game.World && typeof Game.World.getHeight === 'function') {
      return Game.World.getHeight(x, z);
    }
    if (window.Game && Game.World && typeof Game.World.roadY === 'function') {
      return Game.World.roadY(x);
    }
    return 3;
  }
  function roadCenterZ(x) {
    if (window.Game && Game.World && typeof Game.World.roadZ === 'function') {
      return Game.World.roadZ(x);
    }
    return -340 + 38 * Math.sin(x * 0.0028) + 22 * Math.sin(x * 0.0065 + 1.3);
  }
  function coversArray() {
    return (window.Game && Game.World && Game.World.covers) || null;
  }
  function collidablesArray() {
    return (window.Game && Game.World && Game.World.collidables) || null;
  }
  function safeFX(name) {
    if (window.Game && Game.FX && typeof Game.FX[name] === 'function') {
      return Game.FX[name].apply(Game.FX, Array.prototype.slice.call(arguments, 1));
    }
    return null;
  }
  function safeAudio(name) {
    if (window.Game && Game.AudioSys && typeof Game.AudioSys[name] === 'function') {
      return Game.AudioSys[name].apply(Game.AudioSys, Array.prototype.slice.call(arguments, 1));
    }
    return null;
  }
  function safeHook(name) {
    if (hooks && typeof hooks[name] === 'function') {
      return hooks[name].apply(null, Array.prototype.slice.call(arguments, 1));
    }
    return null;
  }
  function animate(rig, pose, timeSec, aimWorld) {
    if (!rig) return;
    if (window.Game && Game.Models && typeof Game.Models.animateSoldier === 'function') {
      Game.Models.animateSoldier(rig, pose, timeSec, aimWorld || null);
    }
  }
  function getMuzzleWorld(rig, out) {
    if (window.Game && Game.Models && typeof Game.Models.getMuzzleWorld === 'function') {
      return Game.Models.getMuzzleWorld(rig, out);
    }
    if (rig && rig.parts && rig.parts.muzzle) {
      rig.group.updateMatrixWorld(true);
      return rig.parts.muzzle.getWorldPosition(out);
    }
    return out.copy(rig ? rig.group.position : sniperPos());
  }
  function addToScene(obj) { if (scene && obj) scene.add(obj); }
  function removeFromScene(obj) {
    if (obj && obj.parent) obj.parent.remove(obj);
    else if (scene && obj) scene.remove(obj);
  }
  function markShootablesDirty() { _shootablesDirty = true; }
  function stopOwnedFire(handle) {
    if (!handle) return;
    if (typeof handle.stop === 'function') handle.stop();
    handle.active = false;
    const i = _ownedFires.indexOf(handle);
    if (i >= 0) _ownedFires.splice(i, 1);
  }
  function addOwnedFire(pos, scale) {
    const h = safeFX('addFire', pos, scale);
    if (h) {
      _ownedFires.push(h);
      return h;
    }
    return null;
  }

  // ---------------------------------------------------------------------------
  // Mission lifecycle / cleanup
  // ---------------------------------------------------------------------------
  function clearMission() {
    let i;
    for (i = 0; i < enemies.length; i++) {
      const e = enemies[i];
      if (e && e.group) removeFromScene(e.group);
      if (e && e.cover && e.cover.occupiedBy === e.id) e.cover.occupiedBy = null;
    }
    for (i = 0; i < trucks.length; i++) {
      const tr = trucks[i];
      if (tr && tr.fireHandle) stopOwnedFire(tr.fireHandle);
      if (tr && tr.engineFireHandle) stopOwnedFire(tr.engineFireHandle);
      if (tr && tr.group) removeFromScene(tr.group);
    }
    for (i = _ownedFires.length - 1; i >= 0; i--) stopOwnedFire(_ownedFires[i]);
    _ownedFires = [];

    const cs = coversArray();
    if (cs) {
      for (i = cs.length - 1; i >= 0; i--) {
        if (cs[i] && cs[i].dynamic === true) cs.splice(i, 1);
      }
      for (i = 0; i < cs.length; i++) cs[i].occupiedBy = null;
    }

    enemies.length = 0;
    trucks.length = 0;
    remaining = 0;
    totalTarget = 0;
    killedCount = 0;
    convoyProgress = 0;
    escapeWarning = false;
    convoyEscaped = false;
    lastConvoyHalted = false;
    frozenLeadX = null;
    _soundBudget = 12;
    _globalCalmTimer = 0;
    _activeShooters = 0;
    markShootablesDirty();
  }

  // ---------------------------------------------------------------------------
  // Convoy creation
  // ---------------------------------------------------------------------------
  function makeTruckModel(truck, opts) {
    if (window.Game && Game.Models && typeof Game.Models.createTruck === 'function') {
      const model = Game.Models.createTruck(opts);
      if (model && model.group) return model;
    }
    // Minimal fallback if models.js is absent (keeps the game loop alive)
    const g = new THREE.Group();
    const body = new THREE.Mesh(
      new THREE.BoxGeometry(opts.type === 'cargo' ? 7.4 : 5.3, 1.6, 2.3),
      new THREE.MeshLambertMaterial({ color: opts.color || 0x8a563b })
    );
    body.position.set(0, 1.25, 0);
    g.add(body);
    const hitMat = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false, colorWrite: false });
    const engine = new THREE.Mesh(new THREE.BoxGeometry(2.2, 1.3, 2.2), hitMat);
    engine.position.set(2.5, 0.9, 0);
    engine.userData.isTruckHit = true;
    engine.userData.truckPart = 'engine';
    const fuel = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.8, 0.5), hitMat);
    fuel.position.set(-0.5, 0.8, 1.25);
    fuel.userData.isTruckHit = true;
    fuel.userData.truckPart = 'fuel';
    const cabin = new THREE.Mesh(new THREE.BoxGeometry(2.3, 1.5, 2.2), hitMat);
    cabin.position.set(0.9, 1.6, 0);
    cabin.userData.isTruckHit = true;
    cabin.userData.truckPart = 'body';
    const bed = new THREE.Mesh(new THREE.BoxGeometry(3.4, 1.4, 2.2), hitMat);
    bed.position.set(-2.0, 1.8, 0);
    bed.userData.isTruckHit = true;
    bed.userData.truckPart = 'body';
    g.add(engine, fuel, cabin, bed);
    return {
      group: g,
      wheels: [],
      turretPivot: new THREE.Group(),
      gunPivot: new THREE.Group(),
      gunMuzzle: new THREE.Object3D(),
      hitMeshes: [engine, fuel, cabin, bed],
      bodyMeshes: [body],
      muzzleCab: new THREE.Object3D()
    };
  }

  function tagTruckModel(truck, model) {
    const hms = model.hitMeshes || [];
    for (let i = 0; i < hms.length; i++) {
      hms[i].userData.isTruckHit = true;
      hms[i].userData.truckRef = truck;
      if (!hms[i].userData.truckPart) hms[i].userData.truckPart = 'body';
    }
  }

  function truckYawAt(x) {
    const dz = (roadCenterZ(x + 2) - roadCenterZ(x - 2)) / 4;
    const invLen = 1 / Math.sqrt(1 + dz * dz);
    // dir = normalize(1, 0, dz), yaw = atan2(-dir.z, dir.x)
    return Math.atan2(-dz * invLen, invLen);
  }

  function createConvoy() {
    const baseSpeed = BASE_SPEEDS[difficulty] || BASE_SPEEDS.normal;
    for (let i = 0; i < CONVOY_START_XS.length; i++) {
      const type = CONVOY_TYPES[i];
      const lane = CONVOY_LANES[i];
      const x = CONVOY_START_XS[i] + rand(-7, 7);
      const z = roadCenterZ(x) + lane;
      const y = groundHeight(x, z) + 0.08;
      const rotY = truckYawAt(x);

      const truck = {
        id: i + 1,
        type: type,
        lane: lane,
        targetLane: lane,
        rotY: rotY,
        z: z,
        speed: baseSpeed * 0.75,
        baseSpeed: baseSpeed * rand(0.94, 1.06),
        engineHp: 100,
        fuelHp: 50,
        bodyHp: 150,
        engineDead: false,
        destroyed: false,
        stoppedTimer: 0,
        alertTimer: 0,
        calmThreshold: rand(20, 35),
        wasAlerted: false,
        dustTimer: i * 0.04,
        fireHandle: null,
        engineFireHandle: null,
        seatRiders: 0
      };
      const model = makeTruckModel(truck, {
        type: type,
        color: TRUCK_COLORS[i % TRUCK_COLORS.length],
        canvasTop: type === 'cargo',
        mountedMG: type === 'technical',
        burnt: false
      });
      truck.model = model;
      truck.group = model.group;
      // Keep truck.x always synchronized with the live model group (including burnt swap)
      Object.defineProperty(truck, 'x', {
        enumerable: true,
        get: function () { return this.group ? this.group.position.x : 0; },
        set: function (v) { if (this.group) this.group.position.x = v; }
      });
      tagTruckModel(truck, model);
      truck.group.position.set(x, y, z);
      truck.group.rotation.y = rotY;
      truck.group.updateMatrixWorld(true);
      addToScene(truck.group);
      trucks.push(truck);
    }
    startLeadX = -Infinity;
    for (let i = 0; i < trucks.length; i++) {
      if (trucks[i].x > startLeadX) startLeadX = trucks[i].x;
    }
    if (!isFinite(startLeadX)) startLeadX = CONVOY_START_XS[CONVOY_START_XS.length - 1];
  }

  // ---------------------------------------------------------------------------
  // Enemy spawning
  // ---------------------------------------------------------------------------
  function createSoldier(variant) {
    if (window.Game && Game.Models && typeof Game.Models.createSoldier === 'function') {
      return Game.Models.createSoldier({ variant: variant % 5 });
    }
    // Fallback rig (only if models.js is unavailable)
    const g = new THREE.Group();
    const body = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.8, 0.32), new THREE.MeshLambertMaterial({ color: 0x7e826b }));
    body.position.y = 1.1;
    const head = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.28, 0.26), new THREE.MeshLambertMaterial({ color: 0xc4ac86 }));
    head.position.y = 1.65;
    g.add(body, head);
    const hitMat = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false, colorWrite: false });
    const hmHead = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.34, 0.34), hitMat);
    hmHead.position.y = 1.65;
    hmHead.userData.hitZone = 'head';
    const hmTorso = new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.72, 0.46), hitMat);
    hmTorso.position.y = 1.1;
    hmTorso.userData.hitZone = 'torso';
    const hmLimb = new THREE.Mesh(new THREE.BoxGeometry(0.48, 0.8, 0.3), hitMat);
    hmLimb.position.y = 0.42;
    hmLimb.userData.hitZone = 'limb';
    g.add(hmHead, hmTorso, hmLimb);
    return {
      group: g,
      parts: { root: g, pelvis: g, torso: g, head: g, lArm: g, rArm: g, lLeg: g, rLeg: g, rifle: g, muzzle: new THREE.Object3D() },
      hitMeshes: [hmHead, hmTorso, hmLimb],
      mats: {}
    };
  }

  function spawnEnemy(variant, state, truck) {
    const rig = createSoldier(variant);
    const e = {
      id: nextEnemyId++,
      alive: true,
      hp: 100,
      group: rig.group,
      rig: rig,
      state: state,
      animMode: 'crouch',
      t: 0,
      truck: truck || null,
      cover: null,
      tempCover: null,
      targetPos: null,
      speed: rand(3.3, 4.6) * (diff.speed || 1),
      losTimer: 0,
      losClear: false,
      alertness: 0.2,
      hitT: 0,
      deathT: 0,
      deadVariant: 0,
      burstTimer: rand(0.8, 2.6),
      shotsLeft: 0,
      shotInterval: 0,
      firePause: 0,
      shotCounter: 0,
      lookYaw: 0,
      crouchDuration: rand(3, 7),
      aimDuration: rand(2.8, 5.2),
      aimAtPeek: false,
      peekProgress: 0,
      dustTimer: rand(0.2, 0.7),
      rideTimeout: rand(16, 34),
      seatLocal: null,
      seatYawLocal: 0
    };
    e.losTimer = (e.id % 10) * 0.045;
    const hms = rig.hitMeshes || [];
    for (let i = 0; i < hms.length; i++) {
      hms[i].userData.enemyRef = e;
    }
    addToScene(e.group);
    enemies.push(e);
    return e;
  }

  function createEnemies(targetCount) {
    const cargoTrucks = [];
    const technicalTrucks = [];
    for (let i = 0; i < trucks.length; i++) {
      if (trucks[i].type === 'technical') technicalTrucks.push(trucks[i]);
      else cargoTrucks.push(trucks[i]);
    }

    // MG gunners: one per armed technical (up to 3)
    let created = 0;
    const maxMG = Math.min(3, technicalTrucks.length, Math.max(1, Math.round(targetCount * 0.15)));
    for (let i = 0; i < maxMG && created < targetCount; i++) {
      const tr = technicalTrucks[i];
      const e = spawnEnemy(created % 5, 'mg', tr);
      e.animMode = 'mount_mg';
      if (e.rig && e.rig.parts && e.rig.parts.rifle) e.rig.parts.rifle.visible = false;
      e.burstTimer = rand(1.0, 3.2) * diff.pause;
      created++;
    }

    // Seated infantry in cargo trucks: ~30-35% of targetCount total (including MG)
    const wantMounted = Math.min(targetCount, Math.round(targetCount * 0.34));
    let ridersLeft = Math.max(0, wantMounted - created);
    const perTruck = cargoTrucks.length > 0 ? Math.ceil(ridersLeft / cargoTrucks.length) : 0;
    const seatSlots = [
      new THREE.Vector3(-0.45, 1.35, 0.72),
      new THREE.Vector3(-1.65, 1.35, 0.72),
      new THREE.Vector3(-2.75, 1.35, -0.72),
      new THREE.Vector3(-0.45, 1.35, -0.72)
    ];
    for (let ti = 0; ti < cargoTrucks.length && ridersLeft > 0; ti++) {
      const tr = cargoTrucks[ti];
      const count = Math.min(ridersLeft, Math.min(3, Math.max(1, perTruck)));
      for (let k = 0; k < count; k++) {
        const seat = seatSlots[k % seatSlots.length].clone();
        const e = spawnEnemy(created % 5, 'ride', tr);
        e.animMode = 'seat';
        e.seatLocal = seat;
        e.seatYawLocal = seat.z >= 0 ? 0 : Math.PI;
        e.rideTimeout = rand(16, 34);
        tr.seatRiders++;
        created++;
        ridersLeft--;
      }
    }

    // Rest of infantry distributed into pre-built covers near the central road sector
    const cs = coversArray();
    const candidates = [];
    if (cs) {
      for (let i = 0; i < cs.length; i++) {
        const c = cs[i];
        if (!c || !c.crouchPos) continue;
        if (c.crouchPos.x < -780 || c.crouchPos.x > 520) continue;
        candidates.push(c);
      }
      if (candidates.length < targetCount - created) {
        for (let i = 0; i < cs.length; i++) {
          const c = cs[i];
          if (c && c.crouchPos && candidates.indexOf(c) < 0) candidates.push(c);
        }
      }
    }

    while (created < targetCount) {
      let cover = null;
      if (candidates.length > 0) {
        // Pick a free cover, preferring ones closer to the road center sector
        const start = Math.floor(Math.random() * candidates.length);
        for (let step = 0; step < candidates.length; step++) {
          const c = candidates[(start + step) % candidates.length];
          if (c.occupiedBy === null || c.occupiedBy === undefined) { cover = c; break; }
        }
      }
      const e = spawnEnemy(created % 5, 'crouch', null);
      e.animMode = 'crouch';
      e.crouchDuration = rand(3, 7) * diff.aim;
      if (cover) {
        cover.occupiedBy = e.id;
        e.cover = cover;
        e.group.position.copy(cover.crouchPos);
        e.group.position.y = groundHeight(e.group.position.x, e.group.position.z);
        e.lookYaw = cover.yaw !== undefined ? cover.yaw : 0;
        e.group.rotation.y = e.lookYaw;
      } else {
        const x = rand(-650, 350);
        const z = roadCenterZ(x) - rand(7, 14);
        e.group.position.set(x, groundHeight(x, z), z);
        e.lookYaw = Math.atan2(sniperPos().x - x, sniperPos().z - z);
        e.group.rotation.y = e.lookYaw;
        e.tempCover = makeTempCover(e.group.position, e.id);
        e.cover = e.tempCover;
      }
      created++;
    }
    markShootablesDirty();
  }

  function makeTempCover(nearPos, enemyId) {
    const sx = nearPos.x + rand(-5, 5);
    const sz = nearPos.z - 4.0; // north side of nearby obstacle / road, away from sniper (+Z)
    const px = sx + 3.2;
    const pz = sz + 2.6;
    const c = {
      id: -enemyId,
      type: 'rock',
      dynamic: false,
      temporary: true,
      pos: new THREE.Vector3(sx, groundHeight(sx, sz + 2.5), sz + 2.5),
      crouchPos: new THREE.Vector3(sx, groundHeight(sx, sz), sz),
      peekPos: new THREE.Vector3(px, groundHeight(px, pz), pz),
      standPos: new THREE.Vector3(px, groundHeight(px, pz), pz),
      yaw: Math.atan2(sniperPos().x - sx, sniperPos().z - sz),
      radius: 2.2,
      height: 1.4,
      occupiedBy: enemyId
    };
    return c;
  }

  function init(targetScene, targetHooks) {
    scene = targetScene || null;
    hooks = targetHooks || null;
  }

  function startMission(config) {
    const cfg = config || {};
    difficulty = cfg.difficulty || 'normal';
    if (!DIFF_PARAMS[difficulty]) difficulty = 'normal';
    diff = DIFF_PARAMS[difficulty];

    clearMission();
    remaining = Math.max(0, Math.floor(cfg.targetCount || 20));
    totalTarget = remaining;
    killedCount = 0;
    convoyProgress = 0;
    escapeWarning = false;
    convoyEscaped = false;
    lastConvoyHalted = false;
    frozenLeadX = null;
    _globalCalmTimer = 0;
    _losCollidables = null;

    createConvoy();
    createEnemies(remaining);
    markShootablesDirty();

    // Guarantee valid initial poses/matrices before the very first rendered frame
    update(0.016, 0, null);
  }

  // ---------------------------------------------------------------------------
  // Shootables list (cached)
  // ---------------------------------------------------------------------------
  function getShootables() {
    if (!_shootablesDirty) return _shootables;
    const arr = [];
    let i, j;
    for (i = 0; i < enemies.length; i++) {
      const e = enemies[i];
      if (!e || !e.alive || !e.rig) continue;
      const hms = e.rig.hitMeshes || [];
      for (j = 0; j < hms.length; j++) {
        hms[j].userData.enemyRef = e;
        arr.push(hms[j]);
      }
    }
    for (i = 0; i < trucks.length; i++) {
      const tr = trucks[i];
      if (!tr || !tr.model) continue;
      const hms = tr.model.hitMeshes || [];
      for (j = 0; j < hms.length; j++) {
        hms[j].userData.isTruckHit = true;
        hms[j].userData.truckRef = tr;
        arr.push(hms[j]);
      }
    }
    const coll = collidablesArray();
    if (coll) {
      for (i = 0; i < coll.length; i++) {
        if (coll[i]) arr.push(coll[i]);
      }
    }
    _shootables = arr;
    _shootablesDirty = false;
    return arr;
  }

  // ---------------------------------------------------------------------------
  // Cover selection & fire avoidance
  // ---------------------------------------------------------------------------
  function nearActiveFire(pos) {
    let i, h, p, spots, s;
    for (i = 0; i < _ownedFires.length; i++) {
      h = _ownedFires[i];
      p = h && h.pos;
      if (p && h.active !== false) {
        const dx = p.x - pos.x, dz = p.z - pos.z;
        if (dx * dx + dz * dz < 25) return true; // > 5 m from flames
      }
    }
    if (window.Game && Game.World) {
      spots = Game.World.wreckFireSpots;
      if (spots) {
        for (i = 0; i < spots.length; i++) {
          p = spots[i] && spots[i].pos;
          if (p) {
            const dx = p.x - pos.x, dz = p.z - pos.z;
            if (dx * dx + dz * dz < 25) return true;
          }
        }
      }
      const wf = Game.World.fireHandles;
      if (wf) {
        for (i = 0; i < wf.length; i++) {
          p = wf[i] && wf[i].pos;
          if (p && wf[i].active !== false) {
            const dx = p.x - pos.x, dz = p.z - pos.z;
            if (dx * dx + dz * dz < 25) return true;
          }
        }
      }
    }
    return false;
  }

  function nearestLiveTruckX(pos) {
    let best = Infinity;
    for (let i = 0; i < trucks.length; i++) {
      if (!trucks[i].destroyed) {
        const d = Math.abs(trucks[i].x - pos.x);
        if (d < best) best = d;
      }
    }
    return best;
  }

  function pickCover(origin, minD, maxD, e, preferConvoy, avoidPos, avoidDist) {
    const cs = coversArray();
    if (!cs || cs.length === 0) return null;
    let best = null;
    let bestScore = Infinity;
    const convoyAffinity = preferConvoy ? nearestLiveTruckX(origin) : 0;
    for (let i = 0; i < cs.length; i++) {
      const c = cs[i];
      if (!c || !c.crouchPos) continue;
      if (c.occupiedBy !== null && c.occupiedBy !== undefined && c.occupiedBy !== e.id) continue;
      const dx = c.crouchPos.x - origin.x;
      const dz = c.crouchPos.z - origin.z;
      const d = Math.sqrt(dx * dx + dz * dz);
      if (d < minD || d > maxD) continue;
      if (nearActiveFire(c.crouchPos)) continue;
      if (avoidPos && avoidDist) {
        const adx = c.crouchPos.x - avoidPos.x;
        const adz = c.crouchPos.z - avoidPos.z;
        if (adx * adx + adz * adz < avoidDist * avoidDist) continue;
      }
      let score = d + rand(0, 10);
      if (preferConvoy) {
        const cAffinity = nearestLiveTruckX(c.crouchPos);
        score += (cAffinity - convoyAffinity) * 0.45;
      }
      if (c.type === 'wreck' || c.type === 'sandbag' || c.type === 'rock') score -= 2.5;
      if (score < bestScore) { bestScore = score; best = c; }
    }
    if (best) best.occupiedBy = e.id;
    return best;
  }

  function releaseCover(e) {
    if (e.cover && e.cover.occupiedBy === e.id) e.cover.occupiedBy = null;
    e.cover = null;
  }

  // ---------------------------------------------------------------------------
  // Alerts & reaction to gunfire
  // ---------------------------------------------------------------------------
  function alertTruck(tr, duration, allowStop) {
    if (!tr || tr.destroyed) return;
    tr.alertTimer = Math.max(tr.alertTimer, duration || rand(18, 30));
    if (allowStop && !tr.wasAlerted) {
      tr.wasAlerted = true;
      tr.stoppedTimer = Math.max(tr.stoppedTimer, rand(4, 9));
    }
    _globalCalmTimer = 0;
  }

  function alertNearby(pos, radius) {
    if (!pos) return;
    const snap = sniperPos();
    for (let i = 0; i < enemies.length; i++) {
      const e = enemies[i];
      if (!e || !e.alive) continue;
      const d = e.group.position.distanceTo(pos);
      if (d > radius) continue;
      e.alertness = Math.min(1, e.alertness + 0.45 * (1 - d / radius));
      e.losTimer = Math.min(e.losTimer, 0.06);
      if (e.state === 'crouch' && d < Math.min(38, radius * 0.7)) {
        e.crouchDuration = Math.min(e.crouchDuration, e.t + rand(0.2, 1.4) * diff.react);
      }
      if (e.state === 'ride' && d < 30) {
        e.rideTimeout = Math.min(e.rideTimeout, e.t + rand(0.5, 2.0));
      }
      if (e.state === 'aim') {
        e.firePause = Math.min(e.firePause, 0.3);
      }
    }
    for (let i = 0; i < trucks.length; i++) {
      const tr = trucks[i];
      if (!tr || tr.destroyed) continue;
      const d = tr.group.position.distanceTo(pos);
      if (d <= radius * 1.2) alertTruck(tr, rand(18, 28), true);
    }
    // Keep the sniper's presence relevant even if the bullet hit far away
    if (pos.distanceTo(snap) > 600) _globalCalmTimer = Math.min(_globalCalmTimer, 5);
  }

  function notifyShotFired(impactPoint) {
    if (!impactPoint) return;
    _globalCalmTimer = 0;
    alertNearby(impactPoint, 90);
  }

  // ---------------------------------------------------------------------------
  // Enemy death / truck damage / truck explosion
  // ---------------------------------------------------------------------------
  function killEnemy(e, cause, headshot, hitPoint) {
    if (!e || !e.alive) return;
    const snap = sniperPos();
    e.alive = false;
    e.hp = 0;
    e.deathT = cause === 'explosion' ? 0.45 : 0;
    e.deadVariant = e.id % 3;
    e.animMode = 'dead';
    e.state = 'dead';
    killedCount++;
    remaining = Math.max(0, remaining - 1);

    // Put the body on the ground under its current world position
    e.group.getWorldPosition(_v1);
    e.group.position.set(_v1.x, groundHeight(_v1.x, _v1.z), _v1.z);
    if (e.rig && e.rig.parts && e.rig.parts.rifle) e.rig.parts.rifle.visible = true;
    if (e.cover && e.cover.occupiedBy === e.id) e.cover.occupiedBy = null;
    e.cover = null;
    e.truck = null;

    animate(e.rig, { mode: 'dead', deathT: e.deathT, deadVariant: e.deadVariant }, _animClock, null);
    safeHook('onEnemyKilled', {
      remaining: remaining,
      headshot: !!headshot,
      cause: cause || 'bullet',
      dist: e.group.position.distanceTo(snap)
    });
    markShootablesDirty();
  }

  function explodeTruck(truck, causePos) {
    if (!truck || truck.destroyed) return false;
    truck.destroyed = true;
    truck.speed = 0;
    truck.engineDead = true;
    truck.stoppedTimer = 0;
    truck.alertTimer = 0;

    const oldPos = truck.group.position.clone();
    const rotY = truck.rotY;
    const center = oldPos.clone().add(new THREE.Vector3(0, 1.2, 0));
    const snap = sniperPos();
    const distToSniper = center.distanceTo(snap);

    if (truck.engineFireHandle) stopOwnedFire(truck.engineFireHandle);
    truck.engineFireHandle = null;

    safeFX('explosion', center, 1.5);
    safeAudio('explosion', distToSniper);

    // Swap to charred wreck model while keeping truck.group up to date
    removeFromScene(truck.group);
    const newModel = makeTruckModel(truck, {
      type: truck.type,
      burnt: true,
      canvasTop: false,
      mountedMG: false,
      color: 0x2c2622
    });
    newModel.group.position.copy(oldPos);
    newModel.group.rotation.y = rotY;
    newModel.group.updateMatrixWorld(true);
    tagTruckModel(truck, newModel);
    truck.model = newModel;
    truck.group = newModel.group;
    addToScene(truck.group);

    // Persistent fire on the wreck
    const firePos = oldPos.clone().add(new THREE.Vector3(0, 0.8, 0));
    truck.fireHandle = addOwnedFire(firePos, 1.35);
    if (truck.fireHandle) truck.fireHandle.pos = firePos;

    // Blast wave kills infantry within 17 m and all occupants of this truck
    let i;
    for (i = 0; i < enemies.length; i++) {
      const e = enemies[i];
      if (!e || !e.alive) continue;
      const isOccupant = (e.truck === truck && (e.state === 'ride' || e.state === 'mg'));
      const d = e.group.position.distanceTo(center);
      if (isOccupant || d <= 17) {
        killEnemy(e, 'explosion', false, center);
      } else if (d <= 30) {
        e.alertness = 1;
        e.losTimer = 0.05;
        releaseCover(e);
        const farCover = pickCover(e.group.position, 12, 55, e, false, center, 28) ||
                         makeTempCover(e.group.position, e.id);
        e.cover = farCover;
        e.targetPos = farCover.crouchPos.clone();
        e.state = 'run';
        e.animMode = 'run';
        e.t = 0;
        if (e.rig && e.rig.parts && e.rig.parts.rifle) e.rig.parts.rifle.visible = true;
      }
    }

    // New dynamic cover behind the burning wreck (north side: z - 4.2)
    const cx = oldPos.x;
    const cz = oldPos.z - 4.2;
    const px = oldPos.x + 3.4;
    const pz = oldPos.z - 1.2;
    const cs = coversArray();
    if (cs) {
      cs.push({
        id: nextCoverId++,
        type: 'wreck',
        dynamic: true,
        pos: oldPos.clone(),
        crouchPos: new THREE.Vector3(cx, groundHeight(cx, cz), cz),
        peekPos: new THREE.Vector3(px, groundHeight(px, pz), pz),
        standPos: new THREE.Vector3(px, groundHeight(px, pz), pz),
        yaw: Math.atan2(snap.x - cx, snap.z - cz),
        radius: 2.8,
        height: 1.5,
        occupiedBy: null
      });
    }

    markShootablesDirty();
    safeHook('onTruckExploded', truck, center);
    safeHook('onAlert', 'Грузовик уничтожен — задерживает колонну!', 'info');
    return true;
  }

  function damageTruck(truck, part, point) {
    if (!truck || truck.destroyed) return false;
    alertTruck(truck, rand(24, 32), true);
    alertNearby(point || truck.group.position, 45);

    if (part === 'engine') {
      truck.engineHp -= 55;
      const hood = truck.group.localToWorld(_v1.set(2.1, 1.3, 0)).clone();
      if (truck.engineHp <= 0) {
        if (!truck.engineDead) {
          truck.engineDead = true;
          truck.stoppedTimer = 99999; // disabled forever
          if (truck.engineFireHandle) stopOwnedFire(truck.engineFireHandle);
          truck.engineFireHandle = addOwnedFire(hood, 0.8);
        }
      } else if (!truck.engineFireHandle && truck.engineHp <= 45) {
        truck.engineFireHandle = addOwnedFire(hood, 0.55);
      }
      return false;
    }
    if (part === 'fuel') {
      truck.fuelHp -= 65;
      if (truck.fuelHp <= 0) return explodeTruck(truck, point);
      return false;
    }
    truck.bodyHp -= 35;
    if (truck.bodyHp <= 0) return explodeTruck(truck, point);
    return false;
  }

  // ---------------------------------------------------------------------------
  // Public bullet hit / spotter / shot notification
  // ---------------------------------------------------------------------------
  function applyBulletHit(hitObject, point) {
    const p = point || new THREE.Vector3();
    const snap = sniperPos();
    const ud = hitObject && hitObject.userData ? hitObject.userData : {};

    if (ud.enemyRef) {
      const e = ud.enemyRef;
      if (e && e.alive) {
        const zone = ud.hitZone || 'torso';
        const dmg = zone === 'head' ? 300 : (zone === 'torso' ? 130 : 68);
        e.hp -= dmg;
        const dist = p.distanceTo(snap);
        if (e.hp <= 0) {
          const headshot = zone === 'head';
          killEnemy(e, 'bullet', headshot, p);
          alertNearby(p, 65);
          return { kind: 'enemy', killed: true, headshot: headshot, zone: zone, enemy: e, dist: dist, point: p };
        }
        // Non-fatal limb / graze: flinch and sprint to a cover
        e.hitT = 0.3;
        e.alertness = 1;
        releaseCover(e);
        const cover = pickCover(e.group.position, 4, 48, e, true, null, 0) ||
                      makeTempCover(e.group.position, e.id);
        e.cover = cover;
        e.targetPos = cover.crouchPos.clone();
        e.state = 'run';
        e.animMode = 'run';
        e.t = 0;
        e.speed = rand(3.6, 4.9) * diff.speed;
        alertNearby(p, 65);
        return { kind: 'enemy', killed: false, headshot: false, zone: zone, enemy: e, dist: dist, point: p };
      }
    }

    if (ud.isTruckHit && ud.truckRef) {
      const tr = ud.truckRef;
      const part = ud.truckPart || 'body';
      if (tr.destroyed) {
        alertNearby(p, 55);
        return { kind: 'metal', part: part, destroyed: true, point: p };
      }
      const explodedNow = damageTruck(tr, part, p);
      return {
        kind: 'truck',
        part: part,
        destroyed: tr.destroyed,
        exploded: !!explodedNow,
        truck: tr,
        point: p
      };
    }

    alertNearby(p, 65);
    return { kind: 'world', point: p };
  }

  function spotTargets(originVec3, dirVec3, maxAngleRad) {
    if (!originVec3 || !dirVec3) return [];
    const maxAngle = maxAngleRad === undefined ? 0.035 : maxAngleRad;
    const found = [];
    const snap = sniperPos();
    for (let i = 0; i < enemies.length; i++) {
      const e = enemies[i];
      if (!e || !e.alive) continue;
      const yOff = (e.animMode === 'crouch' || e.animMode === 'aim_crouch' || e.state === 'crouch') ? 0.75 : 1.25;
      const pt = _v1.set(e.group.position.x, e.group.position.y + yOff, e.group.position.z);
      const vx = pt.x - originVec3.x;
      const vy = pt.y - originVec3.y;
      const vz = pt.z - originVec3.z;
      const dist = Math.sqrt(vx * vx + vy * vy + vz * vz);
      if (dist < 1) continue;
      const cosA = (vx * dirVec3.x + vy * dirVec3.y + vz * dirVec3.z) / dist;
      const angle = Math.acos(clamp(cosA, -1, 1));
      if (angle <= maxAngle) {
        found.push({ enemy: e, point: pt.clone(), dist: dist, angle: angle });
      }
    }
    found.sort(function (a, b) { return a.angle - b.angle; });
    const out = [];
    for (let i = 0; i < Math.min(3, found.length); i++) {
      out.push({ enemy: found[i].enemy, point: found[i].point, dist: found[i].dist });
    }
    return out;
  }

  // ---------------------------------------------------------------------------
  // Enemy fire at the sniper
  // ---------------------------------------------------------------------------
  function fireBulletAtPlayer(e, muzzlePos, isMG) {
    const snap = sniperPos();
    const dist = muzzlePos.distanceTo(snap);

    safeFX('muzzleFlash', muzzlePos, isMG ? 0.85 : 0.55);
    if (_soundBudget >= 1) {
      _soundBudget -= 1;
      if (isMG) {
        if (dist < 1400) safeAudio('mgShot', dist);
      } else {
        safeAudio('shot', false, dist);
      }
    }

    let pHit = difficulty === 'easy' ? 0.022 : (difficulty === 'hard' ? 0.06 : 0.038);
    pHit *= clamp(1.25 - dist / 1400, 0.3, 1.1);
    if (isMG) pHit *= 0.7;
    if (_activeShooters > 6) pHit *= 0.65;
    const hit = Math.random() < pHit;

    let targetPoint;
    if (hit) {
      targetPoint = _v4.set(snap.x + rand(-0.4, 0.4), snap.y + rand(-0.4, 0.4), snap.z + rand(-0.4, 0.4)).clone();
      safeHook('onPlayerDamage', (isMG ? 9 : 8) * rand(0.85, 1.15), e.group.position.clone());
    } else {
      const mx = snap.x + rand(-4.5, 4.5);
      const mz = snap.z + rand(-4.5, 2.0);
      const groundY = groundHeight(mx, mz) + 0.08;
      const my = Math.random() < 0.5 ? groundY : snap.y + rand(-1.0, 1.5);
      targetPoint = _v4.set(mx, my, mz).clone();
      const pan = clamp((mx - snap.x) / 8, -1, 1);
      if (Math.random() < 0.5) safeFX('impactDirt', _v5.set(mx, groundY, mz));
      safeHook('onNearMiss', targetPoint.clone(), pan);
    }

    e.shotCounter++;
    if (e.shotCounter % (isMG ? 2 : 3) === 0) {
      const dir = _v3.copy(targetPoint).sub(muzzlePos).normalize();
      const farEnd = _v2.copy(muzzlePos).addScaledVector(dir, dist * 1.12);
      safeFX('tracer', muzzlePos.clone(), farEnd.clone(), isMG ? 0.22 : 0.28, isMG ? 0xffa84d : 0xffb45e);
    }

    if (isMG && e.shotCounter % 2 === 0 && e.truck && e.truck.model) {
      const model = e.truck.model;
      if (model.gunPivot && model.gunMuzzle) {
        model.group.updateMatrixWorld(true);
        const gunPos = model.gunPivot.getWorldPosition(_v1).clone();
        const dirH = _v3.copy(muzzlePos).sub(gunPos);
        dirH.y = 0;
        if (dirH.lengthSq() > 0.0001) {
          dirH.normalize();
          const right = _v2.set(-dirH.z, 0, dirH.x);
          const vel = new THREE.Vector3(right.x * 3 - dirH.x * 0.4, 2.4, right.z * 3 - dirH.z * 0.4);
          safeFX('shellCasing', muzzlePos.clone(), vel);
        }
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Line of sight (cheap terrain sampling + small collidables raycast)
  // ---------------------------------------------------------------------------
  let _losCollidables = null;

  function rebuildLOSCollidables() {
    const coll = collidablesArray();
    _losCollidables = [];
    if (!coll) return;
    for (let i = 0; i < coll.length; i++) {
      const o = coll[i];
      if (!o || !o.isMesh || !o.geometry) continue;
      if (!o.geometry.boundingSphere) o.geometry.computeBoundingSphere();
      const bs = o.geometry.boundingSphere;
      const r = bs ? bs.radius * Math.max(o.scale.x, o.scale.y, o.scale.z) : 0;
      if (r < 120) _losCollidables.push(o);
    }
  }

  function checkLOS(e) {
    const snap = sniperPos();
    let origin;
    if (e.state === 'mg' && e.truck && e.truck.model && e.truck.model.gunMuzzle) {
      e.truck.group.updateMatrixWorld(true);
      origin = e.truck.model.gunMuzzle.getWorldPosition(_v2).clone();
    } else {
      const eyeY = e.state === 'crouch' ? 1.0 : 1.5;
      origin = _v2.set(e.group.position.x, e.group.position.y + eyeY, e.group.position.z).clone();
    }
    const toSniper = _v3.copy(snap).sub(origin);
    const dist = toSniper.length();
    if (dist < 2) return true;
    toSniper.divideScalar(dist);

    // Cheap terrain occlusion sampling
    const steps = 12;
    for (let s = 1; s < steps; s++) {
      const t = s / steps;
      const px = origin.x + toSniper.x * dist * t;
      const pz = origin.z + toSniper.z * dist * t;
      const py = origin.y + toSniper.y * dist * t;
      if (groundHeight(px, pz) > py + 0.25) return false;
    }

    if (_losCollidables && _losCollidables.length > 0) {
      _losRay.set(origin, toSniper);
      _losRay.far = Math.max(0.1, dist - 2.0);
      const hits = _losRay.intersectObjects(_losCollidables, false);
      if (hits.length > 0) return false;
    }
    return true;
  }

  // ---------------------------------------------------------------------------
  // Dismount / convoy movement
  // ---------------------------------------------------------------------------
  function dismountEnemy(e) {
    e.group.getWorldPosition(_v1);
    const pos = _v1.clone();
    pos.y = groundHeight(pos.x, pos.z);
    e.group.position.copy(pos);
    if (e.rig && e.rig.parts && e.rig.parts.rifle) e.rig.parts.rifle.visible = true;
    releaseCover(e);
    e.truck = null;
    const cover = pickCover(pos, 8, 45, e, true, null, 0) ||
                  pickCover(pos, 3, 75, e, true, null, 0) ||
                  makeTempCover(pos, e.id);
    e.cover = cover;
    e.targetPos = cover.crouchPos.clone();
    e.state = 'run';
    e.animMode = 'run';
    e.t = 0;
    e.speed = rand(3.3, 4.6) * diff.speed;
  }

  function dismountRiders(truck) {
    for (let i = 0; i < enemies.length; i++) {
      const e = enemies[i];
      if (e && e.alive && e.truck === truck && e.state === 'ride') dismountEnemy(e);
    }
  }

  function updateTrucks(dt) {
    const snap = sniperPos();
    let aliveCount = 0;
    let halted = 0;
    let leadX = -Infinity;

    for (let i = 0; i < trucks.length; i++) {
      const tr = trucks[i];
      if (tr.destroyed) {
        if (tr.fireHandle && tr.fireHandle.pos) {
          tr.fireHandle.pos.set(tr.group.position.x, tr.group.position.y + 0.8, tr.group.position.z);
        }
        continue;
      }
      aliveCount++;

      if (tr.engineFireHandle && tr.engineFireHandle.pos) {
        tr.group.localToWorld(_v1.set(2.1, 1.3, 0));
        tr.engineFireHandle.pos.copy(_v1);
      }

      const calmFactor = _globalCalmTimer > 20 ? 2.0 : 1.0;
      tr.alertTimer = Math.max(0, tr.alertTimer - dt * calmFactor);
      if (!tr.engineDead && tr.stoppedTimer < 1000) tr.stoppedTimer = Math.max(0, tr.stoppedTimer - dt);

      let targetSpeed = tr.engineDead ? 0 : tr.baseSpeed;
      if (!tr.engineDead) {
        if (tr.stoppedTimer > 0) targetSpeed = 0;
        else if (tr.alertTimer > 0) targetSpeed = tr.baseSpeed * 0.42;
        if (_globalCalmTimer > tr.calmThreshold) targetSpeed = Math.max(targetSpeed, tr.baseSpeed * 0.8);
      }

      // Following & lane change logic
      let ahead = null;
      let minGap = Infinity;
      let j;
      for (j = 0; j < trucks.length; j++) {
        const other = trucks[j];
        if (other === tr || other.destroyed) continue;
        const dx = other.x - tr.x;
        if (dx > 0 && dx < 26 && Math.abs(other.lane - tr.lane) < 2.5 && dx < minGap) {
          minGap = dx;
          ahead = other;
        }
      }
      if (ahead && minGap < 22 && targetSpeed > 0) {
        if (ahead.engineDead || ahead.speed < tr.baseSpeed * 0.5) {
          const alt = tr.targetLane > 0 ? -1.9 : 1.9;
          let free = true;
          for (j = 0; j < trucks.length; j++) {
            const other = trucks[j];
            if (other === tr || other.destroyed) continue;
            if (Math.abs(other.x - tr.x) < 30 && Math.abs(other.lane - alt) < 2.5) { free = false; break; }
          }
          if (free && tr.stoppedTimer <= 0) tr.targetLane = alt;
        }
        if (minGap < 13) targetSpeed = 0;
        else targetSpeed = Math.min(targetSpeed, ahead.speed * 0.9);
      }

      // Hard minimum separation along X regardless of lane
      for (j = 0; j < trucks.length; j++) {
        const other = trucks[j];
        if (other === tr || other.destroyed) continue;
        const dx = other.x - tr.x;
        if (dx > 0 && dx < 13 && Math.abs(other.lane - tr.lane) < 2.5) {
          targetSpeed = Math.min(targetSpeed, Math.max(0, other.speed - 1.5));
        }
      }

      const laneDiff = tr.targetLane - tr.lane;
      if (Math.abs(laneDiff) > 0.001) {
        tr.lane += clamp(laneDiff, -1.5 * dt, 1.5 * dt);
      }

      tr.speed = smoothApproach(tr.speed, targetSpeed, targetSpeed < tr.speed ? 9.0 : 2.6, dt);
      if (tr.engineDead || tr.stoppedTimer > 0) {
        tr.speed = smoothApproach(tr.speed, 0, 11.0, dt);
      }

      const ds = tr.speed * dt;
      const nx = tr.x + ds;
      const nz = roadCenterZ(nx) + tr.lane;
      const ny = groundHeight(nx, nz) + 0.08;
      tr.group.position.set(nx, ny, nz);
      tr.z = nz;
      tr.rotY = truckYawAt(nx);
      tr.group.rotation.y = tr.rotY;

      const wheels = tr.model.wheels || [];
      for (j = 0; j < wheels.length; j++) wheels[j].rotation.z -= ds / 0.48;

      tr.dustTimer -= dt;
      if (tr.speed > 1.2 && tr.dustTimer <= 0) {
        const rearX = tr.type === 'cargo' ? -3.4 : -2.3;
        tr.group.localToWorld(_v1.set(rearX, 0.18, tr.lane >= 0 ? 0.9 : -0.9));
        safeFX('dustPuff', _v1.clone(), rand(0.8, 1.3), 0xd6bf98);
        tr.dustTimer = 0.25;
      }

      tr.group.updateMatrixWorld(true);
      if (nx >= DISMOUNT_X) dismountRiders(tr);

      if (tr.speed < 0.8) halted++;
      if (nx > leadX) leadX = nx;
    }

    if (trucks.length > 0 && aliveCount === 0) {
      // All vehicles destroyed: convoy can no longer escape, freeze progress
      if (frozenLeadX === null) {
        let mx = -Infinity;
        for (let i = 0; i < trucks.length; i++) if (trucks[i].x > mx) mx = trucks[i].x;
        frozenLeadX = isFinite(mx) ? mx : startLeadX;
      }
      leadX = frozenLeadX;
      _globalCalmTimer += dt * 5; // let remaining infantry calm down slowly
    } else {
      _globalCalmTimer += dt;
      if (aliveCount > 0) {
        for (let i = 0; i < trucks.length; i++) {
          const tr = trucks[i];
          if (tr.destroyed || tr.alertTimer <= 0 || _globalCalmTimer <= tr.calmThreshold) continue;
          tr.alertTimer = Math.max(0, tr.alertTimer - dt * 1.5);
        }
      }
    }

    if (!isFinite(leadX)) leadX = startLeadX;
    convoyProgress = clamp((leadX - startLeadX) / Math.max(1, ESCAPE_X - startLeadX), 0, 1);
    escapeWarning = aliveCount > 0 && leadX > 960;
    if (leadX >= ESCAPE_X && remaining > 0) convoyEscaped = true;
    lastConvoyHalted = aliveCount === 0
      ? (trucks.length > 0)
      : (halted >= Math.ceil(aliveCount * 0.5));
  }

  // ---------------------------------------------------------------------------
  // Enemy AI state machine
  // ---------------------------------------------------------------------------
  function poseWithHit(e, mode) {
    if (e.hitT > 0 && e.hitT < 0.25) {
      return { mode: 'hit', hitT: 1 - e.hitT / 0.25 };
    }
    return { mode: mode };
  }

  function updateEnemies(dt, elapsed) {
    const snap = sniperPos();
    const animTime = isFinite(elapsed) ? elapsed : _animClock;
    _activeShooters = 0;

    for (let i = 0; i < enemies.length; i++) {
      const e = enemies[i];
      if (!e) continue;

      if (!e.alive) {
        if (e.deathT < 1) {
          e.deathT = Math.min(1, e.deathT + dt * 2.6);
          animate(e.rig, { mode: 'dead', deathT: e.deathT, deadVariant: e.deadVariant }, animTime, null);
        }
        continue;
      }

      const tAnim = animTime + e.id * 0.37;
      e.t += dt;
      e.hitT = Math.max(0, e.hitT - dt);
      e.losTimer -= dt;
      if (e.losTimer <= 0) {
        e.losTimer = 0.45;
        e.losClear = checkLOS(e);
      }
      const distToSniper = e.group.position.distanceTo(snap);

      if (e.state === 'ride') {
        const tr = e.truck;
        if (!tr || tr.destroyed || tr.x >= DISMOUNT_X) {
          dismountEnemy(e);
        } else {
          tr.group.updateMatrixWorld(true);
          if (e.seatLocal) {
            tr.group.localToWorld(_v1.copy(e.seatLocal));
            e.group.position.copy(_v1);
          }
          e.group.rotation.y = tr.rotY + e.seatYawLocal;
          animate(e.rig, { mode: 'seat', seatHeight: 0.42 }, tAnim, null);
          const dismountNow = (tr.stoppedTimer > 0 || tr.alertTimer > 12 || e.t > e.rideTimeout) &&
                              (tr.speed < 4 || tr.stoppedTimer > 0);
          if (dismountNow) dismountEnemy(e);
        }
        continue;
      }

      if (e.state === 'mg') {
        const tr = e.truck;
        if (!tr || tr.destroyed) {
          dismountEnemy(e);
          continue;
        }
        const model = tr.model;
        tr.group.updateMatrixWorld(true);
        if (model && model.turretPivot && model.gunPivot) {
          const parent = model.turretPivot.parent || tr.group;
          parent.updateMatrixWorld(true);
          parent.worldToLocal(_v1.copy(snap)); // localT
          model.gunPivot.getWorldPosition(_v3);
          parent.worldToLocal(_v3); // localG
          const localDir = _v4.copy(_v1).sub(_v3).normalize();
          const desiredYaw = Math.atan2(-localDir.z, localDir.x);
          const yawDelta = clamp(angDiff(desiredYaw, model.turretPivot.rotation.y), -1.6 * dt, 1.6 * dt);
          model.turretPivot.rotation.y += yawDelta;
          const elev = clamp(Math.atan2(localDir.y, Math.hypot(localDir.x, localDir.z)), -0.1, 0.5);
          model.gunPivot.rotation.z = lerp(model.gunPivot.rotation.z, elev, Math.min(1, dt * 4));
          model.group.updateMatrixWorld(true);

          const gunPos = model.gunPivot.getWorldPosition(_v1).clone();
          const muzzlePos = model.gunMuzzle ? model.gunMuzzle.getWorldPosition(_v2).clone() : gunPos.clone();
          const dirH = _v3.copy(muzzlePos).sub(gunPos);
          dirH.y = 0;
          if (dirH.lengthSq() > 0.0001) dirH.normalize();
          else dirH.set(Math.sin(tr.rotY), 0, Math.cos(tr.rotY));

          const gx = gunPos.x - dirH.x * 0.85;
          const gz = gunPos.z - dirH.z * 0.85;
          const gy = Math.max(groundHeight(gx, gz), gunPos.y - 0.9);
          e.group.position.set(gx, gy, gz);
          e.lookYaw = Math.atan2(dirH.x, dirH.z);
          e.group.rotation.y = e.lookYaw;
          if (e.rig && e.rig.parts && e.rig.parts.rifle) e.rig.parts.rifle.visible = false;
          animate(e.rig, { mode: 'mount_mg' }, tAnim, snap);

          const aimed = Math.abs(angDiff(desiredYaw, model.turretPivot.rotation.y)) < 0.2;
          const canFire = e.losClear && aimed && muzzlePos.distanceTo(snap) < 1100;
          if (canFire) _activeShooters++;
          if (e.shotsLeft > 0) {
            e.shotInterval -= dt;
            if (e.shotInterval <= 0) {
              fireBulletAtPlayer(e, muzzlePos, true);
              e.shotsLeft--;
              e.shotInterval = 0.11;
              if (e.shotsLeft <= 0) e.burstTimer = rand(2.2, 5.0) * diff.pause;
            }
          } else if (canFire) {
            e.burstTimer -= dt;
            if (e.burstTimer <= 0) {
              e.shotsLeft = Math.round(rand(4, 7));
              e.shotInterval = 0;
            }
          }
        }
        continue;
      }

      if (e.state === 'run') {
        const tx = e.targetPos ? e.targetPos.x : e.group.position.x;
        const tz = e.targetPos ? e.targetPos.z : e.group.position.z;
        const dx = tx - e.group.position.x;
        const dz = tz - e.group.position.z;
        const d = Math.hypot(dx, dz);

        if (d < 1.3 || e.t > 14) {
          // Arrival: stand exactly on the reserved cover crouchPos, facing the sniper
          let cover = e.cover;
          if (!cover) {
            cover = makeTempCover(e.group.position, e.id);
            e.cover = cover;
          }
          e.targetPos = cover.crouchPos.clone();
          e.group.position.set(cover.crouchPos.x, groundHeight(cover.crouchPos.x, cover.crouchPos.z), cover.crouchPos.z);
          e.lookYaw = cover.yaw !== undefined
            ? cover.yaw
            : Math.atan2(snap.x - e.group.position.x, snap.z - e.group.position.z);
          e.group.rotation.y = e.lookYaw;
          e.state = 'crouch';
          e.animMode = 'crouch';
          e.t = 0;
          e.peekProgress = 0;
          e.crouchDuration = rand(3, 7) * diff.aim;
          animate(e.rig, { mode: 'crouch' }, tAnim, null);
        } else {
          const nx = dx / d;
          const nz = dz / d;
          const zig = Math.sin(elapsed * 3 + e.id) * 0.35;
          let mx = nx * e.speed - nz * zig;
          let mz = nz * e.speed + nx * zig;

          // Simple repulsion between running soldiers
          for (let j = 0; j < enemies.length; j++) {
            const o = enemies[j];
            if (o === e || !o || !o.alive || o.state !== 'run') continue;
            const rx = e.group.position.x - o.group.position.x;
            const rz = e.group.position.z - o.group.position.z;
            const rd = Math.hypot(rx, rz);
            if (rd < 1.2 && rd > 0.001) {
              const push = (1.2 - rd) * 2.5 / rd;
              mx += rx * push;
              mz += rz * push;
            }
          }

          const px = e.group.position.x + mx * dt;
          const pz = e.group.position.z + mz * dt;
          e.group.position.set(px, groundHeight(px, pz), pz);
          const desiredYaw = Math.atan2(mx, mz);
          e.lookYaw += clamp(angDiff(desiredYaw, e.lookYaw), -6 * dt, 6 * dt);
          e.group.rotation.y = e.lookYaw;
          e.dustTimer -= dt;
          if (e.dustTimer <= 0) {
            e.dustTimer = rand(0.4, 0.7);
            if (distToSniper < 900) safeFX('dustPuff', _v1.copy(e.group.position), 0.35);
          }
          animate(e.rig, poseWithHit(e, 'run'), tAnim, null);
        }
        continue;
      }

      if (e.state === 'crouch' || e.state === 'aim') {
        let cover = e.cover;
        if (!cover) {
          cover = makeTempCover(e.group.position, e.id);
          e.cover = cover;
        }

        if (e.state === 'crouch') {
          e.peekProgress = smoothApproach(e.peekProgress, 0, 1.5, dt);
        } else {
          e.peekProgress = smoothApproach(e.peekProgress, e.aimAtPeek ? 1 : 0, 1.5, dt);
        }

        const p = _v1.set(
          lerp(cover.crouchPos.x, cover.peekPos.x, e.peekProgress),
          0,
          lerp(cover.crouchPos.z, cover.peekPos.z, e.peekProgress)
        );
        p.y = groundHeight(p.x, p.z);
        e.group.position.copy(p);
        const desiredYaw = Math.atan2(snap.x - p.x, snap.z - p.z);
        e.lookYaw += clamp(angDiff(desiredYaw, e.lookYaw), -7 * dt, 7 * dt);
        e.group.rotation.y = e.lookYaw;

        if (e.state === 'crouch') {
          animate(e.rig, poseWithHit(e, 'crouch'), tAnim, null);
          if (e.t >= e.crouchDuration) {
            let moveProbability = 0.65 - e.alertness * 0.08;
            if (_globalCalmTimer > 12) moveProbability = Math.max(0.25, moveProbability - 0.25);
            if (Math.random() < moveProbability) {
              e.state = 'aim';
              e.t = 0;
              e.aimDuration = rand(2.8, 5.2) * diff.aim;
              e.aimAtPeek = cover.height >= 1.2 ? Math.random() < 0.6 : false;
              e.firePause = rand(0.4, 1.2) * diff.pause;
              e.shotsLeft = 0;
              e.animMode = e.aimAtPeek ? 'aim_stand' : 'aim_crouch';
            } else {
              releaseCover(e);
              const newCover = pickCover(e.group.position, 12, 55, e, true, null, 0) ||
                               makeTempCover(e.group.position, e.id);
              e.cover = newCover;
              e.targetPos = newCover.crouchPos.clone();
              e.state = 'run';
              e.animMode = 'run';
              e.t = 0;
              e.speed = rand(3.3, 4.6) * diff.speed;
            }
          }
        } else {
          const poseMode = (e.aimAtPeek && e.peekProgress > 0.75) ? 'aim_stand' : 'aim_crouch';
          e.animMode = poseMode;
          animate(e.rig, poseWithHit(e, poseMode), tAnim, snap);

          if (e.losClear && distToSniper < 1100) _activeShooters++;
          if (e.shotsLeft > 0) {
            if (e.losClear) {
              e.shotInterval -= dt;
              if (e.shotInterval <= 0) {
                getMuzzleWorld(e.rig, _v2);
                fireBulletAtPlayer(e, _v2.clone(), false);
                e.shotsLeft--;
                e.shotInterval = 0.16;
                if (e.shotsLeft <= 0) e.firePause = rand(0.8, 1.8) * diff.pause;
              }
            } else {
              e.shotsLeft = 0;
              e.firePause = rand(0.8, 1.5) * diff.pause;
            }
          } else {
            e.firePause -= dt;
            if (e.firePause <= 0 && e.losClear && distToSniper < 1100) {
              e.shotsLeft = Math.round(rand(2, 4));
              e.shotInterval = 0;
            }
          }

          if (e.t >= e.aimDuration && e.shotsLeft <= 0) {
            e.state = 'crouch';
            e.t = 0;
            e.crouchDuration = rand(3, 7) * diff.aim;
            e.animMode = 'crouch';
          }
        }
        continue;
      }

      // Unknown state fallback: settle into crouch
      e.state = 'crouch';
      e.t = 0;
      e.crouchDuration = rand(3, 7) * diff.aim;
    }
  }

  // ---------------------------------------------------------------------------
  // Main update
  // ---------------------------------------------------------------------------
  function update(dt, elapsed, camera) {
    _animClock = (elapsed !== undefined && elapsed !== null && isFinite(elapsed))
      ? elapsed
      : (_animClock + (dt || 0));
    const step = clamp(dt || 0.016, 0, 0.05);
    _soundBudget = Math.min(12, _soundBudget + step * 10);
    if (_losCollidables === null) rebuildLOSCollidables();
    updateTrucks(step);
    updateEnemies(step, _animClock);
  }

  // ---------------------------------------------------------------------------
  // Public API
  // ---------------------------------------------------------------------------
  window.Game.Entities = {
    enemies: enemies,
    trucks: trucks,
    get remaining() { return remaining; },
    get totalTarget() { return totalTarget; },
    get convoyProgress() { return convoyProgress; },
    get escapeWarning() { return escapeWarning; },
    get convoyEscaped() { return convoyEscaped; },
    get lastConvoyHalted() { return lastConvoyHalted; },
    get killedCount() { return killedCount; },

    init: init,
    startMission: startMission,
    update: update,
    getShootables: getShootables,
    applyBulletHit: applyBulletHit,
    spotTargets: spotTargets,
    notifyShotFired: notifyShotFired,
    // Optional helpers for game.js / debugging
    clearMission: clearMission,
    damageTruck: damageTruck,
    explodeTruck: explodeTruck,
    killEnemy: killEnemy
  };
})();
