(function (root) {
  function esc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  // Math: $x$, $$x$$, \(x\), \[x\]. Pulled out before the text is escaped, drawn with KaTeX when it is loaded.
  var MATH = [
    { re: /\$\$([\s\S]+?)\$\$/g, d: true },
    { re: /\\\[([\s\S]+?)\\\]/g, d: true },
    { re: /\\\(([\s\S]+?)\\\)/g, d: false },
    { re: /\$(?![\s$])((?:\\.|[^$\\\n])+?)(?<![\s\\])\$(?!\d)/g, d: false }
  ];
  function mathHtml(tex, display) {
    tex = tex.trim();
    if (root.katex) {
      try { return root.katex.renderToString(tex, { displayMode: display, throwOnError: false, output: 'html', strict: 'ignore', trust: false }); } catch (e) {}
    }
    return '<span class="mathraw">' + esc(display ? '$$' + tex + '$$' : '$' + tex + '$') + '</span>';
  }

  function inline(s) {
    var codes = [], maths = [];
    s = s.replace(/`([^`\n]+)`/g, function (m, c) {
      codes.push(c);
      return '\u0000' + (codes.length - 1) + '\u0000';
    });
    s = s.replace(/\\\$/g, '\u0002');
    MATH.forEach(function (x) {
      s = s.replace(x.re, function (all, tex) { maths.push(mathHtml(tex, x.d)); return '\u0001' + (maths.length - 1) + '\u0001'; });
    });
    s = esc(s);
    s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
    s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>');
    s = s.replace(/\u0001(\d+)\u0001/g, function (m, i) { return maths[i]; }).replace(/\u0002/g, '$');
    return s.replace(/\u0000(\d+)\u0000/g, function (m, i) {
      var t = codes[i], c = '';
      if (/^(var|let|const|function|class|if|else|for|while|do|switch|case|break|continue|return|import|export|from|async|await|new|try|catch|throw|def|elif|in|of|this|self|typeof|void|yield|static|public|private|extends)$/.test(t)) c = 'ik';
      else if (/^(true|false|null|undefined|None|True|False|NaN)$/.test(t)) c = 'iv';
      else if (/^(['"`]).*\1$/.test(t)) c = 'is';
      else if (/^-?\d[\d_.,]*$/.test(t)) c = 'in';
      else if (/^[A-Za-z_$][\w$.]*\(.*\)$/.test(t)) c = 'if';
      else if (/^[{}()\[\];=<>+\-*\/%&|!?:.,\s]+$/.test(t)) c = 'ip';
      return '<code' + (c ? ' class="' + c + '"' : '') + '>' + esc(t) + '</code>';
    });
  }

  // ins: { lineIndex: html } side threads to show right under that line; marks: { lineIndex: true } lines to tint
  function codeBlock(code, lang, ins, marks) {
    var ls = root.HL ? root.HL.lines(code, lang) : code.split('\n').map(esc);
    ins = ins || {}; marks = marks || {};
    var segs = [], cur = [], extra = [];
    ls.forEach(function (l, i) {
      cur.push('<span class="cl' + (marks[i] ? ' noted' : '') + '">' + l + '</span>');
      if (ins[i]) { segs.push(cur.join('\n')); extra.push(ins[i]); cur = []; }
    });
    segs.push(cur.join('\n'));
    var body = '<pre><code>' + segs[0] + '</code></pre>';
    for (var k = 0; k < extra.length; k++) {
      body += extra[k] + (segs[k + 1] !== '' || k + 1 < extra.length ? '<pre class="cont"><code>' + segs[k + 1] + '</code></pre>' : '');
    }
    return '<div class="code"><div class="codebar"><span>' + esc(lang || 'text') +
      '</span><span class="codehint">Click a line to ask about it</span><button type="button" data-act="copy">Copy</button></div>' + body + '</div>';
  }

  // A complete ```svg block is shown as a picture. It goes in an <img>, which cannot run scripts or load anything else.
  function svgFigure(code, codeHtml, showCode) {
    var s = code.trim();
    if (!/^<svg[\s>]/i.test(s) || !/<\/svg>\s*$/i.test(s) || s.length > 250000) return '';
    s = s.replace(/<script[\s\S]*?<\/script>/gi, '').replace(/<foreignObject[\s\S]*?<\/foreignObject>/gi, '').replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*')/gi, '');
    if (!/^<svg[^>]*\sxmlns=/i.test(s)) s = s.replace(/^<svg/i, '<svg xmlns="http://www.w3.org/2000/svg"');
    var uri = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(s);
    return '<div class="svgfig"><div class="codebar"><span>diagram</span><span class="codehint"></span>' +
      '<button type="button" data-act="svgcode">' + (showCode ? 'Hide code' : 'Show code') + '</button></div>' +
      '<div class="pic"><img alt="Diagram drawn by the model" src="' + uri + '"></div>' +
      '<div class="svgsrc"' + (showCode ? '' : ' hidden') + '>' + codeHtml + '</div></div>';
  }

  var SEP = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;

  function cells(line) {
    return line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(function (c) { return c.trim(); });
  }

  function render(src, opts) {
    opts = opts || {};
    var lines = String(src || '').replace(/\r/g, '').split('\n');
    (function () { // a display formula written over several lines becomes one line
      var res = [], fence = false;
      for (var q = 0; q < lines.length; q++) {
        var ln = lines[q];
        if (/^```/.test(ln)) fence = !fence;
        var t = ln.trim();
        if (!fence && ((t.indexOf('$$') === 0 && t.split('$$').length === 2) || (t.indexOf('\\[') === 0 && t.indexOf('\\]') < 0))) {
          var close = t.indexOf('$$') === 0 ? '$$' : '\\]', j = q + 1, buf = [t];
          while (j < lines.length && lines[j].indexOf(close) < 0 && j - q < 40) { buf.push(lines[j].trim()); j++; }
          if (j < lines.length && lines[j].indexOf(close) >= 0) { buf.push(lines[j].trim()); res.push(buf.join(' ')); q = j; continue; }
        }
        res.push(ln);
      }
      lines = res;
    })();
    var out = [], para = [], list = null, i = 0, codeSet = {}, listSet = {};

    function flushP() {
      if (para.length) { out.push('<p>' + inline(para.join(' ')) + '</p>'); para = []; }
    }
    function subHtml(node) {
      return '<' + node.t + (node.start && node.start !== 1 ? ' start="' + node.start + '"' : '') + '>' + node.items.map(function (x) {
        return '<li>' + inline(x.text) + (x.sub || []).map(subHtml).join('') + '</li>';
      }).join('') + '</' + node.t + '>';
    }
    function flushL() {
      if (list) {
        var lk = out.length, root = list.stack[0];
        listSet[lk] = root.items.length;
        out.push('<' + root.t + (root.start && root.start !== 1 ? ' start="' + root.start + '"' : '') + '>' + root.items.map(function (x, ix) {
          var marked = opts.lmark && opts.lmark(lk, ix);
          return '<li' + (marked ? ' class="lnote"' : '') + '>' + inline(x.text) + (x.sub || []).map(subHtml).join('') + (opts.litem ? (opts.litem(lk, ix) || '') : '') + '</li>';
        }).join('') + '</' + root.t + '>');
        list = null;
      }
    }
    function indentOf(str) { return str.replace(/\t/g, '    ').match(/^ */)[0].length; }
    function nextNonBlank(from) { var j = from; while (j < lines.length && /^\s*$/.test(lines[j])) j++; return j; }
    function isItem(str) { return /^\s*([-*+]|\d+[.)])\s+/.test(str); }
    function addItem(ind, t, text, num) {
      if (list && list.stack[0].t !== t && ind <= list.stack[0].ind + 1) flushL();
      if (!list) { list = { stack: [{ ind: ind, t: t, items: [], start: t === 'ol' ? num : 0 }] }; }
      var st = list.stack, top = st[st.length - 1];
      while (st.length > 1 && ind < top.ind) { st.pop(); top = st[st.length - 1]; }
      if (ind >= top.ind + 2 && top.items.length) {
        var owner = top.items[top.items.length - 1], nl = { ind: ind, t: t, items: [], start: t === 'ol' ? num : 0, owner: owner };
        owner.sub = owner.sub || []; owner.sub.push(nl); st.push(nl); top = nl;
      } else if (top.t !== t && st.length > 1) {
        st.pop(); var ow = top.owner, nl2 = { ind: top.ind, t: t, items: [], start: t === 'ol' ? num : 0, owner: ow };
        ow.sub.push(nl2); st.push(nl2); top = nl2;
      }
      top.items.push({ text: text });
    }

    while (i < lines.length) {
      var l = lines[i], m;

      if ((m = l.match(/^```\s*([\w+-]*)\s*$/))) {
        flushP(); flushL();
        var code = [];
        i++;
        while (i < lines.length && !/^```\s*$/.test(lines[i])) { code.push(lines[i]); i++; }
        i++;
        var kk = out.length, insMap = null, markMap = null;
        if (opts.inline) {
          var got = opts.inline(kk);
          if (got && got.length) {
            insMap = {}; markMap = {};
            got.forEach(function (g) {
              var last = code.length - 1, a1 = Math.min(g.l1, last), a0 = Math.min(g.l0, a1);
              insMap[a1] = (insMap[a1] || '') + g.html;
              for (var q = a0; q <= a1; q++) markMap[q] = true;
            });
            codeSet[kk] = true;
          }
        }
        var cbHtml = codeBlock(code.join('\n'), m[1], insMap, markMap);
        var fig = String(m[1]).toLowerCase() === 'svg' ? svgFigure(code.join('\n'), cbHtml, !!insMap) : '';
        out.push(fig || cbHtml);
        continue;
      }

      if (l.indexOf('|') >= 0 && i + 1 < lines.length && SEP.test(lines[i + 1]) && lines[i + 1].indexOf('-') >= 0) {
        flushP(); flushL();
        var head = cells(l), rows = [];
        i += 2;
        while (i < lines.length && lines[i].indexOf('|') >= 0 && lines[i].trim() !== '') { rows.push(cells(lines[i])); i++; }
        out.push('<div class="tablewrap"><table><thead><tr>' + head.map(function (c) { return '<th>' + inline(c) + '</th>'; }).join('') +
          '</tr></thead><tbody>' + rows.map(function (r) {
            return '<tr>' + r.map(function (c) { return '<td>' + inline(c) + '</td>'; }).join('') + '</tr>';
          }).join('') + '</tbody></table></div>');
        continue;
      }

      if (/^\s*$/.test(l)) {
        flushP();
        if (list) { var nb = nextNonBlank(i + 1); if (nb < lines.length && (isItem(lines[nb]) || indentOf(lines[nb]) >= 2)) { i++; continue; } }
        flushL(); i++; continue;
      }

      if ((m = l.match(/^(#{1,6})\s+(.*)$/))) {
        flushP(); flushL();
        var lvl = Math.min(m[1].length + 2, 6);
        out.push('<h' + lvl + '>' + inline(m[2]) + '</h' + lvl + '>');
        i++; continue;
      }

      if (/^\s*([-*_])\1\1+\s*$/.test(l)) { flushP(); flushL(); out.push('<hr>'); i++; continue; }

      if ((m = l.match(/^>\s?(.*)$/))) {
        flushP(); flushL();
        out.push('<blockquote>' + inline(m[1]) + '</blockquote>');
        i++; continue;
      }

      if ((m = l.match(/^(\s*)[-*+]\s+(.*)$/))) {
        flushP(); addItem(indentOf(l), 'ul', m[2], 0);
        i++; continue;
      }

      if ((m = l.match(/^(\s*)(\d+)[.)]\s+(.*)$/))) {
        flushP(); addItem(indentOf(l), 'ol', m[3], parseInt(m[2], 10));
        i++; continue;
      }

      if (list && indentOf(l) >= 2) { // wrapped text that belongs to the last list item
        var stk = list.stack, tp = stk[stk.length - 1], it = tp.items[tp.items.length - 1];
        if (it) { it.text += ' ' + l.trim(); i++; continue; }
      }

      flushL();
      para.push(l.trim());
      i++;
    }
    flushP(); flushL();
    var n = out.length;
    return out.map(function (h, k) {
      var cls = 'blk' + (opts.mark && opts.mark(k, n, codeSet, listSet) ? ' hasnote' : '');
      return '<div class="' + cls + '" data-b="' + k + '">' + h + '</div>' + (opts.after ? opts.after(k, n, codeSet, listSet) : '');
    }).join('');
  }

  function firstSentence(text, max) {
    max = max || 140;
    var t = String(text || '').replace(/```[\s\S]*?(```|$)/g, ' ').replace(/^#{1,6}\s+/gm, '').replace(/[*_`>]/g, '').replace(/\s+/g, ' ').trim();
    if (!t) return '';
    var m = t.match(/^(.{20,}?[.!?])(\s|$)/);
    var s = m ? m[1] : t;
    return s.length > max ? s.slice(0, max - 1).trim() + '\u2026' : s;
  }

  root.MD = { render: render, esc: esc, firstSentence: firstSentence };
})(typeof window !== 'undefined' ? window : globalThis);
