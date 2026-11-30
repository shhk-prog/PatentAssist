// ===== PLINES / Shareresearch PDF parser (Shift_JIS predefined CMap fonts) =====
const PdfSJ = (() => {
  const latin1 = (u8, s = 0, e = u8.length) => {
    let out = '';
    for (let i = s; i < e; i += 8192) out += String.fromCharCode.apply(null, u8.subarray(i, Math.min(e, i + 8192)));
    return out;
  };
  async function inflate(u8) {
    for (const fmt of ['deflate', 'deflate-raw']) {
      try {
        const ds = new DecompressionStream(fmt);
        const stream = new Blob([u8]).stream().pipeThrough(ds);
        const buf = await new Response(stream).arrayBuffer();
        return new Uint8Array(buf);
      } catch (e) { /* try next */ }
    }
    return null;
  }
  // index objects: "n g obj ... endobj"
  function indexObjects(u8) {
    const s = latin1(u8);
    const objs = new Map();
    const re = /(\d+)\s+(\d+)\s+obj\b/g;
    let m;
    while ((m = re.exec(s))) {
      const num = +m[1];
      const start = m.index + m[0].length;
      const end = s.indexOf('endobj', start);
      if (end < 0) break;
      const body = s.slice(start, end);
      let dict = body, stream = null;
      const si = body.indexOf('stream');
      if (si >= 0 && /^\s*<</.test(body)) {
        dict = body.slice(0, si);
        let ds = start + si + 6;
        if (s[ds] === '\r') ds++;
        if (s[ds] === '\n') ds++;
        let de = s.lastIndexOf('endstream', end);
        const lenM = dict.match(/\/Length\s+(\d+)(\s+\d+\s+R)?/);
        if (lenM && !lenM[2]) de = Math.min(de, ds + +lenM[1]);
        stream = u8.subarray(ds, de);
      }
      objs.set(num, { dict, stream });
      re.lastIndex = end;
    }
    return { objs, s };
  }
  async function streamData(o) {
    if (!o || !o.stream) return null;
    if (/\/FlateDecode/.test(o.dict)) return await inflate(o.stream);
    if (/\/Filter/.test(o.dict)) return null;
    return o.stream;
  }
  function refs(str) { return [...str.matchAll(/(\d+)\s+\d+\s+R/g)].map(m => +m[1]); }

  // tokenize a content stream into ops
  function* tokens(cs) {
    const n = cs.length; let i = 0;
    const ws = c => c === 32 || c === 10 || c === 13 || c === 9 || c === 12 || c === 0;
    const delim = c => ws(c) || c === 40 || c === 41 || c === 60 || c === 62 || c === 91 || c === 93 || c === 47 || c === 37 || c === 123 || c === 125;
    while (i < n) {
      const c = cs[i];
      if (ws(c)) { i++; continue; }
      if (c === 37) { while (i < n && cs[i] !== 10 && cs[i] !== 13) i++; continue; }
      if (c === 40) { // literal string
        let depth = 1; i++; const bytes = [];
        while (i < n && depth > 0) {
          let b = cs[i];
          if (b === 92) {
            i++; b = cs[i];
            const map = { 110: 10, 114: 13, 116: 9, 98: 8, 102: 12 };
            if (map[b] !== undefined) { bytes.push(map[b]); i++; }
            else if (b >= 48 && b <= 55) {
              let o = 0, k = 0;
              while (k < 3 && cs[i] >= 48 && cs[i] <= 55) { o = o * 8 + (cs[i] - 48); i++; k++; }
              bytes.push(o & 255);
            } else if (b === 10) { i++; }
            else if (b === 13) { i++; if (cs[i] === 10) i++; }
            else { bytes.push(b); i++; }
            continue;
          }
          if (b === 40) depth++;
          if (b === 41) { depth--; if (depth === 0) { i++; break; } }
          bytes.push(b); i++;
        }
        yield { t: 'str', v: Uint8Array.from(bytes) }; continue;
      }
      if (c === 60 && cs[i + 1] === 60) { yield { t: 'op', v: '<<' }; i += 2; continue; }
      if (c === 62 && cs[i + 1] === 62) { yield { t: 'op', v: '>>' }; i += 2; continue; }
      if (c === 60) { // hex string
        i++; let hex = '';
        while (i < n && cs[i] !== 62) { const ch = String.fromCharCode(cs[i]); if (/[0-9a-fA-F]/.test(ch)) hex += ch; i++; }
        i++; if (hex.length % 2) hex += '0';
        const b = new Uint8Array(hex.length / 2);
        for (let k = 0; k < b.length; k++) b[k] = parseInt(hex.substr(k * 2, 2), 16);
        yield { t: 'str', v: b }; continue;
      }
      if (c === 91) { yield { t: '[' }; i++; continue; }
      if (c === 93) { yield { t: ']' }; i++; continue; }
      if (c === 47) { let j = i + 1; while (j < n && !delim(cs[j])) j++; yield { t: 'name', v: latin1(cs, i + 1, j) }; i = j; continue; }
      let j = i; while (j < n && !delim(cs[j])) j++;
      if (j === i) { i++; continue; }
      const w = latin1(cs, i, j); i = j;
      if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(w)) yield { t: 'num', v: parseFloat(w) };
      else if (w === 'BI') { // skip inline image
        const k = latin1(cs, i, Math.min(n, i + 2000000)).search(/\sEI[\s]/);
        i = k < 0 ? n : i + k + 3;
      } else yield { t: 'op', v: w };
    }
  }

  // extract positioned text items from one content stream
  function extractItems(cs, fontInfo, decoders) {
    const items = [];
    let stack = [], arr = null;
    let tm = [1, 0, 0, 1, 0, 0], tlm = [1, 0, 0, 1, 0, 0], leading = 0, fontSize = 1, font = null;
    const ctmStack = []; let ctm = [1, 0, 0, 1, 0, 0];
    const mul = (a, b) => [a[0] * b[0] + a[1] * b[2], a[0] * b[1] + a[1] * b[3], a[2] * b[0] + a[3] * b[2], a[2] * b[1] + a[3] * b[3], a[4] * b[0] + a[5] * b[2] + b[4], a[4] * b[1] + a[5] * b[3] + b[5]];
    const decode = (bytes) => {
      const fi = fontInfo[font] || { enc: 'latin1' };
      try { return decoders[fi.enc].decode(bytes); } catch (e) { return latin1(bytes); }
    };
    const emit = (bytes) => {
      const text = decode(bytes);
      if (!text) return;
      const m = mul(tm, ctm);
      const size = Math.abs(fontSize * Math.hypot(m[2], m[3])) || Math.abs(fontSize);
      items.push({ x: m[4], y: m[5], size, text });
      // advance roughly (full-width = 1em, half = 0.5em)
      let w = 0; for (const ch of text) w += ch.charCodeAt(0) > 0x2000 ? 1 : 0.5;
      tm = [tm[0], tm[1], tm[2], tm[3], tm[4] + w * fontSize * tm[0], tm[5] + w * fontSize * tm[1]];
    };
    const nextLine = (tx, ty) => { tlm = mul([1, 0, 0, 1, tx, ty], tlm); tm = tlm.slice(); };
    for (const tk of tokens(cs)) {
      if (tk.t === '[') { arr = []; continue; }
      if (tk.t === ']') { stack.push({ t: 'arr', v: arr }); arr = null; continue; }
      if (arr) { arr.push(tk); continue; }
      if (tk.t !== 'op') { stack.push(tk); continue; }
      const op = tk.v, a = stack.map(x => x.v); stack = [];
      switch (op) {
        case 'q': ctmStack.push(ctm.slice()); break;
        case 'Q': ctm = ctmStack.pop() || [1, 0, 0, 1, 0, 0]; break;
        case 'cm': if (a.length >= 6) ctm = mul(a.slice(-6), ctm); break;
        case 'BT': tm = [1, 0, 0, 1, 0, 0]; tlm = tm.slice(); break;
        case 'Tf': font = a[a.length - 2]; fontSize = a[a.length - 1]; break;
        case 'Tm': tlm = a.slice(-6); tm = tlm.slice(); break;
        case 'Td': nextLine(a[0], a[1]); break;
        case 'TD': leading = -a[1]; nextLine(a[0], a[1]); break;
        case 'TL': leading = a[0]; break;
        case 'T*': nextLine(0, -leading); break;
        case 'Tj': if (a[0] instanceof Uint8Array) emit(a[0]); break;
        case "'": nextLine(0, -leading); if (a[0] instanceof Uint8Array) emit(a[0]); break;
        case '"': nextLine(0, -leading); if (a[2] instanceof Uint8Array) emit(a[2]); break;
        case 'TJ': {
          const parts = a[0] || [];
          let buf = [];
          for (const p of parts) {
            if (p.t === 'str') buf.push(...p.v);
            else if (p.t === 'num' && p.v < -300 && buf.length) { emit(Uint8Array.from(buf)); buf = []; }
          }
          if (buf.length) emit(Uint8Array.from(buf));
          break;
        }
      }
    }
    return items;
  }

  async function parse(arrayBuffer) {
    const u8 = new Uint8Array(arrayBuffer);
    const { objs } = indexObjects(u8);
    const decoders = { sjis: new TextDecoder('shift_jis'), eucjp: new TextDecoder('euc-jp'), latin1: { decode: b => latin1(b) }, utf16: new TextDecoder('utf-16be') };
    // pages
    const pages = [];
    for (const [num, o] of objs) if (/\/Type\s*\/Page\b(?!s)/.test(o.dict)) pages.push(num);
    pages.sort((a, b) => a - b);
    let sjisFonts = 0;
    const result = [];
    for (const pn of pages) {
      const pd = objs.get(pn).dict;
      // fonts
      let fontDictStr = '';
      const resM = pd.match(/\/Resources\s+(\d+)\s+\d+\s+R/);
      let resStr = resM ? (objs.get(+resM[1]) || {}).dict || '' : pd;
      const fM = resStr.match(/\/Font\s+(\d+)\s+\d+\s+R/);
      fontDictStr = fM ? (objs.get(+fM[1]) || {}).dict || '' : (resStr.match(/\/Font\s*<<([\s\S]*?)>>/) || [, ''])[1];
      const fontInfo = {};
      for (const m of fontDictStr.matchAll(/\/([\w.+-]+)\s+(\d+)\s+\d+\s+R/g)) {
        const fd = (objs.get(+m[2]) || {}).dict || '';
        let enc = 'latin1';
        if (/RKSJ/.test(fd)) { enc = 'sjis'; sjisFonts++; }
        else if (/EUC/.test(fd)) enc = 'eucjp';
        else if (/UniJIS-UCS2|UTF16/.test(fd)) enc = 'utf16';
        else if (/Identity-H/.test(fd)) enc = 'identity';
        fontInfo[m[1]] = { enc };
      }
      const cm = pd.match(/\/Contents\s*(\[[^\]]*\]|\d+\s+\d+\s+R)/);
      const contentRefs = cm ? refs(cm[1]) : [];
      const chunks = [];
      for (const r of contentRefs) { const d = await streamData(objs.get(r)); if (d) chunks.push(d); }
      const total = chunks.reduce((s, c) => s + c.length + 1, 0);
      const cs = new Uint8Array(total); let off = 0;
      for (const c of chunks) { cs.set(c, off); off += c.length; cs[off++] = 10; }
      const items = extractItems(cs, fontInfo, decoders).filter(it => it.text.trim());
      result.push({ page: pages.indexOf(pn) + 1, items, hasIdentity: Object.values(fontInfo).some(f => f.enc === 'identity') });
    }
    return { pages: result, sjisFonts };
  }

  // group items into lines by y
  function toLines(items) {
    const sorted = items.slice().sort((a, b) => b.y - a.y || a.x - b.x);
    const lines = [];
    for (const it of sorted) {
      const L = lines.find(l => Math.abs(l.y - it.y) < Math.max(2, it.size * 0.4));
      if (L) L.items.push(it); else lines.push({ y: it.y, items: [it] });
    }
    for (const l of lines) {
      l.items.sort((a, b) => a.x - b.x);
      let txt = '', lastEnd = null;
      for (const it of l.items) {
        if (lastEnd !== null && it.x - lastEnd > it.size * 1.2) txt += ' ';
        txt += it.text;
        let w = 0; for (const ch of it.text) w += ch.charCodeAt(0) > 0x2000 ? 1 : 0.5;
        lastEnd = it.x + w * it.size;
      }
      l.text = txt; l.x = l.items[0].x;
    }
    return lines;
  }

  const PUB_RE = /(特開|特表|再表|特許|特公|実登|実開|登実|WO|再公表)\s?(\d{4}[-－]\d{3,7}|\d{7}|\d{4}\/\d{6})/;

  // Split a page laid out as a grid of patents (PLINES 一覧印刷) into cells
  function splitGrid(items) {
    const anchors = items.filter(it => PUB_RE.test(it.text) || /^(特開|特表|再表|特許|特公|実登|WO)/.test(it.text));
    // PLINES writes the kind (e.g. "特開") and the number as separate Tj inside one BT, combined as one item because same Tm.
    if (anchors.length < 2) return null;
    const xs = [...new Set(anchors.map(a => Math.round(a.x)))].sort((a, b) => a - b);
    const ys = [...new Set(anchors.map(a => Math.round(a.y)))].sort((a, b) => b - a);
    const colOf = x => { let c = 0; for (let i = 0; i < xs.length; i++) if (x >= xs[i] - 6) c = i; return c; };
    const rowOf = y => { let r = 0; for (let i = 0; i < ys.length; i++) if (y <= ys[i] + 20) r = i; return r; };
    const cells = new Map();
    for (const it of items) {
      if (it.y > ys[0] + 15) continue; // page header
      const k = rowOf(it.y) + ':' + colOf(it.x);
      if (!cells.has(k)) cells.set(k, []);
      cells.get(k).push(it);
    }
    const out = [];
    for (let r = 0; r < ys.length; r++) for (let c = 0; c < xs.length; c++) {
      const its = cells.get(r + ':' + c); if (!its) continue;
      const lines = toLines(its);
      if (!lines.some(l => PUB_RE.test(l.text))) continue;
      out.push(lines);
    }
    return out;
  }

  function fieldsFromLines(lines) {
    const texts = lines.map(l => l.text.trim()).filter(Boolean);
    const all = texts.join('\n');
    const rec = { pubNo: '', date: '', applicant: '', ipc: '', title: '', abstract: '', claimsCount: '', pagesCount: '', raw: all };
    const pm = all.match(PUB_RE); if (pm) rec.pubNo = (pm[1] + pm[2]).replace('－', '-');
    const dm = all.match(/(19|20)\d{2}\/\d{2}\/\d{2}/); if (dm) rec.date = dm[0];
    const cm = all.match(/(\d+)項/); if (cm) rec.claimsCount = cm[1];
    const pg = all.match(/\((\d+)頁\)/); if (pg) rec.pagesCount = pg[1];
    const ai = texts.findIndex(t => /【要約】|\(57\)|【課題】/.test(t));
    const ipcI = texts.findIndex(t => /^[A-H]\d{2}[A-Z]\s?\d+\//.test(t));
    if (ipcI >= 0) rec.ipc = texts[ipcI];
    // header lines before abstract (excluding numbers/dates)
    const head = texts.slice(0, ai < 0 ? texts.length : ai);
    const isMeta = t => PUB_RE.test(t) || /^\d+\s*\/\s*\d+/.test(t) || /(19|20)\d{2}\/\d{2}\/\d{2}/.test(t) || /項|頁/.test(t) && t.length < 20 || /^[A-H]\d{2}[A-Z]\s?\d+\//.test(t);
    const rest = head.filter(t => !isMeta(t));
    // applicant comes first, title after IPC
    if (ipcI >= 0 && ipcI < (ai < 0 ? texts.length : ai)) {
      rec.applicant = texts.slice(0, ipcI).filter(t => !isMeta(t)).join(' ');
      rec.title = texts.slice(ipcI + 1, ai < 0 ? texts.length : ai).filter(t => !isMeta(t)).join('');
    } else {
      rec.applicant = rest[0] || '';
      rec.title = rest.slice(1).join('');
    }
    if (ai >= 0) rec.abstract = texts.slice(ai).join('').replace(/^\(57\)/, '').trim();
    return rec;
  }

  return { parse, splitGrid, toLines, fieldsFromLines, PUB_RE };
})();
if (typeof module !== 'undefined') module.exports = PdfSJ;
