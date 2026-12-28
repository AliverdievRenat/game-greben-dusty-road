(function () {
  'use strict';
  window.Game = window.Game || {};
  var THREE = window.THREE;

  // ---------------------------------------------------------------------------
  // Shared geometry & materials (created once, reused by every model instance)
  // ---------------------------------------------------------------------------
  var unitBox = new THREE.BoxGeometry(1, 1, 1);
  var unitCyl = new THREE.CylinderGeometry(0.5, 0.5, 1, 10);
  var unitCylZ = new THREE.CylinderGeometry(0.5, 0.5, 1, 14);
  unitCylZ.rotateX(Math.PI / 2); // axis along local Z -> wheel rotation.z rolls
  var unitSphere = new THREE.SphereGeometry(0.5, 10, 8);

  // Invisible hit material: Raycaster still hits meshes with visible = true,
  // while colorWrite:false guarantees zero visual contribution.
  var hitMat = new THREE.MeshBasicMaterial({
    transparent: true, opacity: 0, depthWrite: false, colorWrite: false
  });

  var matCache = Object.create(null);

  function solidMat(color) {
    var k = 's' + color;
    if (!matCache[k]) matCache[k] = new THREE.MeshLambertMaterial({ color: color });
    return matCache[k];
  }

  function texMat(prop, fallbackColor, tint) {
    var tex = (window.Game && window.Game.Tex && window.Game.Tex[prop]) || null;
    if (tex && !tex.isTexture) tex = null;
    var t = (tint === undefined) ? 0xffffff : tint;
    var k = 't' + prop + '_' + fallbackColor + '_' + t;
    if (!matCache[k]) {
      matCache[k] = tex
        ? new THREE.MeshLambertMaterial({ map: tex, color: t })
        : new THREE.MeshLambertMaterial({ color: fallbackColor });
    }
    return matCache[k];
  }

  function shade(hex, k) {
    var r = Math.min(255, Math.round(((hex >> 16) & 255) * k));
    var g = Math.min(255, Math.round(((hex >> 8) & 255) * k));
    var b = Math.min(255, Math.round((hex & 255) * k));
    return (r << 16) | (g << 8) | b;
  }

  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }

  function grp(parent, x, y, z) {
    var g = new THREE.Group();
    g.position.set(x || 0, y || 0, z || 0);
    parent.add(g);
    return g;
  }

  function box(parent, mat, x, y, z, sx, sy, sz, rx, ry, rz) {
    var m = new THREE.Mesh(unitBox, mat);
    m.position.set(x, y, z);
    m.scale.set(sx, sy, sz);
    if (rx || ry || rz) m.rotation.set(rx || 0, ry || 0, rz || 0);
    m.castShadow = true;
    m.receiveShadow = true;
    parent.add(m);
    return m;
  }

  // Vertical cylinder (axis Y): d = diameter, h = height
  function cylY(parent, mat, x, y, z, d, h, rx, ry, rz) {
    var m = new THREE.Mesh(unitCyl, mat);
    m.position.set(x, y, z);
    m.scale.set(d, h, d);
    if (rx || ry || rz) m.rotation.set(rx || 0, ry || 0, rz || 0);
    m.castShadow = true;
    m.receiveShadow = true;
    parent.add(m);
    return m;
  }

  // Cylinder with axis along X: d = diameter, len = length
  function cylX(parent, mat, x, y, z, d, len) {
    var m = new THREE.Mesh(unitCyl, mat);
    m.position.set(x, y, z);
    m.scale.set(d, len, d);
    m.rotation.z = Math.PI / 2;
    m.castShadow = true;
    m.receiveShadow = true;
    parent.add(m);
    return m;
  }

  // Cylinder with axis along Z: d = diameter, len = thickness
  function cylZ(parent, mat, x, y, z, d, len) {
    var m = new THREE.Mesh(unitCylZ, mat);
    m.position.set(x, y, z);
    m.scale.set(d, d, len);
    m.castShadow = true;
    m.receiveShadow = true;
    parent.add(m);
    return m;
  }

  function sph(parent, mat, x, y, z, sx, sy, sz) {
    var m = new THREE.Mesh(unitSphere, mat);
    m.position.set(x, y, z);
    m.scale.set(sx, sy, sz);
    m.castShadow = true;
    m.receiveShadow = true;
    parent.add(m);
    return m;
  }

  function hitBox(parent, x, y, z, sx, sy, sz, data) {
    var m = new THREE.Mesh(unitBox, hitMat);
    m.position.set(x, y, z);
    m.scale.set(sx, sy, sz);
    m.visible = true;
    m.castShadow = false;
    m.receiveShadow = false;
    if (data) m.userData = data;
    parent.add(m);
    return m;
  }

  // Semi-cylindrical canvas arch spanning X, curving over YZ (open ends).
  function makeArchGeo(halfLen, radius, segs) {
    var pos = [], nor = [], uv = [], idx = [];
    for (var i = 0; i <= segs; i++) {
      var a = Math.PI * i / segs;
      var yy = radius * Math.sin(a);
      var zz = -radius * Math.cos(a);
      var ny = Math.sin(a), nz = -Math.cos(a);
      pos.push(-halfLen, yy, zz, halfLen, yy, zz);
      nor.push(0, ny, nz, 0, ny, nz);
      uv.push(0, i / segs, 2, i / segs);
    }
    for (var j = 0; j < segs; j++) {
      var v0 = j * 2;
      idx.push(v0, v0 + 2, v0 + 3, v0, v0 + 3, v0 + 1);
    }
    var g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.setIndex(idx);
    return g;
  }

  var canvasArchGeo = makeArchGeo(2.05, 1.17, 12);
  var ribArchGeo = makeArchGeo(0.035, 1.18, 12);

  var matCanvasDouble = null;
  function getCanvasMat() {
    if (!matCanvasDouble) {
      var tex = (window.Game && window.Game.Tex && window.Game.Tex.canvasCloth) || null;
      if (tex && !tex.isTexture) tex = null;
      matCanvasDouble = tex
        ? new THREE.MeshLambertMaterial({ map: tex, color: 0xffffff, side: THREE.DoubleSide })
        : new THREE.MeshLambertMaterial({ color: 0x9a9073, side: THREE.DoubleSide });
    }
    return matCanvasDouble;
  }

  // ---------------------------------------------------------------------------
  // Trucks: local +X = forward, group.position = ground below chassis center
  // ---------------------------------------------------------------------------
  function makeWheel(parent, x, y, z, diameter, thickness, rubberMat, rimMat, darkMat, lugMat) {
    var w = grp(parent, x, y, z);
    cylZ(w, rubberMat, 0, 0, 0, diameter, thickness);
    cylZ(w, rimMat, 0, 0, 0, diameter * 0.56, thickness + 0.03);
    cylZ(w, darkMat, 0, 0, 0, diameter * 0.18, thickness + 0.06);
    // Small offset lug makes wheel rotation visible when rolling
    box(w, lugMat, diameter * 0.17, 0, (thickness + 0.05) * 0.5, 0.09, 0.06, 0.03);
    return w;
  }

  function makeDoor(parent, side, xHinge, yMid, zSide, width, height, paint, glass, dark, burnt) {
    var dg = grp(parent, xHinge, yMid, side * zSide);
    box(dg, paint, -width * 0.5, 0, 0, width, height, 0.05);
    if (!burnt) {
      box(dg, glass, -width * 0.5, height * 0.22, side * 0.033, width * 0.72, height * 0.30, 0.02);
      box(dg, dark, -width * 0.22, -height * 0.20, side * 0.038, 0.13, 0.045, 0.035);
    }
    if (burnt) dg.rotation.y = side * 0.78;
    return dg;
  }

  function createTruck(opts) {
    opts = opts || {};
    var type = opts.type === 'technical' ? 'technical' : 'cargo';
    var burnt = !!opts.burnt;
    var canvasTop = opts.canvasTop !== undefined ? !!opts.canvasTop : (type === 'cargo');
    var mountedMG = opts.mountedMG !== undefined ? !!opts.mountedMG : (type === 'technical');
    var baseColor = (typeof opts.color === 'number') ? opts.color : 0x8a5a3b;

    var paint = solidMat(burnt ? 0x2b2622 : baseColor);
    var paintDark = solidMat(burnt ? 0x1e1b19 : shade(baseColor, 0.72));
    var metal = solidMat(burnt ? 0x1a1817 : 0x34322e);
    var metalLight = solidMat(burnt ? 0x3a352f : 0x918b7c);
    var rubber = solidMat(burnt ? 0x1a1918 : 0x2a2825);
    var rim = solidMat(burnt ? 0x3c3833 : 0x9a9384);
    var glass = solidMat(burnt ? 0x0d0d0d : 0x1b262e);
    var wood = texMat('wood', burnt ? 0x2a231d : 0x6b5238);
    var canvasMat = getCanvasMat();
    var charredMat = texMat('charred', 0x26221e);
    var rustMat = texMat('rust', burnt ? 0x3b2a20 : 0x774832);
    var lampMat = solidMat(burnt ? 0x151515 : 0xe8dfc0);

    var group = new THREE.Group();
    var bodyGroup = grp(group, 0, 0, 0);
    var wheels = [];
    var hitMeshes = [];
    // Turret/gun pivots always exist (empty stubs when no MG is mounted)
    var turretPivot = grp(bodyGroup, 0, 2.45, 0);
    var gunPivot = grp(turretPivot, 0, 0, 0);
    var gunMuzzle = new THREE.Object3D();
    gunMuzzle.position.set(1.45, 0, 0);
    gunPivot.add(gunMuzzle);

    function addHit(x, y, z, sx, sy, sz, part) {
      var m = hitBox(group, x, y, z, sx, sy, sz, {
        isTruckHit: true, truckPart: part
      });
      hitMeshes.push(m);
      return m;
    }

    // -------------------------------------------------------------------------
    if (type === 'cargo') {
      // Frame rails + crossbars
      box(bodyGroup, metal, 0, 0.78, 0.62, 7.0, 0.16, 0.14);
      box(bodyGroup, metal, 0, 0.78, -0.62, 7.0, 0.16, 0.14);
      box(bodyGroup, metal, 2.9, 0.78, 0, 0.16, 0.14, 1.3);
      box(bodyGroup, metal, -2.0, 0.78, 0, 0.16, 0.14, 1.3);

      // 6 wheels: 1 front axle, 2 rear axles
      var axles = [2.35, -1.70, -2.95];
      for (var ai = 0; ai < axles.length; ai++) {
        for (var side = -1; side <= 1; side += 2) {
          var missing = burnt && ai > 0 && side === 1;
          if (missing) {
            cylZ(bodyGroup, metal, axles[ai], 0.50, side * 1.12, 0.36, 0.12);
          } else {
            wheels.push(makeWheel(group, axles[ai], 0.50, side * 1.12,
              1.00, 0.30, rubber, rim, metal, metalLight));
          }
        }
      }

      // Bumper
      box(bodyGroup, metal, 3.68, 0.84, 0, 0.18, 0.26, 2.36);

      // Hood (separate group so a burnt truck can pop it open)
      var hoodGrp = grp(bodyGroup, burnt ? 2.36 : 2.55, burnt ? 1.32 : 1.24, burnt ? 0.05 : 0);
      box(hoodGrp, burnt ? charredMat : paint, 0, 0.03, 0, 2.15, 0.78, 2.10);
      if (burnt) hoodGrp.rotation.z = 0.36;
      // Radiator grille + chrome slats + headlights
      box(bodyGroup, metal, 3.64, 1.24, 0, 0.09, 0.56, 1.44);
      if (!burnt) {
        for (var sl = 0; sl < 3; sl++) {
          box(bodyGroup, metalLight, 3.70, 1.08 + sl * 0.16, 0, 0.035, 0.04, 1.32);
        }
      }
      box(bodyGroup, lampMat, 3.64, 1.00, 0.88, 0.08, 0.22, 0.26);
      box(bodyGroup, lampMat, 3.64, 1.00, -0.88, 0.08, 0.22, 0.26);

      // Cab (x from -0.05 to 1.50, roof y ~2.42)
      box(bodyGroup, paint, 0.72, 1.72, 0, 1.55, 1.35, 2.30);
      box(bodyGroup, paintDark, 0.72, 2.42, 0, 1.58, 0.10, 2.34);
      // Windshield (slanted backwards at top)
      if (!burnt) {
        box(bodyGroup, glass, 1.49, 1.98, 0, 0.05, 0.60, 2.00, 0, 0, 0.20);
      } else {
        box(bodyGroup, glass, 1.49, 1.98, 0, 0.05, 0.56, 1.96, 0, 0, 0.20);
      }
      // Doors with windows/handles (swung open when burnt)
      makeDoor(bodyGroup, 1, 1.44, 1.66, 1.17, 0.94, 0.96, paint, glass, metal, burnt);
      makeDoor(bodyGroup, -1, 1.44, 1.66, 1.17, 0.94, 0.96, paint, glass, metal, burnt);
      // Mirrors on stalks
      box(bodyGroup, metal, 1.36, 2.02, 1.26, 0.04, 0.04, 0.24);
      box(bodyGroup, metal, 1.36, 2.02, -1.26, 0.04, 0.04, 0.24);
      box(bodyGroup, metalLight, 1.36, 2.10, 1.39, 0.06, 0.22, 0.14);
      box(bodyGroup, metalLight, 1.36, 2.10, -1.39, 0.06, 0.22, 0.14);

      // Exhaust stack behind cab
      cylY(bodyGroup, metal, -0.05, 2.10, 1.10, 0.11, 1.90);
      // Side fuel tanks (protrude past the body side -> easy 'fuel' hits)
      cylX(bodyGroup, rustMat, -1.30, 0.82, 1.34, 0.48, 1.40);
      cylX(bodyGroup, rustMat, -1.30, 0.82, -1.34, 0.48, 1.40);
      // Tool box
      box(bodyGroup, metal, -0.45, 0.94, -1.30, 0.85, 0.42, 0.38);
      // Spare wheel behind cab
      cylZ(bodyGroup, rubber, -0.22, 1.52, 1.28, 0.90, 0.22);
      cylZ(bodyGroup, rim, -0.22, 1.52, 1.31, 0.48, 0.24);

      // Cargo bed: floor, side boards, tailboard, stakes, benches
      box(bodyGroup, wood, -1.65, 1.18, 0, 4.20, 0.14, 2.34);
      box(bodyGroup, paintDark, -1.65, 1.62, 1.19, 4.20, 0.86, 0.10);
      box(bodyGroup, paintDark, -1.65, 1.62, -1.19, 4.20, 0.86, 0.10);
      box(bodyGroup, paintDark, 0.42, 1.62, 0, 0.10, 0.86, 2.36);
      box(bodyGroup, paintDark, -3.72, 1.62, 0, 0.10, 0.86, 2.36);
      for (var st = 0; st < 3; st++) {
        var sx = -0.30 - st * 1.45;
        box(bodyGroup, paintDark, sx, 1.62, 1.22, 0.10, 0.92, 0.08);
        box(bodyGroup, paintDark, sx, 1.62, -1.22, 0.10, 0.92, 0.08);
      }
      box(bodyGroup, wood, -1.65, 1.48, 0.82, 3.60, 0.08, 0.38);
      box(bodyGroup, wood, -1.65, 1.48, -0.82, 3.60, 0.08, 0.38);

      // Canvas canopy (or burnt ribs)
      if (canvasTop && !burnt) {
        var arch = new THREE.Mesh(canvasArchGeo, canvasMat);
        arch.position.set(-1.55, 2.02, 0);
        arch.castShadow = true;
        arch.receiveShadow = true;
        bodyGroup.add(arch);
      } else if (burnt) {
        for (var rb = 0; rb < 5; rb++) {
          var rib = new THREE.Mesh(ribArchGeo, charredMat);
          rib.position.set(-3.30 + rb * 0.92, 2.02, 0);
          rib.castShadow = true;
          rib.receiveShadow = true;
          bodyGroup.add(rib);
        }
      }

      // Hitboxes: engine / body (cab + bed) / protruding fuel tanks, no gaps
      addHit(2.45, 1.05, 0, 2.46, 1.58, 2.32, 'engine');          // x 1.22..3.68
      addHit(0.62, 1.75, 0, 1.26, 1.72, 2.42, 'body');            // x -0.01..1.25
      addHit(-1.65, 2.05, 0, 3.72, 2.40, 2.46, 'body');           // x -3.51..0.21
      addHit(-1.30, 0.86, 1.38, 1.55, 0.72, 0.56, 'fuel');        // z 1.10..1.66
      addHit(-1.30, 0.86, -1.38, 1.55, 0.72, 0.56, 'fuel');       // z -1.66..-1.10

      if (burnt) {
        bodyGroup.rotation.z = 0.05;
        bodyGroup.rotation.x = -0.04;
      }
    } else {
      // -----------------------------------------------------------------------
      // TECHNICAL (pickup with turret MG), length ~5.3 m, width ~2.1 m
      // -----------------------------------------------------------------------
      box(bodyGroup, metal, 0, 0.68, 0.56, 5.00, 0.14, 0.12);
      box(bodyGroup, metal, 0, 0.68, -0.56, 5.00, 0.14, 0.12);
      box(bodyGroup, metal, 2.64, 0.72, 0, 0.15, 0.22, 2.06);
      box(bodyGroup, metal, -2.62, 0.72, 0, 0.12, 0.20, 2.02);

      // 4 wheels, radius 0.48
      for (var ax = 0; ax < 2; ax++) {
        var px = ax === 0 ? 1.75 : -1.70;
        for (var s = -1; s <= 1; s += 2) {
          var miss = burnt && ax === 1 && s === 1;
          if (miss) {
            cylZ(bodyGroup, metal, px, 0.48, s * 1.00, 0.34, 0.10);
          } else {
            wheels.push(makeWheel(group, px, 0.48, s * 1.00,
              0.96, 0.27, rubber, rim, metal, metalLight));
          }
        }
      }

      // Hood
      var hoodT = grp(bodyGroup, burnt ? 1.80 : 1.85, burnt ? 1.20 : 1.12, burnt ? 0.05 : 0);
      box(hoodT, burnt ? charredMat : paint, 0, 0, 0, 1.55, 0.58, 1.92);
      if (burnt) hoodT.rotation.z = 0.34;
      box(bodyGroup, metal, 2.63, 1.12, 0, 0.07, 0.44, 1.26);
      if (!burnt) {
        box(bodyGroup, metalLight, 2.68, 1.12, 0, 0.03, 0.04, 1.16);
      }
      box(bodyGroup, lampMat, 2.62, 0.98, 0.78, 0.07, 0.19, 0.23);
      box(bodyGroup, lampMat, 2.62, 0.98, -0.78, 0.07, 0.19, 0.23);

      // Cab
      box(bodyGroup, paint, 0.30, 1.42, 0, 1.55, 1.00, 1.98);
      box(bodyGroup, paintDark, 0.30, 1.93, 0, 1.56, 0.08, 2.02);
      box(bodyGroup, glass, 1.06, 1.66, 0, 0.05, 0.48, 1.70, 0, 0, 0.25);
      makeDoor(bodyGroup, 1, 1.03, 1.42, 1.00, 0.76, 0.78, paint, glass, metal, burnt);
      makeDoor(bodyGroup, -1, 1.03, 1.42, 1.00, 0.76, 0.78, paint, glass, metal, burnt);
      // Mirrors
      box(bodyGroup, metal, 0.96, 1.74, 1.10, 0.04, 0.04, 0.18);
      box(bodyGroup, metal, 0.96, 1.74, -1.10, 0.04, 0.04, 0.18);
      box(bodyGroup, metalLight, 0.96, 1.80, 1.20, 0.05, 0.18, 0.12);
      box(bodyGroup, metalLight, 0.96, 1.80, -1.20, 0.05, 0.18, 0.12);

      // Roof rack with jerry can & ammo crate
      box(bodyGroup, metal, 0.30, 2.01, 0.84, 1.45, 0.05, 0.05);
      box(bodyGroup, metal, 0.30, 2.01, -0.84, 1.45, 0.05, 0.05);
      box(bodyGroup, metal, 0.98, 2.01, 0, 0.05, 0.05, 1.70);
      box(bodyGroup, metal, -0.38, 2.01, 0, 0.05, 0.05, 1.70);
      box(bodyGroup, rustMat, 0.55, 2.13, -0.52, 0.30, 0.30, 0.20);
      box(bodyGroup, wood, -0.08, 2.10, 0.42, 0.50, 0.26, 0.34);

      // Open pickup bed
      box(bodyGroup, wood, -1.58, 1.06, 0, 2.10, 0.12, 2.02);
      box(bodyGroup, paintDark, -1.58, 1.28, 1.00, 2.10, 0.42, 0.08);
      box(bodyGroup, paintDark, -1.58, 1.28, -1.00, 2.10, 0.42, 0.08);
      box(bodyGroup, paintDark, -2.60, 1.28, 0, 0.08, 0.42, 2.02);
      box(bodyGroup, metal, -2.65, 1.28, 0, 0.05, 0.08, 0.22);
      // Spare wheel + side jerry cans
      cylZ(bodyGroup, rubber, -0.72, 1.18, -1.10, 0.82, 0.20);
      cylZ(bodyGroup, rim, -0.72, 1.18, -1.13, 0.44, 0.22);
      box(bodyGroup, rustMat, -2.15, 1.32, 1.10, 0.28, 0.38, 0.18);
      box(bodyGroup, rustMat, -2.15, 1.32, -1.10, 0.28, 0.38, 0.18);

      // Turret & heavy machine gun (local +X = barrel forward)
      turretPivot.position.set(-1.25, 1.15, 0);
      gunPivot.position.set(0, 0.55, 0);
      gunMuzzle.position.set(1.62, 0.02, 0);
      if (mountedMG) {
        var gunMetal = solidMat(burnt ? 0x201e1c : 0x3a3935);
        var shieldMat = solidMat(burnt ? 0x272320 : 0x4a463d);
        cylY(turretPivot, gunMetal, 0, 0.12, 0, 0.42, 0.24);
        cylY(turretPivot, gunMetal, 0, 0.34, 0, 0.14, 0.36);
        // Receiver + long barrel + cooling jacket + muzzle brake
        box(gunPivot, gunMetal, 0, 0, 0, 0.65, 0.22, 0.20);
        cylX(gunPivot, gunMetal, 0.95, 0.02, 0, 0.085, 1.25);
        cylX(gunPivot, shieldMat, 0.72, 0.02, 0, 0.14, 0.55);
        cylX(gunPivot, gunMetal, 1.48, 0.02, 0, 0.13, 0.20);
        // Ammo box & belt, rear handles
        box(gunPivot, rustMat, -0.16, -0.23, -0.28, 0.38, 0.28, 0.22);
        box(gunPivot, metalLight, -0.05, -0.10, -0.12, 0.18, 0.08, 0.05);
        box(gunPivot, gunMetal, -0.44, -0.10, 0.13, 0.26, 0.05, 0.05);
        box(gunPivot, gunMetal, -0.44, -0.10, -0.13, 0.26, 0.05, 0.05);
        // Armored shield: two side leaves + top/bottom strips, sight slit open
        box(gunPivot, shieldMat, 0.35, 0.02, 0.28, 0.06, 0.52, 0.36);
        box(gunPivot, shieldMat, 0.35, 0.02, -0.28, 0.06, 0.52, 0.36);
        box(gunPivot, shieldMat, 0.35, 0.30, 0, 0.06, 0.10, 0.72);
        box(gunPivot, shieldMat, 0.35, -0.24, 0, 0.06, 0.16, 0.72);
      }

      // Hitboxes (no gaps: engine x 1.05..2.65, cab -0.475..1.075, bed -2.655..-0.505)
      addHit(1.85, 1.12, 0, 1.62, 1.42, 2.04, 'engine');
      addHit(0.30, 1.50, 0, 1.56, 1.52, 2.08, 'body');
      addHit(-1.56, 1.62, 0, 2.20, 1.40, 2.10, 'body');
      addHit(-0.90, 0.88, 1.20, 1.55, 0.70, 0.48, 'fuel');
      addHit(-0.90, 0.88, -1.20, 1.55, 0.70, 0.48, 'fuel');

      if (burnt) {
        bodyGroup.rotation.z = 0.05;
        bodyGroup.rotation.x = -0.04;
      }
    }

    var muzzleCab = new THREE.Object3D();
    muzzleCab.position.set(type === 'cargo' ? 1.10 : 0.40, type === 'cargo' ? 2.55 : 2.10, 0);
    group.add(muzzleCab);

    var bodyMeshes = [];
    bodyGroup.traverse(function (o) {
      if (o.isMesh) bodyMeshes.push(o);
    });

    return {
      group: group,
      wheels: wheels,
      turretPivot: turretPivot,
      gunPivot: gunPivot,
      gunMuzzle: gunMuzzle,
      hitMeshes: hitMeshes,
      bodyMeshes: bodyMeshes,
      muzzleCab: muzzleCab
    };
  }

  // ---------------------------------------------------------------------------
  // Soldiers: group.position = feet on ground, local +Z = forward
  // Left = +X, right = -X (for a person facing +Z with +Y up)
  // ---------------------------------------------------------------------------
  var SOLDIER_VARIANTS = [
    { shirt: 0xC4AC86, pants: 0x8B7A5E, vest: 0x6E5840, hat: 'kefiya', hatCol: 0xD6C39D, skin: 0xB98D68, camo: false },
    { shirt: 0x6B6B4E, pants: 0x7E826B, vest: 0x5A523E, hat: 'cap', hatCol: 0x747259, skin: 0x9E7655, camo: true },
    { shirt: 0x7E826B, pants: 0x6B6B4E, vest: 0x4F4E43, hat: 'cap', hatCol: 0x5D604E, skin: 0x8A6346, camo: true },
    { shirt: 0x3E3B36, pants: 0x4A463E, vest: 0x2E2C28, hat: 'turban', hatCol: 0xC9B995, skin: 0x9E7655, camo: false },
    { shirt: 0x9CA48A, pants: 0x6E6A5A, vest: 0x5C4E3C, hat: 'beanie', hatCol: 0x4E4E42, skin: 0xB98D68, camo: true }
  ];

  function createSoldier(opts) {
    opts = opts || {};
    var v = (((opts.variant || 0) % 5) + 5) % 5;
    var pal = SOLDIER_VARIANTS[v];

    var shirtMat = pal.camo ? texMat('camo', pal.shirt, 0xffffff) : solidMat(pal.shirt);
    var pantsMat = solidMat(pal.pants);
    var vestMat = solidMat(pal.vest);
    var hatMat = texMat('sandbag', pal.hatCol, 0xf2ead8);
    var skinMat = solidMat(pal.skin);
    var bootMat = solidMat(0x2B2723);
    var gunMetal = solidMat(0x242321);
    var woodMat = solidMat(0x5A3D24);
    var bandMat = solidMat(0x2B2620);

    var group = new THREE.Group();
    // fallPivot is the pivot used for the death fall; root is an alias to it.
    var fallPivot = grp(group, 0, 0, 0);
    var pelvis = grp(fallPivot, 0, 0.92, 0);
    var hitMeshes = [];

    function addHit(parent, x, y, z, sx, sy, sz, zone) {
      var m = hitBox(parent, x, y, z, sx, sy, sz, {
        isSoldierHit: true, hitZone: zone
      });
      hitMeshes.push(m);
      return m;
    }

    box(pelvis, pantsMat, 0, -0.02, 0, 0.36, 0.20, 0.26);

    var torso = grp(pelvis, 0, 0.06, 0);
    box(torso, shirtMat, 0, 0.28, 0, 0.44, 0.50, 0.26);
    box(torso, vestMat, 0, 0.26, 0.01, 0.48, 0.44, 0.30);
    box(torso, vestMat, -0.11, 0.14, 0.17, 0.13, 0.12, 0.06);
    box(torso, vestMat, 0.11, 0.14, 0.17, 0.13, 0.12, 0.06);
    addHit(torso, 0, 0.27, 0, 0.56, 0.68, 0.42, 'torso');

    var head = grp(torso, 0, 0.59, 0);
    box(head, skinMat, 0, 0.12, 0, 0.22, 0.24, 0.22);
    if (pal.hat === 'kefiya') {
      box(head, hatMat, 0, 0.235, 0, 0.27, 0.09, 0.27);
      box(head, hatMat, 0, 0.13, -0.13, 0.26, 0.20, 0.05);
      cylY(head, bandMat, 0, 0.245, 0, 0.29, 0.045);
    } else if (pal.hat === 'turban') {
      box(head, hatMat, 0, 0.235, 0, 0.29, 0.12, 0.29);
      box(head, hatMat, 0, 0.16, -0.02, 0.27, 0.07, 0.27);
    } else if (pal.hat === 'beanie') {
      sph(head, hatMat, 0, 0.22, 0, 0.26, 0.16, 0.26);
    } else {
      box(head, hatMat, 0, 0.235, 0, 0.25, 0.10, 0.25);
      box(head, hatMat, 0, 0.20, 0.15, 0.23, 0.035, 0.10);
    }
    addHit(head, 0, 0.14, 0, 0.32, 0.36, 0.34, 'head');

    function makeArm(side, xPos) {
      var arm = grp(torso, side * xPos, 0.50, 0);
      box(arm, shirtMat, 0, -0.14, 0, 0.14, 0.28, 0.15);
      addHit(arm, 0, -0.15, 0, 0.22, 0.34, 0.22, 'limb');
      var fore = grp(arm, 0, -0.28, 0);
      box(fore, shirtMat, 0, -0.13, 0, 0.12, 0.26, 0.13);
      box(fore, skinMat, 0, -0.28, 0, 0.10, 0.09, 0.11);
      return { arm: arm, fore: fore };
    }
    var lA = makeArm(1, 0.27);
    var rA = makeArm(-1, 0.27);

    function makeLeg(side, xPos) {
      var leg = grp(pelvis, side * xPos, -0.04, 0);
      box(leg, pantsMat, 0, -0.21, 0, 0.18, 0.42, 0.20);
      addHit(leg, 0, -0.21, 0, 0.26, 0.50, 0.28, 'limb');
      var knee = grp(leg, 0, -0.42, 0);
      box(knee, pantsMat, 0, -0.20, 0, 0.15, 0.40, 0.17);
      box(knee, bootMat, 0, -0.395, 0.05, 0.17, 0.11, 0.28);
      addHit(knee, 0, -0.23, 0, 0.24, 0.50, 0.26, 'limb');
      return { leg: leg, knee: knee };
    }
    var lL = makeLeg(1, 0.13);
    var rL = makeLeg(-1, 0.13);

    // AK-style rifle inside weaponMount (mount's local +Z = barrel direction)
    var weaponMount = grp(torso, -0.10, 0.40, 0.14);
    var rifle = grp(weaponMount, 0, 0, 0);
    box(rifle, gunMetal, 0, 0, 0.06, 0.08, 0.12, 0.36);
    box(rifle, woodMat, 0, -0.02, -0.22, 0.07, 0.11, 0.26);
    box(rifle, woodMat, 0, 0, 0.34, 0.07, 0.09, 0.26);
    cylZ(rifle, gunMetal, 0, 0.015, 0.56, 0.035, 0.30);
    box(rifle, gunMetal, 0, 0.07, 0.66, 0.02, 0.07, 0.03);
    box(rifle, gunMetal, 0, -0.14, 0.14, 0.06, 0.22, 0.08, 0.24, 0, 0);
    box(rifle, gunMetal, 0, -0.25, 0.19, 0.055, 0.14, 0.075, 0.50, 0, 0);
    var muzzle = new THREE.Object3D();
    muzzle.position.set(0, 0.015, 0.74);
    rifle.add(muzzle);

    return {
      group: group,
      parts: {
        root: fallPivot,
        fallPivot: fallPivot,
        pelvis: pelvis,
        torso: torso,
        head: head,
        lArm: lA.arm,
        rArm: rA.arm,
        lForearm: lA.fore,
        rForearm: rA.fore,
        lLeg: lL.leg,
        rLeg: rL.leg,
        lKnee: lL.knee,
        rKnee: rL.knee,
        rifle: rifle,
        muzzle: muzzle,
        weaponMount: weaponMount
      },
      hitMeshes: hitMeshes,
      mats: {
        shirt: shirtMat, pants: pantsMat, vest: vestMat,
        hat: hatMat, skin: skinMat, boot: bootMat,
        metal: gunMetal, wood: woodMat
      }
    };
  }

  // ---------------------------------------------------------------------------
  // Deterministic soldier posing
  // ---------------------------------------------------------------------------
  function resetSoldierJoints(p) {
    p.root.position.set(0, 0, 0);
    p.root.rotation.set(0, 0, 0);
    p.pelvis.position.set(0, 0.92, 0);
    p.pelvis.rotation.set(0, 0, 0);
    p.torso.position.set(0, 0.06, 0);
    p.torso.rotation.set(0, 0, 0);
    p.head.rotation.set(0, 0, 0);
    p.lArm.rotation.set(0, 0, 0);
    p.rArm.rotation.set(0, 0, 0);
    p.lForearm.rotation.set(0, 0, 0);
    p.rForearm.rotation.set(0, 0, 0);
    p.lLeg.rotation.set(0, 0, 0);
    p.rLeg.rotation.set(0, 0, 0);
    p.lKnee.rotation.set(0, 0, 0);
    p.rKnee.rotation.set(0, 0, 0);
    p.weaponMount.position.set(-0.10, 0.40, 0.14);
    p.weaponMount.rotation.set(0, 0, 0);
    p.weaponMount.quaternion.identity();
    p.rifle.position.set(0, 0, 0);
    p.rifle.rotation.set(0, 0, 0);
  }

  function aimWeaponAt(rig, aimWorldPos) {
    if (!aimWorldPos) return;
    rig.group.updateMatrixWorld(true);
    var mount = rig.parts.weaponMount;
    var parent = mount.parent;
    var localTarget = parent.worldToLocal(aimWorldPos.clone());
    var localOrigin = parent.worldToLocal(mount.getWorldPosition(new THREE.Vector3()));
    var dir = localTarget.sub(localOrigin);
    if (dir.lengthSq() < 1e-8) return;
    dir.normalize();
    // yaw around +Y, pitch around local +X (negative pitch raises +Z)
    var yaw = Math.atan2(dir.x, dir.z);
    var pitch = Math.asin(clamp(dir.y, -1, 1));
    mount.quaternion.setFromEuler(new THREE.Euler(-pitch, yaw, 0, 'YXZ'));
  }

  function applyAim(rig, aimWorldPos) {
    if (!aimWorldPos) return;
    rig.group.updateMatrixWorld(true);
    var tLocal = rig.group.worldToLocal(aimWorldPos.clone());
    var yaw = Math.atan2(tLocal.x, tLocal.z);
    rig.parts.torso.rotation.y = clamp(yaw * 0.45, -0.35, 0.35);
    rig.parts.head.rotation.y = clamp(yaw * 0.55, -0.45, 0.45);
    rig.group.updateMatrixWorld(true);
    aimWeaponAt(rig, aimWorldPos);
  }

  function animateSoldier(rig, state, timeSec, aimWorldPos) {
    if (!rig || !rig.parts) return;
    state = state || {};
    var p = rig.parts;
    var mode = state.mode || 'crouch';
    var t = timeSec || 0;
    resetSoldierJoints(p);

    if (mode === 'run' || mode === 'walk') {
      var isRun = mode === 'run';
      var freq = isRun ? 9.5 : 5.2;
      var amp = isRun ? 0.75 : 0.40;
      var ph = t * freq;
      var s = Math.sin(ph);
      p.pelvis.position.y = 0.92 + (isRun ? 0.045 : 0.018) * Math.abs(Math.sin(ph));
      p.torso.rotation.x = isRun ? 0.16 : 0.06;
      p.torso.rotation.y = -0.07 * s;
      p.head.rotation.x = isRun ? -0.10 : -0.04;
      p.lLeg.rotation.x = -amp * s;
      p.rLeg.rotation.x = amp * s;
      p.lKnee.rotation.x = (isRun ? 0.25 : 0.12) + (isRun ? 0.90 : 0.45) * Math.max(0, -s);
      p.rKnee.rotation.x = (isRun ? 0.25 : 0.12) + (isRun ? 0.90 : 0.45) * Math.max(0, s);
      p.lArm.rotation.x = -0.90;
      p.rArm.rotation.x = -0.95;
      p.lArm.rotation.z = -0.32;
      p.rArm.rotation.z = 0.28;
      p.lForearm.rotation.x = -0.95;
      p.rForearm.rotation.x = -0.80;
      p.weaponMount.rotation.set(-0.08, 0, 0);
    } else if (mode === 'crouch') {
      // Low silhouette: hip 0.43, torso lean 0.96, head tucked -> top ~1.09 m
      p.pelvis.position.y = 0.43;
      p.lLeg.rotation.x = -1.45;
      p.rLeg.rotation.x = -1.38;
      p.lKnee.rotation.x = 2.16;
      p.rKnee.rotation.x = 2.19;
      p.torso.rotation.x = 0.96;
      p.head.rotation.x = -0.58;
      p.lArm.rotation.x = -1.00;
      p.rArm.rotation.x = -0.95;
      p.lArm.rotation.z = -0.30;
      p.rArm.rotation.z = 0.28;
      p.lForearm.rotation.x = -0.95;
      p.rForearm.rotation.x = -0.90;
      p.weaponMount.rotation.set(-0.94, 0, 0);
    } else if (mode === 'aim_crouch') {
      // Kneeling peek over 1.15 m cover: top ~1.38 m
      p.pelvis.position.y = 0.56;
      p.lLeg.rotation.x = -1.30;
      p.rLeg.rotation.x = -1.10;
      p.lKnee.rotation.x = 1.74;
      p.rKnee.rotation.x = 1.85;
      p.torso.rotation.x = 0.60;
      p.head.rotation.x = -0.42;
      p.lArm.rotation.x = -1.30;
      p.rArm.rotation.x = -1.18;
      p.lArm.rotation.z = -0.34;
      p.rArm.rotation.z = 0.22;
      p.lForearm.rotation.x = -0.45;
      p.rForearm.rotation.x = -0.60;
      applyAim(rig, aimWorldPos);
      if (!aimWorldPos) p.weaponMount.rotation.set(-0.58, 0, 0);
    } else if (mode === 'aim_stand') {
      p.pelvis.position.y = 0.92;
      p.lLeg.rotation.x = -0.12;
      p.rLeg.rotation.x = 0.10;
      p.lLeg.rotation.z = -0.05;
      p.rLeg.rotation.z = 0.05;
      p.lKnee.rotation.x = 0.14;
      p.rKnee.rotation.x = 0.10;
      p.torso.rotation.x = 0.06;
      p.head.rotation.x = -0.05;
      p.lArm.rotation.x = -1.28;
      p.rArm.rotation.x = -1.15;
      p.lArm.rotation.z = -0.34;
      p.rArm.rotation.z = 0.18;
      p.lForearm.rotation.x = -0.42;
      p.rForearm.rotation.x = -0.60;
      applyAim(rig, aimWorldPos);
      if (!aimWorldPos) p.weaponMount.rotation.set(-0.06, 0, 0);
    } else if (mode === 'mount_mg') {
      var mgSeat = (typeof state.seatHeight === 'number') ? state.seatHeight : 0;
      p.pelvis.position.y = 0.66 + mgSeat;
      p.lLeg.rotation.x = -1.05;
      p.rLeg.rotation.x = -0.95;
      p.lKnee.rotation.x = 1.45;
      p.rKnee.rotation.x = 1.35;
      p.torso.rotation.x = 0.18;
      p.head.rotation.x = -0.12;
      p.lArm.rotation.x = -1.45;
      p.rArm.rotation.x = -1.40;
      p.lArm.rotation.z = -0.18;
      p.rArm.rotation.z = 0.18;
      p.lForearm.rotation.x = -0.25;
      p.rForearm.rotation.x = -0.25;
      applyAim(rig, aimWorldPos);
      if (!aimWorldPos) p.weaponMount.rotation.set(-0.18, 0, 0);
    } else if (mode === 'seat') {
      var seatH = (typeof state.seatHeight === 'number') ? state.seatHeight : 0;
      p.pelvis.position.y = 0.52 + seatH;
      p.torso.rotation.x = -0.05;
      p.head.rotation.x = 0.05;
      p.lLeg.rotation.x = -1.45;
      p.rLeg.rotation.x = -1.45;
      p.lKnee.rotation.x = 1.50;
      p.rKnee.rotation.x = 1.50;
      p.lArm.rotation.x = -0.65;
      p.rArm.rotation.x = -0.60;
      p.lArm.rotation.z = -0.22;
      p.rArm.rotation.z = 0.22;
      p.lForearm.rotation.x = -0.75;
      p.rForearm.rotation.x = -0.70;
      // Rifle resting across the knees, pointing forward and slightly down
      p.weaponMount.rotation.set(0.30, 0, 0);
    } else if (mode === 'hit') {
      var hitT = clamp(state.hitT === undefined ? 0 : state.hitT, 0, 1);
      var env = Math.sin(hitT * Math.PI);
      p.pelvis.position.y = 0.92 - 0.06 * env;
      p.torso.rotation.x = -0.35 * env;
      p.head.rotation.x = -0.25 * env;
      p.lArm.rotation.x = -0.55 - 0.35 * env;
      p.rArm.rotation.x = -0.55 - 0.35 * env;
      p.lArm.rotation.z = -0.30 - 0.35 * env;
      p.rArm.rotation.z = 0.30 + 0.35 * env;
      p.lForearm.rotation.x = -0.55;
      p.rForearm.rotation.x = -0.55;
      p.lLeg.rotation.x = -0.15;
      p.rLeg.rotation.x = 0.12;
      p.weaponMount.rotation.set(0.35 * env, 0, 0);
    } else if (mode === 'dead') {
      var raw = clamp(state.deathT === undefined ? 1 : state.deathT, 0, 1);
      var fall = raw * raw * (3 - 2 * raw); // smoothstep
      var variant = (((state.deadVariant || 0) % 3) + 3) % 3;
      // Geometry of the fall: fallPivot at y = 0.17, pelvis at local (0,0,0)
      // at fall = 1. Rotating +/-PI/2 about X (or ~PI/2 about Z) lays the whole
      // body in the horizontal plane y = 0.17 +/- body thickness (~0.12).
      p.root.position.set(0, 0.17 * fall, 0);
      p.pelvis.position.y = 0.92 * (1 - fall);
      if (variant === 0) p.root.rotation.x = (Math.PI / 2) * fall;       // face down
      else if (variant === 1) p.root.rotation.x = -(Math.PI / 2) * fall; // on back
      else p.root.rotation.z = 1.48 * fall;                              // on side
      p.torso.rotation.x = -0.10 * fall;
      p.head.rotation.x = 0.15 * fall;
      p.lLeg.rotation.x = -0.18 * fall;
      p.rLeg.rotation.x = 0.12 * fall;
      p.lLeg.rotation.z = -0.16 * fall;
      p.rLeg.rotation.z = 0.16 * fall;
      p.lKnee.rotation.x = 0.28 * fall;
      p.rKnee.rotation.x = 0.20 * fall;
      p.lArm.rotation.x = -0.25 * fall;
      p.rArm.rotation.x = 0.20 * fall;
      p.lArm.rotation.z = -0.55 * fall;
      p.rArm.rotation.z = 0.55 * fall;
      p.lForearm.rotation.x = -0.20 * fall;
      p.rForearm.rotation.x = -0.15 * fall;
      p.weaponMount.rotation.set(0.40 * fall, 0, 0);
    } else {
      // Unknown mode -> crouch
      animateSoldier(rig, { mode: 'crouch' }, timeSec, aimWorldPos);
    }
  }

  function getMuzzleWorld(rig, outVec) {
    var out = outVec || new THREE.Vector3();
    rig.group.updateMatrixWorld(true);
    rig.parts.muzzle.getWorldPosition(out);
    return out;
  }

  // ---------------------------------------------------------------------------
  // Prone sniper on the ledge: local -Z = view / barrel direction
  // ---------------------------------------------------------------------------
  function createSniperProne() {
    var g = new THREE.Group();
    var ghillie = texMat('ghillie', 0x5E6244, 0xffffff);
    var cloth = texMat('camo', 0x6B6B4E, 0xffffff);
    var dark = solidMat(0x2C2A25);
    var pack = texMat('canvasCloth', 0x6B6046, 0xffffff);
    var metal = solidMat(0x242320);
    var fde = solidMat(0x6F654E);
    var glass = solidMat(0x142430);
    var stripA = solidMat(0x5B5F43);
    var stripB = solidMat(0x8E8161);

    // Prone torso and legs, silhouette height ~0.40 m
    box(g, ghillie, 0, 0.18, 0.12, 0.60, 0.28, 0.92);
    box(g, cloth, 0.15, 0.13, 0.78, 0.20, 0.20, 0.52, -0.04, 0, 0);
    box(g, cloth, -0.15, 0.13, 0.78, 0.20, 0.20, 0.52, -0.04, 0, 0);
    box(g, dark, 0.15, 0.11, 1.02, 0.19, 0.16, 0.24);
    box(g, dark, -0.15, 0.11, 1.02, 0.19, 0.16, 0.24);
    // Hooded head forward (-Z)
    box(g, ghillie, 0, 0.26, -0.42, 0.26, 0.24, 0.26);
    box(g, dark, 0, 0.25, -0.54, 0.17, 0.14, 0.06);
    // Arms braced on rifle
    box(g, ghillie, 0.20, 0.23, -0.30, 0.14, 0.15, 0.46, 0, 0, -0.15);
    box(g, ghillie, -0.20, 0.21, -0.46, 0.14, 0.14, 0.46, 0, 0, 0.15);
    // Backpack and ammo pouch beside right hand
    box(g, pack, 0.30, 0.22, 0.32, 0.34, 0.28, 0.44);
    box(g, pack, 0.28, 0.17, -0.10, 0.20, 0.18, 0.22);

    // Ghillie strips / rags across back and shoulders
    var strips = [
      [-0.18, 0.34, 0.30, 0.34, 0.06, 0.22, stripA],
      [0.02, 0.35, 0.10, 0.30, 0.06, 0.28, ghillie],
      [0.20, 0.34, -0.04, 0.32, 0.05, 0.24, stripB],
      [-0.14, 0.34, -0.12, 0.28, 0.06, 0.26, stripB],
      [0.10, 0.35, 0.40, 0.36, 0.06, 0.20, stripA],
      [-0.24, 0.32, 0.52, 0.22, 0.05, 0.30, ghillie],
      [0.24, 0.32, 0.52, 0.22, 0.05, 0.30, stripA],
      [0.0, 0.33, -0.30, 0.24, 0.05, 0.20, stripA]
    ];
    for (var si = 0; si < strips.length; si++) {
      var st = strips[si];
      box(g, st[6], st[0], st[1], st[2], st[3], st[4], st[5],
        (si % 2 ? 0.06 : -0.05), (si % 3) * 0.12, 0);
    }

    // Long precision rifle along -Z at y ~0.28
    var rifleGrp = grp(g, 0, 0.28, -0.38);
    box(rifleGrp, fde, 0, 0, 0.06, 0.075, 0.10, 0.40);
    box(rifleGrp, fde, 0, -0.02, 0.30, 0.07, 0.11, 0.16);
    box(rifleGrp, fde, 0, 0, -0.20, 0.07, 0.085, 0.26);
    cylZ(rifleGrp, metal, 0, 0.01, -0.50, 0.036, 0.42);
    cylZ(rifleGrp, metal, 0, 0.01, -0.70, 0.052, 0.08);
    box(rifleGrp, metal, 0, -0.10, 0.02, 0.05, 0.12, 0.10, 0.15, 0, 0);
    // Scope with objective bell, sunshade, turret and blue glass
    cylZ(rifleGrp, metal, 0, 0.095, -0.08, 0.055, 0.32);
    cylZ(rifleGrp, metal, 0, 0.095, -0.27, 0.085, 0.10);
    cylZ(rifleGrp, glass, 0, 0.095, -0.325, 0.072, 0.008);
    cylZ(rifleGrp, metal, 0, 0.095, 0.11, 0.07, 0.08);
    cylY(rifleGrp, metal, 0, 0.135, -0.08, 0.045, 0.045);
    // Unfolded bipod resting on the rock
    box(rifleGrp, metal, -0.14, -0.13, -0.36, 0.025, 0.28, 0.025, 0, 0, -0.45);
    box(rifleGrp, metal, 0.14, -0.13, -0.36, 0.025, 0.28, 0.025, 0, 0, 0.45);

    var boltHandle = grp(rifleGrp, 0.045, 0.02, -0.06);
    box(boltHandle, metal, 0.025, 0, 0, 0.05, 0.018, 0.018);
    sph(boltHandle, metal, 0.055, 0, 0, 0.032, 0.032, 0.032);

    var muzzle = new THREE.Object3D();
    muzzle.position.set(0, 0.01, -0.76);
    rifleGrp.add(muzzle);

    return { group: g, muzzle: muzzle, boltHandle: boltHandle };
  }

  // ---------------------------------------------------------------------------
  // First-person view rifle: local -Z = barrel, ~1.1 m long, FDE tactical look
  // ---------------------------------------------------------------------------
  function createViewRifle() {
    var g = new THREE.Group();
    var fde = solidMat(0x6F654E);
    var fdeDark = solidMat(0x554D3C);
    var metal = solidMat(0x242320);
    var metalLight = solidMat(0x5A5750);
    var glass = solidMat(0x142430);
    var glove = solidMat(0x2D2C28);
    var pad = solidMat(0x6E6450);
    var sleeve = texMat('camo', 0x7E826B, 0xffffff);

    // Receiver / chassis
    box(g, fde, 0, -0.01, -0.10, 0.075, 0.095, 0.42);
    box(g, fdeDark, 0, -0.045, 0.16, 0.07, 0.12, 0.16);
    box(g, fde, 0, 0.035, 0.17, 0.06, 0.045, 0.16);
    box(g, metal, 0, -0.045, 0.245, 0.075, 0.14, 0.03);
    box(g, fdeDark, 0, -0.12, 0.03, 0.055, 0.14, 0.065, 0.25, 0, 0);
    // Fore-end with grooves
    box(g, fde, 0, -0.01, -0.42, 0.075, 0.085, 0.32);
    for (var gi = 0; gi < 4; gi++) {
      box(g, fdeDark, 0, -0.01, -0.32 - gi * 0.065, 0.078, 0.088, 0.012);
    }
    // Heavy free-floating barrel & muzzle brake
    cylZ(g, metal, 0, 0.005, -0.66, 0.036, 0.50);
    cylZ(g, metal, 0, 0.005, -0.845, 0.052, 0.10);
    // Folded bipod & sling
    box(g, metalLight, -0.04, -0.065, -0.48, 0.018, 0.022, 0.28);
    box(g, metalLight, 0.04, -0.065, -0.48, 0.018, 0.022, 0.28);
    box(g, glove, 0.045, -0.03, -0.02, 0.014, 0.03, 0.44);

    // Large optic: tube, bell, sunshade, eyepiece, rings, turrets, glass
    cylZ(g, metal, 0, 0.078, -0.12, 0.055, 0.34);
    cylZ(g, metal, 0, 0.078, -0.31, 0.082, 0.11);
    cylZ(g, metal, 0, 0.078, -0.40, 0.078, 0.10);
    cylZ(g, glass, 0, 0.078, -0.455, 0.070, 0.008);
    cylZ(g, metal, 0, 0.078, 0.065, 0.068, 0.07);
    cylZ(g, glove, 0, 0.078, 0.105, 0.062, 0.025);
    cylZ(g, glass, 0, 0.078, 0.120, 0.050, 0.006);
    box(g, metalLight, 0, 0.045, -0.22, 0.072, 0.05, 0.045);
    box(g, metalLight, 0, 0.045, -0.02, 0.072, 0.05, 0.045);
    cylY(g, metalLight, 0, 0.125, -0.12, 0.045, 0.045);
    cylX(g, metalLight, 0.045, 0.078, -0.12, 0.04, 0.05);

    // Detachable 5-round magazine (game.js animates magazine.position.y)
    var magazine = grp(g, 0, -0.10, -0.14);
    box(magazine, metal, 0, -0.045, 0, 0.05, 0.11, 0.10, 0.10, 0, 0);
    box(magazine, metalLight, 0, -0.105, 0.01, 0.055, 0.018, 0.11);
    var magOrigin = magazine.position.clone();

    // Bolt handle (game.js slides position.z and rotates rotation.z)
    var boltHandle = grp(g, 0.045, 0.02, -0.12);
    box(boltHandle, metalLight, 0.025, 0, 0, 0.05, 0.018, 0.018);
    sph(boltHandle, metal, 0.055, 0, 0, 0.030, 0.030, 0.030);
    var boltOrigin = boltHandle.position.clone();

    // Hands in tactical gloves + camo sleeves
    box(g, sleeve, -0.15, -0.20, -0.12, 0.12, 0.12, 0.28, -0.25, 0.15, 0.15);
    box(g, glove, -0.04, -0.10, -0.28, 0.085, 0.07, 0.11);
    box(g, pad, -0.04, -0.065, -0.28, 0.065, 0.018, 0.075);
    box(g, sleeve, 0.14, -0.25, 0.13, 0.12, 0.12, 0.26, -0.35, -0.12, -0.12);
    box(g, glove, 0.05, -0.13, -0.05, 0.085, 0.085, 0.10);
    box(g, pad, 0.095, -0.11, -0.05, 0.02, 0.055, 0.07);

    var muzzle = new THREE.Object3D();
    muzzle.position.set(0, 0.005, -0.90);
    g.add(muzzle);

    return {
      group: g,
      muzzle: muzzle,
      boltHandle: boltHandle,
      magazine: magazine,
      boltOrigin: boltOrigin,
      magOrigin: magOrigin
    };
  }

  Game.Models = {
    hitMat: hitMat,
    createTruck: createTruck,
    createSoldier: createSoldier,
    animateSoldier: animateSoldier,
    getMuzzleWorld: getMuzzleWorld,
    createSniperProne: createSniperProne,
    createViewRifle: createViewRifle
  };
})();

