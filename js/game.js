(function () {
  'use strict';
  window.Game = window.Game || {};

  var DEG = Math.PI / 180;
  var ZOOM_LEVELS = [4, 6, 8, 12, 16, 24];
  var UNSCOPED_FOV = 58;
  var MAG_SIZE = 5;
  var MUZZLE_VEL = 820;
  var GRAVITY = 9.81;
  var DRAG_K = 0.00032; // лёгкое аэродинамическое сопротивление (1/м)
  var WIND_ACC_K = 0.62; // ускорение сноса боковым ветром (м/с² на каждый м/с ветра)

  var DIFF_CFG = {
    easy:   { name: 'Рядовой', sway: 0.65, wind: 0.65, dmgMult: 0.55, boltTime: 1.0,  reloadTime: 2.1, desc: 'Меньше качка и ветер, слабее ответный огонь, быстрая работа затвором. Пристрелка по [F] точная.' },
    normal: { name: 'Снайпер', sway: 1.0,  wind: 1.0,  dmgMult: 1.0,  boltTime: 1.15, reloadTime: 2.35, desc: 'Умеренная качка дыхания и ответный огонь. Пристрелка по [F] и поправки милдотов.' },
    hard:   { name: 'Ветеран', sway: 1.32, wind: 1.45, dmgMult: 1.45, boltTime: 1.25, reloadTime: 2.55, desc: 'Сильный порывистый ветер, точный ответный огонь врагов. Внимательно следите за дальностью.' }
  };

  function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }
  function lerp(a, b, t) { return a + (b - a) * t; }

  function pluralRuTargets(n) {
    var a = Math.abs(n) % 10, b = Math.abs(n) % 100;
    if (a === 1 && b !== 11) return 'ЦЕЛЬ ОСТАЛАСЬ';
    if (a >= 2 && a <= 4 && (b < 12 || b > 14)) return 'ЦЕЛИ ОСТАЛОСЬ';
    return 'ЦЕЛЕЙ ОСТАЛОСЬ';
  }

  function formatCounter(remaining, lang) {
    if (lang === 'en') {
      return remaining === 1 ? '1 HOSTILE REMAINING' : (remaining + ' HOSTILES REMAINING');
    }
    if (remaining === 0) return '0 ЦЕЛЕЙ ОСТАЛОСЬ';
    return remaining + ' ' + pluralRuTargets(remaining);
  }

  var GameCore = {
    state: 'boot', // menu | intro | playing | paused | ended
    difficulty: 'normal',
    targetCount: 20,
    sens: 1.0,
    volume: 0.8,
    lang: 'ru',
    ballisticAssist: true,
    _prevRemaining: -1,
    _counterPulse: 0,

    scoped: false,
    thirdPerson: false,
    zoomIndex: 0,
    zoomFactor: 4,
    curFov: UNSCOPED_FOV,

    yaw: 0,
    pitch: -0.22,
    swayYaw: 0,
    swayPitch: 0,
    recoilPitch: 0,
    recoilYaw: 0,
    recoilZ: 0,
    shake: 0,
    swayTime: 0,
    breathPhase: 0,

    lung: 1,
    holdingBreath: false,
    breathCooldown: 0,
    heartbeatTimer: 0,

    health: 100,
    damageFlash: 0,
    lastDamageDir: null,

    ammo: MAG_SIZE,
    boltTimer: 0,
    boltDuration: 1.15,
    reloadTimer: 0,
    reloadDuration: 2.35,
    fireLock: 0,

    zeroDist: 400,
    windVec: null,
    windBaseX: 3.2,
    windTime: 0,
    rangedDist: 0,
    rangeTimer: 0,
    predictedDropM: 0,

    elapsed: 0,
    introT: 0,
    endTimer: 0,
    resultShown: false,
    endReason: '',
    endWin: false,
    lastKillTime: 0,
    hintTimer: 0,
    hintText: '',
    alertTimer: 0,
    lastWarnBeep: 0,

    stats: { shots: 0, hits: 0, headshots: 0, trucksDestroyed: 0 },
    spotted: [], // { enemy, until }
    feed: [],    // { el, until }
    hitmarkerT: 0,
    hitmarkerKill: false,
    hitmarkerHead: false,

    bullets: [],
    keys: {},
    mouseFallbackLast: null,
    hadPointerLock: false,

    storageKey: 'ridge_sniper_best_v1',

    init: function (env) {
      this.renderer = env.renderer;
      this.scene = env.scene;
      this.camera = env.camera;
      this.weaponScene = env.weaponScene;
      this.weaponCamera = env.weaponCamera;
      this.windVec = new THREE.Vector3(3.0, 0, 0.6);
      this.eyePos = new THREE.Vector3(0, 81.35, 0);
      this.raycaster = new THREE.Raycaster();
      this.raycaster.near = 0;
      this.raycaster.far = 3000;
      if (this.raycaster.params.Points) this.raycaster.params.Points.threshold = 0;
      if (this.raycaster.params.Line) this.raycaster.params.Line.threshold = 0;

      this._cacheDom();
      this._loadSettings();

      // Точка глаз лежащего снайпера (SNIPER_POS из terrain.js не трогаем — он в проверках LOS)
      var gy = Game.World.getHeight(0, 0);
      this.groundY = gy;
      this.eyePos.set(Game.World.SNIPER_POS.x, gy + 1.12, -0.3);

      // Модель снайпера в маскхалате на гребне (видна из 3-го лица и в меню)
      if (Game.Models.createSniperProne) {
        this.proneModel = Game.Models.createSniperProne();
        this.proneModel.group.position.set(0, gy, 0.18);
        this.proneModel.group.rotation.y = 0;
        this.scene.add(this.proneModel.group);
      }

      // 3D винтовка от первого лица в отдельной сцене оверлея
      if (Game.Models.createViewRifle) {
        this.viewRifle = Game.Models.createViewRifle();
        this.weaponScene.add(this.viewRifle.group);
        this.boltOrigin = this.viewRifle.boltHandle.position.clone();
        this.magOrigin = this.viewRifle.magazine ? this.viewRifle.magazine.position.clone() : null;
      }

      var self = this;
      Game.Entities.init(this.scene, {
        onPlayerDamage: function (dmg, fromPos) { self._onPlayerDamage(dmg, fromPos); },
        onNearMiss: function (pos, pan) { self._onNearMiss(pos, pan); },
        onEnemyKilled: function (info) { self._onEnemyKilled(info); },
        onTruckExploded: function (truck, pos) { self._onTruckExploded(truck, pos); },
        onAlert: function (text, kind) { self._showHint(text, 2.6); }
      });

      // Живой фон в меню: колонна и враги уже движутся в долине
      Game.Entities.startMission({ targetCount: 20, difficulty: 'normal' });

      this._bindInput();
      this._bindUi();
      this._applySettingsToUi();
      this._updateBestLabel();

      this.state = 'menu';
      this._setScreens({ menu: true });
      this._aimInitialView();
      this._updateAmmoUi();
    },

    _cacheDom: function () {
      var ids = [
        'scopeOverlay', 'reticleCanvas', 'scopeVignette', 'scopeGlare',
        'hitmarker', 'damageVignette', 'hud', 'missionCard', 'hudHostilesNum', 'hudHostilesLabel',
        'convoyStatusText', 'convoyPct', 'convoyBar', 'alertBanner', 'alertText',
        'btnMuteMini', 'btnPauseMini', 'ammoBig', 'ammoPips', 'ammoState',
        'breathBar', 'healthBar', 'unscopedInfo', 'uZoom', 'uZero', 'uWind',
        'crosshairUnscoped', 'spotMarkers', 'killFeed', 'centerHint', 'cinematicBar',
        'menuScreen', 'difficultyBtns', 'diffDesc', 'targetBtns', 'sensSlider', 'sensVal',
        'volSlider', 'volVal', 'langSelect', 'btnStart', 'bestStats',
        'pauseScreen', 'pauseSensSlider', 'pauseSensVal', 'pauseVolSlider', 'pauseVolVal',
        'btnResume', 'btnRestartPause', 'btnMenuPause',
        'resultScreen', 'resultKicker', 'resultTitle', 'resultSub', 'resultDesc', 'resultStats',
        'btnReplay', 'btnToMenu', 'bootError'
      ];
      this.dom = {};
      for (var i = 0; i < ids.length; i++) {
        this.dom[ids[i]] = document.getElementById(ids[i]);
      }
      this.rctx = this.dom.reticleCanvas.getContext('2d');
      var pipsHtml = '';
      for (var p = 0; p < MAG_SIZE; p++) pipsHtml += '<div class="ammo-pip"></div>';
      this.dom.ammoPips.innerHTML = pipsHtml;
      this.pipEls = this.dom.ammoPips.children;
      this._reticleDirty = true;
    },

    _loadSettings: function () {
      try {
        var s = JSON.parse(localStorage.getItem(this.storageKey + '_cfg') || 'null');
        if (s) {
          if (typeof s.sens === 'number') this.sens = clamp(s.sens, 0.3, 2.5);
          if (typeof s.volume === 'number') this.volume = clamp(s.volume, 0, 1);
          if (s.lang === 'ru' || s.lang === 'en') this.lang = s.lang;
          if (DIFF_CFG[s.difficulty]) this.difficulty = s.difficulty;
          if (s.targetCount === 10 || s.targetCount === 20 || s.targetCount === 30) this.targetCount = s.targetCount;
        }
      } catch (e) {}
    },

    _saveSettings: function () {
      try {
        localStorage.setItem(this.storageKey + '_cfg', JSON.stringify({
          sens: this.sens, volume: this.volume, lang: this.lang,
          difficulty: this.difficulty, targetCount: this.targetCount
        }));
      } catch (e) {}
    },

    _updateBestLabel: function () {
      var txt = 'Рекорд миссии пока не установлен — сектор ждёт вас.';
      try {
        var b = JSON.parse(localStorage.getItem(this.storageKey) || 'null');
        if (b && b.wins) {
          txt = 'Выполнено операций: ' + b.wins + ' · Лучшее время (20 целей): ' +
            (b.bestTime20 ? this._fmtTime(b.bestTime20) : '—') + ' · Макс. точность: ' + (b.bestAcc || 0) + '%';
        }
      } catch (e) {}
      if (this.dom.bestStats) this.dom.bestStats.textContent = txt;
    },

    _fmtTime: function (sec) {
      var s = Math.max(0, Math.floor(sec));
      var m = Math.floor(s / 60), r = s % 60;
      return (m < 10 ? '0' + m : m) + ':' + (r < 10 ? '0' + r : r);
    },

    _applySettingsToUi: function () {
      var d = this.dom;
      var diffBtns = d.difficultyBtns.querySelectorAll('button');
      for (var i = 0; i < diffBtns.length; i++) {
        diffBtns[i].classList.toggle('active', diffBtns[i].getAttribute('data-diff') === this.difficulty);
      }
      d.diffDesc.textContent = DIFF_CFG[this.difficulty].desc;
      var tBtns = d.targetBtns.querySelectorAll('button');
      for (var j = 0; j < tBtns.length; j++) {
        tBtns[j].classList.toggle('active', Number(tBtns[j].getAttribute('data-target')) === this.targetCount);
      }
      d.sensSlider.value = String(this.sens);
      d.sensVal.textContent = this.sens.toFixed(1);
      d.pauseSensSlider.value = String(this.sens);
      d.pauseSensVal.textContent = this.sens.toFixed(1);
      d.volSlider.value = String(this.volume);
      d.volVal.textContent = Math.round(this.volume * 100) + '%';
      d.pauseVolSlider.value = String(this.volume);
      d.pauseVolVal.textContent = Math.round(this.volume * 100) + '%';
      d.langSelect.value = this.lang;
    },

    _bindUi: function () {
      var self = this, d = this.dom;
      function on(el, ev, fn) { if (el) el.addEventListener(ev, fn); }

      on(d.difficultyBtns, 'click', function (e) {
        var b = e.target.closest ? e.target.closest('button[data-diff]') : null;
        if (!b) return;
        self.difficulty = b.getAttribute('data-diff');
        self._applySettingsToUi();
        self._saveSettings();
        self._safeAudio('init');
        self._safeAudio('click');
      });

      on(d.targetBtns, 'click', function (e) {
        var b = e.target.closest ? e.target.closest('button[data-target]') : null;
        if (!b) return;
        self.targetCount = Number(b.getAttribute('data-target'));
        self._applySettingsToUi();
        self._saveSettings();
        self._safeAudio('init');
        self._safeAudio('click');
      });

      function bindSens(slider, label) {
        on(slider, 'input', function () {
          self.sens = Number(slider.value);
          d.sensSlider.value = slider.value;
          d.pauseSensSlider.value = slider.value;
          d.sensVal.textContent = self.sens.toFixed(1);
          d.pauseSensVal.textContent = self.sens.toFixed(1);
          self._saveSettings();
        });
      }
      bindSens(d.sensSlider);
      bindSens(d.pauseSensSlider);

      function bindVol(slider) {
        on(slider, 'input', function () {
          self.volume = Number(slider.value);
          d.volSlider.value = slider.value;
          d.pauseVolSlider.value = slider.value;
          var pct = Math.round(self.volume * 100) + '%';
          d.volVal.textContent = pct;
          d.pauseVolVal.textContent = pct;
          self._safeAudio('setVolume', self.volume);
          self._saveSettings();
        });
      }
      bindVol(d.volSlider);
      bindVol(d.pauseVolSlider);

      on(d.langSelect, 'change', function () {
        self.lang = d.langSelect.value === 'en' ? 'en' : 'ru';
        self._saveSettings();
        self._updateHud(true);
      });

      on(d.btnStart, 'click', function () {
        self._safeAudio('init');
        self._safeAudio('setVolume', self.volume);
        self._safeAudio('startAmbience');
        self._safeAudio('click');
        self.startMission({ targetCount: self.targetCount, difficulty: self.difficulty });
      });

      on(d.btnResume, 'click', function () { self.resume(); });
      on(d.btnRestartPause, 'click', function () {
        self._safeAudio('click');
        self.startMission({ targetCount: self.targetCount, difficulty: self.difficulty });
      });
      on(d.btnMenuPause, 'click', function () { self.toMenu(); });
      on(d.btnReplay, 'click', function () {
        self._safeAudio('click');
        self.startMission({ targetCount: self.targetCount, difficulty: self.difficulty });
      });
      on(d.btnToMenu, 'click', function () { self.toMenu(); });
      on(d.btnMuteMini, 'click', function (e) { e.stopPropagation(); self.toggleMute(); });
      on(d.btnPauseMini, 'click', function (e) { e.stopPropagation(); self.pause(); });
    },

    _safeAudio: function (method, a, b, c) {
      try {
        if (window.Game && Game.AudioSys && typeof Game.AudioSys[method] === 'function') {
          return Game.AudioSys[method](a, b, c);
        }
      } catch (e) {}
      return undefined;
    },

    _safeFx: function (method, a, b, c) {
      try {
        if (window.Game && Game.FX && typeof Game.FX[method] === 'function') {
          return Game.FX[method](a, b, c);
        }
      } catch (e) {}
      return undefined;
    },

    toggleMute: function () {
      var muted = false;
      try { muted = Game.AudioSys.toggleMute(); } catch (e) {}
      if (this.dom.btnMuteMini) this.dom.btnMuteMini.textContent = muted ? 'ЗВУК: ВЫКЛ' : 'ЗВУК: ВКЛ';
    },

    _bindInput: function () {
      var self = this;

      document.addEventListener('contextmenu', function (e) {
        e.preventDefault();
      });

      document.addEventListener('keydown', function (e) {
        if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT') &&
            (e.code === 'ArrowLeft' || e.code === 'ArrowRight' || e.code === 'ArrowUp' || e.code === 'ArrowDown')) {
          return;
        }
        self.keys[e.code] = true;

        if (e.code === 'Escape' || e.code === 'KeyP') {
          if (self.state === 'playing') self.pause();
          else if (self.state === 'paused') self.resume();
          return;
        }
        if (e.code === 'KeyM') { self.toggleMute(); return; }

        if (self.state === 'intro' && (e.code === 'Space' || e.code === 'Enter' || e.code === 'KeyC')) {
          e.preventDefault();
          self.skipIntro();
          return;
        }

        if (self.state !== 'playing') {
          if (self.state === 'menu' && e.code === 'Enter' && e.target.tagName !== 'BUTTON') {
            self.startMission({ targetCount: self.targetCount, difficulty: self.difficulty });
          }
          return;
        }

        switch (e.code) {
          case 'Space':
            e.preventDefault();
            self.setScoped(!self.scoped);
            break;
          case 'KeyC':
            self.setThirdPerson(!self.thirdPerson);
            break;
          case 'KeyR':
            self.startReload();
            break;
          case 'KeyF':
            self.zeroOnTarget();
            break;
          case 'KeyQ':
            self.spotTargets();
            break;
          case 'ArrowUp':
            e.preventDefault();
            self.adjustZero(50);
            break;
          case 'ArrowDown':
            e.preventDefault();
            self.adjustZero(-50);
            break;
          case 'KeyB':
            self.ballisticAssist = !self.ballisticAssist;
            self._showHint('Баллистический помощник: ' + (self.ballisticAssist ? 'включён' : 'выключен'), 1.8);
            break;
          case 'KeyV':
            self.setScoped(!self.scoped);
            break;
          case 'Equal':
          case 'NumpadAdd':
            self.cycleZoom(1);
            break;
          case 'Minus':
          case 'NumpadSubtract':
            self.cycleZoom(-1);
            break;
          default:
            if (e.code.indexOf('Digit') === 0) {
              var n = Number(e.code.substring(5));
              if (n >= 1 && n <= ZOOM_LEVELS.length) {
                self.zoomIndex = n - 1;
                self.setScoped(true);
              }
            }
        }
      });

      document.addEventListener('keyup', function (e) {
        self.keys[e.code] = false;
      });

      window.addEventListener('blur', function () {
        self.keys = {};
      });

      document.addEventListener('pointerlockchange', function () {
        var locked = !!document.pointerLockElement;
        if (locked) {
          self.hadPointerLock = true;
        } else if (self.hadPointerLock) {
          self.hadPointerLock = false;
          if (self.state === 'playing') self.pause();
        }
      });

      var canvas = this.renderer.domElement;

      canvas.addEventListener('mousedown', function (e) {
        self._safeAudio('init');
        if (self.state === 'intro') {
          if (e.button === 0 || e.button === 2) self.skipIntro();
          return;
        }
        if (self.state !== 'playing') return;
        self._requestPointerLockSafe();

        if (e.button === 2) {
          self.setScoped(!self.scoped);
        } else if (e.button === 0) {
          self.tryFire(false);
        }
      });

      document.addEventListener('mousemove', function (e) {
        if (self.state !== 'playing' && self.state !== 'intro') return;
        if (self.state === 'intro') return;
        var locked = !!document.pointerLockElement;
        var dx = 0, dy = 0;
        if (locked) {
          dx = e.movementX || 0;
          dy = e.movementY || 0;
        } else {
          // Fallback без Pointer Lock (работает в iframe и при блокировке lock):
          // относительное смещение курсора по канвасу плавно доводит прицел.
          if (self.mouseFallbackLast) {
            dx = e.clientX - self.mouseFallbackLast.x;
            dy = e.clientY - self.mouseFallbackLast.y;
          }
          self.mouseFallbackLast = { x: e.clientX, y: e.clientY };
          dx = clamp(dx, -90, 90);
          dy = clamp(dy, -90, 90);
        }
        self.applyLookDelta(dx, dy);
      });

      document.addEventListener('mouseleave', function () {
        self.mouseFallbackLast = null;
      });

      canvas.addEventListener('wheel', function (e) {
        if (self.state !== 'playing') return;
        e.preventDefault();
        self.cycleZoom(e.deltaY < 0 ? 1 : -1);
      }, { passive: false });
    },

    _requestPointerLockSafe: function () {
      try {
        var el = this.renderer.domElement;
        if (!el.requestPointerLock) return;
        var p = el.requestPointerLock();
        if (p && typeof p.catch === 'function') p.catch(function () {});
      } catch (e) {}
    },

    _exitPointerLockSafe: function () {
      try {
        if (document.pointerLockElement && document.exitPointerLock) {
          this.hadPointerLock = false;
          document.exitPointerLock();
        }
      } catch (e) {}
    },

    applyLookDelta: function (dx, dy) {
      var sensScale = 0.0022 * this.sens;
      // Чем сильнее зум — тем плавнее доводка прицела (комфортная наводка на 300+ м)
      if (this.scoped) {
        var zoomScale = Math.pow(4 / Math.max(1, this.zoomFactor), 0.85);
        sensScale *= zoomScale * 1.25;
      } else {
        sensScale *= 0.75;
      }
      this.yaw -= dx * sensScale;
      this.pitch -= dy * sensScale;
      this.pitch = clamp(this.pitch, -1.32, 0.95);
    },

    setScoped: function (v) {
      if (this.scoped === v) return;
      this.scoped = v;
      this._safeAudio('scopeToggle', v);
      if (v) this.thirdPerson = false;
      this._reticleDirty = true;
    },

    setThirdPerson: function (v) {
      this.thirdPerson = !!v;
      if (this.thirdPerson) this.scoped = false;
    },

    cycleZoom: function (dir) {
      if (!this.scoped) {
        this.scoped = true;
        this.thirdPerson = false;
      }
      this.zoomIndex = clamp(this.zoomIndex + dir, 0, ZOOM_LEVELS.length - 1);
      this._safeAudio('scopeToggle', dir > 0);
      this._reticleDirty = true;
    },

    _aimInitialView: function () {
      // Наводим взгляд на центральную часть колонны на дороге
      var roadZ0 = Game.World.roadZ(-120);
      var target = new THREE.Vector3(-120, Game.World.roadY(-120) + 1.4, roadZ0);
      this.aimAtPoint(target, false);
    },

    aimAtPoint: function (worldPoint, zeroToIt) {
      var dir = new THREE.Vector3().subVectors(worldPoint, this.eyePos);
      var len = dir.length();
      if (len < 0.001) return;
      dir.divideScalar(len);
      this.pitch = Math.asin(clamp(dir.y, -1, 1));
      this.yaw = Math.atan2(-dir.x, -dir.z);
      this.recoilPitch = 0;
      this.recoilYaw = 0;
      if (zeroToIt) this.zeroDist = Math.round(len / 5) * 5;
    },

    startMission: function (opts) {
      opts = opts || {};
      if (opts.targetCount) this.targetCount = Number(opts.targetCount);
      if (opts.difficulty && DIFF_CFG[opts.difficulty]) this.difficulty = opts.difficulty;
      this._saveSettings();
      this._applySettingsToUi();

      // Сброс состояния
      this.health = 100;
      this.lung = 1;
      this.holdingBreath = false;
      this.breathCooldown = 0;
      this.damageFlash = 0;
      this.ammo = MAG_SIZE;
      this.boltTimer = 0;
      this.reloadTimer = 0;
      this.fireLock = 0;
      this.zeroDist = 400;
      this.scoped = false;
      this.thirdPerson = false;
      this.zoomIndex = 1; // старт на 6× — сразу видно пехоту и машины
      this.zoomFactor = ZOOM_LEVELS[this.zoomIndex];
      this.curFov = UNSCOPED_FOV;
      this.recoilPitch = 0;
      this.recoilYaw = 0;
      this.recoilZ = 0;
      this.shake = 0;
      this.swayTime = 0;
      this.elapsed = 0;
      this.lastKillTime = 0;
      this.hintTimer = 0;
      this.alertTimer = 0;
      this.spotted = [];
      this.bullets = [];
      this.stats = { shots: 0, hits: 0, headshots: 0, trucksDestroyed: 0 };
      this.resultShown = false;
      this.endTimer = 0;
      this.endReason = '';
      this.endWin = false;
      this.mouseFallbackLast = null;
      this.windTime = 0;
      this.windBaseX = (Math.random() < 0.5 ? -1 : 1) * (2.4 + Math.random() * 2.2);

      for (var i = 0; i < this.feed.length; i++) {
        if (this.feed[i].el && this.feed[i].el.parentNode) this.feed[i].el.parentNode.removeChild(this.feed[i].el);
      }
      this.feed = [];
      this.dom.spotMarkers.innerHTML = '';
      this.dom.alertBanner.classList.add('hidden');
      this._counterPulse = 0;
      this._prevRemaining = -1;
      this._lastAmmoSig = null;
      this._hudRem = null;
      this._hudConvoyState = null;

      try { if (Game.World.stopAmbientFires) Game.World.stopAmbientFires(); } catch (e) {}
      this._safeFx('reset');
      Game.Entities.startMission({ targetCount: this.targetCount, difficulty: this.difficulty });
      try { if (Game.World.startAmbientFires) Game.World.startAmbientFires(); } catch (e) {}
      this._aimInitialView();
      this._setScreens({ hud: true });
      this.dom.cinematicBar.classList.remove('hidden');
      this.state = 'intro';
      this.introT = 0;
      this._safeAudio('startAmbience');
      this._updateHud(true);
      this._updateAmmoUi();
    },

    skipIntro: function () {
      if (this.state !== 'intro') return;
      this.state = 'playing';
      this.dom.cinematicBar.classList.add('hidden');
      this.scoped = true;
      this.thirdPerson = false;
      this.fireLock = 0.28;
      this.curFov = UNSCOPED_FOV / this.zoomFactor;
      this._updateCameraNow(0);
    },

    pause: function () {
      if (this.state !== 'playing' && this.state !== 'intro') return;
      this._stateBeforePause = this.state;
      this.state = 'paused';
      this.keys = {};
      this._exitPointerLockSafe();
      this._setScreens({ hud: true, pause: true });
      this._safeAudio('uiBack');
    },

    resume: function () {
      if (this.state !== 'paused') return;
      this.state = this._stateBeforePause || 'playing';
      this._setScreens({ hud: true });
      this._safeAudio('click');
      this._safeAudio('init');
    },

    toMenu: function () {
      this.state = 'menu';
      this.scoped = false;
      this.thirdPerson = false;
      this.keys = {};
      this._exitPointerLockSafe();
      this.bullets = [];
      this.spotted = [];
      this.dom.spotMarkers.innerHTML = '';
      this._clearFeed();
      Game.Entities.startMission({ targetCount: 20, difficulty: 'normal' });
      this._setScreens({ menu: true });
      this._updateBestLabel();
      this._safeAudio('uiBack');
    },

    _clearFeed: function () {
      for (var i = 0; i < this.feed.length; i++) {
        if (this.feed[i].el && this.feed[i].el.parentNode) this.feed[i].el.parentNode.removeChild(this.feed[i].el);
      }
      this.feed = [];
    },

    _setScreens: function (s) {
      var d = this.dom;
      d.menuScreen.classList.toggle('hidden', !s.menu);
      d.pauseScreen.classList.toggle('hidden', !s.pause);
      d.resultScreen.classList.toggle('hidden', !s.result);
      d.hud.classList.toggle('hidden', !s.hud);
      if (s.menu) d.cinematicBar.classList.add('hidden');
    },

    endMission: function (win, reason) {
      if (this.state === 'ended') return;
      this.state = 'ended';
      this.endWin = !!win;
      this.endReason = reason || '';
      this.endTimer = 0;
      this.resultShown = false;
      this.holdingBreath = false;
      this._exitPointerLockSafe();
      this.dom.alertBanner.classList.add('hidden');
      this.dom.centerHint.classList.add('hidden');
      this.dom.cinematicBar.classList.add('hidden');
      this.thirdPerson = false;
      this.setScoped(true);
      this.scoped = true;

      var t = this.elapsed;
      var totalKilled = this.targetCount - Game.Entities.remaining;
      var acc = this.stats.shots > 0 ? Math.round(this.stats.hits / this.stats.shots * 100) : 0;

      // Сохранение статистики рекордов
      try {
        var best = JSON.parse(localStorage.getItem(this.storageKey) || '{}') || {};
        if (win) {
          best.wins = (best.wins || 0) + 1;
          if (this.targetCount === 20 && (!best.bestTime20 || t < best.bestTime20)) best.bestTime20 = t;
        }
        if (win && (!best.bestAcc || acc > best.bestAcc)) best.bestAcc = acc;
        localStorage.setItem(this.storageKey, JSON.stringify(best));
      } catch (e) {}

      // Заполняем карточку итогов (покажем с задержкой, чтобы игрок увидел AREA CLEAR в прицеле)
      var d = this.dom;
      var rp = d.resultScreen.querySelector('.result-panel');
      if (rp) rp.classList.toggle('lose', !win);
      if (win) {
        d.resultKicker.textContent = 'ОПЕРАЦИЯ ЗАВЕРШЕНА УСПЕШНО';
        d.resultTitle.textContent = 'СЕКТОР ЧИСТ';
        d.resultSub.textContent = 'AREA CLEAR';
        d.resultDesc.textContent = 'Все противники (' + this.targetCount + ') устранены с высоты гребня. Колонна потеряла боеспособность, долина под контролем.';
      } else if (reason === 'convoy') {
        d.resultKicker.textContent = 'ОПЕРАЦИЯ СОРВАНА';
        d.resultTitle.textContent = 'КОЛОННА УШЛА';
        d.resultSub.textContent = 'CONVOY ESCAPED';
        d.resultDesc.textContent = 'Головные машины прорвались к восточной границе сектора. Осталось целей: ' + Game.Entities.remaining + '. Останавливайте колонну огнём по двигателям (капот) и бакам!';
      } else {
        d.resultKicker.textContent = 'ПОЗИЦИЯ ПОДАВЛЕНА';
        d.resultTitle.textContent = 'СНАЙПЕР РАНЕН';
        d.resultSub.textContent = 'POSITION OVERRUN';
        d.resultDesc.textContent = 'Ответный огонь противника заставил вас покинуть позицию. В прицеле оставалось целей: ' + Game.Entities.remaining + '. Уничтожайте стрелков и пулемётчики первыми.';
      }
      d.resultStats.innerHTML =
        '<div class="stat-box"><div class="stat-val">' + totalKilled + '/' + this.targetCount + '</div><div class="stat-lbl">УСТРАНЕНО ЦЕЛЕЙ</div></div>' +
        '<div class="stat-box"><div class="stat-val">' + this._fmtTime(t) + '</div><div class="stat-lbl">ВРЕМЯ МИССИИ</div></div>' +
        '<div class="stat-box"><div class="stat-val">' + acc + '%</div><div class="stat-lbl">ТОЧНОСТЬ</div></div>' +
        '<div class="stat-box"><div class="stat-val">' + this.stats.shots + '</div><div class="stat-lbl">ВЫСТРЕЛОВ</div></div>' +
        '<div class="stat-box"><div class="stat-val">' + this.stats.headshots + '</div><div class="stat-lbl">В ГОЛОВУ</div></div>' +
        '<div class="stat-box"><div class="stat-val">' + this.stats.trucksDestroyed + '</div><div class="stat-lbl">МАШИН СОЖЖЕНО</div></div>';

      this._updateHud(true);
    },

    _getZeroAngle: function () {
      if (!this._zeroAngleDirty && typeof this._zeroAngleVal === 'number') return this._zeroAngleVal;
      var target = this.zeroDist;
      function simHeight(angle) {
        var s = 0, h = 0, vs = MUZZLE_VEL * Math.cos(angle), vh = MUZZLE_VEL * Math.sin(angle);
        var dt = 0.005;
        for (var i = 0; i < 3000 && s < target; i++) {
          var sp = Math.sqrt(vs * vs + vh * vh);
          var k = 1 - DRAG_K * sp * dt;
          vs *= k; vh *= k;
          vh -= GRAVITY * dt;
          s += vs * dt;
          h += vh * dt;
        }
        return h;
      }
      var lo = -0.01, hi = 0.08;
      for (var it = 0; it < 24; it++) {
        var mid = (lo + hi) * 0.5;
        if (simHeight(mid) < 0) lo = mid; else hi = mid;
      }
      this._zeroAngleVal = (lo + hi) * 0.5;
      this._zeroAngleDirty = false;
      return this._zeroAngleVal;
    },

    getForwardVector: function (yaw, pitch, out) {
      var cp = Math.cos(pitch);
      return out.set(-Math.sin(yaw) * cp, Math.sin(pitch), -Math.cos(yaw) * cp).normalize();
    },

    // Единые углы оси визора для камеры, выстрела, дальномера и предсказания попадания
    _viewAngles: function () {
      var p = this.pitch + this.swayPitch + (this.recoilPitch || 0) + (this.shX || 0);
      var y = this.yaw + this.swayYaw + (this.recoilYaw || 0) + (this.shY || 0);
      return { pitch: clamp(p, -1.45, 1.45), yaw: y };
    },

    _computeLaunchDir: function (applyDispersion) {
      var va = this._viewAngles();
      var dir = this.getForwardVector(va.yaw, va.pitch, new THREE.Vector3());
      var right = new THREE.Vector3().crossVectors(dir, new THREE.Vector3(0, 1, 0)).normalize();
      var zeroA = this._getZeroAngle();
      dir.applyAxisAngle(right, zeroA).normalize();
      if (applyDispersion) {
        var sp = this.scoped ? 0.00014 : 0.006;
        var up = new THREE.Vector3().crossVectors(right, dir).normalize();
        dir.addScaledVector(right, (Math.random() - 0.5) * sp);
        dir.addScaledVector(up, (Math.random() - 0.5) * sp);
        dir.normalize();
      }
      return { dir: dir, right: right };
    },

    tryFire: function (force) {
      if (this.state !== 'playing') return false;
      if (!force) {
        if (this.boltTimer > 0 || this.reloadTimer > 0 || this.fireLock > 0) return false;
      }
      if (this.ammo <= 0) {
        if (!force) this.startReload();
        return false;
      }
      this.ammo--;
      this.stats.shots++;
      this.fireLock = 0.12;

      var launch = this._computeLaunchDir(true);
      var muzzlePos = new THREE.Vector3().copy(this.eyePos)
        .addScaledVector(launch.dir, 1.15)
        .addScaledVector(launch.right, 0.08)
        .add(new THREE.Vector3(0, -0.05, 0));

      this.bullets.push({
        pos: this.eyePos.clone(),
        prev: this.eyePos.clone(),
        vel: launch.dir.clone().multiplyScalar(MUZZLE_VEL),
        t: 0,
        alive: true
      });

      this._safeFx('muzzleFlash', muzzlePos, 1.2);
      this._safeFx('tracer', muzzlePos, muzzlePos.clone().addScaledVector(launch.dir, 280), 0.34, 0xffe2a8);
      this._safeFx('shellCasing', this.eyePos.clone().addScaledVector(launch.right, 0.28).add(new THREE.Vector3(0, -0.08, 0)),
        launch.right.clone().multiplyScalar(1.8 + Math.random()).add(new THREE.Vector3(0, 1.4, 0)));
      this._safeAudio('shot', true, 0);

      var kick = this.scoped ? 0.0105 : 0.018;
      this.recoilPitch += kick;
      this.recoilYaw += (Math.random() - 0.5) * kick * 0.35;
      this.recoilZ = 1.0;
      this.shake = Math.min(1.4, this.shake + 0.4);
      this.pitch = clamp(this.pitch + (this.scoped ? 0.0015 : 0.0035), -1.32, 0.95);

      var dc = DIFF_CFG[this.difficulty];
      this.boltDuration = dc.boltTime;
      this.boltTimer = dc.boltTime;
      this.boltSoundPlayed = false;

      this._updateAmmoUi();
      return true;
    },

    startReload: function () {
      if (this.state !== 'playing') return;
      if (this.reloadTimer > 0 || this.ammo >= MAG_SIZE) return;
      this.reloadDuration = DIFF_CFG[this.difficulty].reloadTime;
      this.reloadTimer = this.reloadDuration;
      this.boltTimer = 0;
      this._safeAudio('reload');
      this._updateAmmoUi();
    },

    adjustZero: function (deltaM) {
      this.zeroDist = clamp(this.zeroDist + deltaM, 50, 1600);
      this._zeroAngleDirty = true;
      this._safeAudio('scopeToggle', deltaM > 0);
      this._showHint('Пристрелка: ' + this.zeroDist + ' м', 1.4);
    },

    zeroOnTarget: function () {
      var va = this._viewAngles();
      var dir = this.getForwardVector(va.yaw, va.pitch, new THREE.Vector3());
      var d = this._raycastDistance(dir);
      if (d < 30 || d > 2000) {
        this._showHint('Нет цели для пристрелки — выберите ориентир на дороге', 2.0);
        return;
      }
      this.zeroDist = clamp(Math.round(d / 25) * 25, 50, 1600);
      this._zeroAngleDirty = true;
      this._safeAudio('scopeToggle', true);
      this._showHint('Пристрелка: цель на ' + Math.round(d) + ' м → ' + this.zeroDist + ' м', 2.2);
    },

    spotTargets: function () {
      if (!Game.Entities.spotTargets) return;
      var dir = this.getForwardVector(this.yaw, this.pitch, new THREE.Vector3());
      var found = Game.Entities.spotTargets(this.eyePos, dir, 0.055) || [];
      if (found.length < 3) {
        var more = Game.Entities.spotTargets(this.eyePos, dir, 0.24) || [];
        for (var m = 0; m < more.length; m++) {
          var dup = false;
          for (var f = 0; f < found.length; f++) if (found[f].enemy === more[m].enemy) dup = true;
          if (!dup) found.push(more[m]);
          if (found.length >= 5) break;
        }
      }
      var count = 0;
      for (var i = 0; i < found.length && i < 5; i++) {
        var e = found[i].enemy;
        if (!e || !e.alive) continue;
        var exists = null;
        for (var s = 0; s < this.spotted.length; s++) {
          if (this.spotted[s].enemy === e) { exists = this.spotted[s]; break; }
        }
        if (exists) {
          exists.until = this.worldClock + 10;
        } else {
          var el = document.createElement('div');
          el.className = 'spot-diamond';
          el.setAttribute('data-d', Math.round(found[i].dist || 400) + ' м');
          this.dom.spotMarkers.appendChild(el);
          this.spotted.push({ enemy: e, el: el, until: this.worldClock + 10 });
        }
        count++;
      }
      this._safeAudio('click');
      this._showHint(count > 0 ? ('Засечено целей: ' + count) : 'В этом секторе целей не видно — осмотритесь с биноклем/прицелом', 2.0);
    },

    _showHint: function (text, seconds) {
      this.hintText = text;
      this.hintTimer = seconds || 2.5;
    },

    _onPlayerDamage: function (dmg, fromPos) {
      if (this.state !== 'playing') return;
      var mult = DIFF_CFG[this.difficulty].dmgMult;
      this.health = Math.max(0, this.health - (dmg || 8) * mult);
      this.damageFlash = Math.min(1, this.damageFlash + 0.62);
      this.shake = Math.min(1.6, this.shake + 0.28);
      this._safeAudio('heartbeat');
    },

    _onNearMiss: function (pos, pan) {
      var now = this.elapsed;
      if (this._lastWhizT && now - this._lastWhizT < 0.09) return;
      this._lastWhizT = now;
      this._safeAudio('whiz', clamp(pan || 0, -1, 1));
    },

    _onEnemyKilled: function (info) {
      this.lastKillTime = this.elapsed;
      this._counterPulse = 1;
      var item = document.createElement('div');
      item.className = 'feed-item';
      if (info.cause === 'explosion') {
        item.classList.add('boom');
        item.textContent = 'Взрыв: противник уничтожен · ' + Math.round(info.dist || 0) + ' м';
      } else if (info.headshot) {
        item.classList.add('head');
        item.textContent = 'В голову · ' + Math.round(info.dist || 0) + ' м';
      } else {
        item.textContent = 'Цель устранена · ' + Math.round(info.dist || 0) + ' м';
      }
      this.dom.killFeed.appendChild(item);
      this.feed.push({ el: item, until: this.worldClock + 5.0 });
      while (this.feed.length > 5) {
        var old = this.feed.shift();
        if (old.el && old.el.parentNode) old.el.parentNode.removeChild(old.el);
      }
      this._updateHud(true);
    },

    _onTruckExploded: function (truck, pos) {
      this.stats.trucksDestroyed++;
      var dist = pos ? pos.distanceTo(this.eyePos) : 400;
      this.shake = Math.min(2.0, this.shake + clamp(1.5 - dist / 700, 0.25, 1.3));
      this._showHint('Техника уничтожена — обломки задерживают колонну!', 2.8);
    },

    showHitmarker: function (kill, headshot) {
      this.hitmarkerT = 0.22;
      this.hitmarkerKill = !!kill;
      this.hitmarkerHead = !!headshot;
      var hm = this.dom.hitmarker;
      hm.classList.toggle('kill', this.hitmarkerKill);
      hm.classList.toggle('headshot', this.hitmarkerHead);
      hm.classList.add('show');
    },

    _handleBulletImpact: function (hit, point) {
      var res = null;
      try { res = Game.Entities.applyBulletHit(hit.object, point); } catch (e) { res = null; }
      if (!res) {
        this._safeFx('impactDirt', point, null);
        return;
      }
      if (res.kind === 'enemy') {
        this.stats.hits++;
        this._safeFx('impactBlood', point);
        this._safeAudio('impact', 'flesh');
        if (res.killed) {
          if (res.headshot) this.stats.headshots++;
          this.showHitmarker(true, res.headshot);
          this._safeAudio('hitmarker', true, res.headshot);
        } else {
          this.showHitmarker(false, false);
          this._safeAudio('hitmarker', false, false);
        }
      } else if (res.kind === 'truck') {
        this.stats.hits++;
        this._safeFx('impactMetal', point);
        this._safeAudio('impact', 'metal');
        this.showHitmarker(!!res.destroyed, false);
        this._safeAudio('hitmarker', !!res.destroyed, false);
        if (!res.destroyed) {
          if (res.part === 'engine') this._showHint('Попадание в двигатель! Машина останавливается.', 1.8);
          else if (res.part === 'fuel') this._showHint('Попадание в топливный бак!', 1.6);
        }
      } else if (res.kind === 'metal' || res.destroyed) {
        this._safeFx('impactMetal', point);
        this._safeAudio('impact', 'metal');
      } else {
        var surf = (hit.object && hit.object.userData && hit.object.userData.worldSurface) || 'dirt';
        if (surf === 'metal') {
          this._safeFx('impactMetal', point);
          this._safeAudio('impact', 'metal');
        } else if (surf === 'rock') {
          this._safeFx('impactRock', point, null);
          this._safeAudio('impact', 'rock');
        } else {
          this._safeFx('impactDirt', point, null);
          this._safeAudio('impact', 'dirt');
        }
      }
      if (Game.Entities.notifyShotFired) Game.Entities.notifyShotFired(point);
    },

    _updateBullets: function (dt) {
      if (!this.bullets.length) return;
      var shootables = Game.Entities.getShootables();
      var wx = this.windVec.x * WIND_ACC_K, wz = this.windVec.z * 0.04;
      var segDir = new THREE.Vector3();
      for (var b = 0; b < this.bullets.length; b++) {
        var bul = this.bullets[b];
        if (!bul.alive) continue;
        var remainingDt = dt;
        var guard = 0;
        while (remainingDt > 0.00001 && bul.alive && guard < 12) {
          guard++;
          var step = Math.min(remainingDt, 20 / MUZZLE_VEL);
          remainingDt -= step;
          bul.prev.copy(bul.pos);
          bul.vel.y -= GRAVITY * step;
          bul.vel.x += wx * step;
          bul.vel.z += wz * step;
          var sp = bul.vel.length();
          bul.vel.multiplyScalar(Math.max(0.8, 1 - DRAG_K * sp * step));
          bul.pos.addScaledVector(bul.vel, step);
          bul.t += step;

          segDir.subVectors(bul.pos, bul.prev);
          var segLen = segDir.length();
          if (segLen > 0.0001) {
            segDir.divideScalar(segLen);
            this.raycaster.set(bul.prev, segDir);
            this.raycaster.far = segLen;
            var hits = this.raycaster.intersectObjects(shootables, true);
            var validHit = null;
            if (hits) {
              for (var h = 0; h < hits.length; h++) {
                var ho = hits[h].object;
                if (!ho || ho.visible === false) continue;
                // Игнорируем геометрию модели снайпера при старте
                if (this.proneModel && this._isDescendant(ho, this.proneModel.group)) continue;
                validHit = hits[h];
                break;
              }
            }
            if (validHit) {
              bul.alive = false;
              this._handleBulletImpact(validHit, validHit.point);
              break;
            }
          }
          if (Game.World.getHeight && bul.pos.y < Game.World.getHeight(bul.pos.x, bul.pos.z)) {
            bul.alive = false;
            this._safeFx('impactDirt', bul.pos, null);
            if (Game.Entities.notifyShotFired) Game.Entities.notifyShotFired(bul.pos);
            break;
          }
          if (bul.t > 4.5 || bul.pos.y < -50) { bul.alive = false; break; }
        }
      }
      // Компактная фильтрация раз в несколько кадров
      var aliveB = [];
      for (var k = 0; k < this.bullets.length; k++) if (this.bullets[k].alive) aliveB.push(this.bullets[k]);
      this.bullets = aliveB;
    },

    _isDescendant: function (obj, ancestor) {
      var p = obj;
      while (p) {
        if (p === ancestor) return true;
        p = p.parent;
      }
      return false;
    },

    frame: function (dt) {
      if (typeof this.worldClock !== 'number') this.worldClock = 0;
      dt = clamp(dt, 0.0005, 0.06);
      this._simulate(dt);

      // Мир, частицы и фоновый звук обновляются в реальном времени кадра (не в ускоренных тестах)
      if (this.state !== 'paused') {
        if (Game.World && Game.World.update) {
          try { Game.World.update(dt, this.worldClock, this.camera); } catch (e) {}
        }
        if (Game.FX && Game.FX.update) {
          try { Game.FX.update(dt, this.windVec, this.camera.position); } catch (e) {}
        }
        var holding = this.holdingBreath;
        this._safeAudio('update', dt, {
          wind: clamp(this.windVec.length() / 10, 0.2, 1),
          convoyProximity: 0.5,
          fireProximity: 0.6,
          holdingBreath: holding,
          health01: clamp(this.health / 100, 0, 1),
          scoped: this.scoped
        });
      }

      this._present(dt);
    },

    advanceForTest: function (seconds, stepDt) {
      var dt = stepDt || 0.05;
      var steps = Math.ceil(seconds / dt);
      if (typeof this.worldClock !== 'number') this.worldClock = 0;
      for (var i = 0; i < steps; i++) {
        this._simulate(dt);
      }
      this._present(0.016);
    },

    _simulate: function (dt) {
      if (typeof this.worldClock !== 'number') this.worldClock = 0;
      var st = this.state;
      if (st === 'paused' || st === 'boot') return;

      this.worldClock += dt;
      if (this.fireLock > 0) this.fireLock = Math.max(0, this.fireLock - dt);
      if (this.shake > 0) this.shake = Math.max(0, this.shake - dt * 2.4);
      this.shX = (Math.random() - 0.5) * this.shake * 0.007;
      this.shY = (Math.random() - 0.5) * this.shake * 0.007;
      if (this.damageFlash > 0) this.damageFlash = Math.max(0, this.damageFlash - dt * 1.4);
      if (this.hintTimer > 0) this.hintTimer = Math.max(0, this.hintTimer - dt);

      var decay = Math.exp(-dt * 10);
      this.recoilPitch *= decay;
      this.recoilYaw *= Math.exp(-dt * 12);
      this.recoilZ *= Math.exp(-dt * 11);

      if (this.hitmarkerT > 0) {
        this.hitmarkerT -= dt;
        if (this.hitmarkerT <= 0) this.dom.hitmarker.classList.remove('show');
      }
      if (this._counterPulse > 0) this._counterPulse = Math.max(0, this._counterPulse - dt * 3.2);

      // Затвор и перезарядка
      if (this.boltTimer > 0) {
        this.boltTimer -= dt;
        var prog = 1 - Math.max(0, this.boltTimer) / this.boltDuration;
        if (!this.boltSoundPlayed && prog > 0.22) {
          this.boltSoundPlayed = true;
          this._safeAudio('bolt');
        }
        if (this.boltTimer <= 0) {
          this.boltTimer = 0;
          this._updateAmmoUi();
        }
      }
      if (this.reloadTimer > 0) {
        this.reloadTimer -= dt;
        if (this.reloadTimer <= 0) {
          this.reloadTimer = 0;
          this.ammo = MAG_SIZE;
          this._updateAmmoUi();
        }
      }

      // Ветер (плавные порывы)
      var wMult = DIFF_CFG[this.difficulty].wind;
      var gust = Math.sin(this.worldClock * 0.21) * 0.9 + Math.sin(this.worldClock * 0.53) * 0.45;
      var targetWx = (this.windBaseX + gust) * wMult;
      this.windVec.x += (targetWx - this.windVec.x) * Math.min(1, dt * 1.2);
      this.windVec.z = 0.5 + Math.sin(this.worldClock * 0.17) * 0.4;

      // Дыхание
      if (st === 'playing') {
        var wantHold = !!(this.keys.ShiftLeft || this.keys.ShiftRight);
        if (wantHold && this.breathCooldown <= 0 && this.lung > 0.02) {
          this.holdingBreath = true;
          this.lung = Math.max(0, this.lung - dt * 0.235);
          this.heartbeatTimer -= dt;
          if (this.heartbeatTimer <= 0) {
            this.heartbeatTimer = 0.82 + (1 - this.lung) * 0.15;
            this._safeAudio('heartbeat');
          }
          if (this.lung <= 0) {
            this.holdingBreath = false;
            this.breathCooldown = 1.7;
          }
        } else {
          this.holdingBreath = false;
          if (this.breathCooldown > 0) this.breathCooldown = Math.max(0, this.breathCooldown - dt);
          else this.lung = Math.min(1, this.lung + dt * 0.3);
        }
      } else {
        this.holdingBreath = false;
        this.lung = Math.min(1, this.lung + dt * 0.35);
      }

      // Клавиатурная доводка прицела (A/D/W/S — удобно и в тестах, и игроку без мыши)
      if (st === 'playing') {
        var turnBase = this.scoped ? 0.032 * Math.pow(6 / this.zoomFactor, 0.8) : 0.55;
        var kYaw = (this.keys.KeyA ? 1 : 0) - (this.keys.KeyD ? 1 : 0);
        var kPitch = (this.keys.KeyW ? 1 : 0) - (this.keys.KeyS ? 1 : 0);
        this.yaw += kYaw * turnBase * dt;
        this.pitch = clamp(this.pitch + kPitch * turnBase * dt, -1.32, 0.95);
      }

      // Качка прицела
      this.swayTime += dt;
      this.breathPhase += dt * (this.holdingBreath ? 0.35 : 1.9);
      var swayAmp = 0.0019 * DIFF_CFG[this.difficulty].sway;
      if (this.holdingBreath) swayAmp *= 0.1;
      else if (!this.scoped) swayAmp *= 0.55;
      if (this.lung < 0.2 && !this.holdingBreath) swayAmp *= 1.5;
      var heartShake = this.holdingBreath && this.lung < 0.45 ? Math.sin(this.swayTime * 14) * 0.00022 : 0;
      this.swayYaw = (Math.sin(this.swayTime * 1.15) * 0.55 + Math.sin(this.swayTime * 2.7 + 1.3) * 0.3) * swayAmp;
      this.swayPitch = (Math.sin(this.breathPhase) * 0.62 + Math.cos(this.swayTime * 1.9) * 0.28) * swayAmp + heartShake;

      // Обновление мира и ИИ
      if (st === 'menu' || st === 'intro' || st === 'playing') {
        if (st === 'intro') {
          this.introT += dt;
          if (this.introT >= 2.9) this.skipIntro();
        }
        try { Game.Entities.update(dt, this.worldClock, this.camera); } catch (e) {}
      }

      if (st === 'playing') {
        this.elapsed += dt;
        this._updateBullets(dt);
        this.rangeTimer -= dt;
        if (this.rangeTimer <= 0) {
          this.rangeTimer = 0.14;
          this._updateRangefinder();
        }

        // Проверки окончания миссии
        if (Game.Entities.remaining <= 0) {
          this.endMission(true, 'clear');
        } else if (Game.Entities.convoyEscaped) {
          this.endMission(false, 'convoy');
        } else if (this.health <= 0) {
          this.endMission(false, 'killed');
        }

        if (Game.Entities.escapeWarning && this.elapsed - this.lastWarnBeep > 7) {
          this.lastWarnBeep = this.elapsed;
          this._safeAudio('warn');
        }
      } else if (st === 'ended') {
        this.endTimer += dt;
        if (this.endTimer > 2.7 && !this.resultShown) {
          this.resultShown = true;
          this._setScreens({ hud: true, result: true });
        }
      }

      // Спот-маркеры и лента событий
      for (var s = this.spotted.length - 1; s >= 0; s--) {
        var sp = this.spotted[s];
        if (this.worldClock > sp.until || !sp.enemy.alive) {
          if (sp.el && sp.el.parentNode) sp.el.parentNode.removeChild(sp.el);
          this.spotted.splice(s, 1);
        }
      }
      for (var f = this.feed.length - 1; f >= 0; f--) {
        if (this.worldClock > this.feed[f].until) {
          var el = this.feed[f].el;
          if (el && el.parentNode) el.parentNode.removeChild(el);
          this.feed.splice(f, 1);
        }
      }
    },

    _raycastDistance: function (dir) {
      this.raycaster.set(this.eyePos, dir);
      this.raycaster.far = 2400;
      var hits = this.raycaster.intersectObjects(Game.Entities.getShootables(), true);
      var d = 0;
      if (hits) {
        for (var i = 0; i < hits.length; i++) {
          var o = hits[i].object;
          if (!o || o.visible === false) continue;
          if (this.proneModel && this._isDescendant(o, this.proneModel.group)) continue;
          d = hits[i].distance;
          break;
        }
      }
      if (!d && dir.y < -0.005) {
        var gy = Game.World.roadY(0);
        var t = (this.eyePos.y - gy) / (-dir.y);
        if (t < 2400) d = t;
      }
      return d;
    },

    _updateRangefinder: function () {
      var va = this._viewAngles();
      var dir = this.getForwardVector(va.yaw, va.pitch, new THREE.Vector3());
      this.rangedDist = this._raycastDistance(dir);
    },

    // Точное баллистическое предсказание смещения точки падения при текущих зеро, ветре и дистанции
    _predictImpactOffset: function (dist) {
      var d = Math.max(20, dist || this.rangedDist || 400);
      var va = this._viewAngles();
      var fwd = this.getForwardVector(va.yaw, va.pitch, new THREE.Vector3());
      var upW = new THREE.Vector3(0, 1, 0);
      var right = new THREE.Vector3().crossVectors(fwd, upW).normalize();
      var upCam = new THREE.Vector3().crossVectors(right, fwd).normalize();

      var dir = fwd.clone().applyAxisAngle(right, this._getZeroAngle()).normalize();
      var pos = this.eyePos.clone();
      var vel = dir.clone().multiplyScalar(MUZZLE_VEL);
      var dt = 0.005;
      var travelled = 0;
      var wx = this.windVec.x * WIND_ACC_K, wz = this.windVec.z * 0.04;
      for (var i = 0; i < 1200 && travelled < d; i++) {
        vel.y -= GRAVITY * dt;
        vel.x += wx * dt;
        vel.z += wz * dt;
        var sp = vel.length();
        vel.multiplyScalar(Math.max(0.8, 1 - DRAG_K * sp * dt));
        pos.addScaledVector(vel, dt);
        travelled += sp * dt;
      }
      var target = fwd.clone().multiplyScalar(d).add(this.eyePos);
      var off = pos.sub(target);
      return { xRad: off.dot(right) / d, yRad: off.dot(upCam) / d };
    },

    _present: function (dt) {
      this._updateCameraNow(dt);
      this._updateWeaponOverlay(dt);

      // Масштаб частиц FX строго по фокальному расстоянию камеры (при зуме 4–24× дым и огонь сохраняют размер)
      if (Game.FX) {
        var focalPx = ((window.innerHeight || 720) * 0.5) / Math.tan(this.curFov * DEG * 0.5);
        if (Game.FX.setFocalPx) Game.FX.setFocalPx(focalPx);
        else if (Game.FX.setZoomFactor) Game.FX.setZoomFactor((0.5 / Math.tan(this.curFov * DEG / 2)) / 0.7);
      }

      this._updateHud(false);
      this._updateSpotMarkersUi();

      var scopeVis = this.scoped && !this.thirdPerson && (this.state === 'playing' || this.state === 'intro' || this.state === 'paused' || this.state === 'ended');
      var scopeOpacity = clamp((32 - this.curFov) / 12, 0, 1);
      if (this.state === 'intro' && !this.scoped) scopeOpacity = 0;
      var d = this.dom;
      if (scopeVis && scopeOpacity > 0.01) {
        d.scopeOverlay.classList.remove('hidden');
        d.scopeOverlay.style.opacity = scopeOpacity.toFixed(3);
        this._drawReticle(scopeOpacity);
      } else {
        d.scopeOverlay.classList.add('hidden');
      }
      d.hud.classList.toggle('scoped-mode', this.scoped && !this.thirdPerson && this.state !== 'menu');
      var showCross = this.state === 'playing' && (!this.scoped || this.thirdPerson);
      d.crosshairUnscoped.classList.toggle('hidden', !showCross);
      d.unscopedInfo.classList.toggle('hidden', !showCross);
      if (showCross) {
        d.uZoom.textContent = this.thirdPerson ? 'ОБЗОР 3-Е ЛИЦО' : 'БЕЗ ПРИЦЕЛА';
        d.uZero.textContent = 'ПРИСТР. ' + this.zeroDist + ' М';
        var wDir = this.windVec.x >= 0 ? '→' : '←';
        d.uWind.textContent = 'ВЕТЕР ' + Math.abs(this.windVec.x).toFixed(1) + ' ' + wDir;
      }
      d.damageVignette.style.opacity = clamp(Math.max(this.damageFlash, this.health < 35 && this.state === 'playing' ? (1 - this.health / 35) * (0.42 + 0.2 * Math.sin(this.worldClock * 6)) : 0), 0, 0.95).toFixed(3);
      d.scopeGlare.style.opacity = (this.scoped ? 0.5 + 0.3 * Math.sin(this.worldClock * 0.5) : 0).toFixed(3);
      if (this.hitmarkerT <= 0 && d.hitmarker.classList.contains('show')) d.hitmarker.classList.remove('show');

      d.breathBar.style.width = (this.lung * 100).toFixed(1) + '%';
      d.breathBar.style.background = this.holdingBreath ? '#e8c170' : '#9ecbe8';
      d.healthBar.style.width = this.health.toFixed(1) + '%';
      d.healthBar.style.background = this.health < 35 ? '#e2533f' : '#a4cf8f';
      if (this.hintTimer > 0 && this.hintText && this.state === 'playing') {
        d.centerHint.textContent = this.hintText;
        d.centerHint.classList.remove('hidden');
      } else {
        d.centerHint.classList.add('hidden');
      }
    },

    _updateCameraNow: function (dt) {
      var cam = this.camera;
      cam.rotation.order = 'YXZ';
      var targetFov = (this.scoped && !this.thirdPerson) ? (UNSCOPED_FOV / ZOOM_LEVELS[this.zoomIndex]) : UNSCOPED_FOV;
      var fovLerp = dt > 0 ? (1 - Math.exp(-dt * 14)) : 1;
      this.curFov = lerp(this.curFov, targetFov, fovLerp);
      if (Math.abs(cam.fov - this.curFov) > 0.002) {
        cam.fov = this.curFov;
        cam.updateProjectionMatrix();
      }

      if (this.state === 'menu') {
        var t = this.worldClock * 0.07;
        cam.position.set(Math.sin(t) * 8 + 4.5, this.groundY + 5.4 + Math.sin(t * 0.7) * 0.6, 10.5 + Math.cos(t) * 2.0);
        cam.lookAt(Math.sin(t * 0.6) * 25 - 30, this.groundY - 9, -190);
        if (this.proneModel) this.proneModel.group.visible = true;
        return;
      }

      if (this.state === 'intro') {
        var k = clamp(this.introT / 2.9, 0, 1);
        var e = k * k * (3 - 2 * k);
        var startP = new THREE.Vector3(4.8, this.groundY + 2.7, 7.8);
        var midP = new THREE.Vector3(0, this.groundY + 1.2, 2.6);
        var pos = startP.clone().lerp(midP, Math.min(1, e * 1.3)).lerp(this.eyePos, Math.max(0, (e - 0.45) / 0.55));
        cam.position.copy(pos);
        var lookT = new THREE.Vector3(-35, Game.World.roadY(0) + 2, Game.World.roadZ(-35));
        var m = new THREE.Matrix4().lookAt(pos, lookT, new THREE.Vector3(0, 1, 0));
        var qLook = new THREE.Quaternion().setFromRotationMatrix(m);
        var eul = new THREE.Euler(this.pitch, this.yaw, 0, 'YXZ');
        var qAim = new THREE.Quaternion().setFromEuler(eul);
        cam.quaternion.copy(qLook).slerp(qAim, clamp((k - 0.45) / 0.55, 0, 1));
        if (this.proneModel) this.proneModel.group.visible = true;
        return;
      }

      var dir = this.getForwardVector(this.yaw, this.pitch, new THREE.Vector3());
      if (this.thirdPerson) {
        var right = new THREE.Vector3().crossVectors(dir, new THREE.Vector3(0, 1, 0)).normalize();
        var camPos = this.eyePos.clone().addScaledVector(dir, -4.4).addScaledVector(right, 2.1).add(new THREE.Vector3(0, 1.55, 0));
        // Не опускаем камеру под землю
        var minY = Game.World.getHeight(camPos.x, camPos.z) + 0.6;
        if (camPos.y < minY) camPos.y = minY;
        cam.position.copy(camPos);
        cam.lookAt(this.eyePos.clone().addScaledVector(dir, 80));
        if (this.proneModel) {
          this.proneModel.group.visible = true;
          this.proneModel.group.rotation.y = this.yaw;
        }
      } else {
        cam.position.copy(this.eyePos);
        var va = this._viewAngles();
        cam.rotation.set(va.pitch, va.yaw, this.recoilYaw * 0.35, 'YXZ');
        if (this.proneModel) this.proneModel.group.visible = false;
      }
    },

    _updateWeaponOverlay: function (dt) {
      if (!this.viewRifle) return;
      var wr = this.viewRifle;
      var visible = (this.state === 'playing' || this.state === 'paused') && !this.scoped && !this.thirdPerson;
      wr.group.visible = visible;
      if (!visible) return;

      var swayX = Math.sin(this.swayTime * 1.3) * 0.004;
      var swayY = Math.sin(this.breathPhase) * 0.005;
      var dipY = 0, dipRot = 0;
      if (this.reloadTimer > 0) {
        var rp = 1 - this.reloadTimer / this.reloadDuration;
        var dip = Math.sin(clamp(rp, 0, 1) * Math.PI);
        dipY = -0.075 * dip;
        dipRot = 0.22 * dip;
        if (wr.magazine && this.magOrigin) {
          var drop = 0;
          if (rp < 0.32) drop = (rp / 0.32) * 0.16;
          else if (rp < 0.62) drop = 0.16;
          else if (rp < 0.85) drop = (1 - (rp - 0.62) / 0.23) * 0.16;
          wr.magazine.position.y = this.magOrigin.y - drop;
        }
      } else if (wr.magazine && this.magOrigin) {
        wr.magazine.position.y = this.magOrigin.y;
      }

      if (wr.boltHandle && this.boltOrigin) {
        var bp = this.boltTimer > 0 ? 1 - this.boltTimer / this.boltDuration : 0;
        var bz = 0, brz = 0;
        if (bp > 0) {
          if (bp < 0.16) { brz = -(bp / 0.16) * 0.78; }
          else if (bp < 0.44) { brz = -0.78; bz = ((bp - 0.16) / 0.28) * 0.078; }
          else if (bp < 0.72) { brz = -0.78; bz = (1 - (bp - 0.44) / 0.28) * 0.078; }
          else { brz = -(1 - (bp - 0.72) / 0.28) * 0.78; }
        }
        wr.boltHandle.position.z = this.boltOrigin.z + bz;
        wr.boltHandle.rotation.z = brz;
      }

      wr.group.position.set(
        0.165 + swayX,
        -0.185 + swayY + dipY - this.recoilZ * 0.008,
        -0.31 + this.recoilZ * 0.065
      );
      wr.group.rotation.set(-this.recoilZ * 0.085 + dipRot + 0.02, 0.045 + swayX * 2, 0.01);
    },

    _drawReticle: function (opacity) {
      var canvas = this.dom.reticleCanvas;
      var dpr = Math.min(window.devicePixelRatio || 1, 2);
      var w = canvas.clientWidth || window.innerWidth;
      var h = canvas.clientHeight || window.innerHeight;
      var bw = Math.round(w * dpr), bh = Math.round(h * dpr);
      if (canvas.width !== bw || canvas.height !== bh) {
        canvas.width = bw;
        canvas.height = bh;
      }
      var ctx = this.rctx;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      ctx.globalAlpha = clamp(opacity, 0, 1);

      var cx = w * 0.5, cy = h * 0.5;
      var pxPerRad = (h * 0.5) / Math.tan(Math.max(0.4, this.curFov) * DEG * 0.5);
      var ink = 'rgba(14, 14, 14, 0.88)';
      var inkSoft = 'rgba(14, 14, 14, 0.78)';

      // Основные тонкие линии перекрестия до краёв экрана (как в референсе)
      ctx.strokeStyle = ink;
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      ctx.moveTo(0, Math.round(cy) + 0.5); ctx.lineTo(w, Math.round(cy) + 0.5);
      ctx.moveTo(Math.round(cx) + 0.5, 0); ctx.lineTo(Math.round(cx) + 0.5, h);
      ctx.stroke();

      // Утолщённые внешние планки (post-reticle) у самых краёв — не перекрывают центр
      ctx.fillStyle = inkSoft;
      var postLen = Math.round(w * 0.085);
      ctx.fillRect(0, cy - 2.2, postLen, 4.4);
      ctx.fillRect(w - postLen, cy - 2.2, postLen, 4.4);
      ctx.fillRect(cx - 2.2, h - Math.round(h * 0.11), 4.4, Math.round(h * 0.11));

      // Милдоты / штрихи на горизонтали и шкала падения на вертикали
      var step = clamp(h * 0.048, 26, 50);
      ctx.strokeStyle = ink;
      ctx.fillStyle = ink;
      ctx.lineWidth = 1.3;

      ctx.beginPath();
      for (var i = 1; i <= 22; i++) {
        var dx = i * step;
        var tickH = (i % 5 === 0) ? 11 : 7;
        for (var s = -1; s <= 1; s += 2) {
          var x = Math.round(cx + s * dx) + 0.5;
          if (x < postLen + 8 || x > w - postLen - 8) continue;
          ctx.moveTo(x, cy - tickH * 0.5);
          ctx.lineTo(x, cy + tickH * 0.5);
          // Милдот-точка между рисками ближе к центру
          if (i <= 6) {
            var mx = x + s * step * 0.5;
            if (mx > postLen + 8 && mx < w - postLen - 8) {
              ctx.moveTo(mx + 1.6, cy);
              ctx.arc(mx, cy, 1.6, 0, Math.PI * 2);
            }
          }
        }
      }
      // Вертикальная шкала: вниз длиннее (поправки на падение), вверх короче
      for (var j = 1; j <= 16; j++) {
        var dy = j * step;
        var tw = (j % 5 === 0) ? 13 : 8;
        var yb = Math.round(cy + dy) + 0.5;
        if (yb < h - Math.round(h * 0.11) - 6) {
          ctx.moveTo(cx - tw * 0.5, yb);
          ctx.lineTo(cx + tw * 0.5, yb);
        }
        if (j <= 5) {
          var yt = Math.round(cy - dy) + 0.5;
          ctx.moveTo(cx - tw * 0.4, yt);
          ctx.lineTo(cx + tw * 0.4, yt);
        }
      }
      ctx.stroke();

      // Точный маркер точки падения пули при текущей дистанции/пристрелке/ветре (помощник)
      var off = this._predictImpactOffset(this.rangedDist > 30 ? this.rangedDist : 400);
      var pxX = off.xRad * pxPerRad;
      var pxY = -off.yRad * pxPerRad;
      if (this.ballisticAssist && this.rangedDist > 30) {
        var ix = clamp(cx + pxX, 16, w - 16);
        var iy = clamp(cy + pxY, 16, h - 16);
        ctx.strokeStyle = 'rgba(244, 190, 82, 0.88)';
        ctx.lineWidth = 1.4;
        // Удержание на горизонтали (ветер) и вертикали (падение)
        if (Math.abs(pxX) > 5) {
          ctx.beginPath();
          ctx.moveTo(cx + pxX, cy - 6);
          ctx.lineTo(cx + pxX, cy + 6);
          ctx.stroke();
        }
        if (Math.abs(pxY) > 5) {
          ctx.beginPath();
          ctx.moveTo(cx - 6, cy + pxY);
          ctx.lineTo(cx + 6, cy + pxY);
          ctx.stroke();
        }
        ctx.beginPath();
        ctx.arc(ix, iy, 4.5, 0, Math.PI * 2);
        ctx.stroke();
      }

      // Маленькая красно-оранжевая точка подсветки в центре
      ctx.fillStyle = 'rgba(214, 48, 30, 0.9)';
      ctx.beginPath();
      ctx.arc(cx, cy, 1.6, 0, Math.PI * 2);
      ctx.fill();

      // Нижний счётчик оставшихся противников внутри прицела (главный элемент HUD)
      var remaining = Game.Entities.remaining;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      var baseY = Math.round(h * 0.805);

      if (remaining > 0) {
        var pulse = this._counterPulse || 0;
        var fs = Math.round(clamp(h * 0.036, 23, 34) * (1 + 0.18 * pulse));
        ctx.font = '800 ' + fs + 'px "Bahnschrift", "Segoe UI", Arial, sans-serif';
        var label = formatCounter(remaining, this.lang);
        ctx.shadowColor = 'rgba(0, 0, 0, 0.85)';
        ctx.shadowBlur = 8;
        ctx.shadowOffsetX = 0;
        ctx.shadowOffsetY = 2;
        ctx.fillStyle = pulse > 0.05 ? '#ffe6ad' : '#ffffff';
        ctx.fillText(label, cx, baseY);
        ctx.shadowBlur = 0;
        ctx.shadowOffsetY = 0;
      } else {
        ctx.font = '800 ' + Math.round(clamp(h * 0.044, 28, 42)) + 'px "Bahnschrift", "Segoe UI", Arial, sans-serif';
        ctx.shadowColor = 'rgba(0, 0, 0, 0.85)';
        ctx.shadowBlur = 10;
        ctx.shadowOffsetY = 2;
        ctx.fillStyle = '#baf5a6';
        ctx.fillText(this.lang === 'en' ? 'AREA CLEAR' : 'СЕКТОР ЧИСТ', cx, baseY - 12);
        ctx.font = '700 ' + Math.round(clamp(h * 0.022, 15, 22)) + 'px Consolas, monospace';
        ctx.fillStyle = '#f4f1e6';
        ctx.fillText(this.lang === 'en' ? 'SECTOR CLEAR' : 'AREA CLEAR', cx, baseY + 22);
        ctx.shadowBlur = 0;
        ctx.shadowOffsetY = 0;
      }

      // Компактная телеметрия оптики под счётчиком (зум, пристрелка, дистанция, ветер)
      var absW = Math.abs(this.windVec.x).toFixed(1);
      var wArrow = this.windVec.x >= 0 ? '→' : '←';
      var dTxt = this.rangedDist > 30 ? (Math.round(this.rangedDist) + ' М') : '—';
      var line1 = ZOOM_LEVELS[this.zoomIndex] + '×  ·  ПРИСТР. ' + this.zeroDist + ' М  ·  ДИСТ. ' + dTxt +
        '  ·  ВЕТЕР ' + absW + ' ' + wArrow + ' М/С';
      ctx.font = '600 ' + Math.round(clamp(h * 0.017, 12, 15)) + 'px Consolas, "Courier New", monospace';
      var tw1 = ctx.measureText(line1).width;
      var metaY = baseY + (remaining > 0 ? 32 : 50);
      ctx.fillStyle = 'rgba(10, 10, 10, 0.32)';
      roundRect(ctx, cx - tw1 * 0.5 - 12, metaY - 12, tw1 + 24, 24, 4);
      ctx.fill();
      ctx.fillStyle = 'rgba(255, 250, 236, 0.95)';
      ctx.fillText(line1, cx, metaY + 0.5);

      if (this.rangedDist > 30) {
        var holdV = -off.yRad / 0.001; // + = целиться выше перекрестия
        var holdH = -off.xRad / 0.001; // + = целиться левее перекрестия
        var vArrow = holdV >= 0 ? '↑' : '↓';
        var hArrow = holdH >= 0 ? '←' : '→';
        var line2 = 'ПОПРАВКА  ' + vArrow + Math.abs(holdV).toFixed(1) + ' MIL   ' + hArrow + Math.abs(holdH).toFixed(1) + ' MIL';
        ctx.font = '600 11px Consolas, "Courier New", monospace';
        ctx.fillStyle = 'rgba(255, 232, 178, 0.9)';
        ctx.shadowColor = 'rgba(0, 0, 0, 0.8)';
        ctx.shadowBlur = 4;
        ctx.fillText(line2, cx, metaY + 27);
        ctx.shadowBlur = 0;
      }

      ctx.globalAlpha = 1;
    },

    _updateAmmoUi: function () {
      if (!this.dom || !this.dom.ammoBig) return;
      var st;
      var cls = '';
      if (this.reloadTimer > 0) {
        st = 'ПЕРЕЗАРЯДКА ' + Math.max(0, this.reloadTimer).toFixed(1) + ' С';
        cls = 'reloading';
      } else if (this.boltTimer > 0) {
        st = 'ПЕРЕЗАРЯДКА ЗАТВОРА…';
        cls = 'bolt';
      } else if (this.ammo <= 0) {
        st = 'ПУСТО — НАЖМИТЕ [R]';
        cls = 'reloading';
      } else {
        st = 'ГОТОВ К ВЫСТРЕЛУ';
      }
      var sig = this.ammo + '|' + st;
      if (this._lastAmmoSig === sig) return;
      this._lastAmmoSig = sig;
      this.dom.ammoBig.textContent = String(this.ammo);
      for (var i = 0; i < this.pipEls.length; i++) {
        this.pipEls[i].classList.toggle('empty', i >= this.ammo);
      }
      this.dom.ammoState.textContent = st;
      this.dom.ammoState.className = cls;
    },

    _updateHud: function (force) {
      var d = this.dom;
      if (!d || !Game.Entities) return;
      var rem = Game.Entities.remaining;
      if (force || this._hudRem !== rem) {
        this._hudRem = rem;
        d.hudHostilesNum.textContent = String(rem);
        d.hudHostilesLabel.textContent = rem === 1 ? 'ЦЕЛЬ ОСТАЛАСЬ' : (rem > 0 ? 'ЦЕЛЕЙ ОСТАЛОСЬ' : 'ЦЕЛЕЙ НЕТ');
        if (rem === 0) {
          d.hudHostilesNum.style.color = '#9fe09a';
        } else {
          d.hudHostilesNum.style.color = '';
        }
      }

      var p = clamp(Game.Entities.convoyProgress || 0, 0, 1);
      var pPct = Math.round(p * 100);
      if (force || this._hudPct !== pPct) {
        this._hudPct = pPct;
        d.convoyPct.textContent = pPct + '%';
        d.convoyBar.style.width = pPct.toFixed(1) + '%';
      }
      var halted = !!Game.Entities.lastConvoyHalted;
      var warn = !!Game.Entities.escapeWarning;
      var stKey = warn ? 'w' : (halted ? 'h' : 'n');
      if (force || this._hudConvoyState !== stKey) {
        this._hudConvoyState = stKey;
        var wrap = d.convoyBar.parentNode.parentNode;
        wrap.classList.toggle('danger', warn);
        if (warn) {
          d.convoyStatusText.textContent = 'КОЛОННА УХОДИТ!';
          d.convoyBar.style.background = '';
        } else if (halted) {
          d.convoyStatusText.textContent = 'КОЛОННА ЗАДЕРЖАНА';
          d.convoyBar.style.background = 'linear-gradient(90deg, #7fb57a, #a8d88a)';
        } else {
          d.convoyStatusText.textContent = 'КОЛОННА В СЕКТОРЕ';
          d.convoyBar.style.background = '';
        }
      }
      var showAlert = warn && (this.state === 'playing' || this.state === 'intro');
      d.alertBanner.classList.toggle('hidden', !showAlert);
      if (showAlert) {
        d.alertText.textContent = 'КОЛОННА ПРИБЛИЖАЕТСЯ К ГРАНИЦЕ — ОСТАНОВИТЕ МАШИНЫ!';
      }

      this._updateAmmoUi();
    },

    _updateSpotMarkersUi: function () {
      if (!this.spotted.length) return;
      var w = window.innerWidth, h = window.innerHeight;
      var v = this._spotVec || (this._spotVec = new THREE.Vector3());
      for (var i = 0; i < this.spotted.length; i++) {
        var s = this.spotted[i];
        if (!s.el) continue;
        var e = s.enemy;
        if (!e || !e.alive || !e.group) { s.el.style.display = 'none'; continue; }
        v.copy(e.group.position);
        v.y += (e.state === 'crouch' ? 0.85 : 1.35);
        v.project(this.camera);
        if (v.z > 1 || v.z < -1 || v.x < -1.05 || v.x > 1.05 || v.y < -1.05 || v.y > 1.05) {
          s.el.style.display = 'none';
        } else {
          s.el.style.display = 'block';
          s.el.style.left = ((v.x * 0.5 + 0.5) * w).toFixed(1) + 'px';
          s.el.style.top = ((-v.y * 0.5 + 0.5) * h).toFixed(1) + 'px';
        }
      }
    }
  };

  function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r);
    ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();
  }

  window.Game.Game = GameCore;
})();
