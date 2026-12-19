/* TeqDocs: reads study files in the browser and turns them into plain text.
   Handles text and code, PDF, Word, PowerPoint, Excel, EPUB, OpenDocument, RTF, notebooks and images.
   Also splits text into chunks and picks the chunks that match a topic. No network use. */
(function () {
  'use strict';
  const LIM = { files: 30, text: 20 * 1048576, doc: 60 * 1048576, img: 8 * 1048576, chars: 6000000, images: 12 };
  const VIDEO = /\.(mp4|m4v|mov|avi|mkv|webm|wmv|flv|mpe?g|3gp|ogv|ts|m2ts)$/i;
  const AUDIO = /\.(mp3|wav|flac|aac|m4a|ogg|oga|opus|wma|aiff?)$/i;
  const ARCH = /\.(zip|rar|7z|tar|gz|tgz|bz2|xz|iso|dmg|exe|msi|apk|dll|bin)$/i;

  function ext(n) { const m = /\.([a-z0-9]+)$/i.exec(n || ''); return m ? m[1].toLowerCase() : ''; }

  function kindOf(f) {
    const n = f.name || '', t = f.type || '', e = ext(n);
    if (/^video\//.test(t) || VIDEO.test(n)) return 'video';
    if (/^audio\//.test(t) || AUDIO.test(n)) return 'audio';
    if (/^image\/(png|jpe?g|gif|webp)$/.test(t) || /^(png|jpe?g|gif|webp)$/.test(e)) return 'image';
    if (/^image\//.test(t) || /^(bmp|tiff?|heic|heif|svg)$/.test(e)) return e === 'svg' ? 'text' : 'badimage';
    if (e === 'pdf' || t === 'application/pdf') return 'pdf';
    if (/^(docx|docm|dotx)$/.test(e)) return 'docx';
    if (/^(pptx|pptm|ppsx)$/.test(e)) return 'pptx';
    if (/^(xlsx|xlsm)$/.test(e)) return 'xlsx';
    if (e === 'epub') return 'epub';
    if (/^(odt|odp|ods)$/.test(e)) return 'odf';
    if (e === 'rtf') return 'rtf';
    if (/^(html?|xhtml)$/.test(e) || t === 'text/html') return 'html';
    if (e === 'ipynb') return 'ipynb';
    if (/^(doc|ppt|xls|pages|key|numbers|mobi|azw3?)$/.test(e)) return 'oldoffice';
    if (ARCH.test(n)) return 'archive';
    return 'text';
  }

  /* ---------- zip ---------- */
  async function inflate(data) {
    if (typeof DecompressionStream === 'undefined') throw new Error('This browser cannot open Office or EPUB files. Use a current Chrome or the desktop app.');
    return new Uint8Array(await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer());
  }
  async function zipOpen(file) {
    const u8 = new Uint8Array(await file.arrayBuffer()), dv = new DataView(u8.buffer);
    let e = -1;
    for (let i = u8.length - 22; i >= Math.max(0, u8.length - 65557); i--) { if (dv.getUint32(i, true) === 0x06054b50) { e = i; break; } }
    if (e < 0) throw new Error('This file is damaged or is not the format its name says.');
    const n = dv.getUint16(e + 10, true); let off = dv.getUint32(e + 16, true);
    if (off === 0xffffffff) throw new Error('This file is too large for the browser to open.');
    const map = new Map(), td = new TextDecoder();
    for (let k = 0; k < n; k++) {
      if (dv.getUint32(off, true) !== 0x02014b50) break;
      const method = dv.getUint16(off + 10, true), csize = dv.getUint32(off + 20, true);
      const nl = dv.getUint16(off + 28, true), el = dv.getUint16(off + 30, true), cl = dv.getUint16(off + 32, true), lho = dv.getUint32(off + 42, true);
      const name = td.decode(u8.subarray(off + 46, off + 46 + nl));
      map.set(name, { method, csize, lho });
      off += 46 + nl + el + cl;
    }
    async function bytes(name) {
      const h = map.get(name); if (!h) return null;
      const start = h.lho + 30 + dv.getUint16(h.lho + 26, true) + dv.getUint16(h.lho + 28, true);
      const data = u8.slice(start, start + h.csize);
      if (h.method === 0) return data;
      if (h.method === 8) return inflate(data);
      throw new Error('Unsupported compression in this file.');
    }
    return { names: Array.from(map.keys()), bytes, async text(name) { const b = await bytes(name); return b ? td.decode(b) : null; } };
  }

  /* ---------- text helpers ---------- */
  const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', mdash: '\u2014', ndash: '\u2013', hellip: '\u2026', rsquo: '\u2019', lsquo: '\u2018', ldquo: '\u201c', rdquo: '\u201d', copy: '\u00a9' };
  function unent(s) {
    return String(s).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, g) => {
      if (g[0] === '#') { const c = g[1] === 'x' || g[1] === 'X' ? parseInt(g.slice(2), 16) : parseInt(g.slice(1), 10); try { return String.fromCodePoint(c); } catch (e) { return ''; } }
      const v = ENT[g.toLowerCase()]; return v == null ? m : v;
    });
  }
  function tidy(s) { return String(s).replace(/\r/g, '').replace(/[ \t\u00a0]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim(); }
  function htmlToText(h) {
    let s = String(h).replace(/<(script|style|head|svg|nav)[\s\S]*?<\/\1>/gi, ' ').replace(/<!--[\s\S]*?-->/g, ' ');
    s = s.replace(/<h([1-6])[^>]*>/gi, (m, n) => '\n\n' + '#'.repeat(Math.min(+n, 4)) + ' ')
      .replace(/<li[^>]*>/gi, '\n- ').replace(/<\/(p|div|h[1-6]|li|tr|section|article|blockquote|pre|table|ul|ol)>/gi, '\n').replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/t[dh]>/gi, '\t').replace(/<[^>]+>/g, '');
    return tidy(unent(s).replace(/[ \t]{2,}/g, ' '));
  }
  function tagText(xml, tag) { // text of all <tag>…</tag> in a string
    const re = new RegExp('<' + tag + '(?:\\s[^>]*)?>([\\s\\S]*?)</' + tag + '>', 'g'); let m, o = '';
    while ((m = re.exec(xml))) o += m[1];
    return unent(o);
  }

  /* ---------- formats ---------- */
  async function docx(file) {
    const z = await zipOpen(file), x = await z.text('word/document.xml');
    if (!x) throw new Error('No text found in this Word file.');
    const out = [];
    x.split(/<w:p[ >]/).slice(1).forEach((p) => {
      let t = p.replace(/<w:tab\/>/g, '<w:t>\t</w:t>').replace(/<w:br\/>/g, '<w:t>\n</w:t>');
      t = tagText(t, 'w:t'); if (!t.trim()) { out.push(''); return; }
      const h = /<w:pStyle w:val="(?:Heading|heading)\s*(\d)"/.exec(p) || (/<w:pStyle w:val="Title"/.test(p) ? [0, 1] : null);
      const li = /<w:numPr>/.test(p);
      out.push(h ? '#'.repeat(Math.min(+h[1], 4)) + ' ' + t.trim() : li ? '- ' + t.trim() : t);
    });
    for (const nm of ['word/footnotes.xml']) { const f = await z.text(nm); if (f) { const ft = tidy(tagText(f.replace(/<\/w:p>/g, '<w:t>\n</w:t>'), 'w:t')); if (ft) out.push('', 'Footnotes:', ft); } }
    return tidy(out.join('\n'));
  }
  async function pptx(file) {
    const z = await zipOpen(file);
    const slides = z.names.filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n)).sort((a, b) => parseInt(a.match(/\d+/)[0], 10) - parseInt(b.match(/\d+/)[0], 10));
    if (!slides.length) throw new Error('No slides found in this file.');
    const out = [];
    for (const nm of slides) {
      const n = parseInt(nm.match(/slide(\d+)/)[1], 10), x = await z.text(nm);
      out.push('## Slide ' + n + '\n' + tidy(tagText(x.replace(/<\/a:p>/g, '<a:t>\n</a:t>'), 'a:t')));
      const nx = await z.text('ppt/notesSlides/notesSlide' + n + '.xml');
      if (nx) { const t = tidy(tagText(nx.replace(/<\/a:p>/g, '<a:t>\n</a:t>'), 'a:t')).replace(/^\d+$/gm, '').trim(); if (t) out.push('Speaker notes: ' + t); }
    }
    return tidy(out.join('\n\n'));
  }
  async function xlsx(file) {
    const z = await zipOpen(file), ss = [];
    const sx = await z.text('xl/sharedStrings.xml');
    if (sx) (sx.match(/<si[\s\S]*?<\/si>/g) || []).forEach((si) => ss.push(tagText(si, 't')));
    const wb = (await z.text('xl/workbook.xml')) || '', names = [];
    (wb.match(/<sheet [^>]*>/g) || []).forEach((s) => { const m = /name="([^"]*)"/.exec(s); names.push(m ? unent(m[1]) : 'Sheet'); });
    const sheets = z.names.filter((n) => /^xl\/worksheets\/sheet\d+\.xml$/.test(n)).sort((a, b) => parseInt(a.match(/\d+/)[0], 10) - parseInt(b.match(/\d+/)[0], 10));
    const out = [];
    for (let i = 0; i < sheets.length; i++) {
      const x = await z.text(sheets[i]), rows = [];
      (x.match(/<row[\s\S]*?<\/row>/g) || []).slice(0, 5000).forEach((r) => {
        const cells = [];
        (r.match(/<c [^>]*?(?:\/>|>[\s\S]*?<\/c>)/g) || []).forEach((c) => {
          const t = /t="(\w+)"/.exec(c), v = /<v>([\s\S]*?)<\/v>/.exec(c), is = /<is>([\s\S]*?)<\/is>/.exec(c);
          let val = '';
          if (t && t[1] === 's' && v) val = ss[+v[1]] || ''; else if (is) val = tagText(is[1], 't'); else if (v) val = unent(v[1]);
          cells.push(String(val).replace(/[\t\n]+/g, ' '));
        });
        while (cells.length && !cells[cells.length - 1]) cells.pop();
        if (cells.length) rows.push(cells.join('\t'));
      });
      if (rows.length) out.push('## Sheet: ' + (names[i] || 'Sheet ' + (i + 1)) + '\n' + rows.join('\n'));
    }
    return tidy(out.join('\n\n'));
  }
  async function epub(file) {
    const z = await zipOpen(file); let order = [];
    try {
      const ct = await z.text('META-INF/container.xml'), op = ct && /full-path="([^"]+)"/.exec(ct);
      if (op) {
        const opf = await z.text(op[1]), dir = op[1].indexOf('/') >= 0 ? op[1].replace(/[^/]*$/, '') : '', man = {};
        (opf.match(/<item [^>]*>/g) || []).forEach((it) => { const id = /\bid="([^"]*)"/.exec(it), hr = /href="([^"]*)"/.exec(it); if (id && hr) man[id[1]] = hr[1]; });
        (opf.match(/<itemref [^>]*>/g) || []).forEach((it) => { const r = /idref="([^"]*)"/.exec(it); if (r && man[r[1]]) { try { order.push(dir + decodeURIComponent(man[r[1]])); } catch (e) { order.push(dir + man[r[1]]); } } });
      }
    } catch (e) { order = []; }
    order = order.filter((n) => z.names.indexOf(n) >= 0);
    if (!order.length) order = z.names.filter((n) => /\.(x?html?)$/i.test(n)).sort();
    const out = [];
    for (const nm of order) { const t = htmlToText(await z.text(nm)); if (t.length > 20) out.push(t); }
    if (!out.length) throw new Error('No readable text found in this book (it may be protected).');
    return tidy(out.join('\n\n'));
  }
  async function odf(file) {
    const z = await zipOpen(file), x = await z.text('content.xml');
    if (!x) throw new Error('No text found in this file.');
    let s = x.replace(/<text:h[^>]*>/g, '\n\n# ').replace(/<text:(p|list-item)[^>]*>/g, '\n').replace(/<text:tab\/>/g, '\t').replace(/<text:line-break\/>/g, '\n').replace(/<\/table:table-row>/g, '\n').replace(/<\/table:table-cell>/g, '\t').replace(/<draw:page [^>]*draw:name="([^"]*)"[^>]*>/g, '\n\n## $1\n').replace(/<[^>]+>/g, '');
    return tidy(unent(s));
  }
  function rtf(text) {
    let s = text;
    for (const g of ['{\\fonttbl', '{\\colortbl', '{\\stylesheet', '{\\info', '{\\pict', '{\\*']) {
      let i;
      while ((i = s.indexOf(g)) >= 0) { let d = 0, j = i; for (; j < s.length; j++) { if (s[j] === '{') d++; else if (s[j] === '}') { d--; if (!d) break; } } s = s.slice(0, i) + s.slice(j + 1); }
    }
    s = s.replace(/\\par[d]?/g, '\n').replace(/\\line/g, '\n').replace(/\\tab/g, '\t').replace(/\\'([0-9a-f]{2})/gi, (m, h) => String.fromCharCode(parseInt(h, 16)))
      .replace(/\\u(-?\d+)\??/g, (m, n) => String.fromCharCode(n < 0 ? +n + 65536 : +n)).replace(/\\[a-z]+-?\d* ?/gi, '').replace(/[{}]/g, '');
    return tidy(s);
  }
  function ipynb(text) {
    const j = JSON.parse(text), out = [];
    (j.cells || []).forEach((c) => {
      const src = Array.isArray(c.source) ? c.source.join('') : String(c.source || '');
      if (!src.trim()) return;
      out.push(c.cell_type === 'markdown' ? src : '```\n' + src + '\n```');
    });
    return tidy(out.join('\n\n'));
  }

  /* ---------- pdf (pdf.js, loaded only when a PDF is added) ---------- */
  const BASE = (function () { try { const c = document.currentScript; return c && c.src ? c.src.replace(/[^/]*$/, '') : ''; } catch (e) { return ''; } })();
  let pdfP = null;
  function loadPdfLib() {
    if (window.pdfjsLib) return Promise.resolve(window.pdfjsLib);
    if (pdfP) return pdfP;
    pdfP = new Promise((res, rej) => {
      const s = document.createElement('script'); s.src = BASE + 'vendor/pdf.min.js';
      s.onload = () => { if (window.pdfjsLib) { window.pdfjsLib.GlobalWorkerOptions.workerSrc = BASE + 'vendor/pdf.worker.min.js'; res(window.pdfjsLib); } else rej(new Error('The PDF reader did not start.')); };
      s.onerror = () => { pdfP = null; rej(new Error('The PDF reader could not be loaded.')); };
      document.head.appendChild(s);
    });
    return pdfP;
  }
  async function pdf(file, onProgress) {
    const lib = await loadPdfLib();
    const task = lib.getDocument({ data: new Uint8Array(await file.arrayBuffer()), isEvalSupported: false, useSystemFonts: true });
    const doc = await task.promise, out = []; let chars = 0;
    for (let p = 1; p <= doc.numPages; p++) {
      const pg = await doc.getPage(p), tc = await pg.getTextContent(); let line = '', lastY = null;
      tc.items.forEach((it) => {
        if (it.str == null) return;
        const y = it.transform ? it.transform[5] : null;
        if (lastY != null && y != null && Math.abs(y - lastY) > 3 && line) { line += '\n'; }
        line += it.str + (it.hasEOL ? '\n' : (it.str && !/\s$/.test(it.str) ? ' ' : ''));
        if (y != null) lastY = y;
      });
      const t = tidy(line.replace(/ +\n/g, '\n').replace(/([a-z])-\n([a-z])/g, '$1$2'));
      chars += t.length; out.push('[Page ' + p + ']\n' + t);
      if (onProgress && (p % 5 === 0 || p === doc.numPages)) onProgress(p, doc.numPages);
      pg.cleanup();
    }
    const n = doc.numPages; try { doc.destroy(); } catch (e) { /* ignore */ }
    return { text: out.join('\n\n'), pages: n, scanned: chars < 40 * n };
  }

  /* ---------- main entry ---------- */
  function readB64(f) {
    return new Promise((res, rej) => { const r = new FileReader(); r.onerror = () => rej(new Error('Could not read ' + f.name)); r.onload = () => res(String(r.result).split(',')[1] || ''); r.readAsDataURL(f); });
  }
  function looksText(u8) {
    const n = Math.min(u8.length, 8192); let bad = 0;
    for (let i = 0; i < n; i++) { const c = u8[i]; if (c === 0) return false; if (c < 9 || (c > 13 && c < 32)) bad++; }
    return bad / Math.max(1, n) < 0.02;
  }
  async function extract(f, onProgress) {
    const k = kindOf(f), name = f.name || 'file';
    if (k === 'video') return { ok: false, kind: k, note: 'Video files are not supported.' };
    if (k === 'audio') return { ok: false, kind: k, note: 'Audio files are not supported. Add a transcript as a text file instead.' };
    if (k === 'archive') return { ok: false, kind: k, note: 'Unzip this first and add the files inside.' };
    if (k === 'badimage') return { ok: false, kind: k, note: 'This image type is not supported. PNG, JPG, GIF and WebP work.' };
    if (k === 'oldoffice') return { ok: false, kind: k, note: 'Old Office and Apple formats cannot be read. Save it as .docx, .pptx, .xlsx or PDF and add that.' };
    if (k === 'image') {
      if (f.size > LIM.img) return { ok: false, kind: k, note: 'Image is over ' + Math.round(LIM.img / 1048576) + ' MB.' };
      return { ok: true, kind: k, mime: /^image\//.test(f.type) ? (f.type === 'image/jpg' ? 'image/jpeg' : f.type) : 'image/' + (ext(name) === 'jpg' ? 'jpeg' : ext(name)), data: await readB64(f), text: '' };
    }
    const big = k === 'text' || k === 'html' || k === 'rtf' || k === 'ipynb' ? LIM.text : LIM.doc;
    if (f.size > big) return { ok: false, kind: k, note: 'Too large (' + Math.round(f.size / 1048576) + ' MB). The limit for this kind of file is ' + Math.round(big / 1048576) + ' MB.' };
    try {
      let text = '', extra = {};
      if (k === 'pdf') { const r = await pdf(f, onProgress); text = r.text; extra = { pages: r.pages }; if (r.scanned) extra.note = 'This PDF looks scanned (little or no text). Only the text that could be read is used.'; }
      else if (k === 'docx') text = await docx(f);
      else if (k === 'pptx') text = await pptx(f);
      else if (k === 'xlsx') text = await xlsx(f);
      else if (k === 'epub') text = await epub(f);
      else if (k === 'odf') text = await odf(f);
      else {
        const buf = new Uint8Array(await f.arrayBuffer());
        if (k === 'text' && !looksText(buf)) return { ok: false, kind: k, note: 'This looks like a binary file, not text, so it cannot be read.' };
        const raw = new TextDecoder('utf-8').decode(buf).replace(/^\ufeff/, '');
        text = k === 'html' ? htmlToText(raw) : k === 'rtf' ? rtf(raw) : k === 'ipynb' ? ipynb(raw) : raw.replace(/\r\n?/g, '\n');
      }
      text = String(text || '').trim();
      if (!text) return Object.assign({ ok: false, kind: k, note: extra.note || 'No readable text was found in this file.' }, extra.pages ? { pages: extra.pages } : {});
      return Object.assign({ ok: true, kind: k, text }, extra);
    } catch (e) { return { ok: false, kind: k, note: (e && e.message) || 'This file could not be read.' }; }
  }

  /* ---------- chunks and matching ---------- */
  const STOP = new Set('the and for are but not you your with that this from have has had was were will would can could should what which who whom when where why how all any into out about over than then them they their there its our his her she him one two been being also use used using more most some such only own same very just may might must does did doing done each other these those while after before because between through during under again further once here both few off per via new make made get got see like want need learn learning teach course module lesson'.split(' '));
  function words(s) { return String(s).toLowerCase().match(/[a-z0-9\u00c0-\u024f]{3,}/g) || []; }
  function chunk(text, size) {
    size = size || 1400;
    const paras = String(text).split(/\n{2,}/), out = []; let cur = '', head = '', page = '', curHead = '', curPage = '';
    function flush() { if (cur.trim()) out.push({ t: cur.trim(), h: curHead, p: curPage }); cur = ''; }
    paras.forEach((p) => {
      const pm = /^\[Page (\d+)\]/.exec(p); if (pm) page = pm[1];
      const hm = /^(#{1,4} .+|## Slide \d+)/.exec(p); if (hm) head = hm[1].replace(/^#+ /, '').slice(0, 80);
      if (!cur) { curHead = head; curPage = page; }
      if (cur && (cur.length + p.length > size)) { flush(); curHead = head; curPage = page; }
      if (p.length > size * 1.6) {
        const sents = p.split(/(?<=[.!?\n])\s+/);
        sents.forEach((s) => { if (cur && cur.length + s.length > size) { flush(); curHead = head; curPage = page; } cur += (cur ? ' ' : '') + s; });
        cur += '\n\n';
      } else cur += p + '\n\n';
    });
    flush();
    return out;
  }
  /* files: [{name, chunks:[{t,h,p}]}] -> best chunks for a query, in reading order, within a character budget */
  function pick(files, query, budget) {
    const qw = words(query).filter((w) => !STOP.has(w)), all = [];
    let N = 0, tot = 0;
    files.forEach((f, fi) => f.chunks.forEach((c, ci) => { all.push({ fi, ci, c, tf: null }); N++; tot += c.t.length; }));
    if (!N) return [];
    const df = {}, qs = new Set(qw);
    all.forEach((x) => { const tf = {}; words(x.c.h + ' ' + x.c.t).forEach((w) => { if (qs.has(w)) tf[w] = (tf[w] || 0) + 1; }); x.tf = tf; x.len = x.c.t.length; Object.keys(tf).forEach((w) => { df[w] = (df[w] || 0) + 1; }); });
    const avg = tot / N;
    all.forEach((x) => {
      let s = 0;
      qs.forEach((w) => { const f = x.tf[w] || 0; if (!f) return; const idf = Math.log(1 + (N - df[w] + 0.5) / (df[w] + 0.5)); s += idf * (f * 2.2) / (f + 1.2 * (0.25 + 0.75 * x.len / avg)); const hw = words(x.c.h); if (hw.indexOf(w) >= 0) s += idf * 0.8; });
      x.s = s;
    });
    const ranked = all.filter((x) => x.s > 0).sort((a, b) => b.s - a.s), chosen = []; let used = 0;
    for (const x of ranked) { if (used + x.len > budget) { if (used > budget * 0.7) break; continue; } chosen.push(x); used += x.len; if (used >= budget) break; }
    if (!chosen.length) { // nothing matched: give the start of each file so the model still sees something
      const per = Math.floor(budget / files.length);
      files.forEach((f, fi) => { let u = 0; for (let ci = 0; ci < f.chunks.length && u + f.chunks[ci].t.length <= per; ci++) { chosen.push({ fi, ci, c: f.chunks[ci] }); u += f.chunks[ci].t.length; } });
    }
    return chosen.sort((a, b) => a.fi - b.fi || a.ci - b.ci);
  }
  /* A short map of everything, for designing the outline: headings, then the opening of evenly spaced chunks. */
  function digest(files, budget) {
    let tot = 0; files.forEach((f) => f.chunks.forEach((c) => { tot += c.t.length; }));
    if (tot <= budget) return files.map((f) => '### ' + f.name + '\n' + f.chunks.map((c) => c.t).join('\n\n')).join('\n\n');
    const per = Math.max(1200, Math.floor(budget / files.length));
    return files.map((f) => {
      const heads = []; f.chunks.forEach((c) => { if (c.h && heads[heads.length - 1] !== c.h) heads.push(c.h); });
      let s = '### ' + f.name + ' (' + f.chunks.length + ' parts, ' + Math.round(f.chunks.reduce((a, c) => a + c.t.length, 0) / 1000) + 'k characters; this is a condensed view)\n', room = per - s.length;
      if (heads.length) { let hs = 'Headings: ' + heads.join(' | '); if (hs.length > room * 0.4) hs = hs.slice(0, Math.floor(room * 0.4)) + '\u2026'; s += hs + '\n\n'; room -= hs.length; }
      const take = Math.max(1, Math.min(f.chunks.length, Math.floor(room / 380))), step = f.chunks.length / take;
      for (let i = 0; i < take; i++) { const c = f.chunks[Math.floor(i * step)]; s += (c.p ? '[p. ' + c.p + '] ' : '') + c.t.slice(0, 340).replace(/\s+/g, ' ') + '\u2026\n'; }
      return s;
    }).join('\n');
  }

  /* ---------- web pages ---------- */
  function pageText(html, url) {
    const t = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html), title = t ? unent(t[1]).replace(/\s+/g, ' ').trim() : '';
    let h = html.replace(/<(footer|aside|form|noscript|iframe|button|select)[\s\S]*?<\/\1>/gi, ' ');
    let body = h;
    for (const tag of ['main', 'article']) { const m = new RegExp('<' + tag + '[\\s>][\\s\\S]*?<\\/' + tag + '>', 'i').exec(h); if (m && htmlToText(m[0]).length > 400) { body = m[0]; break; } }
    return { title, text: htmlToText(body) };
  }
  // bytes of a fetched page or file -> {ok,text,title,note}
  async function fromWeb(type, bytes, url, charset) {
    let path = ''; try { path = decodeURIComponent(new URL(url).pathname.split('/').pop() || ''); } catch (e) { /* ignore */ }
    const isHtml = /html/.test(type) || (!type && /\.html?$/i.test(path));
    if (isHtml || type === 'text/plain' || type === '') {
      let cs = (charset || '').toLowerCase();
      if (!cs) { const head = new TextDecoder('latin1').decode(bytes.subarray(0, 3000)), m = /<meta[^>]+charset=["']?([\w-]+)/i.exec(head); cs = m ? m[1].toLowerCase() : 'utf-8'; }
      let raw; try { raw = new TextDecoder(cs).decode(bytes); } catch (e) { raw = new TextDecoder('utf-8').decode(bytes); }
      if (!isHtml) return raw.trim().length > 40 ? { ok: true, text: raw.trim(), title: path } : { ok: false, note: 'The page has no readable text.' };
      const r = pageText(raw, url);
      if (r.text.length < 120) return { ok: false, note: 'This page has almost no text. It probably loads its content with JavaScript, which cannot be read. Save the page as a PDF and add that file instead.' };
      return { ok: true, title: r.title, text: (r.title ? '# ' + r.title + '\n' : '') + 'Source: ' + url + '\n\n' + r.text };
    }
    const name = path || ('page.' + (/pdf/.test(type) ? 'pdf' : 'txt'));
    const f = new File([bytes], /\.[a-z0-9]+$/i.test(name) ? name : name + (/pdf/.test(type) ? '.pdf' : ''), { type });
    const r = await extract(f);
    return r.ok ? { ok: true, text: r.text, title: name, note: r.note } : { ok: false, note: r.note || 'This kind of link cannot be read.' };
  }

  window.TeqDocs = { fromWeb, pageText, LIM, kindOf, extract, chunk, pick, digest, htmlToText, unent };
})();
