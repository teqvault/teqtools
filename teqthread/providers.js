(function (root) {
  var PROVIDERS = {
    anthropic: {
      label: 'Anthropic', kind: 'anthropic', base: 'https://api.anthropic.com',
      model: 'claude-sonnet-5-5', helper: 'claude-haiku-5-5',
      models: ['claude-sonnet-5-5', 'claude-opus-5-5', 'claude-haiku-5-5']
    },
    openai: {
      label: 'OpenAI', kind: 'openai', base: 'https://api.openai.com/v1',
      model: 'gpt-4.1', helper: 'gpt-4.1-mini', models: ['gpt-4.1', 'gpt-4.1-mini']
    },
    gemini: {
      label: 'Google Gemini', kind: 'gemini', base: 'https://generativelanguage.googleapis.com/v1beta',
      model: 'gemini-3.5-flash-lite', helper: 'gemini-3.5-flash-lite', models: ['gemini-3.5-flash-lite', 'gemini-3.5-flash', 'gemini-3.8-flash'],
      keyUrl: 'https://aistudio.google.com/apikey',
      hint: 'Free, no card, and the best free choice for studying. Google may use free-tier prompts to improve its products.'
    },
    nvidia: {
      label: 'NVIDIA (free credits)', kind: 'openai', base: 'https://integrate.api.nvidia.com/v1',
      model: 'meta/llama-3.3-70b-instruct', helper: 'meta/llama-3.3-70b-instruct', models: [],
      keyUrl: 'https://build.nvidia.com/settings/api-keys',
      hint: 'Free: join the NVIDIA Developer Program for about 1,000 credits and 40 requests a minute. The key starts with nvapi-. Press Load available models to see what is free.'
    },
    openrouter: {
      label: 'OpenRouter (free models)', kind: 'openai', base: 'https://openrouter.ai/api/v1', model: '', helper: '', models: [],
      keyUrl: 'https://openrouter.ai/keys',
      hint: 'Free: pick a model whose name ends in :free. Free models allow about 20 requests a minute and 50 a day.'
    },
    groq: {
      label: 'Groq (free tier)', kind: 'openai', base: 'https://api.groq.com/openai/v1', model: 'openai/gpt-oss-120b', helper: 'openai/gpt-oss-120b', models: [],
      keyUrl: 'https://console.groq.com/keys',
      hint: 'Free, no card: very fast, about 30 requests a minute and 1,000 a day. Press Load available models to see current ones.'
    },
    ollama: {
      label: 'Ollama (local)', kind: 'openai', base: 'http://localhost:11434/v1',
      model: 'llama3.1', helper: 'llama3.1', models: [], nokey: true
    },
    local: {
      label: 'On this device (in-browser)', kind: 'webllm', base: 'on-device', model: 'Llama-3.2-1B-Instruct-q4f16_1-MLC', helper: '', nokey: true,
      models: ['SmolLM2-360M-Instruct-q4f16_1-MLC', 'Llama-3.2-1B-Instruct-q4f16_1-MLC', 'Qwen2.5-1.5B-Instruct-q4f16_1-MLC', 'Llama-3.2-3B-Instruct-q4f16_1-MLC', 'Qwen2.5-3B-Instruct-q4f16_1-MLC'],
      hint: 'Runs inside TeqThread with your graphics card. Nothing is sent anywhere. Download a model first from Menu > Get started.'
    },
    custom: {
      label: 'Custom (OpenAI-compatible)', kind: 'openai', base: '', model: '', helper: '', models: [], nokey: true
    }
  };

  async function readSSE(res, onData) {
    var reader = res.body.getReader();
    var dec = new TextDecoder();
    var buf = '';
    function handle(block) {
      var ls = block.split(/\r?\n/);
      for (var k = 0; k < ls.length; k++) {
        if (ls[k].indexOf('data:') === 0) {
          var s = ls[k].slice(5).trim();
          if (s) onData(s);
        }
      }
    }
    for (;;) {
      var r = await reader.read();
      if (r.done) break;
      buf += dec.decode(r.value, { stream: true });
      var idx;
      while ((idx = buf.search(/\r?\n\r?\n/)) >= 0) {
        var block = buf.slice(0, idx);
        buf = buf.slice(idx).replace(/^\r?\n\r?\n/, '');
        handle(block);
      }
    }
    buf += dec.decode();
    if (buf.trim()) handle(buf);
  }

  async function failFrom(res) {
    var text = '';
    try { text = await res.text(); } catch (e) {}
    var msg = text;
    if (/^\s*<(!doctype|html)/i.test(text)) {
      var where = '';
      try { where = ' at ' + new URL(res.url).origin; } catch (e) {}
      throw new Error(res.status + ': The address' + where + ' answered with a web page, not an API reply. The Base URL in Settings is probably wrong.');
    }
    try {
      var j = JSON.parse(text);
      msg = (j.error && (j.error.message || j.error)) || j.message || text;
      if (typeof msg !== 'string') msg = JSON.stringify(msg);
    } catch (e) {}
    throw new Error(res.status + ': ' + String(msg).slice(0, 300));
  }


  function partsFor(kind, content) {
    if (typeof content === 'string') return content;
    if (kind === 'gemini') {
      return content.map(function (p) {
        return p.type === 'text' ? { text: p.text } : { inline_data: { mime_type: p.mime, data: p.data } };
      });
    }
    if (kind === 'anthropic') {
      return content.map(function (p) {
        if (p.type === 'text') return { type: 'text', text: p.text };
        return { type: p.type === 'pdf' ? 'document' : 'image', source: { type: 'base64', media_type: p.mime, data: p.data } };
      });
    }
    return content.map(function (p) {
      if (p.type === 'text') return { type: 'text', text: p.text };
      if (p.type === 'pdf') throw new Error('This provider cannot read PDF files here. Use Claude or Gemini for this chat, or paste the text.');
      return { type: 'image_url', image_url: { url: 'data:' + p.mime + ';base64,' + p.data } };
    });
  }

  function oaBody(o, msgs) {
    var b = { model: o.model, messages: msgs, stream: true };
    if (typeof o.temperature === 'number') b.temperature = o.temperature;
    if (o.maxTokens) b.max_tokens = o.maxTokens;
    return b;
  }

  async function streamChat(o) {
    var kind = o.kind, full = '';
    function add(t) { if (t) { full += t; if (o.onDelta) o.onDelta(t); } }
    var res;

    if (kind === 'webllm') {
      await root.TeqLocal.stream({ model: o.model, system: o.system, messages: o.messages, temperature: o.temperature, maxTokens: o.maxTokens, signal: o.signal, onDelta: add, onThinking: o.onThinking, allowLoad: o.allowLoad });
    } else if (kind === 'anthropic') {
      var body = { model: o.model, max_tokens: o.maxTokens || 8192, stream: true, messages: o.messages.map(function (m) { return { role: m.role, content: partsFor('anthropic', m.content) }; }) };
      if (o.system) body.system = o.system;
      if (typeof o.temperature === 'number') body.temperature = o.temperature;
      res = await fetch(o.base + '/v1/messages', {
        method: 'POST', signal: o.signal,
        headers: {
          'content-type': 'application/json',
          'x-api-key': o.key,
          'anthropic-version': '2023-06-01',
          'anthropic-dangerous-direct-browser-access': 'true'
        },
        body: JSON.stringify(body)
      });
      if (!res.ok) await failFrom(res);
      await readSSE(res, function (s) {
        var j; try { j = JSON.parse(s); } catch (e) { return; }
        if (j.type === 'content_block_delta' && j.delta && j.delta.text) add(j.delta.text);
        else if (j.type === 'error') throw new Error((j.error && j.error.message) || 'Stream error');
      });
    } else if (kind === 'gemini') {
      var contents = o.messages.map(function (m) {
        var ps = partsFor('gemini', m.content);
        return { role: m.role === 'assistant' ? 'model' : 'user', parts: typeof ps === 'string' ? [{ text: ps }] : ps };
      });
      var gb = { contents: contents };
      if (o.system) gb.systemInstruction = { parts: [{ text: o.system }] };
      var gc = {};
      if (typeof o.temperature === 'number') gc.temperature = o.temperature;
      if (o.maxTokens) gc.maxOutputTokens = o.maxTokens;
      if (Object.keys(gc).length) gb.generationConfig = gc;
      res = await fetch(o.base + '/models/' + encodeURIComponent(o.model) + ':streamGenerateContent?alt=sse', {
        method: 'POST', signal: o.signal,
        headers: { 'content-type': 'application/json', 'x-goog-api-key': o.key },
        body: JSON.stringify(gb)
      });
      if (!res.ok) await failFrom(res);
      await readSSE(res, function (s) {
        var j; try { j = JSON.parse(s); } catch (e) { return; }
        var parts = j.candidates && j.candidates[0] && j.candidates[0].content && j.candidates[0].content.parts;
        if (parts) parts.forEach(function (p) { if (p.text) add(p.text); });
      });
    } else {
      var msgs = o.messages.map(function (m) { return { role: m.role, content: partsFor('openai', m.content) }; });
      if (o.system) msgs.unshift({ role: 'system', content: o.system });
      var headers = { 'content-type': 'application/json' };
      if (o.key) headers.authorization = 'Bearer ' + o.key;
      res = await fetch(o.base + '/chat/completions', {
        method: 'POST', signal: o.signal, headers: headers,
        body: JSON.stringify(oaBody(o, msgs))
      });
      if (!res.ok) await failFrom(res);
      await readSSE(res, function (s) {
        if (s === '[DONE]') return;
        var j; try { j = JSON.parse(s); } catch (e) { return; }
        var d = j.choices && j.choices[0] && j.choices[0].delta;
        if (d && (d.reasoning_content || d.reasoning) && o.onThinking) o.onThinking();
        if (d && d.content) add(d.content);
      });
    }
    return full;
  }

  // Names of models that are not for chat: embeddings, images, audio, video, safety filters, rerankers.
  var NOT_CHAT = /embed|whisper|tts|dall-e|moderation|transcribe|realtime|davinci|babbage|imagen|veo|image|audio|speech|aqa|rerank|reward|guard|safety|nemoguard|parse|clip|retriev|vision-?embed|sora|computer-use|-live|live-|robotics|instruct-0914|gpt-3\.5-turbo-instruct|codex|search-preview|ocr|asr|translate|cosmos|riva|nvclip|bge-|e5-|arctic-embed|deplot|kosmos|segment/i;

  async function listModels(o) {
    var res, ids = [], j;
    if (o.kind === 'webllm') return PROVIDERS.local.models.slice();
    if (o.kind === 'anthropic') {
      res = await fetch(o.base + '/v1/models?limit=1000', {
        headers: {
          'x-api-key': o.key,
          'anthropic-version': '2023-06-01',
          'anthropic-dangerous-direct-browser-access': 'true'
        }
      });
      if (!res.ok) await failFrom(res);
      j = await res.json();
      ids = (j.data || []).map(function (m) { return m.id; });
    } else if (o.kind === 'gemini') {
      res = await fetch(o.base + '/models?pageSize=1000', { headers: { 'x-goog-api-key': o.key } });
      if (!res.ok) await failFrom(res);
      j = await res.json();
      ids = (j.models || []).filter(function (m) {
        var g = m.supportedGenerationMethods;
        return (!g || g.indexOf('generateContent') >= 0) && !NOT_CHAT.test(String(m.name));
      }).map(function (m) { return String(m.name).replace(/^models\//, ''); });
    } else {
      var headers = {};
      if (o.key) headers.authorization = 'Bearer ' + o.key;
      res = await fetch(o.base + '/models', { headers: headers });
      if (!res.ok) await failFrom(res);
      j = await res.json();
      var arr = Array.isArray(j) ? j : (j.data || j.models || []);
      ids = arr.map(function (m) { return typeof m === 'string' ? m : (m.id || m.name); }).filter(Boolean)
        .filter(function (id) { return !NOT_CHAT.test(id); });
    }
    var seen = {};
    return ids.filter(function (id) { if (!id || seen[id]) return false; seen[id] = 1; return true; }).sort();
  }

  // Your own short lists. Put exact model names here, per provider, and the pickers show only those
  // (plus any you have tested and ticked). Leave a provider out to use the automatic shortening instead.
  // Example:  gemini: ['gemini-3.5-flash', 'gemini-3.5-flash-lite'],
  var CURATED = {
  };

  // Automatic shortening: drops dated snapshots and extra preview builds when a plain name for the same model exists.
  function familyKey(id) {
    return String(id).replace(/[-_.]?(preview|exp|experimental)[-\w.]*$/i, '').replace(/[-_]\d{4}-\d{2}-\d{2}$/, '')
      .replace(/[-_]\d{8}$/, '').replace(/[-_]\d{2}-\d{2}$/, '').replace(/[-_]\d{3}$/, '').replace(/[-_]latest$/i, '');
  }
  function slimModels(id, list) {
    var cur = CURATED[id];
    if (cur && cur.length) return list.filter(function (m) { return cur.indexOf(m) >= 0; });
    var groups = {}, order = [];
    list.forEach(function (m) { var k = familyKey(m); if (!groups[k]) { groups[k] = []; order.push(k); } groups[k].push(m); });
    return order.map(function (k) {
      var g = groups[k];
      return g.indexOf(k) >= 0 ? k : g.slice().sort().pop();
    });
  }

  root.slimModels = slimModels;
  root.PROVIDERS = PROVIDERS;
  root.streamChat = streamChat;
  root.listModels = listModels;
})(typeof window !== 'undefined' ? window : globalThis);
