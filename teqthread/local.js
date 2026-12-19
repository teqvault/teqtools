// On-device models, in this window, through WebGPU (bundled web-llm library, loaded only when used).
(function (root) {
  'use strict';
  var mod = null, engine = null, engineId = '', busy = null;

  // size = rough download in GB. The real number shows while it downloads.
  var CURATED = [
    { id: 'SmolLM2-360M-Instruct-q4f16_1-MLC', name: 'SmolLM2 360M', gb: 0.3, tier: 'Tiny', note: 'Fastest, runs almost anywhere. Often wrong. Good for trying the app.' },
    { id: 'Llama-3.2-1B-Instruct-q4f16_1-MLC', name: 'Llama 3.2 1B', gb: 0.7, tier: 'Small', note: 'Quick and light. Fine for simple questions.' },
    { id: 'Qwen2.5-1.5B-Instruct-q4f16_1-MLC', name: 'Qwen 2.5 1.5B', gb: 1.0, tier: 'Small', note: 'A bit sharper than the 1B models, still light.' },
    { id: 'Llama-3.2-3B-Instruct-q4f16_1-MLC', name: 'Llama 3.2 3B', gb: 1.8, tier: 'Better', note: 'The best of these for explanations. Needs a decent graphics card.' },
    { id: 'Qwen2.5-3B-Instruct-q4f16_1-MLC', name: 'Qwen 2.5 3B', gb: 1.9, tier: 'Better', note: 'Good at code and structured answers.' }
  ];

  function supported() { return !!(root.navigator && root.navigator.gpu); }

  async function lib() {
    if (mod) return mod;
    if (root.__webllmMock) { mod = root.__webllmMock; return mod; }
    if (!root.__webllm) {
      await new Promise(function (res, rej) {
        var el = root.document.createElement('script');
        el.src = 'vendor/web-llm.classic.js';
        el.onload = res;
        el.onerror = function () { rej(new Error('Could not load the on-device engine files.')); };
        root.document.head.appendChild(el);
      });
    }
    mod = root.__webllm;
    return mod;
  }
  function cfg(m) { return Object.assign({}, m.prebuiltAppConfig, { useIndexedDBCache: true }); }

  async function isCached(id) { var m = await lib(); return !!(await m.hasModelInCache(id, cfg(m))); }
  async function remove(id) {
    var m = await lib();
    if (engine && engineId === id) { try { await engine.unload(); } catch (e) {} engine = null; engineId = ''; }
    await m.deleteModelAllInfoInCache(id, cfg(m));
  }
  async function vram(id) {
    var m = await lib(), r = (m.prebuiltAppConfig.model_list || []).find(function (x) { return x.model_id === id; });
    return r ? r.vram_required_MB : 0;
  }

  // Loads (and downloads, if needed) a model. onProgress gets {progress 0..1, text}.
  async function ensure(id, onProgress) {
    var m = await lib();
    if (engine && engineId === id) return engine;
    if (busy) { try { await busy; } catch (e) {} if (engine && engineId === id) return engine; }
    var p = (async function () {
      if (engine) { try { await engine.unload(); } catch (e) {} engine = null; engineId = ''; }
      engine = await m.CreateMLCEngine(id, { appConfig: cfg(m), initProgressCallback: function (r) { if (onProgress) onProgress(r); } });
      engineId = id;
      return engine;
    })();
    busy = p;
    try { return await p; } finally { if (busy === p) busy = null; }
  }

  function flat(c) { return typeof c === 'string' ? c : (c || []).map(function (p) { return p.type === 'text' ? p.text : ''; }).join('\n'); }

  async function stream(o) {
    if (!supported() && !root.__webllmMock) throw new Error('This browser has no WebGPU, so on-device models cannot run here. Use an up-to-date Chrome or Edge, or the desktop app, or pick another provider.');
    await lib();
    if (!(engine && engineId === o.model) && !o.allowLoad && !(await isCached(o.model))) {
      throw new Error('This model is not downloaded yet. Open Menu > Get started to download it.');
    }
    var eng = await ensure(o.model, function () { if (o.onThinking) o.onThinking(); });
    var msgs = [];
    if (o.system) msgs.push({ role: 'system', content: o.system });
    o.messages.forEach(function (m) { msgs.push({ role: m.role, content: flat(m.content) }); });
    var aborted = false;
    if (o.signal) o.signal.addEventListener('abort', function () { aborted = true; try { eng.interruptGenerate(); } catch (e) {} });
    var req = { messages: msgs, stream: true };
    if (typeof o.temperature === 'number') req.temperature = o.temperature;
    if (o.maxTokens) req.max_tokens = o.maxTokens;
    var it;
    try { it = await eng.chat.completions.create(req); }
    catch (e) { throw friendly(e); }
    try {
      for await (var ch of it) {
        var d = ch.choices && ch.choices[0] && ch.choices[0].delta && ch.choices[0].delta.content;
        if (d && o.onDelta) o.onDelta(d);
        if (aborted) break;
      }
    } catch (e) { if (!aborted) throw friendly(e); }
    if (aborted) { var ab = new Error('Aborted'); ab.name = 'AbortError'; throw ab; }
  }
  function friendly(e) {
    var s = String((e && e.message) || e);
    if (/context window|ContextWindow|prompt tokens exceed/i.test(s)) return new Error('This chat is too long for a small on-device model. Start a new chat, ask in a fresh module, or use a hosted model for long lessons.');
    if (/out of memory|device lost|GPUDevice|OOM/i.test(s)) return new Error('The graphics card ran out of memory. Pick a smaller on-device model, or close other apps that use the GPU.');
    return e instanceof Error ? e : new Error(s);
  }

  // Disk and memory facts for the warnings. The desktop app can see real free disk space; a browser can only see its own storage allowance.
  async function sysinfo() {
    var r = { gpu: supported(), desktop: false, freeGB: null, ramGB: null, where: '' };
    if (r.gpu && !root.__webllmMock) { try { r.gpu = !!(await root.navigator.gpu.requestAdapter()); } catch (e) { r.gpu = false; } }
    try {
      if (root.teqDesktop && root.teqDesktop.sysInfo) {
        var s = await root.teqDesktop.sysInfo();
        if (s) { r.desktop = true; r.freeGB = s.freeBytes / 1e9; r.ramGB = s.totalMem / 1e9; r.where = 'on this drive'; }
      }
    } catch (e) {}
    if (r.freeGB == null && root.navigator && root.navigator.storage && root.navigator.storage.estimate) {
      try { var q = await root.navigator.storage.estimate(); if (q && q.quota) { r.freeGB = (q.quota - (q.usage || 0)) / 1e9; r.where = 'in this browser\u2019s storage allowance'; } } catch (e) {}
    }
    if (r.ramGB == null && root.navigator && root.navigator.deviceMemory) r.ramGB = root.navigator.deviceMemory;
    return r;
  }

  root.TeqLocal = { _lib: lib, CURATED: CURATED, supported: supported, isCached: isCached, remove: remove, ensure: ensure, stream: stream, sysinfo: sysinfo, vram: vram };
})(typeof window !== 'undefined' ? window : this);
