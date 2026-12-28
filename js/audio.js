(function () {
  'use strict';
  window.Game = window.Game || {};

  var ctx = null;
  var master = null;
  var compressor = null;
  var whiteBuf = null;
  var pinkBuf = null;
  var volume = 0.85;
  var muted = false;
  var amb = null;
  var rngState = 0x6D2B79F5 >>> 0;

  function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }
  function now() { return ctx ? ctx.currentTime : 0; }
  function rand() {
    rngState = (rngState + 0x6D2B79F5) >>> 0;
    var t = Math.imul(rngState ^ (rngState >>> 15), rngState | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  function safe(fn) { try { fn(); } catch (e) {} }

  function buildNoiseBuffers() {
    var sr = ctx.sampleRate;
    var len = Math.floor(sr * 2);
    whiteBuf = ctx.createBuffer(1, len, sr);
    pinkBuf = ctx.createBuffer(1, len, sr);
    var w = whiteBuf.getChannelData(0);
    var p = pinkBuf.getChannelData(0);
    var b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
    for (var i = 0; i < len; i++) {
      var white = rand() * 2 - 1;
      w[i] = white;
      b0 = 0.99886 * b0 + white * 0.0555179;
      b1 = 0.99332 * b1 + white * 0.0750759;
      b2 = 0.96900 * b2 + white * 0.1538520;
      b3 = 0.86650 * b3 + white * 0.3104856;
      b4 = 0.55000 * b4 + white * 0.5329522;
      b5 = -0.7616 * b5 - white * 0.0168980;
      p[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.11;
      b6 = white * 0.115926;
    }
  }

  function ensureCtx() {
    if (ctx) return ctx;
    try {
      var AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      ctx = new AC();
      compressor = ctx.createDynamicsCompressor();
      compressor.threshold.value = -16;
      compressor.knee.value = 18;
      compressor.ratio.value = 6;
      compressor.attack.value = 0.003;
      compressor.release.value = 0.22;
      master = ctx.createGain();
      master.gain.value = muted ? 0 : volume;
      compressor.connect(master);
      master.connect(ctx.destination);
      buildNoiseBuffers();
    } catch (e) {
      ctx = null; master = null; compressor = null;
    }
    return ctx;
  }

  function resume() {
    safe(function () {
      if (ctx && ctx.state === 'suspended' && typeof ctx.resume === 'function') {
        var p = ctx.resume();
        if (p && typeof p.catch === 'function') p.catch(function () {});
      }
    });
  }
  function canPlay() {
    if (!ctx || !master || !compressor || muted || ctx.state === 'closed') return false;
    resume();
    return true;
  }
  function distDelay(distMeters) { return Math.max(0, distMeters || 0) / 343; }
  function distGain(distMeters, ref) {
    return 1 / (1 + Math.max(0, distMeters || 0) / (ref || 300));
  }
  function connectOut(node) { safe(function () { node.connect(compressor); }); }

  function makePanner(pan, g) {
    if (pan == null || !ctx.createStereoPanner) return g;
    try {
      var p = ctx.createStereoPanner();
      p.pan.value = clamp(pan, -1, 1);
      g.connect(p);
      return p;
    } catch (e) { return g; }
  }

  function playNoise(o) {
    if (!canPlay()) return null;
    o = o || {};
    var t0 = o.when != null ? o.when : now();
    var dur = Math.max(0.01, o.dur || 0.15);
    var peak = Math.max(0.0002, o.gain || 0.2);
    var atk = Math.min(dur * 0.5, o.attack != null ? o.attack : 0.002);
    var src = ctx.createBufferSource();
    src.buffer = (o.buffer === 'pink' ? pinkBuf : whiteBuf) || whiteBuf;
    src.loop = !!o.loop;
    var g = ctx.createGain();
    var tail = src;
    if (o.filter) {
      var f = ctx.createBiquadFilter();
      f.type = o.filter;
      f.frequency.setValueAtTime(Math.max(30, o.freq || 1000), t0);
      if (o.freqEnd != null) {
        safe(function () {
          f.frequency.exponentialRampToValueAtTime(Math.max(30, o.freqEnd), t0 + dur);
        });
      }
      if (o.Q != null) f.Q.value = o.Q;
      src.connect(f);
      f.connect(g);
      tail = f;
    } else {
      src.connect(g);
      tail = g;
    }
    var out = makePanner(o.pan, g);
    connectOut(out);
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(peak, t0 + atk);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    safe(function () {
      src.start(t0);
      if (!o.loop) src.stop(t0 + dur + 0.02);
    });
    return { src: src, gain: g, filter: tail };
  }

  function playTone(o) {
    if (!canPlay()) return null;
    o = o || {};
    var t0 = o.when != null ? o.when : now();
    var dur = Math.max(0.01, o.dur || 0.12);
    var peak = Math.max(0.0002, o.gain || 0.1);
    var atk = Math.min(dur * 0.5, o.attack != null ? o.attack : 0.003);
    var osc = ctx.createOscillator();
    osc.type = o.type || 'sine';
    var g = ctx.createGain();
    osc.frequency.setValueAtTime(Math.max(20, o.freq || 440), t0);
    if (o.freqEnd != null) {
      safe(function () {
        osc.frequency.exponentialRampToValueAtTime(Math.max(20, o.freqEnd), t0 + dur);
      });
    }
    var tail = osc;
    if (o.filter) {
      var f = ctx.createBiquadFilter();
      f.type = o.filter;
      f.frequency.value = Math.max(30, o.freqFilter || 1200);
      if (o.Q != null) f.Q.value = o.Q;
      osc.connect(f);
      f.connect(g);
      tail = f;
    } else {
      osc.connect(g);
    }
    var out = makePanner(o.pan, g);
    connectOut(out);
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(peak, t0 + atk);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    safe(function () { osc.start(t0); osc.stop(t0 + dur + 0.02); });
    return { osc: osc, gain: g, filter: tail };
  }

  function init() {
    ensureCtx();
    resume();
    return AudioSys;
  }
  function setVolume(v01) {
    volume = clamp(isFinite(+v01) ? +v01 : 0, 0, 1);
    if (master) {
      safe(function () {
        master.gain.setTargetAtTime(muted ? 0 : volume, now(), 0.02);
      });
    }
    return volume;
  }
  function getVolume() { return volume; }
  function setMuted(bool) {
    muted = !!bool;
    if (master) {
      safe(function () {
        var t = now();
        master.gain.cancelScheduledValues(t);
        if (muted) {
          master.gain.setValueAtTime(0, t);
        } else {
          master.gain.setValueAtTime(0, t);
          master.gain.linearRampToValueAtTime(volume, t + 0.04);
        }
      });
    }
    return muted;
  }
  function toggleMute() { return setMuted(!muted); }

  // --- Weapons -------------------------------------------------------------
  function shot(isPlayer, distMeters) {
    if (!canPlay()) return;
    var t = now();
    if (isPlayer) {
      // Powerful .338 Lapua: low body thump + sharp crack + canyon echoes (~1.2 s)
      playTone({ when: t, dur: 0.18, gain: 0.62, type: 'triangle', freq: 140, freqEnd: 35, attack: 0.001 });
      playTone({ when: t + 0.004, dur: 0.26, gain: 0.24, type: 'sine', freq: 82, freqEnd: 32, attack: 0.002 });
      playNoise({ when: t, dur: 0.12, gain: 0.85, filter: 'bandpass', freq: 1600, Q: 0.7, attack: 0.001 });
      playNoise({ when: t, dur: 0.16, gain: 0.55, filter: 'lowpass', freq: 2600, attack: 0.001 });
      playNoise({ when: t + 0.015, dur: 0.55, gain: 0.20, filter: 'lowpass', freq: 800, attack: 0.01 });
      var echoes = [
        { d: 0.28, g: 0.30, f: 680, dur: 0.38 },
        { d: 0.52, g: 0.19, f: 520, dur: 0.42 },
        { d: 0.85, g: 0.11, f: 380, dur: 0.48 },
        { d: 1.12, g: 0.06, f: 280, dur: 0.45 }
      ];
      for (var i = 0; i < echoes.length; i++) {
        var e = echoes[i];
        playNoise({
          when: t + e.d, dur: e.dur, gain: e.g,
          filter: 'lowpass', freq: e.f, attack: 0.012, buffer: 'pink'
        });
      }
    } else {
      // Distant enemy shot: muffled, delayed by dist/343
      var when = t + distDelay(distMeters);
      var g = distGain(distMeters, 260);
      playNoise({ when: when, dur: 0.12, gain: 0.52 * g, filter: 'lowpass', freq: 700, attack: 0.002 });
      playTone({ when: when, dur: 0.10, gain: 0.16 * g, type: 'triangle', freq: 120, freqEnd: 48, attack: 0.002 });
      playNoise({ when: when + 0.18, dur: 0.28, gain: 0.10 * g, filter: 'lowpass', freq: 440, attack: 0.02, buffer: 'pink' });
    }
  }

  function mgShot(distMeters) {
    if (!canPlay()) return;
    var when = now() + distDelay(distMeters);
    var g = distGain(distMeters, 250);
    playNoise({ when: when, dur: 0.08, gain: 0.52 * g, filter: 'bandpass', freq: 650, Q: 1.4, attack: 0.001 });
    playTone({ when: when, dur: 0.045, gain: 0.10 * g, type: 'square', freq: 210, freqEnd: 95, attack: 0.001 });
  }

  function boltClickAt(t, index) {
    var f = index === 0 ? 2400 : 3100;
    playNoise({ when: t, dur: 0.035, gain: 0.22, filter: 'highpass', freq: 1800, attack: 0.001 });
    playTone({ when: t, dur: 0.032, gain: 0.14, type: 'sine', freq: f, freqEnd: f * 0.72, attack: 0.001 });
    playTone({ when: t + 0.006, dur: 0.025, gain: 0.05, type: 'triangle', freq: 380, freqEnd: 190, attack: 0.001 });
  }
  function bolt() {
    if (!canPlay()) return;
    var t = now();
    boltClickAt(t, 0);
    boltClickAt(t + 0.14, 1);
  }

  function reload() {
    if (!canPlay()) return;
    var t = now();
    // 0.0 latch release
    playNoise({ when: t, dur: 0.07, gain: 0.20, filter: 'bandpass', freq: 1400, Q: 1.0, attack: 0.002 });
    playTone({ when: t, dur: 0.045, gain: 0.08, type: 'triangle', freq: 520, freqEnd: 260, attack: 0.001 });
    // 0.7 magazine out / scrape
    playNoise({ when: t + 0.70, dur: 0.28, gain: 0.16, filter: 'bandpass', freq: 900, Q: 2.2, attack: 0.01 });
    // 1.3 magazine insert thud
    playNoise({ when: t + 1.30, dur: 0.09, gain: 0.28, filter: 'lowpass', freq: 1500, attack: 0.002 });
    playTone({ when: t + 1.30, dur: 0.08, gain: 0.12, type: 'triangle', freq: 260, freqEnd: 120, attack: 0.002 });
    // 2.0 bolt cocking
    boltClickAt(t + 2.00, 0);
    boltClickAt(t + 2.14, 1);
  }

  function impact(kind) {
    if (!canPlay()) return;
    var t = now();
    if (kind === 'flesh') {
      playNoise({ when: t, dur: 0.08, gain: 0.26, filter: 'lowpass', freq: 700, attack: 0.001 });
      playTone({ when: t, dur: 0.06, gain: 0.10, type: 'sine', freq: 160, freqEnd: 85, attack: 0.001 });
    } else if (kind === 'metal') {
      playNoise({ when: t, dur: 0.05, gain: 0.20, filter: 'highpass', freq: 1800, attack: 0.001 });
      playTone({ when: t, dur: 0.24, gain: 0.07, type: 'triangle', freq: 2300, freqEnd: 1050, attack: 0.001 });
      playTone({ when: t + 0.008, dur: 0.16, gain: 0.04, type: 'sine', freq: 3300, freqEnd: 1600, attack: 0.001 });
    } else if (kind === 'rock') {
      playNoise({ when: t, dur: 0.07, gain: 0.24, filter: 'highpass', freq: 1100, attack: 0.001 });
      playNoise({ when: t + 0.01, dur: 0.13, gain: 0.12, filter: 'bandpass', freq: 600, Q: 0.8, attack: 0.002 });
    } else {
      playNoise({ when: t, dur: 0.10, gain: 0.22, filter: 'lowpass', freq: 420, attack: 0.002 });
      playNoise({ when: t + 0.012, dur: 0.14, gain: 0.09, filter: 'bandpass', freq: 480, Q: 0.6, attack: 0.01 });
    }
  }

  function explosion(distMeters) {
    if (!canPlay()) return;
    var t = now() + distDelay(distMeters);
    var g = distGain(distMeters, 350);
    playTone({ when: t, dur: 1.6, gain: 0.90 * g, type: 'sine', freq: 82, freqEnd: 26, attack: 0.003 });
    playNoise({ when: t, dur: 2.5, gain: 0.72 * g, filter: 'lowpass', freq: 520, attack: 0.002, buffer: 'pink' });
    playNoise({ when: t + 0.02, dur: 0.35, gain: 0.45 * g, filter: 'bandpass', freq: 900, Q: 0.6, attack: 0.001 });
    // Debris crackle + canyon echo
    for (var i = 0; i < 5; i++) {
      playNoise({
        when: t + 0.15 + i * 0.18 + rand() * 0.08, dur: 0.05 + rand() * 0.06,
        gain: (0.16 - i * 0.02) * g, filter: 'bandpass', freq: 1200 + rand() * 1400, Q: 1.5, attack: 0.001
      });
    }
    playNoise({ when: t + 0.85, dur: 1.3, gain: 0.18 * g, filter: 'lowpass', freq: 300, attack: 0.08, buffer: 'pink' });
  }

  function whiz(pan) {
    if (!canPlay()) return;
    var t = now();
    var p = clamp(pan || 0, -1, 1);
    playNoise({ when: t, dur: 0.09, gain: 0.26, filter: 'bandpass', freq: 4000, freqEnd: 1500, Q: 3.2, attack: 0.002, pan: p });
    playNoise({ when: t, dur: 0.025, gain: 0.22, filter: 'highpass', freq: 2400, attack: 0.001, pan: p });
  }

  // --- UI / feedback -------------------------------------------------------
  function hitmarker(kill, headshot) {
    if (!canPlay()) return;
    var t = now();
    playTone({
      when: t, dur: 0.07, gain: 0.11, type: headshot ? 'sine' : 'triangle',
      freq: headshot ? 1900 : 1200, freqEnd: headshot ? 1200 : 850, attack: 0.001
    });
    if (kill) {
      playTone({ when: t + 0.04, dur: 0.11, gain: 0.09, type: 'sine', freq: 880, freqEnd: 1320, attack: 0.002 });
    }
  }
  function click() {
    if (!canPlay()) return;
    playTone({ when: now(), dur: 0.032, gain: 0.055, type: 'square', freq: 1250, freqEnd: 720, attack: 0.001 });
  }
  function uiBack() {
    if (!canPlay()) return;
    playTone({ when: now(), dur: 0.045, gain: 0.05, type: 'triangle', freq: 560, freqEnd: 320, attack: 0.001 });
  }
  function scopeToggle(zoomIn) {
    if (!canPlay()) return;
    var t = now();
    playTone({
      when: t, dur: 0.045, gain: 0.055, type: 'triangle',
      freq: zoomIn ? 720 : 1100, freqEnd: zoomIn ? 1180 : 650, attack: 0.002
    });
    playNoise({ when: t, dur: 0.025, gain: 0.03, filter: 'highpass', freq: 1400, attack: 0.001 });
  }
  function heartbeat() {
    if (!canPlay()) return;
    var t = now();
    playTone({ when: t, dur: 0.09, gain: 0.14, type: 'sine', freq: 66, freqEnd: 42, attack: 0.006 });
    playTone({ when: t + 0.13, dur: 0.08, gain: 0.10, type: 'sine', freq: 58, freqEnd: 38, attack: 0.006 });
  }
  function warn() {
    if (!canPlay()) return;
    var t = now();
    playTone({ when: t, dur: 0.11, gain: 0.09, type: 'square', freq: 540, freqEnd: 430, attack: 0.002, filter: 'lowpass', freqFilter: 1300 });
    playTone({ when: t + 0.15, dur: 0.11, gain: 0.09, type: 'square', freq: 540, freqEnd: 430, attack: 0.002, filter: 'lowpass', freqFilter: 1300 });
  }

  // --- Ambience ------------------------------------------------------------
  function startAmbience() {
    if (amb || !canPlay()) return;
    var bus = ctx.createBiquadFilter();
    bus.type = 'lowpass';
    bus.frequency.value = 18000;
    connectOut(bus);

    // Wind: looped pink noise through modulated bandpass
    var windSrc = ctx.createBufferSource();
    windSrc.buffer = pinkBuf;
    windSrc.loop = true;
    var windFilter = ctx.createBiquadFilter();
    windFilter.type = 'bandpass';
    windFilter.frequency.value = 520;
    windFilter.Q.value = 0.7;
    var windGain = ctx.createGain();
    windGain.gain.value = 0.0001;
    windSrc.connect(windFilter); windFilter.connect(windGain); windGain.connect(bus);

    // Wind slow LFO on filter frequency
    var lfo = ctx.createOscillator();
    lfo.type = 'sine';
    lfo.frequency.value = 0.09;
    var lfoGain = ctx.createGain();
    lfoGain.gain.value = 190;
    lfo.connect(lfoGain); lfoGain.connect(windFilter.frequency);

    // Fire bed: quiet crackle base
    var fireSrc = ctx.createBufferSource();
    fireSrc.buffer = whiteBuf;
    fireSrc.loop = true;
    var fireFilter = ctx.createBiquadFilter();
    fireFilter.type = 'bandpass';
    fireFilter.frequency.value = 1100;
    fireFilter.Q.value = 0.6;
    var fireGain = ctx.createGain();
    fireGain.gain.value = 0.0001;
    fireSrc.connect(fireFilter); fireFilter.connect(fireGain); fireGain.connect(bus);

    // Distant diesel convoy rumble
    var dieselOsc = ctx.createOscillator();
    dieselOsc.type = 'sawtooth';
    dieselOsc.frequency.value = 45;
    var dieselFilter = ctx.createBiquadFilter();
    dieselFilter.type = 'lowpass';
    dieselFilter.frequency.value = 120;
    var dieselGain = ctx.createGain();
    dieselGain.gain.value = 0.0001;
    dieselOsc.connect(dieselFilter); dieselFilter.connect(dieselGain); dieselGain.connect(bus);

    safe(function () {
      windSrc.start(); lfo.start(); fireSrc.start(); dieselOsc.start();
    });
    amb = {
      bus: bus, windSrc: windSrc, windFilter: windFilter, windGain: windGain,
      lfo: lfo, lfoGain: lfoGain, fireSrc: fireSrc, fireFilter: fireFilter, fireGain: fireGain,
      dieselOsc: dieselOsc, dieselFilter: dieselFilter, dieselGain: dieselGain,
      crackleAcc: 0, heartAcc: 0
    };
  }

  function stopSource(s) {
    safe(function () { if (s && s.stop) s.stop(now() + 0.12); });
    safe(function () { if (s && s.disconnect) s.disconnect(); });
  }
  function stopAmbience() {
    if (!amb) return;
    var a = amb;
    amb = null;
    safe(function () {
      a.windGain.gain.setTargetAtTime(0.0001, now(), 0.04);
      a.fireGain.gain.setTargetAtTime(0.0001, now(), 0.04);
      a.dieselGain.gain.setTargetAtTime(0.0001, now(), 0.04);
    });
    stopSource(a.windSrc); stopSource(a.lfo); stopSource(a.fireSrc); stopSource(a.dieselOsc);
  }

  function update(dt, params) {
    if (!amb || !ctx) return;
    params = params || {};
    dt = clamp(dt || 0, 0, 0.1);
    var wind = clamp(params.wind || 0, 0, 1);
    var convoy = clamp(params.convoyProximity || 0, 0, 1);
    var fireP = clamp(params.fireProximity || 0, 0, 1);
    var health01 = clamp(params.health01 == null ? 1 : params.health01, 0, 1);
    var holding = !!params.holdingBreath;
    var scoped = !!params.scoped;
    var t = now();

    var windTarget = (0.018 + wind * 0.10) * (holding ? 0.35 : 1) * (scoped ? 0.75 : 1);
    var fireTarget = 0.001 + fireP * 0.055;
    var dieselTarget = 0.001 + convoy * 0.045;
    var busCutoff = (health01 < 0.4) ? 850 : (scoped ? 5200 : 18000);

    safe(function () {
      amb.windGain.gain.setTargetAtTime(muted ? 0.0001 : windTarget, t, 0.25);
      amb.fireGain.gain.setTargetAtTime(muted ? 0.0001 : fireTarget, t, 0.30);
      amb.dieselGain.gain.setTargetAtTime(muted ? 0.0001 : dieselTarget, t, 0.35);
      amb.windFilter.frequency.setTargetAtTime(380 + wind * 950, t, 0.35);
      amb.bus.frequency.setTargetAtTime(busCutoff, t, 0.30);
    });

    // Fire crackle: scheduled from update(), never setInterval
    if (!muted && fireP > 0.04) {
      amb.crackleAcc += dt * (0.5 + fireP * 6.5);
      while (amb.crackleAcc >= 1) {
        amb.crackleAcc -= 1;
        var jitter = rand() * 0.09;
        playNoise({
          when: t + jitter, dur: 0.018 + rand() * 0.035,
          gain: (0.018 + fireP * 0.055) * (0.5 + rand() * 0.8),
          filter: 'bandpass', freq: 1400 + rand() * 2600, Q: 2.0, attack: 0.001
        });
      }
    }
    // Holding breath: soft heartbeat every ~1.05 s
    if (!muted && holding) {
      amb.heartAcc += dt;
      if (amb.heartAcc >= 1.05) { amb.heartAcc = 0; heartbeat(); }
    } else {
      amb.heartAcc = 0;
    }
  }

  var AudioSys = {
    init: init,
    setVolume: setVolume,
    getVolume: getVolume,
    setMuted: setMuted,
    toggleMute: toggleMute,
    shot: shot,
    mgShot: mgShot,
    bolt: bolt,
    reload: reload,
    impact: impact,
    explosion: explosion,
    whiz: whiz,
    hitmarker: hitmarker,
    click: click,
    uiBack: uiBack,
    scopeToggle: scopeToggle,
    heartbeat: heartbeat,
    warn: warn,
    startAmbience: startAmbience,
    stopAmbience: stopAmbience,
    update: update
  };

  window.Game.AudioSys = AudioSys;
})();
