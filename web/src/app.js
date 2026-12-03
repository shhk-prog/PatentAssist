'use strict';
// ================= state =================
const STORE_KEY = 'patent-assist-v1';
const NATIVE = !!window.__NATIVE__;
const nativeCall = (msg) => window.webkit.messageHandlers.native.postMessage(msg);
let nativeSettings = null;
const ITEMS = ['要約＋請求＋発明名', '発明の名称', '要約', '請求の範囲', '本文全文', '全文', '更新IPC', '更新FI', '更新Fターム', '出願日', '公知日', '現出願人／権利者'];
const METHODS = ['一致検索(OR)', '一致検索(AND)', '近傍検索'];
const LABELS = ['ほぼ同じ', '部分的に関係あり', '関係なし'];
const LCLASS = { 'ほぼ同じ': 'same', '部分的に関係あり': 'part', '関係なし': 'none' };

function blankState() {
  const today = new Date().toISOString().slice(0, 10);
  return {
    v: 1,
    project: { title: '', org: '', author: '', reportDate: today, searchDate: today, db: 'PLINES (Shareresearch)', draftName: '', draftText: '' },
    analysis: { summary: '', elements: [], concepts: [], classifications: [], tips: [] },
    queries: { rows: [], formulas: [], tips: [], note: '' },
    patents: [],
    overall: null,
    scope: null,
    evaluation: null,
    ui: { tab: 'draft', filter: 'all', sort: 'score', q: '', open: {} },
  };
}
let S = load() || blankState();
function load() {
  try {
    const s = (NATIVE && window.__INITIAL_STATE__) ? window.__INITIAL_STATE__ : JSON.parse(localStorage.getItem(STORE_KEY) || 'null');
    return s ? Object.assign(blankState(), s) : null;
  } catch (e) { return null; }
}
let saveT = null;
function save() { clearTimeout(saveT); saveT = setTimeout(() => {
  const j = JSON.stringify(S);
  if (NATIVE) nativeCall({ type: 'save', data: j }).catch(() => { });
  try { localStorage.setItem(STORE_KEY, j); } catch (e) { }
}, 300); }

// ================= helpers =================
const $ = (s, r = document) => r.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function toast(msg) { const t = $('#toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(t._t); t._t = setTimeout(() => t.classList.remove('show'), 2200); }
function getPath(path) { return path.split('.').reduce((o, k) => o == null ? o : o[k], S); }
function setPath(path, val) {
  const ks = path.split('.'); let o = S;
  for (let i = 0; i < ks.length - 1; i++) o = o[ks[i]];
  o[ks[ks.length - 1]] = val; save();
}
async function copy(text) {
  if (NATIVE) { await nativeCall({ type: 'copy', text: String(text) }); toast('コピーしました'); return; }
  try { await navigator.clipboard.writeText(text); toast('コピーしました'); }
  catch (e) { toast('コピーできませんでした（手動で選択してください）'); }
}
function effLabel(p) { return p.manualLabel || (p.ai && p.ai.label) || ''; }
function pillHtml(label) { return label ? `<span class="pill ${LCLASS[label]}">${esc(label)}</span>` : '<span class="pill un">未判定</span>'; }
function uid() { return 'p' + Math.random().toString(36).slice(2, 9); }
function norm(s) { return String(s || '').normalize('NFKC').toLowerCase(); }

// ================= Claude (sample capability) =================
let sample = null, aiAvailable = false;
function tolerantJSON(t) {
  const tries = [t];
  const m = t.match(/```(?:json)?\s*([\s\S]*?)```/); if (m) tries.push(m[1]);
  const a = t.search(/[\[{]/), b = Math.max(t.lastIndexOf('}'), t.lastIndexOf(']'));
  if (a >= 0 && b > a) tries.push(t.slice(a, b + 1));
  for (const x of tries) { try { return JSON.parse(x); } catch (e) { } }
  return undefined;
}
function makeNativeSample() {
  let seq = 0;
  const run = async (input, opts = {}) => {
    const id = 'r' + (++seq) + '-' + Date.now();
    const prompt = typeof input === 'string' ? input : input.map(m => (m.role === 'user' ? '' : '[assistant]\n') + m.content).join('\n\n');
    if (opts.signal?.aborted) throw { code: 'cancelled' };
    const onAbort = () => nativeCall({ type: 'cancel', id }).catch(() => { });
    opts.signal?.addEventListener('abort', onAbort);
    try {
      const text = await nativeCall({ type: 'ask', id, prompt, tier: opts.modelTier || 'default' });
      if (opts.onText) opts.onText({ text, delta: text });
      return { text, truncated: false };
    } catch (e) {
      const m = String(e?.message || e);
      if (opts.signal?.aborted || /cancelled/.test(m)) throw { code: 'cancelled' };
      throw { code: 'native_error', message: m };
    } finally { opts.signal?.removeEventListener('abort', onAbort); }
  };
  const f = (i, o) => run(i, o);
  f.json = async (i, o) => {
    const { text } = await run(i, o);
    const v = tolerantJSON(text);
    if (v === undefined) throw { code: 'invalid_json', message: 'parse', text };
    return v;
  };
  return f;
}
async function initAI() {
  if (NATIVE) {
    try { nativeSettings = await nativeCall({ type: 'getSettings' }); } catch (e) { nativeSettings = null; }
    sample = nativeSettings?.ready ? makeNativeSample() : null;
    $('#btnAISettings')?.classList.remove('hidden');
  } else {
    try { sample = await window.claude?.use?.('sample'); } catch (e) { sample = null; }
  }
  aiAvailable = !!sample;
  const el = $('#aiState');
  el.textContent = aiAvailable ? (NATIVE ? (nativeSettings.mode === 'api' ? 'AI: APIキー' : 'AI: Claude Code') : 'AI: 利用可能') : (NATIVE ? 'AI: 未設定' : 'AI: 利用不可（ローカル機能のみ）');
  el.classList.toggle('on', aiAvailable);
  render();
}
initAI().then(() => loadGuide()).then(() => render());
const ERR = {
  not_granted: 'AIの利用が許可されませんでした。', sampling_disabled: 'このアカウントではAIを利用できません。',
  native_error: '', rate_limited: '利用上限または呼び出しが多すぎます。少し待ってから再実行してください。', session_expired: 'claude.ai に再ログインしてください。',
  invalid_json: 'AIの出力を読み取れませんでした。もう一度実行してください。', prompt_too_large: '入力が大きすぎます。原稿や文献数を減らしてください。',
  refused: 'AIがこの依頼に応答しませんでした。', upstream_error: '通信エラーが発生しました。再実行してください。', cancelled: '中止しました。',
};
const errMsg = e => ERR[e?.code] || (e?.message || ('エラー: ' + e));
let currentCtl = null;
async function askJSON(prompt, statusEl, tier = 'default') {
  if (!sample) throw { code: 'sampling_disabled' };
  currentCtl = new AbortController();
  if (statusEl) statusEl.innerHTML = '<span class="spinner"></span> AIが考えています…（数十秒かかることがあります）';
  const t0 = Date.now();
  const v = await sample.json(prompt, {
    modelTier: tier, signal: currentCtl.signal,
    onText: ({ text }) => { if (statusEl) statusEl.innerHTML = `<span class="spinner"></span> 出力中… ${text.length.toLocaleString()}文字`; },
  });
  if (statusEl) statusEl.textContent = `完了（${Math.round((Date.now() - t0) / 1000)}秒）`;
  return v;
}

// ================= Prompts =================
const ROLE = 'あなたは日本の特許実務（先行技術調査・特許性判断）に精通した調査担当者です。';
function draftForPrompt() {
  const t = S.project.draftText || '';
  return t.length > 60000 ? t.slice(0, 60000) + '\n…（以下省略）' : t;
}
function promptAnalyze() {
  return `${ROLE}
以下は利用者が作成中の特許出願の原稿（またはメモ）です。日本の特許データベース PLINES（Shareresearch の「高度な書誌・全文検索」画面）で、類似する既存特許がないかを本人が検索するための準備をしてください。

## 出力（JSON のみ。説明文は不要）
{
 "summary": "発明の要旨（2〜3文）",
 "elements": [{"id":"A","text":"構成要件"}],
 "concepts": [{"name":"概念名","role":"必須|重要|補助","terms":["検索語",...]}],
 "classifications": [{"type":"IPC|FI|Fターム","code":"G06F21/57","desc":"内容","confidence":"高|中|低"}],
 "queries": [{"no":1,"item":"検索項目","keywords":"語 語 語","method":"一致検索(OR)","near":"","purpose":"この式のねらい"}],
 "formulas": [{"name":"案の名前","expr":"1*2*(3+4)","aim":"ねらい","expectedHits":"目安件数"}],
 "tips": ["注意点"]
}

## ルール
- elements: 請求項1に相当する発明の本質を構成要件 A, B, C… に分解（3〜7個）。新規性判断で文献と1対1で対比できる粒度にする。
- concepts: 構成要件ごとに検索概念を立て、同義語・上位語・下位語・表記ゆれ・カタカナ/漢字/英語/略語を 5〜12 語（例: LLM／大規模言語モデル／言語モデル／生成AI／対話型AI）。PLINES は部分一致なので短い語幹（例:「脆弱」）も有効。role は新規性の中核なら「必須」。
- classifications: この発明が分類されそうな IPC・FI・Fターム（テーマコード含む）。自信がないものは confidence を「低」に。
- queries: 検索項目は次のいずれか: ${ITEMS.join(' / ')}。keywords は半角スペース区切り。method は ${METHODS.join(' / ')} のいずれか（近傍検索のときは near に距離を数字で）。概念ごとに OR 集合の式を作り、分類（更新IPC/更新FI/更新Fターム）の式、要約＋請求＋発明名と本文全文の両方の式を含め、合計 8〜14 行。
- formulas: 式番号と演算子（* = AND, + = OR, - = NOT, 括弧）で論理式を 3〜5 案（例: 網羅型・標準・絞り込み・分類併用）。人が全件目視できる 50〜300 件程度を目安に、それぞれの想定件数の目安を書く。
- tips: このテーマで検索漏れ・ノイズが起きやすい点を 3〜5 個。

## 発明の名称
${S.project.title || '（未入力）'}

## 原稿
<<<
${draftForPrompt()}
>>>`;
}
function promptRefine(note) {
  const rows = S.queries.rows.map(r => `式${r.no} | ${r.item} | ${r.keywords} | ${r.method}${r.near ? ' 距離' + r.near : ''} | ヒット: ${r.hits || '未入力'}`).join('\n');
  const fs = S.queries.formulas.map(f => `${f.name}: ${f.expr} | ヒット: ${f.hits || '未入力'}`).join('\n');
  return `${ROLE}
PLINES（Shareresearch）での先行技術検索の式を、実際のヒット件数と利用者のコメントを踏まえて改善してください。人が全件目視できる 50〜300 件程度に収まり、かつ本願に近い文献を漏らさないことが目標です。

## 本願の要旨
${S.analysis.summary}
## 構成要件
${S.analysis.elements.map(e => e.id + ': ' + e.text).join('\n')}
## 現在の式とヒット件数
${rows}
## 論理式とヒット件数
${fs || '（なし）'}
## 利用者のコメント
${note || '（なし）'}

## 出力（JSON のみ）
{"queries":[{"no":1,"item":"…","keywords":"…","method":"…","near":"","purpose":"…"}],"formulas":[{"name":"…","expr":"…","aim":"…","expectedHits":"…"}],"tips":["何をどう変えたか、なぜか（3〜5個）"]}
検索項目は ${ITEMS.join(' / ')}、method は ${METHODS.join(' / ')} から選ぶ。変更不要な式もそのまま含めて全体を返す。`;
}
function patentForPrompt(p, max) {
  const body = (p.abstract || '') + (p.text && p.text !== p.abstract ? '\n' + p.text : '');
  return `[id:${p.id}] ${p.pubNo || ''}｜${p.title || ''}｜出願人:${p.applicant || ''}｜IPC:${p.ipc || ''}\n${body.slice(0, max)}`;
}
function promptJudge(batch) {
  const per = Math.max(1500, Math.floor(60000 / batch.length));
  return `${ROLE}
本願（利用者の特許出願）と、PLINES でヒットした既存特許文献を対比し、各文献を振り分けてください。

## 本願
名称: ${S.project.title}
要旨: ${S.analysis.summary}
構成要件:
${S.analysis.elements.map(e => e.id + ': ' + e.text).join('\n')}

## 判定基準
- "ほぼ同じ": 本願の主要な構成要件のほとんどが1文献に開示されている（新規性を否定されうる）
- "部分的に関係あり": 技術分野・課題・一部の構成要件が共通（進歩性の判断で組合せ引用されうる）
- "関係なし": 技術分野または課題が異なり、引用される可能性が低い
- match: 構成要件ごとに "○"=明確に開示 / "△"=類似・示唆 / "×"=開示なし
- score: 本願との近さ 0〜100
- 要約しか与えられていない文献は、書かれていないことを開示ありと推測しない。
- common は共通点、diff は「本願にあって文献にない点」を中心に、それぞれ1〜2文で具体的に。

## 文献
${batch.map(p => patentForPrompt(p, per)).join('\n\n')}

## 出力（JSON 配列のみ、文献ごとに1要素、id はそのまま返す）
[{"id":"…","label":"ほぼ同じ|部分的に関係あり|関係なし","score":0,"match":{"A":"○"},"common":"…","diff":"…","comment":"一言メモ"}]`;
}
function promptOverall() {
  const rel = S.patents.filter(p => effLabel(p) && effLabel(p) !== '関係なし').sort((a, b) => (b.ai?.score || 0) - (a.ai?.score || 0)).slice(0, 40);
  const cnt = LABELS.map(l => l + ' ' + S.patents.filter(p => effLabel(p) === l).length + '件').join('、');
  return `${ROLE}
先行技術調査の結果をまとめてください。

## 本願
名称: ${S.project.title}
要旨: ${S.analysis.summary}
構成要件:
${S.analysis.elements.map(e => e.id + ': ' + e.text).join('\n')}

## 調査件数
全${S.patents.length}件（${cnt}）

## 関係のある文献（判定済み）
${rel.map(p => `${p.pubNo}｜${p.title}｜${effLabel(p)}｜対比:${Object.entries(p.ai?.match || {}).map(([k, v]) => k + v).join(' ')}\n共通点: ${p.ai?.common || ''}\n差異: ${p.ai?.diff || ''}${p.note ? '\n担当者メモ: ' + p.note : ''}`).join('\n\n') || '（なし）'}

## 出力（JSON のみ）
{"overview":"全体所見（3〜5文）","closest":[{"pubNo":"…","reason":"最も近い理由"}],"novelty":["本願にしかない特徴（新規性・進歩性の根拠になりうる点）"],"risks":["注意すべき点・追加で確認すべき文献や観点"],"suggestions":["請求項・明細書で強調／補強するとよい点"],"conclusion":"報告書に載せる結論文（である調、2〜4文）"}`;
}

function promptScope() {
  const rel = S.patents.filter(p => ['ほぼ同じ', '部分的に関係あり'].includes(effLabel(p)))
    .sort((a, b) => (b.ai?.score || 0) - (a.ai?.score || 0)).slice(0, 25);
  const O = S.overall || {};
  const draft = (S.project.draftText || '').slice(0, 15000);
  return `${ROLE}
本願について、特許請求の範囲として「狙いたい権利範囲」を、最も広い範囲から最も狭い範囲まで段階的に整理してください。先行技術調査の結果を踏まえ、各段階を選ぶ理由（先行文献との関係）も示してください。

## 出力の形のイメージ（架空の別の発明の例）
- レベル1：認証情報による解錠の制御 ／ 登録された認証情報に基づいて解錠を制御する。（最も広い）
- レベル2：時間帯に応じた解錠の制御 ／ 時間帯ごとの解錠条件を保持するDBを用いて、解錠を制御する。
- レベル2.5：訪問目的に応じた解錠の適否判定・制御 ／ 訪問目的に照らして解錠の適否を事前に判定し、その結果に基づいて解錠を制御する。
- レベル3：「時間帯・訪問者・目的」に基づく解錠の適否判定・制御 ／ 時間帯・訪問者・目的の組み合わせごとに許容条件を保持するDBを用いて、解錠の適否を事前に判定し、解錠を制御する。
- レベル4：特定用途に限定 ／ 宅配の受け取りや家事代行など特定の用途に限定する。（最も狭い）
上位の段階に構成を1つずつ足して限定していく形にし、必要なら 2.5 のような中間段階を設ける。

## 本願
名称: ${S.project.title}
要旨: ${S.analysis.summary}
構成要件:
${S.analysis.elements.map(e => e.id + ': ' + e.text).join('\n')}

## 原稿（抜粋）
<<<
${draft || '（なし）'}
>>>

## 先行技術調査の結果（全${S.patents.length}件中、関係のある文献）
${rel.map(p => `${p.pubNo}｜${p.title}｜${effLabel(p)}｜対比:${Object.entries(p.ai?.match || {}).map(([k, v]) => k + v).join(' ')}\n共通点: ${p.ai?.common || ''}\n差異: ${p.ai?.diff || ''}${p.note ? '\n担当者メモ: ' + p.note : ''}`).join('\n\n') || '（関係のある文献はまだ見つかっていない／未判定）'}
${O.novelty ? '\n## 本願にしかない特徴（調査の所見）\n' + [].concat(O.novelty).join('\n') : ''}
${S.scope?.note ? '\n## 利用者からの指示\n' + S.scope.note : ''}

## ルール
- levels は最も広いものから順に 4〜6 段階。label は「レベル1」「レベル2」「レベル2.5」…。
- title は 25 字以内、desc は「〜する。」で終わる 1 文（70 字以内）。スライドにそのまま載せられる簡潔な表現にする。
- elements: その段階が含む構成要件の記号（例 "A+B+C"）と追加の限定。
- reason: なぜこの範囲なのか。どの先行文献が何を開示していて、この段階なら何で区別できるか（できないか）を 2〜3 文で具体的に。
- priorArt: その段階の新規性・進歩性に影響しうる文献番号の配列（なければ空）。
- risk: 先行技術に抵触するリスク（高/中/低）。chance: 権利化の見込み（高/中/低）。
- value: 権利としての価値（広さ、他社が回避しやすいか、事業上の意味）を 1 文で。
- claimDraft: その段階を請求項として書いた場合の 1 文の例（「〜を備える〇〇システム。」の形）。
- target: 権利化の見込みと価値のバランスから「狙いたい」段階を 1〜2 個 true にする。
- strategy: 出願の組み立て方（主請求項をどの段階にし、どの段階を従属請求項・実施例で押さえるか）を 2〜4 文で。

## 出力（JSON のみ）
{"levels":[{"label":"レベル1","title":"…","desc":"…","elements":"A+B","reason":"…","priorArt":["特開…"],"risk":"高","chance":"低","value":"…","claimDraft":"…","target":false}],"strategy":"…"}`;
}

// ================= local analysis (no AI) =================
const STOP = new Set('前記 本発明 発明 実施 形態 場合 手段 情報 処理 装置 方法 システム 構成 機能 部分 本開示 以下 上記 一例 これら それぞれ 複数 所定 対象 結果 利用 提供 可能 記載 特徴 図面 説明 実施例 請求項 段落'.split(' '));
function localTerms(text, n = 30) {
  const cnt = new Map();
  for (const m of norm(text).matchAll(/[ァ-ヶー]{3,}|[一-龠々]{2,8}|[a-z][a-z0-9\-]{1,}/g)) {
    const w = m[0]; if (STOP.has(w) || w.length < 2) continue;
    cnt.set(w, (cnt.get(w) || 0) + 1);
  }
  return [...cnt.entries()].sort((a, b) => b[1] - a[1]).slice(0, n).map(x => x[0]);
}
function localScore(p) {
  const cs = S.analysis.concepts || [];
  if (!cs.length) return null;
  const txt = norm([p.title, p.abstract, p.text].join(' '));
  let tot = 0, hit = 0; const hits = [];
  for (const c of cs) {
    const w = c.role === '必須' ? 2 : c.role === '重要' ? 1.5 : 1; tot += w;
    const terms = (c.terms || []).filter(Boolean);
    const found = terms.filter(t => txt.includes(norm(t)));
    if (found.length) {
      const auto = c.name === '頻出語（自動抽出）';
      hit += w * (auto ? found.length / terms.length : 0.6 + 0.4 * Math.min(1, found.length / 3));
      hits.push(...found.slice(0, 3));
    }
  }
  return { score: Math.round(100 * hit / tot), hits };
}

// ================= file import =================
let pdfjsLoading = null;
function loadScript(src) { return new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = rej; document.head.appendChild(s); }); }
async function loadLib(local, cdn) {
  if (NATIVE) { try { await loadScript(local); return; } catch (e) { } }
  await loadScript(cdn);
}
async function loadPdfJs() {
  if (window.pdfjsLib) return window.pdfjsLib;
  if (!pdfjsLoading) pdfjsLoading = (async () => {
    await loadLib('vendor/pdf.min.js', 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js');
    await loadLib('vendor/pdf.worker.min.js', 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js'); // runs in main thread (no cross-origin worker)
    return window.pdfjsLib;
  })();
  return pdfjsLoading;
}
async function pdfjsText(buf) {
  const lib = await loadPdfJs();
  const doc = await lib.getDocument({ data: new Uint8Array(buf), isEvalSupported: false }).promise;
  const pages = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const pg = await doc.getPage(i); const tc = await pg.getTextContent();
    const items = tc.items.filter(it => it.str && it.str.trim()).map(it => ({ x: it.transform[4], y: it.transform[5], size: Math.hypot(it.transform[2], it.transform[3]) || 10, text: it.str }));
    pages.push({ page: i, items });
  }
  return pages;
}
function looksGarbled(items) {
  const t = items.map(i => i.text).join('');
  if (t.length < 30) return true;
  const jp = (t.match(/[぀-ヿ一-鿿]/g) || []).length;
  const bad = (t.match(/[\ufffd\u0000-\u0008]/g) || []).length;
  return bad > t.length * 0.05 || (jp < t.length * 0.05 && !/[a-z]{4,}/i.test(t));
}
function recFromWholeText(text, fileName) {
  const g = (re) => { const m = text.match(re); return m ? m[1].trim() : ''; };
  const pm = text.match(PdfSJ.PUB_RE);
  return {
    pubNo: pm ? (pm[1] + pm[2]) : fileName.replace(/\.[^.]+$/, ''),
    date: (text.match(/(19|20)\d{2}[\/.年]\s?\d{1,2}[\/.月]\s?\d{1,2}/) || [''])[0],
    applicant: g(/【出願人】[\s\S]*?【氏名又は名称】\s*([^\n【]+)/) || g(/\(71\)[^\n]*\n?\s*([^\n]+)/),
    ipc: g(/\(51\)[^\n]*?([A-H]\d{2}[A-Z]\s?\d+\/\d+)/),
    title: g(/【発明の名称】\s*([^\n【]+)/) || g(/\(54\)[^\n]*?】\s*([^\n]+)/),
    abstract: g(/【要約】([\s\S]{0,1200}?)(?=【選択図】|$)/),
    text: text,
  };
}
async function importPdf(file) {
  const buf = await file.arrayBuffer();
  let pages = [];
  try { pages = (await PdfSJ.parse(buf.slice(0))).pages; } catch (e) { pages = []; }
  const all = pages.flatMap(p => p.items);
  if (!pages.length || looksGarbled(all)) {
    try { pages = await pdfjsText(buf); } catch (e) { console.warn(e); }
  }
  const recs = [];
  const singles = [];
  for (const pg of pages) {
    const cells = PdfSJ.splitGrid(pg.items);
    if (cells && cells.length >= 2) {
      for (const lines of cells) { const r = PdfSJ.fieldsFromLines(lines); r.text = ''; recs.push(r); }
    } else singles.push(PdfSJ.toLines(pg.items).map(l => l.text).join('\n'));
  }
  if (singles.length) {
    const t = singles.join('\n');
    if (t.trim().length > 20) recs.push(recFromWholeText(t, file.name));
  }
  return recs;
}
function parseCSV(text) {
  const rows = []; let row = [], f = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; }
    else if (c === '"') q = true;
    else if (c === ',' || c === '\t') { row.push(f); f = ''; }
    else if (c === '\n') { row.push(f); rows.push(row); row = []; f = ''; }
    else if (c !== '\r') f += c;
  }
  if (f || row.length) { row.push(f); rows.push(row); }
  return rows.filter(r => r.some(x => x.trim()));
}
async function readTextFile(file) {
  const buf = await file.arrayBuffer();
  let t = new TextDecoder('utf-8').decode(buf);
  if ((t.match(/\ufffd/g) || []).length > 3) t = new TextDecoder('shift_jis').decode(buf);
  return t.replace(/^﻿/, '');
}
async function importCSV(file) {
  const rows = parseCSV(await readTextFile(file));
  if (rows.length < 2) return [];
  let hi = rows.findIndex(r => r.some(c => /番号|名称|要約|出願人/.test(c)));
  if (hi < 0) hi = 0;
  const H = rows[hi].map(h => h.trim());
  const col = (...res) => H.findIndex(h => res.some(re => re.test(h)));
  const ci = {
    pubNo: col(/公開番号|公報番号|文献番号|公表番号|登録番号|特許番号/, /番号/), title: col(/発明の名称|名称|タイトル/),
    abstract: col(/要約|抄録/), applicant: col(/出願人|権利者/), ipc: col(/IPC/i), date: col(/公開日|公知日|発行日|公報発行日/, /日/),
    claims: col(/請求/),
  };
  return rows.slice(hi + 1).map(r => {
    const g = k => ci[k] >= 0 ? (r[ci[k]] || '').trim() : '';
    const extra = H.map((h, i) => Object.values(ci).includes(i) ? '' : (r[i] ? h + ': ' + r[i] : '')).filter(Boolean).join('\n');
    return { pubNo: g('pubNo'), title: g('title'), abstract: g('abstract'), applicant: g('applicant'), ipc: g('ipc'), date: g('date'), text: [g('claims') && '【請求の範囲】' + g('claims'), extra].filter(Boolean).join('\n') };
  }).filter(r => r.pubNo || r.title);
}
async function readDocx(file) {
  if (!window.JSZip) await loadLib('vendor/jszip.min.js', 'https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js');
  const zip = await JSZip.loadAsync(await file.arrayBuffer());
  const xml = await zip.file('word/document.xml').async('string');
  const dec = s => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
  return xml.split(/<\/w:p>/).map(p => dec([...p.matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>|<w:tab\/>/g)].map(m => m[1] ?? '\t').join(''))).join('\n').replace(/\n{3,}/g, '\n\n').trim();
}
const xmlDec = s => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16))).replace(/&amp;/g, '&');
async function readPptx(file) {
  if (!window.JSZip) await loadLib('vendor/jszip.min.js', 'https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js');
  const zip = await JSZip.loadAsync(await file.arrayBuffer());
  const num = n => +(n.match(/(\d+)\.xml$/) || [0, 0])[1];
  const paras = xml => xml.split(/<\/a:p>/).map(p => xmlDec([...p.matchAll(/<a:t(?:\s[^>]*)?>([^<]*)<\/a:t>|<a:br\/>|<a:tab\/>/g)].map(m => m[1] ?? (m[0].includes('br') ? '\n' : '\t')).join('')).trim()).filter(Boolean);
  const slides = Object.keys(zip.files).filter(n => /^ppt\/slides\/slide\d+\.xml$/.test(n)).sort((a, b) => num(a) - num(b));
  if (!slides.length) throw new Error('スライドが見つかりません');
  const out = [];
  for (const n of slides) {
    const body = paras(await zip.file(n).async('string'));
    const notesF = zip.file(`ppt/notesSlides/notesSlide${num(n)}.xml`);
    const notes = notesF ? paras(await notesF.async('string')).filter(t => !/^\d+$/.test(t)) : [];
    out.push(`【スライド${num(n)}】\n` + body.join('\n') + (notes.length ? '\n（ノート）' + notes.join('\n') : ''));
  }
  return out.join('\n\n').trim();
}
async function readPdfText(file) {
  const buf = await file.arrayBuffer();
  let pages = [];
  try { pages = (await PdfSJ.parse(buf.slice(0))).pages; } catch (e) { pages = []; }
  if (!pages.length || looksGarbled(pages.flatMap(p => p.items))) {
    try { pages = await pdfjsText(buf); } catch (e) { console.warn(e); }
  }
  const t = pages.map(pg => PdfSJ.toLines(pg.items).map(l => l.text).join('\n')).join('\n\n').trim();
  if (t.length < 10) throw new Error('PDFから文字を取り出せませんでした（画像のみのPDFの可能性）');
  return t;
}
async function readAnyText(f) {
  if (/\.docx$/i.test(f.name)) return readDocx(f);
  if (/\.pptx$/i.test(f.name)) return readPptx(f);
  if (/\.pdf$/i.test(f.name)) return readPdfText(f);
  return readTextFile(f);
}
function addRecords(recs, source) {
  let added = 0, updated = 0;
  for (const r of recs) {
    const key = norm(r.pubNo).replace(/\s/g, '');
    const ex = key && S.patents.find(p => norm(p.pubNo).replace(/\s/g, '') === key);
    if (ex) {
      for (const k of ['title', 'abstract', 'applicant', 'ipc', 'date']) if (r[k] && (!ex[k] || r[k].length > ex[k].length)) ex[k] = r[k];
      if (r.text && r.text.length > (ex.text || '').length) ex.text = r.text;
      updated++;
    } else { S.patents.push({ id: uid(), source, ...r, ai: null, manualLabel: '', note: '' }); added++; }
  }
  save();
  return { added, updated };
}

// ================= downloads =================
let downloads = null;
async function toB64(data) {
  const blob = data instanceof Blob ? data : new Blob([data]);
  return await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1] || ''); r.onerror = rej; r.readAsDataURL(blob); });
}
if (NATIVE) {
  downloads = {
    save: async ({ filename, data }) => {
      const r = await nativeCall({ type: 'saveFile', filename, b64: await toB64(data) });
      if (r !== 'saved') throw { code: 'declined' };
      toast('保存しました');
      return { status: 'saved' };
    }
  };
} else {
  (async () => { try { downloads = await window.claude?.use?.('downloads'); } catch (e) { downloads = null; } })();
}
async function offerFile(filename, data, fallbackText) {
  if (downloads) {
    try { await downloads.save({ filename, data }); return; }
    catch (e) { if (e?.code === 'declined') return; }
  }
  if (fallbackText != null) { await copy(fallbackText); toast('ダウンロードできない環境のため内容をコピーしました'); }
  else toast('この表示環境ではファイルを保存できません');
}

// ================= render =================
function render() {
  document.querySelectorAll('#tabs button').forEach(b => b.classList.toggle('active', b.dataset.tab === S.ui.tab));
  $('#projName').textContent = S.project.title ? '本願: ' + S.project.title : '';
  const m = $('#main');
  const banner = aiAvailable ? '' : NATIVE ? `<div class="banner">AI機能（分析・検索式提案・振り分け・差異まとめ）を使うには、右上の<b>「AI設定」</b>で Claude Code（claude コマンド）または Anthropic APIキーを設定してください。PDF/CSVの読み込み・手動の振り分け・報告書作成はこのままでも使えます。</div>` : `<div class="banner">AI機能（分析・検索式提案・振り分け・差異まとめ）は、このページを claude.ai 上で開いたときに使えます。PDF/CSVの読み込み、キーワード一致による簡易スコア、手動での振り分け、報告書作成はこのままでも使えます。</div>`;
  m.innerHTML = banner + ({ draft: viewDraft, query: viewQuery, docs: viewDocs, summary: viewSummary, scope: viewScope, eval: viewEval, report: viewReport }[S.ui.tab])();
  afterRender();
}
function afterRender() {
  // tab-specific hooks
  if (S.ui.tab === 'docs') bindDrop();
}

// ---------- 1. draft ----------
function viewDraft() {
  const A = S.analysis;
  return `
  <div class="panel">
    <h2>本願（自分が書いている特許）</h2>
    <p class="desc">原稿（明細書・請求項・アイデアメモなど）を貼り付けるか、Word / PowerPoint / PDF / テキストファイルを読み込んでください。AIが構成要件・検索概念・分類候補を抽出します。</p>
    <div class="row" style="margin-bottom:10px">
      <div class="field" style="flex:1;min-width:280px"><label>発明の名称</label><input type="text" data-bind="project.title" value="${esc(S.project.title)}" placeholder="例: 自己内省プロセスを対象とした新しいセキュリティリスク評価システム"></div>
      <label class="btn">ファイルから読込（.docx / .pptx / .pdf / .txt / .md）<input type="file" id="fileDraft" accept=".docx,.pptx,.pdf,.txt,.md" hidden></label>
    </div>
    <textarea rows="12" data-bind="project.draftText" placeholder="ここに原稿を貼り付け">${esc(S.project.draftText)}</textarea>
    <div class="row" style="margin-top:10px;align-items:center">
      <button class="btn primary" id="btnAnalyze" ${aiAvailable ? '' : 'disabled'}>AIで分析（構成要件・キーワード・検索式）</button>
      <button class="btn" id="btnLocalTerms">頻出語を抽出（AIなし）</button>
      <span class="status" id="stAnalyze">${S.project.draftName ? '読込: ' + esc(S.project.draftName) : ''}</span>
    </div>
  </div>
  ${A.summary || A.elements.length || A.concepts.length ? `
  <div class="panel">
    <h2>分析結果</h2>
    <p class="desc">内容は編集できます。構成要件は文献との対比（○△×）の軸になります。</p>
    <h3>発明の要旨</h3>
    <textarea rows="3" data-bind="analysis.summary">${esc(A.summary)}</textarea>
    <h3>構成要件</h3>
    ${A.elements.map((e, i) => `<div class="elem"><span class="id">${esc(e.id)}</span><textarea rows="2" data-bind="analysis.elements.${i}.text">${esc(e.text)}</textarea><button class="btn small ghost" data-act="delElem" data-i="${i}" title="削除">✕</button></div>`).join('')}
    <button class="btn small" data-act="addElem">＋ 構成要件を追加</button>
    <div class="grid2" style="margin-top:6px">
      <div>
        <h3>検索概念と同義語（カンマ区切りで編集可）</h3>
        ${A.concepts.map((c, i) => `<div class="concept"><div class="head"><b>${esc(c.name)}</b><span class="role ${esc(c.role)}">${esc(c.role || '')}</span><span style="flex:1"></span><button class="btn small" data-act="copyTerms" data-i="${i}">コピー</button></div>
          <input type="text" style="width:100%" data-terms="${i}" value="${esc((c.terms || []).join(', '))}"></div>`).join('') || '<div class="empty">まだありません</div>'}
      </div>
      <div>
        <h3>分類の候補</h3>
        ${A.classifications.length ? `<table class="t"><tr><th>種別</th><th>コード</th><th>内容</th><th>確度</th><th></th></tr>
          ${A.classifications.map(c => `<tr><td>${esc(c.type)}</td><td class="mono">${esc(c.code)}</td><td>${esc(c.desc)}</td><td>${esc(c.confidence)}</td><td><button class="btn small" data-copy="${esc(c.code)}">コピー</button></td></tr>`).join('')}</table>
          <p class="hint">分類コードはAIの推定です。PLINES の分類表示・パテントマップガイダンス等で確認してから使ってください。</p>` : '<div class="empty">まだありません</div>'}
      </div>
    </div>
    <div style="margin-top:14px"><button class="btn primary" data-goto="query">次へ：検索式を見る →</button></div>
  </div>` : ''}`;
}

// ---------- 2. query ----------
function viewQuery() {
  const Q = S.queries;
  const opt = (list, v) => list.map(x => `<option ${x === v ? 'selected' : ''}>${esc(x)}</option>`).join('');
  return `
  <div class="panel">
    <h2>検索式の提案</h2>
    <p class="desc">PLINES の「高度な書誌・全文検索」画面の行（式）にそのまま入力できる形です。キーワードは半角スペース区切り。実行したら<b>ヒット件数</b>を入力し、「件数を踏まえて調整」で絞り込み／拡張の提案を受けられます。</p>
    <div class="toolbar">
      <button class="btn primary" id="btnGenQuery" ${aiAvailable && S.analysis.elements.length ? '' : 'disabled'}>${Q.rows.length ? '検索式を作り直す' : 'AIで検索式を作成'}</button>
      <button class="btn" data-act="addRow">＋ 行を追加</button>
      <span class="status" id="stQuery"></span>
    </div>
    ${!S.analysis.elements.length ? '<div class="empty">先に「1 本願の入力・分析」でAI分析を行うと、検索式が自動で作られます。手動で行を追加することもできます。</div>' : ''}
    ${Q.rows.length ? `<div style="overflow-x:auto"><table class="t">
      <tr><th style="width:40px">式</th><th style="width:170px">検索項目</th><th>キーワード</th><th style="width:140px">検索方式</th><th style="width:60px">距離</th><th style="width:90px">ヒット件数</th><th></th></tr>
      ${Q.rows.map((r, i) => `<tr>
        <td class="mono">${esc(r.no)}</td>
        <td><select data-bind="queries.rows.${i}.item">${opt(ITEMS.includes(r.item) ? ITEMS : [r.item, ...ITEMS], r.item)}</select></td>
        <td><div class="copyline"><input type="text" data-bind="queries.rows.${i}.keywords" value="${esc(r.keywords)}"><button class="btn small" data-copyrow="${i}">コピー</button></div>
          ${r.purpose ? `<div class="hint">${esc(r.purpose)}</div>` : ''}</td>
        <td><select data-bind="queries.rows.${i}.method">${opt(METHODS, r.method)}</select></td>
        <td><input type="text" data-bind="queries.rows.${i}.near" value="${esc(r.near || '')}"></td>
        <td><input type="text" data-bind="queries.rows.${i}.hits" value="${esc(r.hits || '')}" placeholder="件"></td>
        <td><button class="btn small ghost" data-act="delRow" data-i="${i}">✕</button></td></tr>`).join('')}
    </table></div>` : ''}
  </div>
  ${Q.rows.length ? `
  <div class="panel">
    <h2>検索論理式（案）</h2>
    <p class="desc">PLINES の「検索論理式」欄に入力します（* = AND、+ = OR、- = NOT）。まず件数を確認し、目視できる件数に収まる式でヒット一覧をダウンロードしてください。</p>
    <table class="t"><tr><th style="width:160px">案</th><th style="width:220px">論理式</th><th>ねらい</th><th style="width:120px">目安</th><th style="width:90px">ヒット件数</th><th></th></tr>
      ${Q.formulas.map((f, i) => `<tr><td>${esc(f.name)}</td><td><div class="copyline"><input type="text" class="mono" data-bind="queries.formulas.${i}.expr" value="${esc(f.expr)}"><button class="btn small" data-copy="${esc(f.expr)}">コピー</button></div></td>
        <td>${esc(f.aim)}</td><td class="hint">${esc(f.expectedHits || '')}</td><td><input type="text" data-bind="queries.formulas.${i}.hits" value="${esc(f.hits || '')}" placeholder="件"></td>
        <td><button class="btn small ghost" data-act="delFormula" data-i="${i}">✕</button></td></tr>`).join('')}
    </table>
    <button class="btn small" data-act="addFormula" style="margin-top:6px">＋ 論理式を追加</button>
    <h3>件数を踏まえて調整</h3>
    <textarea rows="2" data-bind="queries.note" placeholder="例: 式1*2 が 3,000 件で多すぎる／全文検索だとノイズが多い／○○の観点も入れたい">${esc(Q.note || '')}</textarea>
    <div class="row" style="margin-top:8px;align-items:center"><button class="btn primary" id="btnRefine" ${aiAvailable ? '' : 'disabled'}>件数を踏まえて調整</button><span class="status" id="stRefine"></span></div>
    ${Q.tips && Q.tips.length ? `<h3>AIからのメモ</h3><ul style="margin:0;padding-left:20px">${Q.tips.map(t => `<li>${esc(t)}</li>`).join('')}</ul>` : ''}
  </div>` : ''}
  ${NATIVE && nativeSettings?.dbSupported ? viewDBPanel() : ''}
  <div class="panel">
    <details class="tips"><summary>検索のコツ（一般的な進め方）</summary><ul>
      <li>概念ごとに同義語を OR でまとめた式を作り、式同士を AND（*）で掛け合わせるのが基本です。</li>
      <li>「要約＋請求＋発明名」はノイズが少なく、「本文全文」は漏れが少ない代わりに件数が増えます。両方で件数を見比べてください。</li>
      <li>キーワードだけだと表現の違いで漏れます。IPC / FI / Fターム の式をキーワード式と OR または AND で組み合わせると漏れを減らせます。</li>
      <li>件数が多すぎるときは、必須概念を AND で追加する・全文を要約＋請求に変える・近傍検索を使う、の順で絞ると安全です。</li>
      <li>ヒット一覧は「一覧表示」から印刷・PDF出力、または「CSV保存」で保存し、③で読み込んでください（CSVの方が要約を全文取り込める場合があります）。</li>
    </ul></details>
  </div>`;
}

// ---------- 2-3. 特許DB（Shareresearch 系）の自動操作 ----------
let dbLog = [];
function dbLogAdd(msg, err) { dbLog.push({ t: new Date().toLocaleTimeString('ja-JP'), msg, err: !!err }); dbLog = dbLog.slice(-30); const el = $('#dbLog'); if (el) el.innerHTML = dbLogHtml(); }
function dbLogHtml() { return dbLog.map(l => `<div class="${l.err ? 'err' : ''}">${esc(l.t)}　${esc(l.msg)}</div>`).join('') || '<div class="hint">まだ操作していません</div>'; }
function viewDBPanel() {
  const st = nativeSettings || {};
  const name = st.dbName || '特許DB';
  const Q = S.queries;
  const fi = Math.min(+(S.ui.dbFormula ?? 0), Math.max(0, Q.formulas.length - 1));
  return `
  <div class="panel">
    <div class="toolbar"><h2 style="margin:0">${esc(name)}で検索・取り込み（自動）</h2><span class="sp"></span>
      <button class="btn small ghost" data-act="dbSettingsToggle">接続先の設定</button></div>
    <p class="desc">社内ネットワーク上で、アプリ内の別ウインドウに ${esc(name)} を開き、上の検索式を自動で入力して検索し、ヒット一覧（CSV保存）を「3 文献の取込・振り分け」に自動で取り込みます。ログインはご自身で行ってください（パスワードはアプリに保存しません）。</p>
    <div id="dbSettings" class="${st.dbURL ? 'hidden' : ''}" style="margin-bottom:10px">
      <div class="row">
        <div class="field" style="flex:1;min-width:320px"><label>接続先URL（ログイン画面）</label><input type="text" id="dbURL" value="${esc(st.dbURL || '')}" placeholder="https://（社内の検索システムのログイン画面のURL）"></div>
        <div class="field"><label>表示名</label><input type="text" id="dbName" value="${esc(st.dbName || '')}" placeholder="例: プリンセス"></div>
        <button class="btn" data-act="dbSaveSettings">保存</button>
      </div>
      <p class="hint">URL はローカルにだけ保存され、プロジェクト保存ファイルや Git には入りません。</p>
    </div>
    <div class="row" style="align-items:center">
      <button class="btn" data-act="dbOpen" ${st.dbURL ? '' : 'disabled'}>① 開く・ログイン</button>
      <div class="field" style="min-width:220px"><label>使う論理式</label><select id="dbFormula">${Q.formulas.length ? Q.formulas.map((f, i) => `<option value="${i}" ${i === fi ? 'selected' : ''}>${esc(f.name)}：${esc(f.expr)}</option>`).join('') : '<option value="-1">（論理式なし：全行を AND）</option>'}</select></div>
      <button class="btn primary" data-act="dbSearch" ${st.dbURL && Q.rows.length ? '' : 'disabled'}>② 検索を実行</button>
      <button class="btn primary" data-act="dbImport" ${st.dbURL ? '' : 'disabled'}>③ 結果を取り込む</button>
      <span style="flex:1"></span>
      <div class="field" style="min-width:110px"><label>自動取り込みの上限</label><input type="number" id="dbLimit" value="${esc(S.ui.dbLimit || 300)}" min="1" style="width:110px"></div>
      <button class="btn" data-act="dbAuto" ${st.dbURL && Q.rows.length ? '' : 'disabled'}>全自動（②→③）</button>
    </div>
    <div class="dblog" id="dbLog">${dbLogHtml()}</div>
    <div class="row" style="margin-top:6px"><button class="btn small ghost" data-act="dbDiagnose">接続診断（うまく動かないとき）</button>
      <span class="hint">画面の構造（ボタン名・入力欄の名前など。入力内容は含みません）を保存します。</span></div>
  </div>`;
}
async function dbRun(action, payload = {}) {
  const r = await nativeCall({ type: 'dbRun', action, payload: JSON.stringify(payload) });
  return JSON.parse(r || '{}');
}
const DB_REASON = {
  not_logged_in: 'ログインしていないようです。DBのウインドウでログインしてから、もう一度押してください。',
  grid_not_found: '「高度な書誌・全文検索」の画面が見つかりません。DBのウインドウでその画面を開いてから、もう一度押してください。',
  search_button_not_found: '「検索の開始」ボタンが見つかりません。',
  csv_button_not_found: '「CSV保存」ボタンが見つかりません。DBのウインドウで検索結果の画面を開いてから押してください。',
  agent_missing: 'アプリの部品（princess-agent.js）が見つかりません。./build.sh install で作り直してください。',
};
function dbPayload() {
  const Q = S.queries;
  const fi = +(($('#dbFormula') || {}).value ?? -1);
  const rows = Q.rows.filter(r => (r.keywords || '').trim());
  let formula = fi >= 0 && Q.formulas[fi] ? Q.formulas[fi].expr : '';
  // 番号を詰めて入力するので、式番号を振り直す
  const map = {}; rows.forEach((r, i) => { map[String(r.no)] = String(i + 1); });
  if (formula) formula = formula.replace(/\d+/g, n => map[n] || n);
  return { rows: rows.map(r => ({ item: r.item, keywords: r.keywords, method: r.method, near: r.near })), formula, srcRows: rows };
}
let dbWaitingFile = null;
async function dbSearch() {
  const p = dbPayload();
  if (!p.rows.length) { dbLogAdd('キーワードが入った行がありません', true); return null; }
  dbLogAdd(`検索を実行中…（${p.rows.length}行、論理式 ${p.formula || '全行AND'}）`);
  const r = await dbRun('search', { rows: p.rows, formula: p.formula });
  if (!r.ok) { dbLogAdd(DB_REASON[r.reason] || ('検索できませんでした: ' + r.reason), true); return null; }
  (r.warnings || []).forEach(w => dbLogAdd('注意: ' + w, true));
  r.rowHits.forEach((h, i) => { if (h != null && p.srcRows[i]) p.srcRows[i].hits = String(h); });
  const fi = +(($('#dbFormula') || {}).value ?? -1);
  if (fi >= 0 && S.queries.formulas[fi] && r.formulaHits != null) S.queries.formulas[fi].hits = String(r.formulaHits);
  save();
  dbLogAdd(`検索完了：論理式 ${r.formula} のヒット ${r.formulaHits ?? '（読み取れず）'} 件`);
  return r;
}
async function dbImport() {
  dbLogAdd('「CSV保存」を実行中…');
  const r = await dbRun('csv');
  if (!r.ok) { dbLogAdd(DB_REASON[r.reason] || ('取り込めませんでした: ' + r.reason), true); return; }
  dbLogAdd(`押したボタン：${r.clicked.join(' → ')}。ダウンロードを待っています…（確認画面が出た場合は DB のウインドウで「保存」等を押してください）`);
  clearTimeout(dbWaitingFile);
  dbWaitingFile = setTimeout(() => dbLogAdd('60秒たってもファイルが届きません。DBのウインドウで CSV 保存を手動で行うと、そのまま取り込まれます。', true), 60000);
}
window.__onDBFile = async (name, b64) => {
  clearTimeout(dbWaitingFile);
  const bin = atob(b64); const u8 = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
  const file = new File([u8], name);
  dbLogAdd(`ファイルを受け取りました：${name}`);
  S.ui.tab = 'docs'; save(); render(); window.scrollTo(0, 0);
  await importFiles([file]);
  toast('検索結果を取り込みました');
};
async function dbHandle(act) {
  try {
    if (act === 'dbSettingsToggle') { $('#dbSettings').classList.toggle('hidden'); return; }
    if (act === 'dbSaveSettings') {
      nativeSettings = await nativeCall({ type: 'setSettings', dbURL: $('#dbURL').value, dbName: $('#dbName').value });
      toast('保存しました'); render(); return;
    }
    if (act === 'dbOpen') { await nativeCall({ type: 'dbOpen' }); dbLogAdd('DBのウインドウを開きました。ログインして「高度な書誌・全文検索」まで進めてください（自動でも開きます）。'); return; }
    if (act === 'dbSearch') { await dbSearch(); render(); return; }
    if (act === 'dbImport') { await dbImport(); return; }
    if (act === 'dbAuto') {
      const limit = +($('#dbLimit').value || 300); S.ui.dbLimit = limit; save();
      const r = await dbSearch(); render();
      if (!r) return;
      if (r.formulaHits == null) { dbLogAdd('ヒット件数が読み取れなかったため、取り込みは止めました。件数を確認して「③ 結果を取り込む」を押してください。', true); return; }
      if (r.formulaHits === 0) { dbLogAdd('ヒット0件でした。キーワードを広げるか「件数を踏まえて調整」を使ってください。', true); return; }
      if (r.formulaHits > limit) { dbLogAdd(`ヒット ${r.formulaHits} 件は上限（${limit}件）を超えるため、取り込みは止めました。「件数を踏まえて調整」で絞り込んでください。`, true); return; }
      await dbImport(); return;
    }
    if (act === 'dbDiagnose') {
      dbLogAdd('接続診断中…');
      const r = await dbRun('diagnose');
      const j = JSON.stringify(r.diagnose || r, null, 1);
      await offerFile('DB接続診断.json', j, j);
      const f = (r.diagnose || {}).found || {};
      dbLogAdd(`診断結果：ログイン ${f.loggedIn ? '○' : '×'}／検索表 ${f.grid ? '○' : '×'}／論理式欄 ${f.formula ? '○' : '×'}／検索の開始 ${f.searchButton ? '○' : '×'}／CSV保存 ${f.csvButton ? '○' : '×'}`);
    }
  } catch (e) { dbLogAdd(String(e?.message || e), true); }
}

// ---------- 3. docs ----------
function filteredPatents() {
  let ps = S.patents.slice();
  const f = S.ui.filter;
  if (f !== 'all') ps = ps.filter(p => f === 'un' ? !effLabel(p) : effLabel(p) === f);
  if (S.ui.q) { const q = norm(S.ui.q); ps = ps.filter(p => norm([p.pubNo, p.title, p.applicant, p.abstract, p.ipc].join(' ')).includes(q)); }
  const sc = p => p.ai?.score ?? (localScore(p)?.score ?? -1) / 2;
  if (S.ui.sort === 'score') ps.sort((a, b) => sc(b) - sc(a));
  if (S.ui.sort === 'local') ps.sort((a, b) => (localScore(b)?.score || 0) - (localScore(a)?.score || 0));
  if (S.ui.sort === 'date') ps.sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  return ps;
}
function viewDocs() {
  const ps = filteredPatents();
  const n = l => S.patents.filter(p => l === 'un' ? !effLabel(p) : effLabel(p) === l).length;
  const els = S.analysis.elements;
  return `
  <div class="panel">
    <h2>ダウンロードした文献の取込</h2>
    <p class="desc">PLINES の一覧印刷PDF（1ページに複数件のレイアウトにも対応）、公報PDF、CSV保存ファイル、テキストを読み込めます。複数ファイルをまとめてドロップできます。同じ公報番号は統合されます。</p>
    <label class="drop" id="drop"><input type="file" id="fileDocs" multiple accept=".pdf,.csv,.tsv,.txt,.docx,.pptx" hidden>
      <strong>ここにファイルをドロップ</strong> またはクリックして選択<br><span class="hint">PDF / CSV / TXT / Word / PowerPoint</span></label>
    <div class="row" style="margin-top:8px;align-items:center"><span class="status" id="stImport"></span>
      <span style="flex:1"></span><button class="btn small" data-act="pasteDoc">テキストで1件追加</button>
      ${S.patents.length ? '<button class="btn small ghost" data-act="clearDocs">全件削除</button>' : ''}</div>
    <div id="pasteBox" class="hidden" style="margin-top:8px">
      <div class="row"><div class="field"><label>公報番号</label><input type="text" id="pPub"></div><div class="field" style="flex:1"><label>名称</label><input type="text" id="pTitle"></div></div>
      <textarea rows="5" id="pText" placeholder="要約・請求項など" style="margin-top:6px"></textarea>
      <button class="btn small primary" data-act="pasteAdd" style="margin-top:6px">追加</button>
    </div>
  </div>
  <div class="panel">
    <div class="toolbar">
      <h2 style="margin:0">振り分け（${S.patents.length}件）</h2><span class="sp"></span>
      <button class="btn primary" id="btnJudge" ${aiAvailable && S.patents.length && els.length ? '' : 'disabled'}>AIで振り分け（未判定 ${n('un')}件）</button>
      <button class="btn" id="btnJudgeAll" ${aiAvailable && S.patents.length && els.length ? '' : 'disabled'}>全件を再判定</button>
      <button class="btn hidden" id="btnStop">中止</button>
    </div>
    <div class="status" id="stJudge" style="margin:0 0 8px"></div>
    ${!els.length && S.patents.length ? '<div class="banner">AIで振り分けるには、先に「1 本願の入力・分析」で構成要件を作成してください（手動で追加しても可）。</div>' : ''}
    <div class="toolbar">
      <select id="fFilter">${[['all', 'すべて ' + S.patents.length], ['ほぼ同じ', 'ほぼ同じ ' + n('ほぼ同じ')], ['部分的に関係あり', '部分的に関係あり ' + n('部分的に関係あり')], ['関係なし', '関係なし ' + n('関係なし')], ['un', '未判定 ' + n('un')]].map(([v, l]) => `<option value="${v}" ${S.ui.filter === v ? 'selected' : ''}>${l}</option>`).join('')}</select>
      <select id="fSort">${[['score', '近い順（AIスコア）'], ['local', 'キーワード一致順'], ['date', '新しい順'], ['in', '取込順']].map(([v, l]) => `<option value="${v}" ${S.ui.sort === v ? 'selected' : ''}>${l}</option>`).join('')}</select>
      <input type="text" id="fQ" placeholder="絞り込み（番号・名称・出願人・語）" value="${esc(S.ui.q)}" style="flex:1;min-width:200px">
    </div>
    ${ps.length ? ps.map(cardHtml).join('') : '<div class="empty">文献がありません</div>'}
  </div>`;
}
function cardHtml(p) {
  const L = effLabel(p), ls = localScore(p), open = S.ui.open[p.id];
  const els = S.analysis.elements;
  return `<div class="pcard ${LCLASS[L] || ''} ${open ? 'open' : ''}" data-id="${p.id}">
    <div class="top" data-toggle="${p.id}">
      <div><div class="pub mono">${esc(p.pubNo || '(番号なし)')}</div><div class="meta">${esc(p.date || '')}</div></div>
      <div><div class="ttl">${esc(p.title || '(名称なし)')}</div><div class="meta">${esc(p.applicant || '')}${p.ai?.comment ? ' ｜ ' + esc(p.ai.comment) : ''}</div></div>
      <div style="display:flex;flex-direction:column;align-items:flex-end;gap:4px">${pillHtml(L)}
        <div class="score">${p.ai ? `AI ${p.ai.score}<span class="bar"><i style="width:${p.ai.score}%"></i></span>` : ''}${ls ? ` 語 ${ls.score}%` : ''}</div></div>
    </div>
    <div class="body">
      <div class="row" style="margin-top:10px;align-items:center">
        <span class="hint">振り分け:</span>
        ${LABELS.map(l => `<button class="btn small" data-setlabel="${l}" data-id="${p.id}" style="${L === l ? 'outline:2px solid var(--accent)' : ''}">${l}</button>`).join('')}
        ${p.manualLabel ? `<button class="btn small ghost" data-setlabel="" data-id="${p.id}">手動設定を解除</button><span class="hint">（手動で設定）</span>` : ''}
        <span style="flex:1"></span><button class="btn small ghost" data-del="${p.id}">削除</button>
      </div>
      ${p.ai ? `<dl class="kv">
        <dt>構成要件</dt><dd class="marks">${els.map(e => { const v = p.ai.match?.[e.id] || '-'; return `<span class="mark m${v}" title="${esc(e.text)}"><b>${esc(e.id)}</b> ${esc(v)}</span>`; }).join('')}</dd>
        <dt>共通点</dt><dd>${esc(p.ai.common)}</dd>
        <dt>差異</dt><dd>${esc(p.ai.diff)}</dd></dl>` : ''}
      <dl class="kv">
        ${ls ? `<dt>一致した語</dt><dd>${esc(ls.hits.join('、') || 'なし')}</dd>` : ''}
        <dt>IPC</dt><dd class="mono">${esc(p.ipc || '')}</dd>
        <dt>要約</dt><dd style="white-space:pre-wrap">${esc(p.abstract || '')}</dd>
        ${p.text ? `<dt>本文等</dt><dd style="white-space:pre-wrap;max-height:220px;overflow:auto">${esc(p.text.slice(0, 5000))}</dd>` : ''}
        <dt>メモ</dt><dd><textarea rows="2" data-pnote="${p.id}" placeholder="担当者メモ（報告書・まとめに反映）">${esc(p.note || '')}</textarea></dd>
        <dt>取込元</dt><dd class="hint">${esc(p.source || '')}</dd>
      </dl>
    </div></div>`;
}
function bindDrop() {
  const d = $('#drop'); if (!d) return;
  ['dragenter', 'dragover'].forEach(ev => d.addEventListener(ev, e => { e.preventDefault(); d.classList.add('hover'); }));
  ['dragleave', 'drop'].forEach(ev => d.addEventListener(ev, e => { e.preventDefault(); d.classList.remove('hover'); }));
  d.addEventListener('drop', e => importFiles([...e.dataTransfer.files]));
}
async function importFiles(files) {
  const st = $('#stImport');
  let tot = { added: 0, updated: 0 }, errs = [];
  for (const f of files) {
    st.innerHTML = `<span class="spinner"></span> 読み込み中: ${esc(f.name)}`;
    try {
      let recs = [];
      if (/\.pdf$/i.test(f.name)) recs = await importPdf(f);
      else if (/\.(csv|tsv)$/i.test(f.name)) recs = await importCSV(f);
      else { const t = await readAnyText(f); recs = [recFromWholeText(t, f.name)]; }
      if (!recs.length) errs.push(f.name + '（文献を検出できず）');
      const r = addRecords(recs, f.name); tot.added += r.added; tot.updated += r.updated;
    } catch (e) { console.error(e); errs.push(f.name + '（' + (e.message || e) + '）'); }
  }
  render();
  $('#stImport').innerHTML = `${tot.added}件を追加、${tot.updated}件を更新しました。` + (errs.length ? `<span class="status err">読めなかったファイル: ${esc(errs.join('、'))}</span>` : '');
}
let judging = false;
async function runJudge(all) {
  if (judging) return;
  const targets = S.patents.filter(p => all || !p.ai);
  if (!targets.length) { toast('判定対象がありません'); return; }
  judging = true;
  const st = $('#stJudge'), stop = $('#btnStop');
  stop.classList.remove('hidden');
  const B = 8; let done = 0, failed = 0;
  try {
    for (let i = 0; i < targets.length; i += B) {
      const batch = targets.slice(i, i + B);
      st.innerHTML = `<span class="spinner"></span> ${done}/${targets.length}件 判定済み — 次の${batch.length}件を判定中…`;
      try {
        const res = await sample.json(promptJudge(batch), { modelTier: 'default', signal: (currentCtl = new AbortController()).signal });
        const arr = Array.isArray(res) ? res : (res.results || []);
        for (const r of arr) {
          const p = S.patents.find(x => x.id === String(r.id)); if (!p) continue;
          p.ai = { label: LABELS.includes(r.label) ? r.label : '部分的に関係あり', score: Math.max(0, Math.min(100, +r.score || 0)), match: r.match || {}, common: r.common || '', diff: r.diff || '', comment: r.comment || '' };
        }
        done += batch.length; save();
        // refresh list without losing scroll
        const y = window.scrollY; render(); window.scrollTo(0, y);
      } catch (e) {
        if (e?.code === 'cancelled') { $('#stJudge').textContent = '中止しました。'; break; }
        failed += batch.length;
        if (['not_granted', 'sampling_disabled', 'rate_limited', 'session_expired'].includes(e?.code)) { $('#stJudge').textContent = errMsg(e); break; }
      }
    }
    if (!$('#stJudge').textContent.includes('中止') ) $('#stJudge').textContent = `判定完了: ${done}件` + (failed ? `（${failed}件は失敗。もう一度「AIで振り分け」を押すと未判定分だけ再実行します）` : '');
  } finally { judging = false; $('#btnStop')?.classList.add('hidden'); }
}

// ---------- 4. summary ----------
function viewSummary() {
  const n = l => S.patents.filter(p => effLabel(p) === l).length;
  const els = S.analysis.elements;
  const rel = S.patents.filter(p => ['ほぼ同じ', '部分的に関係あり'].includes(effLabel(p))).sort((a, b) => (LABELS.indexOf(effLabel(a)) - LABELS.indexOf(effLabel(b))) || ((b.ai?.score || 0) - (a.ai?.score || 0)));
  const only = els.filter(e => !rel.some(p => p.ai?.match?.[e.id] === '○'));
  const O = S.overall;
  const list = a => (a || []).map(x => `<li>${esc(typeof x === 'string' ? x : JSON.stringify(x))}</li>`).join('');
  return `
  <div class="stats">
    <div class="stat"><div class="v">${S.patents.length}</div><div class="k">取込文献</div></div>
    <div class="stat"><div class="v" style="color:var(--same)">${n('ほぼ同じ')}</div><div class="k">ほぼ同じ</div></div>
    <div class="stat"><div class="v" style="color:var(--part)">${n('部分的に関係あり')}</div><div class="k">部分的に関係あり</div></div>
    <div class="stat"><div class="v" style="color:var(--none)">${n('関係なし')}</div><div class="k">関係なし（未判定 ${S.patents.filter(p => !effLabel(p)).length}）</div></div>
  </div>
  <div class="panel">
    <h2>構成要件の対比表</h2>
    <p class="desc">関係のある文献（ほぼ同じ／部分的に関係あり）と本願の構成要件を対比します。○=開示、△=類似・示唆、×=開示なし。緑の行は、どの文献にも明確には開示されていない本願の要件（＝新規性・進歩性を主張しやすい点の候補）です。</p>
    ${rel.length && els.length ? `<div style="overflow-x:auto"><table class="mx">
      <tr><th style="width:150px">文献</th><th style="text-align:left">名称</th><th>判定</th>${els.map(e => `<th title="${esc(e.text)}">${esc(e.id)}</th>`).join('')}<th style="text-align:left;min-width:260px">本願との差異</th></tr>
      ${rel.map(p => `<tr><td class="l mono">${esc(p.pubNo)}</td><td class="l">${esc(p.title)}</td><td>${pillHtml(effLabel(p))}</td>
        ${els.map(e => { const v = p.ai?.match?.[e.id] || '-'; return `<td class="c${v}">${esc(v)}</td>`; }).join('')}<td class="l">${esc(p.ai?.diff || '')}${p.note ? `<div class="hint">メモ: ${esc(p.note)}</div>` : ''}</td></tr>`).join('')}
      <tr class="only"><td class="l" colspan="3">どの文献にも ○ がない要件</td>${els.map(e => `<td>${only.includes(e) ? '★' : ''}</td>`).join('')}<td class="l">${only.map(e => esc(e.id + ': ' + e.text)).join('<br>') || 'なし（すべての要件がいずれかの文献に開示）'}</td></tr>
    </table></div>
    <h3>構成要件</h3><div class="hint">${els.map(e => `<b>${esc(e.id)}</b>: ${esc(e.text)}`).join('<br>')}</div>`
      : '<div class="empty">「ほぼ同じ」「部分的に関係あり」の文献がまだありません。③で振り分けると表示されます。</div>'}
  </div>
  <div class="panel">
    <div class="toolbar"><h2 style="margin:0">総合所見</h2><span class="sp"></span>
      <button class="btn primary" id="btnOverall" ${aiAvailable && S.patents.some(p => effLabel(p)) ? '' : 'disabled'}>${O ? 'AIで所見を作り直す' : 'AIで所見をまとめる'}</button><span class="status" id="stOverall"></span></div>
    ${O ? `
      <h3>全体所見</h3><div class="prose">${esc(O.overview)}</div>
      ${O.closest?.length ? `<h3>最も近い文献</h3><ul>${O.closest.map(c => `<li><b class="mono">${esc(c.pubNo)}</b> — ${esc(c.reason)}</li>`).join('')}</ul>` : ''}
      <div class="grid2"><div><h3>本願にしかない特徴</h3><ul>${list(O.novelty)}</ul></div>
      <div><h3>注意点・追加で確認すべきこと</h3><ul>${list(O.risks)}</ul></div></div>
      <h3>請求項・明細書で強調／補強するとよい点</h3><ul>${list(O.suggestions)}</ul>
      <h3>報告書用の結論</h3><textarea rows="3" data-bind="overall.conclusion">${esc(O.conclusion || '')}</textarea>
      <p class="hint">AIの判断は要約等にもとづく参考情報です。最終判断は公報全文を確認したうえで行ってください。</p>`
      : '<div class="empty">振り分け後に「AIで所見をまとめる」を押すと、差異・新規な点・補強ポイントを整理します。</div>'}
    <div style="margin-top:14px"><button class="btn primary" data-goto="scope">次へ：狙いたい権利範囲 →</button></div>
  </div>`;
}

// ---------- 5. scope ----------
const RISKC = { '高': 'risk-h', '中': 'risk-m', '低': 'risk-l' };
function scopeFigHtml() {
  const L = S.scope?.levels || [];
  if (!L.length) return '';
  return `<div class="sfig-title">狙いたい権利範囲</div>
  ${L.map((l, i) => `<div class="sbox ${l.target ? 'target' : ''}">
    <div class="sline1"><span>${esc(l.label || '')}${l.title ? '：' + esc(l.title) : ''}</span>${i === 0 ? '<em>最も広い権利範囲</em>' : i === L.length - 1 ? '<em>最も狭い権利範囲</em>' : ''}</div>
    <div class="sline2">${esc(l.desc || '')}</div></div>`).join('')}`;
}
function viewScope() {
  const sc = S.scope;
  const L = sc?.levels || [];
  const ready = S.analysis.elements.length;
  const sel = (path, v, opts) => `<select data-bind="${path}">${opts.map(o => `<option ${o === v ? 'selected' : ''}>${o}</option>`).join('')}</select>`;
  return `
  <div class="panel">
    <div class="toolbar"><h2 style="margin:0">狙いたい権利範囲</h2><span class="sp"></span>
      <button class="btn primary" id="btnScope" ${aiAvailable && ready ? '' : 'disabled'}>${L.length ? 'AIで作り直す' : 'AIで権利範囲を提案'}</button>
      <span class="status" id="stScope"></span></div>
    <p class="desc">本願の構成要件と、③④の振り分け・対比の結果をもとに、最も広い範囲から最も狭い範囲まで段階的に整理し、各段階を選ぶ理由（どの先行文献と何で区別できるか）を示します。振り分けが済んでいるほど、理由が具体的になります。</p>
    ${!ready ? '<div class="empty">先に「1 本願の入力・分析」で構成要件を作成してください。</div>' : ''}
    <textarea rows="2" data-bind="scope.note" placeholder="AIへの追加指示（任意）例: 用途の限定は最後の段階にまとめる／『事前判定』を中間段階として入れたい">${esc(sc?.note || '')}</textarea>
  </div>
  ${L.length ? `
  <div class="panel">
    <div class="toolbar"><h2 style="margin:0">図（スライド用）</h2><span class="sp"></span>
      <button class="btn" id="btnScopePng">画像で保存（図のみ）</button>
      <button class="btn" id="btnScopePngR">画像で保存（理由つき）</button>
      <button class="btn" id="btnScopeCopy">テキストをコピー</button></div>
    <p class="desc">水色＝狙いたい段階。下の「段階ごとの内容と理由」を編集すると図に反映されます。</p>
    <div class="sfig" id="scopeFig">${scopeFigHtml()}</div>
  </div>
  <div class="panel">
    <h2>出願の組み立て方</h2>
    <textarea rows="3" data-bind="scope.strategy">${esc(sc.strategy || '')}</textarea>
  </div>
  <div class="panel">
    <div class="toolbar"><h2 style="margin:0">段階ごとの内容と理由</h2><span class="sp"></span><button class="btn small" data-act="scopeAdd">＋ 段階を追加</button></div>
    ${L.map((l, i) => `<div class="slevel ${l.target ? 'target' : ''}">
      <div class="row" style="align-items:center">
        <input type="text" data-bind="scope.levels.${i}.label" value="${esc(l.label || '')}" style="width:110px;font-weight:700">
        <input type="text" data-bind="scope.levels.${i}.title" value="${esc(l.title || '')}" style="flex:1;min-width:220px" placeholder="権利範囲の名前">
        <label class="hint" style="display:flex;gap:4px;align-items:center"><input type="checkbox" data-scopetarget="${i}" ${l.target ? 'checked' : ''}>狙う</label>
        <button class="btn small ghost" data-act="scopeUp" data-i="${i}" title="上へ">↑</button>
        <button class="btn small ghost" data-act="scopeDown" data-i="${i}" title="下へ">↓</button>
        <button class="btn small ghost" data-act="scopeDel" data-i="${i}" title="削除">✕</button>
      </div>
      <input type="text" data-bind="scope.levels.${i}.desc" value="${esc(l.desc || '')}" style="width:100%;margin-top:6px" placeholder="〜する。（図に載る1文）">
      <dl class="kv">
        <dt>理由</dt><dd><textarea rows="3" data-bind="scope.levels.${i}.reason">${esc(l.reason || '')}</textarea></dd>
        <dt>関連文献</dt><dd><input type="text" data-scopeart="${i}" value="${esc((l.priorArt || []).join(', '))}" style="width:100%" placeholder="特開2020-123456, …"></dd>
        <dt>評価</dt><dd class="row" style="gap:16px;align-items:center">
          <span class="hint">抵触リスク</span>${sel(`scope.levels.${i}.risk`, l.risk || '中', ['高', '中', '低'])}
          <span class="hint">権利化の見込み</span>${sel(`scope.levels.${i}.chance`, l.chance || '中', ['高', '中', '低'])}
          <span class="hint">構成</span><input type="text" data-bind="scope.levels.${i}.elements" value="${esc(l.elements || '')}" style="width:160px"></dd>
        <dt>価値</dt><dd><input type="text" data-bind="scope.levels.${i}.value" value="${esc(l.value || '')}" style="width:100%"></dd>
        <dt>請求項の例</dt><dd><textarea rows="2" data-bind="scope.levels.${i}.claimDraft">${esc(l.claimDraft || '')}</textarea></dd>
      </dl></div>`).join('')}
    <p class="hint">AIの提案は要約等にもとづく参考情報です。請求項の最終的な書き方は、弁理士・知財担当と相談のうえ決めてください。</p>
  </div>` : ''}`;
}
function scopeText() {
  const L = S.scope?.levels || [];
  return `狙いたい権利範囲\n\n` + L.map((l, i) => `${l.target ? '★' : '・'}${l.label}：${l.title}${i === 0 ? '（最も広い権利範囲）' : i === L.length - 1 ? '（最も狭い権利範囲）' : ''}\n  ${l.desc}\n  理由：${l.reason || ''}\n  関連文献：${(l.priorArt || []).join('、') || 'なし'}／抵触リスク：${l.risk || ''}／権利化の見込み：${l.chance || ''}`).join('\n\n')
    + (S.scope?.strategy ? `\n\n出願の組み立て方：${S.scope.strategy}` : '');
}
// draw the figure on a canvas (slide-like, 16:9 width)
function wrapText(ctx, text, maxW) {
  const lines = []; let cur = '';
  for (const ch of String(text || '')) {
    if (ch === '\n') { lines.push(cur); cur = ''; continue; }
    if (ctx.measureText(cur + ch).width > maxW && cur) { lines.push(cur); cur = ch; } else cur += ch;
  }
  if (cur) lines.push(cur);
  return lines;
}
async function scopePng(withReasons) {
  const L = S.scope?.levels || [];
  const W = 1600, PAD = 64, BW = W - PAD * 2, IN = 26;
  const F = '"Hiragino Sans","Hiragino Kaku Gothic ProN","Noto Sans JP","Yu Gothic",sans-serif';
  const c = document.createElement('canvas'); const ctx = c.getContext('2d');
  const T = 34, D = 22, R = 19;
  // measure
  const layout = L.map((l, i) => {
    ctx.font = `500 ${D}px ${F}`; const dl = wrapText(ctx, l.desc, BW - IN * 2);
    let rl = [];
    if (withReasons) {
      ctx.font = `400 ${R}px ${F}`;
      rl = wrapText(ctx, '理由：' + (l.reason || ''), BW - IN * 2)
        .concat(wrapText(ctx, `関連文献：${(l.priorArt || []).join('、') || 'なし'}　抵触リスク：${l.risk || '-'}　権利化の見込み：${l.chance || '-'}`, BW - IN * 2));
    }
    const h = 22 + T + 8 + dl.length * (D + 8) + (rl.length ? 10 + rl.length * (R + 8) : 0) + 16;
    return { dl, rl, h };
  });
  const GAP = 26, TOP = 130;
  const H = Math.max(900, TOP + layout.reduce((s, x) => s + x.h + GAP, 0) + 40);
  c.width = W; c.height = H;
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = '#1769c2'; ctx.font = `700 52px ${F}`; ctx.textBaseline = 'top';
  ctx.fillText('狙いたい権利範囲', PAD, 44);
  ctx.fillStyle = '#1769c2'; ctx.fillRect(PAD, 112, BW, 3);
  let y = TOP + 10;
  L.forEach((l, i) => {
    const { dl, rl, h } = layout[i];
    const r = 14;
    ctx.beginPath(); ctx.roundRect ? ctx.roundRect(PAD, y, BW, h, r) : ctx.rect(PAD, y, BW, h);
    ctx.fillStyle = l.target ? '#cfe6fb' : '#ffffff'; ctx.fill();
    ctx.lineWidth = 3; ctx.strokeStyle = '#2a7bd1'; ctx.stroke();
    let yy = y + 20;
    ctx.fillStyle = '#111'; ctx.font = `500 ${T}px ${F}`;
    ctx.fillText(`${l.label || ''}${l.title ? '：' + l.title : ''}`, PAD + IN, yy);
    if (i === 0 || i === L.length - 1) {
      ctx.font = `400 20px ${F}`; ctx.fillStyle = '#777';
      const tag = i === 0 ? '最も広い権利範囲' : '最も狭い権利範囲';
      ctx.fillText(tag, PAD + BW - IN - ctx.measureText(tag).width, yy + 10);
    }
    yy += T + 8;
    ctx.fillStyle = '#111'; ctx.font = `500 ${D}px ${F}`;
    dl.forEach(t => { ctx.fillText(t, PAD + IN, yy); yy += D + 8; });
    if (rl.length) {
      yy += 10; ctx.fillStyle = '#4a5565'; ctx.font = `400 ${R}px ${F}`;
      rl.forEach(t => { ctx.fillText(t, PAD + IN, yy); yy += R + 8; });
    }
    y += h + GAP;
  });
  return await new Promise(res => c.toBlob(res, 'image/png'));
}

// ---------- 判断基準（Git に入れないローカルファイル） ----------
let guide = { supported: false, hasPdf: false, crit: null, error: '' };
async function loadGuide() {
  if (!NATIVE) return;
  try {
    const g = await nativeCall({ type: 'guideGet' });
    guide.supported = true; guide.hasPdf = !!g.hasPdf; guide.error = '';
    guide.crit = null;
    if (g.criteria) { try { guide.crit = JSON.parse(g.criteria); } catch (e) { guide.error = 'criteria.json を読めませんでした: ' + e.message; } }
  } catch (e) { guide.supported = false; }
  const b = $('#btnGuide'); if (b) b.classList.toggle('hidden', !guide.supported);
}
async function openGuidePdf(page) {
  try {
    const r = await nativeCall({ type: 'guideOpenPdf', page: page || 1 });
    if (r && r.url) window.open(r.url, '_blank');
  } catch (e) { toast(String(e?.message || e)); }
}
function rankMatrixHtml(c, hi) {
  const m = c && c.rankMatrix; if (!m) return '';
  return `<table class="rmx"><tr><th colspan="2" rowspan="2"></th><th colspan="${m.cols.length}">${esc(m.colsLabel)}</th></tr>
    <tr>${m.cols.map(x => `<th>${esc(x)}</th>`).join('')}</tr>
    ${m.rows.map((r, i) => `<tr>${i === 0 ? `<th rowspan="${m.rows.length}" class="vlab">${esc(m.rowsLabel)}</th>` : ''}<th>${esc(r)}</th>${m.table[i].map((v, j) => `<td class="rk rk${esc(v)} ${hi && hi[0] === i && hi[1] === j ? 'hit' : ''}">${esc(v)}</td>`).join('')}</tr>`).join('')}</table>`;
}
function pageBtns(pages) { return (pages || []).filter(Boolean).map(p => `<button class="btn small ghost" data-guidepage="${esc(p)}">p.${esc(p)}</button>`).join(''); }
function openGuideModal() {
  const c = guide.crit;
  const d = document.createElement('div');
  d.className = 'modal-bg';
  d.innerHTML = `<div class="modal" style="width:min(900px,96vw);max-height:86vh;overflow:auto">
    <div class="toolbar"><h2 style="margin:0">${esc(c?.title || '判断基準')}</h2><span class="sp"></span>
      ${guide.hasPdf ? '<button class="btn small" data-guidepage="1">PDFを開く</button>' : ''}
      <button class="btn small" id="guideImport">ファイルを読み込む</button>
      <button class="btn small ghost" id="guideClose">閉じる</button></div>
    ${c?.note ? `<p class="hint">${esc(c.note)}</p>` : ''}
    ${guide.error ? `<div class="banner">${esc(guide.error)}</div>` : ''}
    ${!c ? `<div class="empty">判断基準がまだありません。<br>「ファイルを読み込む」で <b>criteria.json</b>（と元のPDF）を選ぶか、リポジトリの <span class="mono">private/guidelines/</span> に置いてから <span class="mono">./build.sh install</span> し直してください。<br>どちらも Git には入りません。</div>` : `
      <h3>ランク（${esc(c.rankMatrix?.rowsLabel)} × ${esc(c.rankMatrix?.colsLabel)}）${pageBtns([c.rankMatrix?.page])}</h3>
      ${rankMatrixHtml(c)}
      <h3>${esc(c.rankMatrix?.colsLabel || '権利内容')}の評価項目</h3>
      ${(c.rightsItems || []).map(it => `<div class="gitem"><div class="toolbar" style="margin:0"><b>${esc(it.name)}</b><span class="hint">（${esc(it.max)}点満点）</span><span class="sp"></span>${pageBtns(it.pages)}</div><ul>${(it.guide || []).map(g => `<li>${esc(g)}</li>`).join('')}</ul></div>`).join('')}
      ${(c.penalties || []).map(p => `<div class="gitem"><b>${esc(p.name)}</b> <span class="hint">（${esc(p.points)}点）</span></div>`).join('')}
      ${c.rightsRankThresholds ? `<p class="hint">合計点→${esc(c.rankMatrix?.colsLabel || '権利内容')}ランク：A ${esc(c.rightsRankThresholds.A)}点以上／B ${esc(c.rightsRankThresholds.B)}点以上／C ${esc(c.rightsRankThresholds.C)}点以上／それ未満 D${c.rightsRankThresholds.provisional ? '（仮）' : ''}。${esc(c.rightsRankThresholds.note || '')}</p>` : ''}
      ${c.marketGuide ? `<h3>${esc(c.rankMatrix?.rowsLabel || '市場性')}の考え方</h3><ul>${(c.marketGuide.hints || []).map(h => `<li>${esc(h)}</li>`).join('')}</ul>${c.marketGuide.note ? `<p class="hint">${esc(c.marketGuide.note)}</p>` : ''}` : ''}
      ${c.proofApproaches ? `<h3>侵害立証のアプローチ（易→難）</h3><ol>${c.proofApproaches.map(a => `<li>${esc(a.method)}${a.note ? `<span class="hint">（${esc(a.note)}）</span>` : ''}</li>`).join('')}</ol>` : ''}
      ${c.lowObservability ? `<h3>監視性が低い特許の例</h3><table class="t"><tr><th>分野</th><th>例</th><th>立証（推認）のアプローチ</th></tr>${c.lowObservability.map(r => `<tr><td>${esc(r.field)}</td><td>${esc(r.example)}</td><td>${esc(r.approach)}</td></tr>`).join('')}</table>` : ''}
      ${c.principles ? `<h3>原則</h3><ul>${c.principles.map(x => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}`}
  </div>`;
  document.body.appendChild(d);
  d.addEventListener('click', async e => {
    const t = e.target;
    if (t === d || t.id === 'guideClose') d.remove();
    if (t.dataset.guidepage) openGuidePdf(+t.dataset.guidepage);
    if (t.id === 'guideImport') {
      try { await nativeCall({ type: 'guideImport' }); await loadGuide(); d.remove(); openGuideModal(); render(); toast('判断基準を読み込みました'); }
      catch (err) { toast(String(err?.message || err)); }
    }
  });
}

// ---------- 6. 知財評価（ランク・侵害立証容易性・改善案） ----------
const PROOF = ['容易', 'やや困難', '困難'];
function evalCalc(ev, c) {
  if (!ev || !c || !ev.scores) return null;
  const items = c.rightsItems || [];
  const sc = ev.scores || {};
  let total = 0;
  for (const it of items) total += Math.max(0, Math.min(+it.max, +(sc[it.key] ?? 0)));
  for (const p of c.penalties || []) if (ev.penalties?.[p.key]) total += +p.points;
  total = Math.round(total * 10) / 10;
  const th = c.rightsRankThresholds || {};
  const rights = total >= th.A ? 'A' : total >= th.B ? 'B' : total >= th.C ? 'C' : 'D';
  const m = c.rankMatrix;
  const mi = m ? m.rows.indexOf(ev.marketRank) : -1, ri = m ? m.cols.indexOf(rights) : -1;
  const rank = mi >= 0 && ri >= 0 ? m.table[mi][ri] : '';
  const max = items.reduce((a, it) => a + +it.max, 0);
  return { total, max, rights, rank, cell: [mi, ri] };
}
function promptEval(c) {
  const rel = S.patents.filter(p => ['ほぼ同じ', '部分的に関係あり'].includes(effLabel(p)))
    .sort((a, b) => (b.ai?.score || 0) - (a.ai?.score || 0)).slice(0, 20);
  const L = S.scope?.levels || [];
  const O = S.overall || {};
  const crit = { ...c }; delete crit.pdf;
  return `${ROLE}
社内の知財部門の判断基準（下の JSON）に従って、本願の特許としての価値を評価し、改善案を出してください。
「技術の良し悪し」ではなく「権利としての良し悪し（活用のしやすさ）」で評価すること。

## 判断基準（JSON）
${JSON.stringify(crit)}

## 本願
名称: ${S.project.title}
要旨: ${S.analysis.summary}
構成要件（請求項1相当）:
${S.analysis.elements.map(e => e.id + ': ' + e.text).join('\n')}
${L.length ? '\n## 検討中の権利範囲（★＝狙う段階）\n' + L.map(l => `${l.target ? '★' : '・'}${l.label}：${l.title} ／ ${l.desc}`).join('\n') : ''}

## 原稿（抜粋）
<<<
${(S.project.draftText || '（なし）').slice(0, 12000)}
>>>

## 先行技術調査の結果（全${S.patents.length}件中、関係のある文献）
${rel.map(p => `${p.pubNo}｜${p.title}｜${effLabel(p)}｜対比:${Object.entries(p.ai?.match || {}).map(([k, v]) => k + v).join(' ')}\n共通点: ${p.ai?.common || ''}\n差異: ${p.ai?.diff || ''}`).join('\n\n') || '（関係のある文献なし／未判定）'}
${O.novelty ? '\n## 本願にしかない特徴（調査の所見）\n' + [].concat(O.novelty).join('\n') : ''}
${S.evaluation?.note ? '\n## 利用者からの補足\n' + S.evaluation.note : ''}

## やること
1. 判断基準の rightsItems の各項目（key ごと）に点数を付ける（0〜max、0.5刻み）。理由も1〜2文。
2. ${c.rankMatrix?.rowsLabel || '市場性'}を A〜D で判定し、理由を書く（marketGuide を参考に）。
3. 構成要件ごとに侵害立証の容易性（容易／やや困難／困難）と、侵害をどう発見・立証するか（proofApproaches のどれで、具体的に何を見るか）を書く。請求項全体の立証容易性は「最も難しい構成要件」に合わせる。
4. 他社が回避するならどこを設計変更するか。
5. 改善案：既存特許（上の調査結果）との差を保ちつつ、ランクと侵害立証容易性を上げる具体策を 3〜5 個。立証困難な要件を外から確認できる表現に置き換える、上位概念化する、構成要件を減らす、従属請求項に回す、別の実施形態（実施主体の変更・機能配置の違い）を明細書に足す、など。参考にした既存特許の番号を basedOn に。改善後の請求項の例も。
6. 改善案をすべて反映した場合の見込みの点数。
${L.length ? '7. 権利範囲の各段階について、侵害立証の容易性と一言コメント。' : ''}

## 出力（JSON のみ）
{"scores":{"proof":0,"patentability":0,"breadth":0,"spec":0},"scoreReasons":{"proof":"…","patentability":"…","breadth":"…","spec":"…"},
"marketRank":"B","marketReason":"…",
"elements":[{"id":"A","proof":"容易","how":"…","reason":"…"}],
"proofOverall":"やや困難","proofReason":"…",
"designAround":["…"],
"improvements":[{"title":"…","detail":"…","basedOn":["特開…"],"effect":"どの項目がどう上がるか","claimDraft":"…"}],
"embodiments":["追加するとよい別の実施形態"],
"scoresAfter":{"proof":0,"patentability":0,"breadth":0,"spec":0},"afterComment":"…",
"levelEvals":[{"label":"レベル2","proof":"容易","comment":"…"}],
"summary":"総評（2〜3文）"}
scores のキーは判断基準の rightsItems の key に合わせること。`;
}
function viewEval() {
  const c = guide.crit, ev = S.evaluation;
  const calc = evalCalc(ev, c);
  const calcAfter = ev?.scoresAfter ? evalCalc({ ...ev, scores: ev.scoresAfter }, c) : null;
  const ready = S.analysis.elements.length;
  const items = c?.rightsItems || [];
  const pr = v => `<span class="pill ${v === '容易' ? 'none' : v === '困難' ? 'same' : 'part'}">${esc(v || '-')}</span>`;
  const list = a => (a || []).map(x => `<li>${esc(x)}</li>`).join('');
  if (!NATIVE || !guide.supported) return `<div class="panel"><h2>知財評価</h2><div class="empty">この機能はアプリ版（macOS / Linux）で使えます。</div></div>`;
  return `
  <div class="panel">
    <div class="toolbar"><h2 style="margin:0">知財評価（ランク・侵害立証容易性・改善案）</h2><span class="sp"></span>
      <button class="btn" data-act="guideOpen">判断基準を見る</button>
      <button class="btn primary" id="btnEval" ${aiAvailable && ready && c ? '' : 'disabled'}>${calc ? 'AIで評価し直す' : 'AIで評価する'}</button>
      <span class="status" id="stEval"></span></div>
    <p class="desc">知財の判断基準（ローカルにだけ置いたファイル）に従って、権利内容の点数・市場性・ランク、構成要件ごとの侵害立証の容易性、既存特許を踏まえた改善案を出します。①〜⑤が済んでいるほど評価が具体的になります。点数・市場性は手で直せて、ランクはすぐ再計算されます。</p>
    ${!c ? `<div class="banner">判断基準がまだ読み込まれていません。「判断基準を見る」→「ファイルを読み込む」で criteria.json（と元のPDF）を選んでください。</div>` : ''}
    ${!ready ? '<div class="empty">先に「1 本願の入力・分析」で構成要件を作成してください。</div>' : ''}
    <textarea rows="2" data-bind="evaluation.note" placeholder="AIへの補足（任意）例: 想定する事業はB2Bのクラウドサービス／出願前に学会発表の予定あり">${esc(ev?.note || '')}</textarea>
  </div>
  ${ev && c && calc ? `
  <div class="panel">
    <div class="evtop">
      <div class="bigrank rk${esc(calc.rank)}">${esc(calc.rank || '?')}<div>総合ランク</div></div>
      <div style="flex:1;min-width:280px">
        <div class="row" style="gap:18px;align-items:center">
          <div><span class="hint">${esc(c.rankMatrix?.colsLabel || '権利内容')}</span> <b class="rkt rk${esc(calc.rights)}">${esc(calc.rights)}</b> <span class="hint">（${calc.total} / ${calc.max}点${c.rightsRankThresholds?.provisional ? '・換算は仮' : ''}）</span></div>
          <div><span class="hint">${esc(c.rankMatrix?.rowsLabel || '市場性')}</span>
            <select data-evmarket>${(c.rankMatrix?.rows || []).map(r => `<option ${r === ev.marketRank ? 'selected' : ''}>${esc(r)}</option>`).join('')}</select></div>
          <div><span class="hint">侵害立証</span> ${pr(ev.proofOverall)}</div>
          ${calcAfter ? `<div><span class="hint">改善案を反映した見込み</span> <b class="rkt rk${esc(calcAfter.rank)}">${esc(calcAfter.rank)}</b> <span class="hint">（${calcAfter.total}点）</span></div>` : ''}
        </div>
        <p class="prose" style="margin:8px 0 0">${esc(ev.summary || '')}</p>
        <p class="hint">${esc(ev.marketReason || '')}</p>
      </div>
      <div>${rankMatrixHtml(c, calc.cell)}</div>
    </div>
    <h3>${esc(c.rankMatrix?.colsLabel || '権利内容')}の内訳</h3>
    <table class="t"><tr><th style="width:170px">項目</th><th style="width:120px">点数</th><th>理由</th><th style="width:110px">改善後の見込み</th><th style="width:60px"></th></tr>
      ${items.map(it => `<tr><td>${esc(it.name)}</td>
        <td><input type="number" step="0.5" min="0" max="${esc(it.max)}" data-evscore="${esc(it.key)}" value="${esc(ev.scores?.[it.key] ?? 0)}" style="width:70px"> / ${esc(it.max)}</td>
        <td>${esc(ev.scoreReasons?.[it.key] || '')}</td><td class="hint">${ev.scoresAfter?.[it.key] != null ? esc(ev.scoresAfter[it.key]) : ''}</td><td>${pageBtns((it.pages || []).slice(0, 1))}</td></tr>`).join('')}
      ${(c.penalties || []).map(p => `<tr><td>${esc(p.name)}</td><td colspan="4"><label class="hint" style="display:flex;gap:6px;align-items:center"><input type="checkbox" data-evpen="${esc(p.key)}" ${ev.penalties?.[p.key] ? 'checked' : ''}> あり（${esc(p.points)}点）</label></td></tr>`).join('')}
    </table>
  </div>
  <div class="panel">
    <h2>構成要件ごとの侵害立証容易性</h2>
    <p class="desc">請求項全体の立証容易性は「最も立証が難しい構成要件」で決まります。立証が難しい要件に、容易な要件を足しても容易にはなりません。</p>
    <table class="t"><tr><th style="width:40px"></th><th>構成要件</th><th style="width:110px">立証</th><th>どうやって発見・立証するか</th></tr>
      ${(ev.elements || []).map((e, i) => { const el = S.analysis.elements.find(x => x.id === e.id); return `<tr><td><b>${esc(e.id)}</b></td><td>${esc(el?.text || '')}</td>
        <td><select data-evproof="${i}">${PROOF.map(v => `<option ${v === e.proof ? 'selected' : ''}>${v}</option>`).join('')}</select></td>
        <td>${esc(e.how || '')}${e.reason ? `<div class="hint">${esc(e.reason)}</div>` : ''}</td></tr>`; }).join('')}
    </table>
    <p class="hint">${esc(ev.proofReason || '')}</p>
    ${ev.designAround?.length ? `<h3>他社が回避するとしたら</h3><ul>${list(ev.designAround)}</ul>` : ''}
    ${ev.levelEvals?.length ? `<h3>権利範囲の段階ごと</h3><table class="t"><tr><th style="width:120px">段階</th><th style="width:110px">立証</th><th>コメント</th></tr>${ev.levelEvals.map(l => `<tr><td>${esc(l.label)}</td><td>${pr(l.proof)}</td><td>${esc(l.comment || '')}</td></tr>`).join('')}</table>` : ''}
  </div>
  <div class="panel">
    <h2>改善案（既存特許を踏まえて）</h2>
    ${(ev.improvements || []).map((m, i) => `<div class="slevel"><b>${i + 1}. ${esc(m.title)}</b>
      <p style="margin:4px 0">${esc(m.detail)}</p>
      <dl class="kv"><dt>効果</dt><dd>${esc(m.effect || '')}</dd>
      ${m.basedOn?.length ? `<dt>参考にした特許</dt><dd class="mono">${esc(m.basedOn.join('、'))}</dd>` : ''}
      ${m.claimDraft ? `<dt>請求項の例</dt><dd>${esc(m.claimDraft)}</dd>` : ''}</dl></div>`).join('') || '<div class="empty">改善案はありません</div>'}
    ${ev.embodiments?.length ? `<h3>明細書に足すとよい別の実施形態</h3><ul>${list(ev.embodiments)}</ul>` : ''}
    ${ev.afterComment ? `<p class="hint">${esc(ev.afterComment)}</p>` : ''}
    <p class="hint">AIの評価は参考情報です。正式なランクは知財部門の評価で決まります。</p>
  </div>` : ''}`;
}
function evalReportRows() {
  const c = guide.crit, ev = S.evaluation, calc = evalCalc(ev, c);
  if (!ev || !c || !calc) return null;
  return { c, ev, calc };
}

// ---------- 7. report ----------
function reportData() {
  const P = S.project;
  const rows = S.queries.rows;
  const rel = S.patents.filter(p => ['ほぼ同じ', '部分的に関係あり'].includes(effLabel(p))).sort((a, b) => LABELS.indexOf(effLabel(a)) - LABELS.indexOf(effLabel(b)) || (b.ai?.score || 0) - (a.ai?.score || 0));
  const formulas = S.queries.formulas.filter(f => f.expr).map(f => f.expr).join(', ');
  const n = l => S.patents.filter(p => effLabel(p) === l).length;
  const defaultConclusion = !S.patents.length ? '' : n('ほぼ同じ') ? `上記の検索式でヒットした特許を調査した結果、本発明と類似する発明が${n('ほぼ同じ')}件見つかった。差異点を確認のうえ、請求項の補正等を検討する必要がある。`
    : `上記の検索式でヒットした特許${S.patents.length}件を調査した結果、本発明とほぼ同一の発明はなかった。部分的に関係する文献は${n('部分的に関係あり')}件であり、本願の特徴との差異は下表のとおりである。`;
  return { P, rows, rel, formulas, scope: S.scope?.levels || [], conclusion: S.project.conclusion || (S.overall && S.overall.conclusion) || defaultConclusion, n };
}
function fmtDate(d) { if (!d) return ''; const [y, m, dd] = d.split('-'); return `${y}年${+m}月${+dd}日`; }
function viewReport() {
  const R = reportData(), P = R.P;
  return `
  <div class="panel">
    <h2>報告書（特許検索結果）</h2>
    <p class="desc">これまでの社内様式（特許検索結果）に合わせた報告書を作成します。Word(.docx)で保存できます。</p>
    <div class="row">
      <div class="field"><label>報告日</label><input type="date" data-bind="project.reportDate" value="${esc(P.reportDate)}"></div>
      <div class="field"><label>検索日</label><input type="date" data-bind="project.searchDate" value="${esc(P.searchDate)}"></div>
      <div class="field"><label>所属</label><input type="text" data-bind="project.org" value="${esc(P.org)}"></div>
      <div class="field"><label>氏名</label><input type="text" data-bind="project.author" value="${esc(P.author)}"></div>
      <div class="field"><label>データベース</label><input type="text" data-bind="project.db" value="${esc(P.db)}"></div>
    </div>
    <h3>調査結果（結論）</h3>
    <textarea rows="3" id="repConclusion">${esc(R.conclusion)}</textarea>
    <div class="row" style="margin-top:10px">
      <button class="btn primary" id="btnDocx">Word(.docx)で保存</button>
      <button class="btn" id="btnCsv">判定一覧をCSVで保存</button>
      <button class="btn" id="btnMd">Markdownをコピー</button>
      <button class="btn ghost" data-act="refreshReport">プレビュー更新</button>
    </div>
  </div>
  <div class="report" id="repPreview">${reportHtml()}</div>`;
}
function reportHtml() {
  const R = reportData(), P = R.P;
  const concl = $('#repConclusion')?.value ?? R.conclusion;
  return `<h1>特許検索結果</h1>
  <p class="r">${esc(fmtDate(P.reportDate))}</p><p class="r">${esc(P.org)}</p><p class="r">${esc(P.author)}</p>
  <p>下記特許出願に関して、${esc(P.db || 'PLINES')}により特許検索を行った結果を報告する。</p>
  <p><b>1. 出願特許名</b><br>名称：「${esc(P.title)}」</p>
  <p><b>2. 検索日</b><br>${esc(fmtDate(P.searchDate))}</p>
  <p><b>3. 検索式</b><br>検索論理式：${esc(R.formulas)}</p>
  <table><tr><th>式</th><th>検索項目</th><th>キーワード</th><th>検索方式</th><th>近傍距離</th><th>ヒット件数</th></tr>
  ${R.rows.map(r => `<tr><td>${esc(r.no)}</td><td>${esc(r.item)}</td><td>${esc(r.keywords)}</td><td>${esc(r.method)}</td><td>${esc(r.near || '')}</td><td>${esc(r.hits || '')}</td></tr>`).join('')}</table>
  <p><b>4. 調査結果</b><br>${esc(concl)}</p>
  <p>確認文献数：${S.patents.length}件（ほぼ同じ ${R.n('ほぼ同じ')}件／部分的に関係あり ${R.n('部分的に関係あり')}件／関係なし ${R.n('関係なし')}件）</p>
  ${R.rel.length ? `<table><tr><th>文献番号</th><th>名称</th><th>判定</th><th>本願との差異</th></tr>
  ${R.rel.map(p => `<tr><td>${esc(p.pubNo)}</td><td>${esc(p.title)}</td><td>${esc(effLabel(p))}</td><td>${esc(p.ai?.diff || p.note || '')}</td></tr>`).join('')}</table>` : ''}
  ${R.scope.length ? `<p><b>5. 狙いたい権利範囲</b>（★＝狙いたい範囲）</p>
  <table><tr><th>段階</th><th>権利範囲</th><th>理由</th><th>関連文献</th><th>抵触リスク／見込み</th></tr>
  ${R.scope.map(l => `<tr><td>${l.target ? '★' : ''}${esc(l.label)}</td><td><b>${esc(l.title)}</b><br>${esc(l.desc)}</td><td>${esc(l.reason || '')}</td><td>${esc((l.priorArt || []).join('、'))}</td><td>${esc(l.risk || '')}／${esc(l.chance || '')}</td></tr>`).join('')}</table>
  ${S.scope.strategy ? `<p>出願の組み立て方：${esc(S.scope.strategy)}</p>` : ''}` : ''}
  ${(() => { const E = evalReportRows(); if (!E) return ''; const { c, ev, calc } = E; return `<p><b>${R.scope.length ? 6 : 5}. 知財評価（参考）</b><br>総合ランク：${esc(calc.rank)}（${esc(c.rankMatrix?.rowsLabel)} ${esc(ev.marketRank)} × ${esc(c.rankMatrix?.colsLabel)} ${esc(calc.rights)}：${calc.total}/${calc.max}点）／侵害立証：${esc(ev.proofOverall || '')}</p>
  <table><tr><th>項目</th><th>点数</th><th>理由</th></tr>${(c.rightsItems || []).map(it => `<tr><td>${esc(it.name)}</td><td>${esc(ev.scores?.[it.key] ?? 0)} / ${esc(it.max)}</td><td>${esc(ev.scoreReasons?.[it.key] || '')}</td></tr>`).join('')}</table>
  <table><tr><th>構成要件</th><th>立証</th><th>発見・立証の方法</th></tr>${(ev.elements || []).map(e => `<tr><td>${esc(e.id)}</td><td>${esc(e.proof)}</td><td>${esc(e.how || '')}</td></tr>`).join('')}</table>
  ${ev.improvements?.length ? `<p>改善案：</p><ol>${ev.improvements.map(m => `<li><b>${esc(m.title)}</b>：${esc(m.detail)}${m.basedOn?.length ? `（参考：${esc(m.basedOn.join('、'))}）` : ''}</li>`).join('')}</ol>` : ''}`; })()}`;
}
// --- docx builder (minimal OOXML) ---
function x(s) { return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }
function wRun(t, { b = false, sz = 21 } = {}) {
  return `<w:r><w:rPr><w:rFonts w:ascii="Century" w:hAnsi="Century" w:eastAsia="ＭＳ 明朝"/>${b ? '<w:b/>' : ''}<w:sz w:val="${sz}"/></w:rPr><w:t xml:space="preserve">${x(t)}</w:t></w:r>`;
}
function wP(t, o = {}) { return `<w:p><w:pPr>${o.align ? `<w:jc w:val="${o.align}"/>` : ''}${o.ind ? `<w:ind w:left="${o.ind}"/>` : ''}<w:spacing w:after="${o.after ?? 60}"/></w:pPr>${String(t).split('\n').map((l, i) => (i ? '<w:r><w:br/></w:r>' : '') + wRun(l, o)).join('')}</w:p>`; }
function wTable(head, rows, widths) {
  const cell = (t, w, b) => `<w:tc><w:tcPr><w:tcW w:w="${w}" w:type="dxa"/></w:tcPr>${wP(t, { b, sz: 18, after: 0 })}</w:tc>`;
  const brd = ['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map(k => `<w:${k} w:val="single" w:sz="4" w:space="0" w:color="808080"/>`).join('');
  return `<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/><w:tblBorders>${brd}</w:tblBorders></w:tblPr><w:tblGrid>${widths.map(w => `<w:gridCol w:w="${w}"/>`).join('')}</w:tblGrid>
  <w:tr>${head.map((h, i) => cell(h, widths[i], true)).join('')}</w:tr>${rows.map(r => `<w:tr>${r.map((c, i) => cell(c, widths[i])).join('')}</w:tr>`).join('')}</w:tbl>${wP('')}`;
}
async function buildDocx() {
  if (!window.JSZip) await loadLib('vendor/jszip.min.js', 'https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js');
  const R = reportData(), P = R.P, concl = $('#repConclusion')?.value ?? R.conclusion;
  let body = '';
  body += wP('特許検索結果', { align: 'center', b: true, sz: 32, after: 240 });
  body += wP(fmtDate(P.reportDate), { align: 'right' }) + wP(P.org, { align: 'right' }) + wP(P.author, { align: 'right', after: 240 });
  body += wP(`下記特許出願に関して、${P.db || 'PLINES'}により特許検索を行った結果を報告する。`, { after: 200 });
  body += wP('1. 出願特許名', { b: true }) + wP(`名称：「${P.title}」`, { ind: 420, after: 200 });
  body += wP('2. 検索日', { b: true }) + wP(fmtDate(P.searchDate), { ind: 420, after: 200 });
  body += wP('3. 検索式', { b: true }) + wP(`検索論理式：${R.formulas}`, { ind: 420 });
  body += wTable(['式', '検索項目', 'キーワード', '検索方式', '近傍距離', 'ヒット件数'], R.rows.map(r => [r.no, r.item, r.keywords, r.method, r.near || '', r.hits || '']), [500, 1700, 3200, 1500, 900, 1100]);
  body += wP('4. 調査結果', { b: true }) + wP(concl, { ind: 420, after: 120 });
  body += wP(`確認文献数：${S.patents.length}件（ほぼ同じ ${R.n('ほぼ同じ')}件／部分的に関係あり ${R.n('部分的に関係あり')}件／関係なし ${R.n('関係なし')}件）`, { ind: 420, after: 120 });
  if (R.rel.length) body += wTable(['文献番号', '名称', '判定', '本願との差異'], R.rel.map(p => [p.pubNo, p.title, effLabel(p), p.ai?.diff || p.note || '']), [1600, 2600, 1300, 3400]);
  if (R.scope.length) {
    body += wP('5. 狙いたい権利範囲（★＝狙いたい範囲）', { b: true });
    body += wTable(['段階', '権利範囲', '理由', '関連文献', 'リスク／見込み'],
      R.scope.map(l => [(l.target ? '★' : '') + (l.label || ''), `${l.title || ''}\n${l.desc || ''}`, l.reason || '', (l.priorArt || []).join('、'), `${l.risk || ''}／${l.chance || ''}`]),
      [1000, 2700, 3200, 1300, 900]);
    if (S.scope.strategy) body += wP('出願の組み立て方：' + S.scope.strategy, { ind: 420, after: 120 });
  }
  const E = evalReportRows();
  if (E) {
    const { c, ev, calc } = E;
    body += wP(`${R.scope.length ? 6 : 5}. 知財評価（参考）`, { b: true });
    body += wP(`総合ランク：${calc.rank}（${c.rankMatrix?.rowsLabel || ''} ${ev.marketRank} × ${c.rankMatrix?.colsLabel || ''} ${calc.rights}：${calc.total}/${calc.max}点）／侵害立証：${ev.proofOverall || ''}`, { ind: 420, after: 120 });
    body += wTable(['項目', '点数', '理由'], (c.rightsItems || []).map(it => [it.name, `${ev.scores?.[it.key] ?? 0} / ${it.max}`, ev.scoreReasons?.[it.key] || '']), [2000, 1200, 5900]);
    body += wTable(['構成要件', '立証', '発見・立証の方法'], (ev.elements || []).map(e => [e.id, e.proof || '', e.how || '']), [1000, 1200, 6900]);
    if (ev.improvements?.length) body += wP('改善案：\n' + ev.improvements.map((m, i) => `${i + 1}. ${m.title}：${m.detail}${m.basedOn?.length ? `（参考：${m.basedOn.join('、')}）` : ''}`).join('\n'), { ind: 420, after: 120 });
  }
  const doc = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1701" w:right="1304" w:bottom="1701" w:left="1304" w:header="851" w:footer="992" w:gutter="0"/></w:sectPr></w:body></w:document>`;
  const z = new JSZip();
  z.file('[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
  z.file('_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
  z.file('word/document.xml', doc);
  return await z.generateAsync({ type: 'blob' });
}
function csvOut() {
  const q = v => '"' + String(v ?? '').replace(/"/g, '""') + '"';
  const els = S.analysis.elements;
  const head = ['文献番号', '公知日', '出願人', '名称', 'IPC', '判定', 'AIスコア', ...els.map(e => '要件' + e.id), '共通点', '差異', 'メモ'];
  const rows = S.patents.map(p => [p.pubNo, p.date, p.applicant, p.title, p.ipc, effLabel(p), p.ai?.score ?? '', ...els.map(e => p.ai?.match?.[e.id] || ''), p.ai?.common || '', p.ai?.diff || '', p.note || '']);
  return '﻿' + [head, ...rows].map(r => r.map(q).join(',')).join('\r\n');
}
function mdOut() {
  const R = reportData(), P = R.P, concl = $('#repConclusion')?.value ?? R.conclusion;
  return `# 特許検索結果\n\n${fmtDate(P.reportDate)}　${P.org}　${P.author}\n\n## 1. 出願特許名\n「${P.title}」\n\n## 2. 検索日\n${fmtDate(P.searchDate)}\n\n## 3. 検索式\n検索論理式：${R.formulas}\n\n| 式 | 検索項目 | キーワード | 検索方式 | 近傍距離 | ヒット件数 |\n|---|---|---|---|---|---|\n${R.rows.map(r => `| ${r.no} | ${r.item} | ${r.keywords} | ${r.method} | ${r.near || ''} | ${r.hits || ''} |`).join('\n')}\n\n## 4. 調査結果\n${concl}\n\n${R.scope.length ? `## 5. 狙いたい権利範囲\n\n${scopeText().replace(/^狙いたい権利範囲\n\n/, '')}\n\n` : ''}${(() => { const E = evalReportRows(); if (!E) return ''; const { c, ev, calc } = E; return `## 知財評価（参考）\n総合ランク：${calc.rank}（${c.rankMatrix?.rowsLabel} ${ev.marketRank} × ${c.rankMatrix?.colsLabel} ${calc.rights}：${calc.total}/${calc.max}点）／侵害立証：${ev.proofOverall || ''}\n\n${(ev.improvements || []).map((m, i) => `${i + 1}. ${m.title}：${m.detail}`).join('\n')}\n\n`; })()}${R.rel.length ? `| 文献番号 | 名称 | 判定 | 本願との差異 |\n|---|---|---|---|\n${R.rel.map(p => `| ${p.pubNo} | ${p.title} | ${effLabel(p)} | ${(p.ai?.diff || p.note || '').replace(/\|/g, '/')} |`).join('\n')}` : ''}\n`;
}

// ================= events =================
document.addEventListener('input', e => {
  const t = e.target;
  if (t.dataset.bind) {
    if (t.dataset.bind.startsWith('overall.') && !S.overall) S.overall = {};
    if (t.dataset.bind.startsWith('scope.') && !S.scope) S.scope = { levels: [], strategy: '', note: '' };
    if (t.dataset.bind.startsWith('evaluation.') && !S.evaluation) S.evaluation = { note: '' };
    setPath(t.dataset.bind, t.value);
    if (t.dataset.bind === 'project.title') $('#projName').textContent = t.value ? '本願: ' + t.value : '';
  }
  if (t.dataset.terms !== undefined) { S.analysis.concepts[+t.dataset.terms].terms = t.value.split(/[,、，]\s*/).map(s => s.trim()).filter(Boolean); save(); }
  if (t.dataset.bind && t.dataset.bind.startsWith('scope.')) { const f = $('#scopeFig'); if (f) f.innerHTML = scopeFigHtml(); }
  if (t.dataset.evscore !== undefined) { S.evaluation.scores[t.dataset.evscore] = +t.value; save(); clearTimeout(t._t); t._t = setTimeout(() => { const y = scrollY; render(); scrollTo(0, y); }, 600); }
  if (t.dataset.scopeart !== undefined) { S.scope.levels[+t.dataset.scopeart].priorArt = t.value.split(/[,、，]\s*/).map(v => v.trim()).filter(Boolean); save(); }
  if (t.dataset.pnote) { const p = S.patents.find(x => x.id === t.dataset.pnote); if (p) { p.note = t.value; save(); } }
  if (t.id === 'fQ') { S.ui.q = t.value; save(); clearTimeout(t._t); t._t = setTimeout(() => { const pos = t.selectionStart; render(); const n = $('#fQ'); n.focus(); n.setSelectionRange(pos, pos); }, 350); }
});
document.addEventListener('change', async e => {
  const t = e.target;
  if (t.dataset.evmarket !== undefined) { S.evaluation.marketRank = t.value; save(); const y = scrollY; render(); scrollTo(0, y); return; }
  if (t.dataset.evpen !== undefined) { S.evaluation.penalties = { ...(S.evaluation.penalties || {}), [t.dataset.evpen]: t.checked }; save(); const y = scrollY; render(); scrollTo(0, y); return; }
  if (t.dataset.evproof !== undefined) { S.evaluation.elements[+t.dataset.evproof].proof = t.value; save(); return; }
  if (t.dataset.scopetarget !== undefined) { S.scope.levels[+t.dataset.scopetarget].target = t.checked; save(); render(); return; }
  if (t.dataset.bind && t.dataset.bind.startsWith('scope.')) { const f = $('#scopeFig'); if (f) f.innerHTML = scopeFigHtml(); }
  if (t.id === 'dbFormula') { S.ui.dbFormula = +t.value; save(); }
  if (t.id === 'fFilter') { S.ui.filter = t.value; save(); render(); }
  if (t.id === 'fSort') { S.ui.sort = t.value; save(); render(); }
  if (t.id === 'fileDocs') { await importFiles([...t.files]); }
  if (t.id === 'fileDraft' && t.files[0]) {
    const f = t.files[0]; const st = $('#stAnalyze');
    try {
      st.innerHTML = '<span class="spinner"></span> 読み込み中…';
      S.project.draftText = await readAnyText(f);
      S.project.draftName = f.name;
      if (!S.project.title) { const m = S.project.draftText.match(/【発明の名称】\s*([^\n]+)/); if (m) S.project.title = m[1].trim(); }
      save(); render();
    } catch (err) { st.textContent = '読み込めませんでした: ' + err.message; st.classList.add('err'); }
  }
  if (t.id === 'fileProj' && t.files[0]) {
    try { const d = JSON.parse(await readTextFile(t.files[0])); if (!d.project) throw new Error('形式が違います'); S = Object.assign(blankState(), d); save(); render(); toast('読み込みました'); }
    catch (err) { toast('読み込めませんでした: ' + err.message); }
    t.value = '';
  }
});
document.addEventListener('click', async e => {
  const t = e.target.closest('button,[data-toggle]'); if (!t) return;
  if (t.closest('#tabs')) { S.ui.tab = t.dataset.tab; save(); render(); window.scrollTo(0, 0); return; }
  if (t.dataset.goto) { S.ui.tab = t.dataset.goto; save(); render(); window.scrollTo(0, 0); return; }
  if (t.dataset.copy !== undefined) return copy(t.dataset.copy);
  if (t.dataset.guidepage && !t.closest('.modal-bg')) return openGuidePdf(+t.dataset.guidepage);
  if (t.dataset.copyrow !== undefined) return copy(S.queries.rows[+t.dataset.copyrow].keywords);
  if (t.dataset.toggle) { S.ui.open[t.dataset.toggle] = !S.ui.open[t.dataset.toggle]; save(); t.closest('.pcard').classList.toggle('open'); return; }
  if (t.dataset.setlabel !== undefined) { const p = S.patents.find(x => x.id === t.dataset.id); p.manualLabel = t.dataset.setlabel; save(); const y = scrollY; render(); scrollTo(0, y); return; }
  if (t.dataset.del) { S.patents = S.patents.filter(p => p.id !== t.dataset.del); save(); const y = scrollY; render(); scrollTo(0, y); return; }
  const act = t.dataset.act;
  if (act) {
    const i = +t.dataset.i;
    if (act === 'addElem') { const ids = S.analysis.elements.map(e => e.id); let c = 65; while (ids.includes(String.fromCharCode(c))) c++; S.analysis.elements.push({ id: String.fromCharCode(c), text: '' }); }
    if (act === 'delElem') S.analysis.elements.splice(i, 1);
    if (act === 'copyTerms') return copy((S.analysis.concepts[i].terms || []).join(' '));
    if (act === 'addRow') S.queries.rows.push({ no: S.queries.rows.length + 1, item: '要約＋請求＋発明名', keywords: '', method: '一致検索(OR)', near: '', purpose: '' });
    if (act === 'delRow') { S.queries.rows.splice(i, 1); }
    if (act === 'addFormula') S.queries.formulas.push({ name: '手動', expr: '', aim: '' });
    if (act === 'delFormula') S.queries.formulas.splice(i, 1);
    if (act === 'pasteDoc') { $('#pasteBox').classList.toggle('hidden'); return; }
    if (act === 'pasteAdd') {
      const r = { pubNo: $('#pPub').value.trim(), title: $('#pTitle').value.trim(), abstract: $('#pText').value.trim(), text: '' };
      if (!r.pubNo && !r.title && !r.abstract) return toast('内容を入力してください');
      addRecords([r], '手入力');
    }
    if (act === 'clearDocs') { if (!t.dataset.confirm) { t.dataset.confirm = 1; t.textContent = 'もう一度押すと全件削除'; return; } S.patents = []; }
    if (act.startsWith('db')) return dbHandle(act);
    if (act === 'guideOpen') { openGuideModal(); return; }
    if (act === 'scopeAdd') { if (!S.scope) S.scope = { levels: [], strategy: '', note: '' }; S.scope.levels.push({ label: 'レベル' + (S.scope.levels.length + 1), title: '', desc: '', reason: '', priorArt: [], risk: '中', chance: '中', target: false }); }
    if (act === 'scopeDel') S.scope.levels.splice(i, 1);
    if (act === 'scopeUp' && i > 0) { const L = S.scope.levels; [L[i - 1], L[i]] = [L[i], L[i - 1]]; }
    if (act === 'scopeDown' && i < S.scope.levels.length - 1) { const L = S.scope.levels; [L[i + 1], L[i]] = [L[i], L[i + 1]]; }
    if (act === 'refreshReport') { $('#repPreview').innerHTML = reportHtml(); return; }
    save(); render(); return;
  }
  switch (t.id) {
    case 'btnAnalyze': {
      if (!S.project.draftText.trim()) return toast('原稿を入力してください');
      const st = $('#stAnalyze'); t.disabled = true;
      try {
        const r = await askJSON(promptAnalyze(), st);
        S.analysis = { summary: r.summary || '', elements: r.elements || [], concepts: r.concepts || [], classifications: r.classifications || [], tips: r.tips || [] };
        S.queries.rows = (r.queries || []).map((q, i) => ({ no: q.no || i + 1, item: q.item, keywords: q.keywords, method: q.method || '一致検索(OR)', near: q.near || '', purpose: q.purpose || '', hits: '' }));
        S.queries.formulas = (r.formulas || []).map(f => ({ ...f, hits: '' }));
        S.queries.tips = r.tips || [];
        save(); render(); toast('分析しました。②に検索式も作成済みです');
      } catch (err) { st.textContent = errMsg(err); st.classList.add('err'); t.disabled = false; }
      break;
    }
    case 'btnLocalTerms': {
      const terms = localTerms(S.project.draftText + ' ' + S.project.title);
      if (!terms.length) return toast('原稿を入力してください');
      S.analysis.concepts = [{ name: '頻出語（自動抽出）', role: '補助', terms }, ...S.analysis.concepts.filter(c => c.name !== '頻出語（自動抽出）')];
      save(); render(); break;
    }
    case 'btnGenQuery': case 'btnRefine': {
      const st = t.id === 'btnGenQuery' ? $('#stQuery') : $('#stRefine'); t.disabled = true;
      try {
        if (t.id === 'btnGenQuery') {
          const r = await askJSON(promptAnalyze(), st);
          S.queries.rows = (r.queries || []).map((q, i) => ({ no: q.no || i + 1, item: q.item, keywords: q.keywords, method: q.method || '一致検索(OR)', near: q.near || '', purpose: q.purpose || '', hits: '' }));
          S.queries.formulas = (r.formulas || []).map(f => ({ ...f, hits: '' })); S.queries.tips = r.tips || [];
        } else {
          const r = await askJSON(promptRefine(S.queries.note), st);
          const oldHits = Object.fromEntries(S.queries.rows.map(x => [x.item + '|' + x.keywords + '|' + x.method, x.hits]));
          S.queries.rows = (r.queries || []).map((q, i) => ({ no: q.no || i + 1, item: q.item, keywords: q.keywords, method: q.method || '一致検索(OR)', near: q.near || '', purpose: q.purpose || '', hits: oldHits[q.item + '|' + q.keywords + '|' + q.method] || '' }));
          S.queries.formulas = (r.formulas || []).map(f => ({ ...f, hits: '' })); S.queries.tips = r.tips || [];
        }
        save(); render();
      } catch (err) { st.textContent = errMsg(err); st.classList.add('err'); t.disabled = false; }
      break;
    }
    case 'btnJudge': return runJudge(false);
    case 'btnJudgeAll': return runJudge(true);
    case 'btnStop': currentCtl?.abort(); break;
    case 'btnOverall': {
      const st = $('#stOverall'); t.disabled = true;
      try { S.overall = await askJSON(promptOverall(), st, 'complex'); S.project.conclusion = ''; save(); render(); }
      catch (err) { st.textContent = errMsg(err); st.classList.add('err'); t.disabled = false; }
      break;
    }
    case 'btnScope': {
      const st = $('#stScope'); t.disabled = true;
      try {
        const r = await askJSON(promptScope(), st, 'complex');
        const levels = (Array.isArray(r) ? r : r.levels || []).map(l => ({
          label: String(l.label || ''), title: String(l.title || ''), desc: String(l.desc || ''), elements: String(l.elements || ''),
          reason: String(l.reason || ''), priorArt: [].concat(l.priorArt || []).map(String), risk: ['高', '中', '低'].includes(l.risk) ? l.risk : '中',
          chance: ['高', '中', '低'].includes(l.chance) ? l.chance : '中', value: String(l.value || ''), claimDraft: String(l.claimDraft || ''), target: !!l.target,
        }));
        if (!levels.length) throw { code: 'invalid_json' };
        S.scope = { levels, strategy: String(r.strategy || ''), note: S.scope?.note || '' };
        save(); render();
      } catch (err) { st.textContent = errMsg(err); st.classList.add('err'); t.disabled = false; }
      break;
    }
    case 'btnScopePng': case 'btnScopePngR': {
      try { const blob = await scopePng(t.id === 'btnScopePngR'); await offerFile(t.id === 'btnScopePngR' ? '狙いたい権利範囲_理由つき.png' : '狙いたい権利範囲.png', blob, null); }
      catch (err) { toast('画像を作れませんでした: ' + (err.message || err)); }
      break;
    }
    case 'btnScopeCopy': copy(scopeText()); break;
    case 'btnGuide': openGuideModal(); break;
    case 'btnEval': {
      const st = $('#stEval'); t.disabled = true;
      try {
        const c = guide.crit;
        const r = await askJSON(promptEval(c), st, 'complex');
        const num = (v, max) => Math.max(0, Math.min(+max, Math.round((+v || 0) * 2) / 2));
        const keys = (c.rightsItems || []).map(it => [it.key, it.max]);
        const pick = o => Object.fromEntries(keys.map(([k, m]) => [k, num(o?.[k], m)]));
        S.evaluation = {
          note: S.evaluation?.note || '', penalties: S.evaluation?.penalties || {},
          scores: pick(r.scores), scoreReasons: r.scoreReasons || {},
          marketRank: (c.rankMatrix?.rows || []).includes(r.marketRank) ? r.marketRank : 'C', marketReason: String(r.marketReason || ''),
          elements: (r.elements || []).map(e => ({ id: String(e.id), proof: PROOF.includes(e.proof) ? e.proof : 'やや困難', how: String(e.how || ''), reason: String(e.reason || '') })),
          proofOverall: PROOF.includes(r.proofOverall) ? r.proofOverall : '', proofReason: String(r.proofReason || ''),
          designAround: [].concat(r.designAround || []).map(String),
          improvements: (r.improvements || []).map(m => ({ title: String(m.title || ''), detail: String(m.detail || ''), basedOn: [].concat(m.basedOn || []).map(String), effect: String(m.effect || ''), claimDraft: String(m.claimDraft || '') })),
          embodiments: [].concat(r.embodiments || []).map(String),
          scoresAfter: r.scoresAfter ? pick(r.scoresAfter) : null, afterComment: String(r.afterComment || ''),
          levelEvals: (r.levelEvals || []).map(l => ({ label: String(l.label || ''), proof: String(l.proof || ''), comment: String(l.comment || '') })),
          summary: String(r.summary || ''),
        };
        save(); render();
      } catch (err) { st.textContent = errMsg(err); st.classList.add('err'); t.disabled = false; }
      break;
    }
    case 'btnDocx': {
      try { const blob = await buildDocx(); await offerFile(`特許検索結果_${S.project.title || '本願'}.docx`.slice(0, 120), blob, null); }
      catch (err) { toast('作成できませんでした: ' + err.message); }
      break;
    }
    case 'btnCsv': { const c = csvOut(); await offerFile('文献振り分け結果.csv', c, c); break; }
    case 'btnMd': copy(mdOut()); break;
    case 'btnSaveProj': { const j = JSON.stringify(S, null, 1); await offerFile(`特許調査_${S.project.title || 'project'}.json`.slice(0, 120), j, j); break; }
    case 'btnNew': {
      if (!t.dataset.confirm) { t.dataset.confirm = 1; t.textContent = 'もう一度押すと初期化'; setTimeout(() => { t.textContent = '新規'; delete t.dataset.confirm; }, 3000); return; }
      S = blankState(); save(); render(); t.textContent = '新規'; delete t.dataset.confirm; break;
    }
  }
});
document.addEventListener('focusout', e => { if (e.target.id === 'repConclusion') { S.project.conclusion = e.target.value; save(); const pv = $('#repPreview'); if (pv) pv.innerHTML = reportHtml(); } });

// ================= native app: AI settings dialog =================
function openAISettings() {
  const st = nativeSettings || {};
  const m = st.models || {};
  const d = document.createElement('div');
  d.className = 'modal-bg';
  d.innerHTML = `<div class="modal">
    <h2>AI設定</h2>
    <p class="desc">AIの呼び出し方を選びます。</p>
    <label class="opt"><input type="radio" name="aimode" value="cli" ${st.mode !== 'api' ? 'checked' : ''}>
      <div><b>Claude Code（claude コマンド）</b><div class="hint">Mac に Claude Code がインストール・ログイン済みならそのまま使えます（ご自身の Claude プランの利用枠を使用）。<br>検出: <span class="mono">${esc(st.cliPath || '見つかりません')}</span></div>
      <input type="text" id="cliPath" placeholder="パスを手動指定（任意）例: /Users/you/.claude/local/claude" value="${esc(st.cliOverride || '')}" style="width:100%;margin-top:4px"></div></label>
    <label class="opt"><input type="radio" name="aimode" value="api" ${st.mode === 'api' ? 'checked' : ''}>
      <div><b>Anthropic APIキー</b><div class="hint">console.anthropic.com で発行したキー（従量課金）。キーはローカルに保存されます（macOS ではキーチェーン）。</div>
      <input type="password" id="apiKey" placeholder="${st.hasKey ? '保存済み（変更する場合のみ入力）' : 'sk-ant-...'}" style="width:100%;margin-top:4px">
      <div class="row" style="margin-top:6px">
        <div class="field"><label>速い（接続テスト等）</label><input type="text" id="mQuick" value="${esc(m.quick || '')}"></div>
        <div class="field"><label>標準（分析・振り分け）</label><input type="text" id="mDefault" value="${esc(m.default || '')}"></div>
        <div class="field"><label>高精度（総合所見）</label><input type="text" id="mComplex" value="${esc(m.complex || '')}"></div>
      </div></div></label>
    <div class="row" style="margin-top:14px;align-items:center">
      <button class="btn primary" id="aiSave">保存</button>
      <button class="btn" id="aiTest">接続テスト</button>
      ${st.hasKey ? '<button class="btn ghost" id="aiClearKey">APIキーを削除</button>' : ''}
      <span class="status" id="aiTestSt"></span><span style="flex:1"></span>
      <button class="btn ghost" id="aiClose">閉じる</button>
    </div></div>`;
  document.body.appendChild(d);
  const collect = () => ({
    type: 'setSettings', mode: d.querySelector('input[name=aimode]:checked').value,
    apiKey: d.querySelector('#apiKey').value, cliPath: d.querySelector('#cliPath').value,
    models: { quick: d.querySelector('#mQuick').value, default: d.querySelector('#mDefault').value, complex: d.querySelector('#mComplex').value },
  });
  d.addEventListener('click', async e => {
    const id = e.target.id;
    if (e.target === d || id === 'aiClose') d.remove();
    if (id === 'aiSave') { nativeSettings = await nativeCall(collect()); await initAI(); d.remove(); toast(aiAvailable ? 'AIを使えるようになりました' : '設定を保存しました（まだAIを使える状態ではありません）'); }
    if (id === 'aiClearKey') { nativeSettings = await nativeCall({ type: 'setSettings', clearKey: true }); await initAI(); d.remove(); }
    if (id === 'aiTest') {
      const t = d.querySelector('#aiTestSt');
      nativeSettings = await nativeCall(collect()); await initAI();
      if (!sample) { t.textContent = '設定が不足しています'; t.classList.add('err'); return; }
      t.innerHTML = '<span class="spinner"></span> 問い合わせ中…（Claude Code は初回に数十秒かかることがあります）';
      try { const r = await sample('「接続OK」とだけ返答してください。', { modelTier: 'quick' }); t.textContent = '成功: ' + r.text.trim().slice(0, 40); t.classList.remove('err'); }
      catch (err) { t.textContent = errMsg(err); t.classList.add('err'); }
    }
  });
}
if (NATIVE) {
  document.addEventListener('click', e => { if (e.target.id === 'btnAISettings') openAISettings(); });
  // keep dropped files from navigating the window away
  document.addEventListener('dragover', e => e.preventDefault());
  document.addEventListener('drop', e => e.preventDefault());
}
render();
