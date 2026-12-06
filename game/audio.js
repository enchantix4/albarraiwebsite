// BUCK UP in-world audio. The file in assets/audio/ is the artist's official master.
// This script only plays that file. It does not re-encode it or generate music.
(function () {
  var AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return;

  // Vintage jukebox on the right wall (the Rescue3D cabinet named "jukebox").
  // Its holder sits at (10.75, 0, 6.2); the cabinet center is about (10.75, 0.925, 6.2).
  // Used until the live mesh bounding-box center is measured.
  var FALLBACK = { x: 10.75, y: 0.925, z: 6.2 };

  // Inverse-distance HRTF. refDistance 12 m is full volume across most of the bar.
  // rolloffFactor 0.35: at the far playable corner (~28 m) gain is about 0.69 (-3.3 dB),
  // which stays above about -6 dB relative to standing at the jukebox.
  var REF_DISTANCE = 12;
  var ROLLOFF = 0.35;
  var MAX_DISTANCE = 100;
  var DRY = 1;
  var WET = 0.2;
  var MASTER = 0.9;

  var scriptSrc = document.currentScript && document.currentScript.src;
  var ctx = null;
  var graphReady = false;
  var panner = null;
  var encoded = null;
  var buffer = null;
  var decoding = false;
  var source = null;
  var armed = false;
  var locked = null;

  function mulberry32(seed) {
    var a = seed >>> 0;
    return function () {
      a = a + 0x6D2B79F5 | 0;
      var t = Math.imul(a ^ a >>> 15, 1 | a);
      t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
      return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
  }

  // Short room impulse: stereo decaying noise, plain math, no sample file.
  function makeImpulse(audioCtx) {
    var rate = audioCtx.sampleRate;
    var dur = 0.5;
    var decay = 0.14;
    var len = (rate * dur) | 0;
    var impulse = audioCtx.createBuffer(2, len, rate);
    var rnd = mulberry32(0xB0C4A11);
    var ch, data, i;
    for (ch = 0; ch < 2; ch++) {
      data = impulse.getChannelData(ch);
      for (i = 0; i < len; i++) {
        data[i] = (rnd() * 2 - 1) * Math.exp(-i / (rate * decay));
      }
    }
    return impulse;
  }

  function setVec(paramX, paramY, paramZ, p) {
    if (!paramX) return false;
    paramX.value = p.x;
    paramY.value = p.y;
    paramZ.value = p.z;
    return true;
  }

  function setPannerPos(p) {
    if (!panner || !p) return;
    if (!setVec(panner.positionX, panner.positionY, panner.positionZ, p) && panner.setPosition) {
      panner.setPosition(p.x, p.y, p.z);
    }
  }

  function ensureContext() {
    if (!ctx) ctx = new AC();
    return ctx;
  }

  function buildGraph() {
    if (graphReady || !ctx) return;
    panner = ctx.createPanner();
    panner.panningModel = 'HRTF';
    panner.distanceModel = 'inverse';
    panner.refDistance = REF_DISTANCE;
    panner.rolloffFactor = ROLLOFF;
    panner.maxDistance = MAX_DISTANCE;
    panner.coneInnerAngle = 360;
    panner.coneOuterAngle = 360;
    panner.coneOuterGain = 1;

    var dry = ctx.createGain();
    dry.gain.value = DRY;
    var wet = ctx.createGain();
    wet.gain.value = WET;
    var master = ctx.createGain();
    master.gain.value = MASTER;
    var comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -3;
    comp.knee.value = 6;
    comp.ratio.value = 12;
    comp.attack.value = 0.003;
    comp.release.value = 0.18;
    var conv = ctx.createConvolver();
    conv.normalize = true;
    conv.buffer = makeImpulse(ctx);

    panner.connect(dry);
    panner.connect(conv);
    conv.connect(wet);
    dry.connect(master);
    wet.connect(master);
    master.connect(comp);
    comp.connect(ctx.destination);
    setPannerPos(locked || FALLBACK);
    graphReady = true;
  }

  function audioUrl() {
    return new URL('assets/audio/buck-up.mp3', scriptSrc || document.baseURI).href;
  }

  function decodeWhenReady() {
    if (!encoded || buffer || decoding) return;
    var c;
    try { c = ensureContext(); } catch (e) { return; }
    decoding = true;
    var copy = encoded.slice(0);
    c.decodeAudioData(copy).then(function (buf) {
      buffer = buf;
      decoding = false;
      tryStart();
    }).catch(function (err) {
      decoding = false;
      console.error('BUCK audio', err);
    });
  }

  function tryStart() {
    if (!armed || !buffer || source) return;
    try {
      ensureContext();
      buildGraph();
    } catch (e) {
      console.error('BUCK audio', e);
      return;
    }
    var cam = window.__dbgCam;
    if (cam) updateListener(cam);
    source = ctx.createBufferSource();
    source.buffer = buffer;
    source.loop = true;
    source.loopStart = 0;
    source.loopEnd = buffer.duration;
    source.connect(panner);
    source.start(0);
  }

  function onGesture() {
    if (armed) return;
    armed = true;
    window.removeEventListener('pointerdown', onGesture, true);
    window.removeEventListener('keydown', onGesture, true);
    window.removeEventListener('touchstart', onGesture, true);
    try {
      ensureContext();
      buildGraph();
      var pending = ctx.resume();
      if (pending && pending.catch) pending.catch(function () {});
    } catch (e) {
      console.error('BUCK audio', e);
      return;
    }
    decodeWhenReady();
    tryStart();
  }

  function updateListener(cam) {
    if (!ctx || !cam || !cam.position || !cam.matrixWorld) return;
    if (cam.updateMatrixWorld) cam.updateMatrixWorld(true);
    var m = cam.matrixWorld.elements;
    var px = cam.position.x, py = cam.position.y, pz = cam.position.z;
    var fx = -m[8], fy = -m[9], fz = -m[10];
    var ux = m[4], uy = m[5], uz = m[6];
    if (![px, py, pz, fx, fy, fz, ux, uy, uz].every(function (n) { return n === n; })) return;
    var listener = ctx.listener;
    var placed = setVec(listener.positionX, listener.positionY, listener.positionZ, { x: px, y: py, z: pz });
    if (listener.forwardX) {
      listener.forwardX.value = fx;
      listener.forwardY.value = fy;
      listener.forwardZ.value = fz;
      listener.upX.value = ux;
      listener.upY.value = uy;
      listener.upZ.value = uz;
    }
    if (!placed && listener.setPosition) {
      listener.setPosition(px, py, pz);
      if (listener.setOrientation) listener.setOrientation(fx, fy, fz, ux, uy, uz);
    }
  }

  // Read-only: the right-wall object named "jukebox". Its world-space cabinet center is the source.
  function measureJukebox() {
    var scene = window.__dbgScene;
    if (!scene || !scene.traverse || !window.THREE) return null;
    var obj = null;
    scene.traverse(function (o) {
      if (obj || !o || o.name !== 'jukebox') return;
      if (o.position && o.position.x > 5) obj = o;
    });
    if (!obj) return null;
    var box = new THREE.Box3().setFromObject(obj);
    if (!isFinite(box.min.x) || !(box.max.y > box.min.y)) return null;
    var c = box.getCenter(new THREE.Vector3());
    if (![c.x, c.y, c.z].every(function (n) { return n === n; })) return null;
    return { x: c.x, y: c.y, z: c.z };
  }

  function frame() {
    requestAnimationFrame(frame);
    if (!ctx || !panner) return;
    var cam = window.__dbgCam;
    if (cam) {
      try { updateListener(cam); } catch (e) {}
    }
    if (!locked) {
      try {
        var p = measureJukebox();
        if (p) {
          locked = p;
          setPannerPos(locked);
        }
      } catch (e) {}
    }
  }

  window.addEventListener('pointerdown', onGesture, true);
  window.addEventListener('keydown', onGesture, true);
  window.addEventListener('touchstart', onGesture, true);

  document.addEventListener('visibilitychange', function () {
    if (!ctx) return;
    if (document.visibilityState === 'hidden') {
      if (ctx.state === 'running') ctx.suspend();
    } else if (armed && ctx.state === 'suspended') {
      ctx.resume();
    }
  });

  try {
    ensureContext();
    buildGraph();
  } catch (e) {
    ctx = null;
    graphReady = false;
  }

  var src = audioUrl();
  fetch(src).then(function (res) {
    if (!res.ok) throw new Error('buck-up mp3 HTTP ' + res.status);
    return res.arrayBuffer();
  }).then(function (ab) {
    encoded = ab;
    decodeWhenReady();
  }).catch(function (err) {
    console.error('BUCK audio', err);
  });

  requestAnimationFrame(frame);
})();
