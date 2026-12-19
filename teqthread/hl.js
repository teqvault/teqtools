(function (root) {
  function esc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function set(s) { var o = {}; s.split(/\s+/).forEach(function (w) { if (w) o[w] = 1; }); return o; }

  var KW_JS = set('const let var function return if else for while do switch case break continue new this class extends import export from default async await try catch finally throw typeof instanceof in of null undefined true false void delete yield static super get set');
  var KW_C = set('int float double char void long short unsigned signed bool boolean string struct class enum union typedef static const volatile extern public private protected virtual override final abstract interface implements extends import package using namespace template typename return if else for while do switch case break continue new delete this null nullptr true false try catch finally throw throws sizeof auto var let fn func mut pub use mod impl trait match loop go defer chan map range type foreach in is as readonly');
  var KW_PY = set('def class return if elif else for while in not and or is None True False import from as with try except finally raise pass break continue lambda yield global nonlocal async await self del assert');
  var KW_SH = set('if then else elif fi for do done while until case esac function in echo cd export local return exit source sudo');
  var KW_SQL = set('select from where insert into values update set delete create table drop alter add join left right inner outer on group by order having limit offset as and or not null is in like distinct union primary key foreign references index default unique count sum avg min max');

  function skipStr(code, j) {
    var q = code[j], n = code.length;
    j++;
    while (j < n) {
      var c = code[j];
      if (c === '\\') { j += 2; continue; }
      if (c === q) return j + 1;
      if (c === '\n') return j;
      j++;
    }
    return n;
  }

  /* ----- generic (js, json, c-like, python, shell, sql) ----- */
  var RE_C = /(\/\*[\s\S]*?(?:\*\/|$))|(\/\/[^\n]*)|("(?:\\.|[^"\\\n])*"?)|('(?:\\.|[^'\\\n])*'?)|(`(?:\\[\s\S]|[^`\\])*`?)|(\b0x[\da-fA-F]+\b|\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b)|([A-Za-z_$][\w$]*)|(\s+)|([\s\S])/g;
  var RE_PY = /("""[\s\S]*?(?:"""|$)|'''[\s\S]*?(?:'''|$))|(#[^\n]*)|("(?:\\.|[^"\\\n])*"?)|('(?:\\.|[^'\\\n])*'?)|(\$\{[^}\n]*\}?|\$[A-Za-z_]\w*)|(\b\d+(?:\.\d+)?\b)|([A-Za-z_][\w-]*)|(\s+)|([\s\S])/g;
  var RE_SQL = /(\/\*[\s\S]*?(?:\*\/|$))|(--[^\n]*)|('(?:''|[^'\n])*'?)|("(?:[^"\n])*"?)|(\b\d+(?:\.\d+)?\b)|([A-Za-z_][\w]*)|(\s+)|([\s\S])/g;

  function scanC(code, kw, json) {
    var out = [], m, re = new RegExp(RE_C.source, 'g');
    while ((m = re.exec(code))) {
      var t = m[0];
      if (m[1] || m[2]) out.push(['c', t]);
      else if (m[3] || m[4] || m[5]) {
        var type = 's';
        if (json && !m[5]) {
          var rest = code.slice(re.lastIndex).match(/^\s*:/);
          if (rest) type = 'pr';
        }
        out.push([type, t]);
      } else if (m[6]) out.push(['n', t]);
      else if (m[7]) {
        if (kw[t]) out.push(['k', t]);
        else if (code[re.lastIndex] === '(') out.push(['f', t]);
        else out.push(['x', t]);
      } else out.push(['x', t]);
    }
    return out;
  }

  function scanPy(code, kw) {
    var out = [], m, re = new RegExp(RE_PY.source, 'g');
    while ((m = re.exec(code))) {
      var t = m[0];
      if (m[2]) out.push(['c', t]);
      else if (m[1] || m[3] || m[4]) out.push(['s', t]);
      else if (m[5]) out.push(['a', t]);
      else if (m[6]) out.push(['n', t]);
      else if (m[7]) {
        if (kw[t]) out.push(['k', t]);
        else if (code[re.lastIndex] === '(') out.push(['f', t]);
        else out.push(['x', t]);
      } else out.push(['x', t]);
    }
    return out;
  }

  function scanSql(code) {
    var out = [], m, re = new RegExp(RE_SQL.source, 'g');
    while ((m = re.exec(code))) {
      var t = m[0];
      if (m[1] || m[2]) out.push(['c', t]);
      else if (m[3] || m[4]) out.push(['s', t]);
      else if (m[5]) out.push(['n', t]);
      else if (m[6]) out.push([KW_SQL[t.toLowerCase()] ? 'k' : 'x', t]);
      else out.push(['x', t]);
    }
    return out;
  }

  /* ----- css ----- */
  function cssSelector(stmt, out) {
    var re, m;
    if (stmt.charAt(0) === '@') {
      re = /(@[\w-]+)|("[^"]*"|'[^']*')|(\d[\w.%]*)|([\s\S])/g;
      while ((m = re.exec(stmt))) out.push([m[1] ? 'k' : m[2] ? 's' : m[3] ? 'n' : 'x', m[0]]);
      return;
    }
    re = /([.#]?[A-Za-z_-][\w-]*)|(::?[\w-]+)|(\s+)|([\s\S])/g;
    while ((m = re.exec(stmt))) out.push([m[1] || m[2] ? 't' : 'x', m[0]]);
  }

  function cssDecl(stmt, out) {
    var m = stmt.match(/^([\w-]+)(\s*:)/);
    var rest = stmt;
    if (m) { out.push(['pr', m[1]]); out.push(['x', m[2]]); rest = stmt.slice(m[0].length); }
    var re = /("[^"]*"?|'[^']*'?)|(#[0-9a-fA-F]{3,8}\b)|(-?\d*\.?\d+[a-zA-Z%]*)|(!important)|([\w-]+)(?=\()|([\s\S])/g, k;
    while ((k = re.exec(rest))) {
      if (k[1]) out.push(['s', k[0]]);
      else if (k[2] || k[3]) out.push(['n', k[0]]);
      else if (k[4]) out.push(['k', k[0]]);
      else if (k[5]) out.push(['f', k[0]]);
      else out.push(['x', k[0]]);
    }
  }

  function scanCss(code) {
    var out = [], i = 0, n = code.length;
    while (i < n) {
      var j = i;
      while (j < n && /\s/.test(code[j])) j++;
      if (j > i) { out.push(['x', code.slice(i, j)]); i = j; }
      if (i >= n) break;
      if (code.substr(i, 2) === '/*') {
        var e = code.indexOf('*/', i + 2); e = e < 0 ? n : e + 2;
        out.push(['c', code.slice(i, e)]); i = e; continue;
      }
      var ch = code[i];
      if (ch === '{' || ch === '}' || ch === ';') { out.push(['x', ch]); i++; continue; }
      j = i;
      var term = '';
      while (j < n) {
        var cj = code[j];
        if (cj === '"' || cj === "'") { j = skipStr(code, j); continue; }
        if (code.substr(j, 2) === '/*') { var e2 = code.indexOf('*/', j + 2); j = e2 < 0 ? n : e2 + 2; continue; }
        if (cj === '{' || cj === ';' || cj === '}') { term = cj; break; }
        j++;
      }
      var stmt = code.slice(i, j);
      if (term === '{') cssSelector(stmt, out); else cssDecl(stmt, out);
      i = j;
    }
    return out;
  }

  /* ----- html (with embedded css and js) ----- */
  function tagTokens(tag, out) {
    var re = /(<\/?)([A-Za-z][^\s\/>]*)|("[^"]*"?|'[^']*'?)|([^\s=\/>"']+)|(=)|(\/?>)|(\s+)|([\s\S])/g, m, first = true;
    while ((m = re.exec(tag))) {
      if (m[1]) { out.push(['x', m[1]]); out.push(['t', m[2]]); first = false; }
      else if (m[3]) out.push(['s', m[0]]);
      else if (m[4]) out.push(['a', m[0]]);
      else if (m[6]) out.push(['x', m[0]]);
      else out.push(['x', m[0]]);
    }
  }

  function scanHtml(code) {
    var out = [], i = 0, n = code.length;
    var re = /<!--[\s\S]*?(?:-->|$)|<![A-Za-z][^>]*>?|<\/?[A-Za-z](?:"[^"]*"|'[^']*'|[^>"'])*>?|[^<]+|</g, m;
    while (i < n) {
      re.lastIndex = i;
      m = re.exec(code);
      if (!m || m.index !== i) { out.push(['x', code[i]]); i++; continue; }
      var t = m[0];
      i = re.lastIndex;
      if (t.indexOf('<!--') === 0) { out.push(['c', t]); continue; }
      if (t.charAt(0) === '<' && t.length > 1 && t.charAt(1) !== '!') {
        tagTokens(t, out);
        var sm = t.match(/^<(style|script)\b/i);
        if (sm && t.slice(-1) === '>' && t.slice(-2) !== '/>') {
          var close = code.toLowerCase().indexOf('</' + sm[1].toLowerCase(), i);
          if (close < 0) close = n;
          var inner = code.slice(i, close);
          var innerToks = sm[1].toLowerCase() === 'style' ? scanCss(inner) : scanC(inner, KW_JS, false);
          for (var q = 0; q < innerToks.length; q++) out.push(innerToks[q]);
          i = close;
        }
        continue;
      }
      out.push([t.charAt(0) === '<' && t.length > 1 ? 't' : 'x', t]);
    }
    return out;
  }

  var LANGS = {
    html: 'html', htm: 'html', xml: 'html', svg: 'html', vue: 'html',
    css: 'css', scss: 'css', less: 'css',
    js: 'js', javascript: 'js', jsx: 'js', mjs: 'js', ts: 'js', typescript: 'js', tsx: 'js', node: 'js',
    json: 'json', jsonc: 'json',
    c: 'c', cpp: 'c', 'c++': 'c', cc: 'c', h: 'c', hpp: 'c', cs: 'c', csharp: 'c', java: 'c', go: 'c', rust: 'c', rs: 'c',
    kotlin: 'c', kt: 'c', swift: 'c', php: 'c', dart: 'c', scala: 'c',
    python: 'py', py: 'py', ruby: 'py', rb: 'py', yaml: 'py', yml: 'py',
    bash: 'sh', sh: 'sh', shell: 'sh', zsh: 'sh', console: 'sh',
    sql: 'sql'
  };

  function tokenize(code, lang) {
    var kind = LANGS[String(lang || '').toLowerCase()];
    if (!kind || code.length > 60000) return [['x', code]];
    switch (kind) {
      case 'html': return scanHtml(code);
      case 'css': return scanCss(code);
      case 'js': return scanC(code, KW_JS, false);
      case 'json': return scanC(code, KW_JS, true);
      case 'c': return scanC(code, KW_C, false);
      case 'py': return scanPy(code, KW_PY);
      case 'sh': return scanPy(code, KW_SH);
      case 'sql': return scanSql(code);
    }
    return [['x', code]];
  }

  function lines(code, lang) {
    var toks;
    try { toks = tokenize(code, lang); } catch (e) { toks = [['x', code]]; }
    var ls = [[]];
    toks.forEach(function (t) {
      var parts = t[1].split('\n');
      parts.forEach(function (p, idx) {
        if (idx > 0) ls.push([]);
        if (p) ls[ls.length - 1].push([t[0], p]);
      });
    });
    return ls.map(function (l) {
      return l.map(function (t) {
        return t[0] === 'x' ? esc(t[1]) : '<span class="tk-' + t[0] + '">' + esc(t[1]) + '</span>';
      }).join('');
    });
  }

  root.HL = { lines: lines, tokenize: tokenize };
})(typeof window !== 'undefined' ? window : globalThis);
