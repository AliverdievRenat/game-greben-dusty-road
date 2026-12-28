(function () {
  'use strict';
  window.Game = window.Game || {};

  function showBootError(err) {
    var el = document.getElementById('bootError');
    if (el) {
      el.classList.remove('hidden');
      el.textContent = 'Ошибка запуска игры: ' + (err && err.stack ? err.stack : String(err));
    }
  }

  function start() {
    if (!window.THREE) {
      showBootError('Библиотека Three.js (vendor/three.min.js) не загружена.');
      return;
    }

    var errors = [];
    window.__gameErrors = errors;
    window.addEventListener('error', function (ev) {
      errors.push(String(ev.message || ev.error || 'error'));
      if (errors.length > 40) errors.shift();
    });
    window.addEventListener('unhandledrejection', function (ev) {
      errors.push('unhandledrejection: ' + String(ev.reason));
      if (errors.length > 40) errors.shift();
    });

    var renderer;
    try {
      renderer = new THREE.WebGLRenderer({
        antialias: true,
        powerPreference: 'high-performance',
        stencil: false
      });
    } catch (e) {
      showBootError('WebGL недоступен в этом браузере: ' + e.message);
      return;
    }

    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.75));
    renderer.setSize(window.innerWidth, window.innerHeight);
    renderer.outputEncoding = THREE.sRGBEncoding;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.autoClear = false;

    var container = document.getElementById('canvasContainer');
    container.appendChild(renderer.domElement);

    var scene = new THREE.Scene();
    var camera = new THREE.PerspectiveCamera(58, window.innerWidth / window.innerHeight, 0.12, 12000);
    camera.rotation.order = 'YXZ';

    // Отдельная сцена для 3D винтовки от первого лица (рисуется поверх мира без обрезания о землю)
    var weaponScene = new THREE.Scene();
    var weaponCamera = new THREE.PerspectiveCamera(46, window.innerWidth / window.innerHeight, 0.015, 20);
    var hemiW = new THREE.HemisphereLight(0xe3eeff, 0x9a825c, 1.05);
    weaponScene.add(hemiW);
    var dirW = new THREE.DirectionalLight(0xfff0d2, 1.35);
    dirW.position.set(-1.5, 2.8, 1.6);
    weaponScene.add(dirW);
    var fillW = new THREE.DirectionalLight(0xd9e8ff, 0.4);
    fillW.position.set(2, 0.5, -1);
    weaponScene.add(fillW);

    var booted = false;
    try {
      Game.Tex.init();
      Game.FX.init(scene);
      Game.World.init(scene, renderer);
      if (Game.World.startAmbientFires) Game.World.startAmbientFires();
      Game.Game.init({
        renderer: renderer,
        scene: scene,
        camera: camera,
        weaponScene: weaponScene,
        weaponCamera: weaponCamera
      });
      booted = true;
    } catch (e) {
      showBootError(e);
      errors.push('init: ' + (e && e.stack ? e.stack : String(e)));
      return;
    }

    function onResize() {
      var w = window.innerWidth, h = window.innerHeight;
      renderer.setSize(w, h);
      camera.aspect = w / Math.max(1, h);
      camera.updateProjectionMatrix();
      weaponCamera.aspect = w / Math.max(1, h);
      weaponCamera.updateProjectionMatrix();
      if (Game.Game) Game.Game._reticleDirty = true;
    }
    window.addEventListener('resize', onResize);

    function renderBoth() {
      renderer.clear(true, true, true);
      renderer.render(scene, camera);
      var g = Game.Game;
      if (g && g.viewRifle && g.viewRifle.group.visible) {
        renderer.clearDepth();
        renderer.render(weaponScene, weaponCamera);
      }
    }

    var lastT = performance.now();
    var fpsAccum = 0, fpsFrames = 0, fpsValue = 60;
    var manualMode = false; // тесты могут ставить на паузу автокадры через __game.setManual(true)

    function tick(now) {
      requestAnimationFrame(tick);
      if (!booted || manualMode) { lastT = now; return; }
      var dt = (now - lastT) / 1000;
      lastT = now;
      if (dt < 0) dt = 0.001;
      if (dt > 0.1) dt = 0.1; // защита от скачка после переключения вкладки

      try {
        Game.Game.frame(dt);
      } catch (e) {
        errors.push('frame: ' + (e && e.stack ? e.stack : String(e)));
        if (errors.length > 40) errors.shift();
      }

      renderBoth();

      fpsAccum += dt;
      fpsFrames++;
      if (fpsAccum >= 0.5) {
        fpsValue = Math.round(fpsFrames / fpsAccum);
        fpsAccum = 0;
        fpsFrames = 0;
      }
    }

    window.__game = {
      game: Game.Game,
      world: Game.World,
      entities: Game.Entities,
      models: Game.Models,
      fx: Game.FX,
      tex: Game.Tex,
      audio: Game.AudioSys,
      renderer: renderer,
      scene: scene,
      camera: camera,
      weaponScene: weaponScene,
      get fps() { return fpsValue; },
      errors: errors,
      setManual: function (v) { manualMode = !!v; lastT = performance.now(); },
      step: function (dt, render) {
        Game.Game.frame(dt);
        if (render !== false) renderBoth();
      },
      render: renderBoth
    };

    requestAnimationFrame(tick);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start);
  } else {
    start();
  }
})();
