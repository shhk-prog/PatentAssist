// 特許DB（Shareresearch 系の検索画面）を操作するエージェント。
// Swift 側から callAsyncJavaScript で「式」として評価され、(action, payloadJSON) を受け取って JSON 文字列を返す。
// 画面の HTML 構造に依存しすぎないよう、表の見出しやボタンの文字で操作対象を探す。
(async function (action, payloadJSON) {
  const payload = payloadJSON ? JSON.parse(payloadJSON) : {};
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const N = s => String(s ?? '').normalize('NFKC').replace(/\s+/g, '').toLowerCase();
  const log = [];

  // ---- frames ----
  function docs() {
    const out = [];
    const walk = (w, depth) => {
      let d;
      try { d = w.document; if (!d || !d.documentElement) return; } catch (e) { return; } // cross-origin
      out.push(d);
      if (depth > 6) return;
      for (let i = 0; i < w.frames.length; i++) { try { walk(w.frames[i], depth + 1); } catch (e) { } }
    };
    walk(window, 0);
    return out;
  }
  const visible = el => { try { return el.getClientRects().length > 0 && getComputedStyleSafe(el).visibility !== 'hidden'; } catch (e) { return true; } };
  function getComputedStyleSafe(el) { try { return el.ownerDocument.defaultView.getComputedStyle(el); } catch (e) { return {}; } }
  const labelOf = el => el.tagName === 'INPUT' ? (el.value || el.alt || el.title || '') : (el.textContent || '');

  // ---- clickables ----
  const CLICK_SEL = 'a,button,input[type=button],input[type=submit],input[type=image],td,th,div,span,li,label,font,b';
  function findByText(labels, { exact = true, exclude = [] } = {}) {
    const L = labels.map(N);
    let best = null;
    for (const d of docs()) {
      for (const el of d.querySelectorAll(CLICK_SEL)) {
        const t = N(labelOf(el));
        if (!t || t.length > 40) continue;
        if (!L.some(l => exact ? t === l : t.includes(l))) continue;
        if (exclude.includes(el) || !visible(el)) continue;
        const depth = el.getElementsByTagName('*').length; // prefer innermost
        const clickable = /^(A|BUTTON|INPUT)$/.test(el.tagName) || el.onclick || el.getAttribute('onclick') ? 0 : 1;
        const score = clickable * 1000 + depth;
        if (!best || score < best.score) best = { el, score };
      }
    }
    return best ? best.el : null;
  }
  function click(el) {
    const w = el.ownerDocument.defaultView;
    for (const type of ['mouseover', 'mousedown', 'mouseup']) {
      try { el.dispatchEvent(new w.MouseEvent(type, { bubbles: true, cancelable: true, view: w })); } catch (e) { }
    }
    el.click();
  }
  async function waitIdle(minMs = 400, maxMs = 20000) {
    await sleep(minMs);
    const t0 = Date.now();
    while (Date.now() - t0 < maxMs) {
      const ds = docs();
      if (ds.every(d => d.readyState === 'complete')) { await sleep(250); if (docs().every(d => d.readyState === 'complete')) return true; }
      await sleep(200);
    }
    return false;
  }

  // ---- the search grid (式 / 検索項目 / キーワード / 検索方式 / ヒット件数) ----
  function headerCells(table, mustInclude) {
    for (const tr of table.rows) {
      const cells = [...tr.cells].map(c => N(c.textContent));
      if (mustInclude.every(m => cells.some(c => c.includes(N(m))))) return { tr, cells };
    }
    return null;
  }
  function colIndex(head, name) { return head ? head.cells.findIndex(c => c.includes(N(name))) : -1; }
  function findGrid() {
    const cands = [];
    for (const d of docs()) for (const tb of d.querySelectorAll('table')) {
      const head = headerCells(tb, ['検索項目', 'キーワード']);
      if (!head) continue;
      const rows = [...tb.rows].filter(r => r.querySelector('select') && r.querySelector('input[type=text],input:not([type])'));
      if (!rows.length) continue;
      cands.push({ doc: d, table: tb, head, rows, nested: tb.querySelectorAll('table').length });
    }
    cands.sort((a, b) => a.nested - b.nested);
    const g = cands[0];
    if (!g) return null;
    g.idx = { item: colIndex(g.head, '検索項目'), kw: colIndex(g.head, 'キーワード'), method: colIndex(g.head, '検索方式'), hits: colIndex(g.head, 'ヒット件数') };
    return g;
  }
  function rowParts(g, row) {
    const cell = i => (i >= 0 && row.cells[i]) ? row.cells[i] : null;
    const selects = [...row.querySelectorAll('select')];
    const texts = [...row.querySelectorAll('input[type=text],input:not([type])')];
    const kwCell = cell(g.idx.kw), mCell = cell(g.idx.method), iCell = cell(g.idx.item);
    const item = (iCell && iCell.querySelector('select')) || selects[0];
    const method = (mCell && mCell.querySelector('select')) || selects.find(s => s !== item);
    const kw = (kwCell && kwCell.querySelector('input[type=text],input:not([type]),textarea')) || texts.sort((a, b) => b.offsetWidth - a.offsetWidth)[0];
    const near = mCell ? mCell.querySelector('input[type=text],input:not([type])') : null;
    const hitsCell = cell(g.idx.hits);
    return { item, method, kw, near, hitsCell };
  }
  function findFormula() {
    const cands = [];
    for (const d of docs()) for (const tb of d.querySelectorAll('table')) {
      const head = headerCells(tb, ['検索論理式']);
      if (!head) continue;
      const inputs = [...tb.querySelectorAll('input[type=text],input:not([type])')].filter(visible);
      if (!inputs.length) continue;
      inputs.sort((a, b) => b.offsetWidth - a.offsetWidth);
      cands.push({ table: tb, head, input: inputs[0], nested: tb.querySelectorAll('table').length });
    }
    cands.sort((a, b) => a.nested - b.nested);
    const f = cands[0];
    if (!f) return null;
    const hi = colIndex(f.head, 'ヒット件数');
    const row = f.input.closest('tr');
    f.hitsCell = row && hi >= 0 ? row.cells[hi] : null;
    return f;
  }
  const num = el => { const m = el ? N(el.textContent).replace(/,/g, '').match(/\d+/) : null; return m ? +m[0] : null; };

  function fire(el, types = ['input', 'change']) {
    const w = el.ownerDocument.defaultView;
    for (const t of types) { try { el.dispatchEvent(new w.Event(t, { bubbles: true })); } catch (e) { } }
  }
  function setText(el, v) { if (!el) return false; el.focus && el.focus(); el.value = v; fire(el); el.blur && el.blur(); return true; }
  function matchOption(sel, want) {
    const w = N(want);
    const opts = [...sel.options];
    let o = opts.find(o => N(o.text) === w || N(o.value) === w);
    if (!o) {
      const parts = String(want).split(/[＋+／/・]/).map(p => N(p).slice(0, 2)).filter(Boolean);
      o = opts.find(o => parts.length && parts.every(p => N(o.text).includes(p)));
    }
    if (!o) o = opts.find(o => N(o.text).includes(w) || w.includes(N(o.text)) && N(o.text).length >= 2);
    return o || null;
  }
  async function setSelect(sel, want) {
    if (!sel || !want) return { ok: !want };
    const o = matchOption(sel, want);
    if (!o) return { ok: false, options: [...sel.options].map(o => o.text) };
    if (sel.value === o.value) return { ok: true, changed: false };
    sel.value = o.value; fire(sel, ['change']);
    return { ok: true, changed: true };
  }

  async function ensureSearchPage() {
    if (findGrid()) return true;
    const menu = findByText(['高度な書誌・全文検索']);
    if (menu) { click(menu); await waitIdle(800); for (let i = 0; i < 20 && !findGrid(); i++) await sleep(300); }
    return !!findGrid();
  }
  const loggedIn = () => !!(findGrid() || findByText(['ログアウト']) || findByText(['高度な書誌・全文検索']));

  // ---- actions ----
  if (action === 'status') {
    return JSON.stringify({ ok: true, loggedIn: loggedIn(), hasGrid: !!findGrid(), url: location.href });
  }

  if (action === 'diagnose') {
    // 値（入力内容）は含めず、画面の構造だけを書き出す
    const out = { at: new Date().toISOString(), frames: [] };
    for (const d of docs()) {
      const f = { url: (d.location && (d.location.pathname + d.location.search)) || '', title: d.title, tables: [], selects: [], inputs: [], clickables: [] };
      for (const tb of d.querySelectorAll('table')) {
        if (!tb.querySelector('select,input,textarea')) continue;
        const firstRows = [...tb.rows].slice(0, 2).map(r => [...r.cells].map(c => N(c.textContent).slice(0, 20)));
        f.tables.push({ id: tb.id, cls: tb.className, rows: tb.rows.length, nested: tb.querySelectorAll('table').length, head: firstRows });
      }
      for (const s of d.querySelectorAll('select')) f.selects.push({ id: s.id, name: s.name, onchange: !!(s.onchange || s.getAttribute('onchange')), options: [...s.options].slice(0, 60).map(o => o.text.trim().slice(0, 30)) });
      for (const i of d.querySelectorAll('input,textarea')) if (i.type !== 'hidden') f.inputs.push({ tag: i.tagName, type: i.type, id: i.id, name: i.name, w: i.offsetWidth });
      const seen = new Set();
      for (const el of d.querySelectorAll('a,button,input[type=button],input[type=submit],input[type=image],[onclick]')) {
        const t = labelOf(el).trim().replace(/\s+/g, ' ');
        if (!t || t.length > 20 || seen.has(t)) continue;
        seen.add(t); f.clickables.push({ tag: el.tagName, text: t, id: el.id });
      }
      out.frames.push(f);
    }
    out.found = { grid: !!findGrid(), formula: !!findFormula(), searchButton: !!findByText(['検索の開始']), csvButton: !!findByText(['CSV保存']), loggedIn: loggedIn() };
    return JSON.stringify({ ok: true, diagnose: out });
  }

  if (action === 'search') {
    if (!(await ensureSearchPage())) return JSON.stringify({ ok: false, reason: loggedIn() ? 'grid_not_found' : 'not_logged_in' });
    const rows = (payload.rows || []).filter(r => r.keywords && r.keywords.trim());
    const warnings = [];
    // 行が足りなければ「行追加」
    for (let guard = 0; guard < 30; guard++) {
      const g = findGrid(); if (!g || g.rows.length >= rows.length) break;
      const add = findByText(['行追加']); if (!add) { warnings.push('行追加ボタンが見つかりません'); break; }
      click(add); await waitIdle(500);
    }
    // 行ごとに入力（プルダウン変更で画面が再読み込みされても良いよう毎回探し直す）
    const total = findGrid() ? findGrid().rows.length : 0;
    for (let i = 0; i < total; i++) {
      const r = rows[i];
      let g = findGrid(); if (!g || !g.rows[i]) { warnings.push(`式${i + 1}の行が見つかりません`); continue; }
      let p = rowParts(g, g.rows[i]);
      if (!r) { if (p.kw && p.kw.value) setText(p.kw, ''); continue; }
      const si = await setSelect(p.item, r.item);
      if (!si.ok) {
        warnings.push(`式${i + 1}: 検索項目「${r.item}」が選択肢にないため、この行は空欄にしました（選択肢: ${(si.options || []).slice(0, 12).join(' / ')}）`);
        if (p.kw) setText(p.kw, '');
        continue;
      }
      if (si.changed) { await waitIdle(300); g = findGrid(); p = rowParts(g, g.rows[i]); }
      const sm = await setSelect(p.method, r.method);
      if (!sm.ok) warnings.push(`式${i + 1}: 検索方式「${r.method}」が選択肢にありません`);
      if (sm.changed) { await waitIdle(300); g = findGrid(); p = rowParts(g, g.rows[i]); }
      if (!setText(p.kw, r.keywords)) warnings.push(`式${i + 1}: キーワード欄が見つかりません`);
      if (r.near && p.near && !p.near.disabled) setText(p.near, String(r.near));
    }
    const f = findFormula();
    const expr = payload.formula || rows.map((_, i) => i + 1).join('*');
    if (f) setText(f.input, expr); else warnings.push('検索論理式の欄が見つかりません');
    const before = f && f.hitsCell ? N(f.hitsCell.textContent) : '';
    const btn = findByText(['検索の開始']);
    if (!btn) return JSON.stringify({ ok: false, reason: 'search_button_not_found', warnings });
    click(btn);
    // 件数が出るまで待つ（最大 120 秒）
    let formulaHits = null;
    const t0 = Date.now();
    await waitIdle(1200, 60000);
    while (Date.now() - t0 < 120000) {
      const ff = findFormula();
      const cur = ff && ff.hitsCell ? N(ff.hitsCell.textContent) : '';
      if (cur && cur !== before && /\d/.test(cur)) { formulaHits = num(ff.hitsCell); break; }
      const g = findGrid();
      if (g && !ff && g.rows.some(r => num(rowParts(g, r).hitsCell) != null)) break;
      await sleep(700);
    }
    const g = findGrid();
    const rowHits = g ? g.rows.slice(0, rows.length).map(r => num(rowParts(g, r).hitsCell)) : [];
    if (formulaHits == null) { const ff = findFormula(); formulaHits = ff ? num(ff.hitsCell) : null; }
    return JSON.stringify({ ok: true, formula: expr, formulaHits, rowHits, warnings });
  }

  if (action === 'csv') {
    const b = findByText(['CSV保存']);
    if (!b) return JSON.stringify({ ok: false, reason: 'csv_button_not_found' });
    click(b);
    await waitIdle(1500, 15000);
    const clicked = ['CSV保存'];
    // CSV 出力の確認画面が出た場合に押すボタン候補
    const next = findByText(['CSV出力', 'CSV保存実行', '出力', '保存', '実行', 'ダウンロード', 'OK'], { exclude: [b] });
    if (next) { click(next); clicked.push(labelOf(next).trim()); }
    return JSON.stringify({ ok: true, clicked });
  }

  if (action === 'confirmDownload') {
    const next = findByText(['CSV出力', 'CSV保存実行', '出力', '保存', '実行', 'ダウンロード', 'OK']);
    if (next) { click(next); return JSON.stringify({ ok: true, clicked: [labelOf(next).trim()] }); }
    return JSON.stringify({ ok: false });
  }

  return JSON.stringify({ ok: false, reason: 'unknown_action' });
})
