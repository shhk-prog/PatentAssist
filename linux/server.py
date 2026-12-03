#!/usr/bin/env python3
"""特許調査アシスタント — Linux 版ブリッジサーバ

macOS 版の Swift ネイティブ部分（app/Sources/main.swift）の代わりに、
ローカル HTTP サーバとして index.html を配信し、JS からの
window.webkit.messageHandlers.native.postMessage(...) を /api で受けます。
標準ライブラリのみで動きます（Python 3.8+）。
"""
import json
import os
import secrets
import shutil
import subprocess
import sys
import threading
import urllib.error
import urllib.request
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
WEB = ROOT / "build" / "linux-web"
DATA_DIR = Path(os.environ.get("XDG_DATA_HOME", Path.home() / ".local/share")) / "PatentAssist"
CONF_DIR = Path(os.environ.get("XDG_CONFIG_HOME", Path.home() / ".config")) / "patent-assist"
SETTINGS = CONF_DIR / "settings.json"
TOKEN = secrets.token_urlsafe(24)
DEFAULT_MODELS = {"quick": "claude-haiku-5-5", "default": "claude-sonnet-5-5", "complex": "claude-opus-5-5"}

DATA_DIR.mkdir(parents=True, exist_ok=True)
CONF_DIR.mkdir(parents=True, exist_ok=True)
os.chmod(CONF_DIR, 0o700)

_cancels = {}  # id -> callable

# 判断基準（Git に入れないファイル）: private/guidelines/ に置く
GUIDE_DIRS = [DATA_DIR / "guidelines", ROOT / "private" / "guidelines"]


def guide_file(name):
    for d in GUIDE_DIRS:
        f = d / name
        if f.is_file():
            return f
    return None


def guide_status():
    out = {"hasPdf": guide_file("guideline.pdf") is not None}
    c = guide_file("criteria.json")
    if c:
        out["criteria"] = c.read_text("utf-8")
    return out


# ---------------- settings ----------------
def load_settings():
    try:
        return json.loads(SETTINGS.read_text("utf-8"))
    except Exception:
        return {}


def store_settings(s):
    tmp = SETTINGS.with_suffix(".tmp")
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        json.dump(s, f, ensure_ascii=False, indent=1)
    os.replace(tmp, SETTINGS)


def model(s, tier):
    return (s.get("models") or {}).get(tier) or DEFAULT_MODELS.get(tier, DEFAULT_MODELS["default"])


def find_claude(s):
    ov = s.get("cliPath", "")
    if ov and os.access(ov, os.X_OK):
        return ov
    home = str(Path.home())
    for c in (f"{home}/.local/bin/claude", f"{home}/.claude/local/claude", "/usr/local/bin/claude", "/usr/bin/claude"):
        if os.access(c, os.X_OK):
            return c
    return shutil.which("claude") or ""


def settings_dict():
    s = load_settings()
    cli = find_claude(s)
    mode = s.get("mode", "cli")
    has_key = bool(s.get("apiKey"))
    return {"mode": mode, "cliPath": cli, "cliOverride": s.get("cliPath", ""), "hasKey": has_key,
            "ready": has_key if mode == "api" else bool(cli),
            "models": {t: model(s, t) for t in DEFAULT_MODELS}}


# ---------------- AI ----------------
def ask_cli(rid, prompt, tier):
    s = load_settings()
    cli = find_claude(s)
    if not cli:
        raise RuntimeError("claude コマンドが見つかりません。AI設定でパスを指定するか、APIキー方式に切り替えてください。")
    alias = {"quick": "haiku", "complex": "opus"}.get(tier, "sonnet")
    work = DATA_DIR / "cli-work"
    work.mkdir(exist_ok=True)
    p = subprocess.Popen([cli, "-p", "--output-format", "text", "--model", alias], cwd=work,
                         stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    state = {"cancelled": False}

    def cancel():
        state["cancelled"] = True
        p.terminate()
    _cancels[rid] = cancel
    try:
        out, err = p.communicate(prompt.encode("utf-8"), timeout=600)
    except subprocess.TimeoutExpired:
        p.kill()
        out, err = p.communicate()
    if state["cancelled"]:
        raise RuntimeError("cancelled")
    out_s, err_s = out.decode("utf-8", "replace"), err.decode("utf-8", "replace")
    if p.returncode == 0 and out_s.strip():
        return out_s
    raise RuntimeError(f"Claude Code エラー（終了コード {p.returncode}）: " + (err_s or out_s)[:600])


def ask_api(rid, prompt, tier):
    s = load_settings()
    key = s.get("apiKey")
    if not key:
        raise RuntimeError("APIキーが設定されていません（AI設定）")
    body = json.dumps({"model": model(s, tier), "max_tokens": 16000,
                       "messages": [{"role": "user", "content": prompt}]}).encode()
    req = urllib.request.Request("https://api.anthropic.com/v1/messages", data=body, method="POST", headers={
        "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json"})
    state = {"cancelled": False, "resp": None}

    def cancel():
        state["cancelled"] = True
        try:
            state["resp"] and state["resp"].close()
        except Exception:
            pass
    _cancels[rid] = cancel
    try:
        resp = urllib.request.urlopen(req, timeout=600)
        state["resp"] = resp
        status, raw = resp.status, resp.read()
    except urllib.error.HTTPError as e:
        status, raw = e.code, e.read()
    except Exception as e:
        raise RuntimeError("cancelled" if state["cancelled"] else f"通信エラー: {e}")
    if state["cancelled"]:
        raise RuntimeError("cancelled")
    try:
        obj = json.loads(raw)
    except Exception:
        raise RuntimeError(f"APIの応答を読めませんでした（HTTP {status}）")
    if status != 200:
        raise RuntimeError("APIエラー: " + ((obj.get("error") or {}).get("message") or f"HTTP {status}"))
    text = "".join(b.get("text", "") for b in obj.get("content", []) if b.get("type") == "text")
    if not text:
        raise RuntimeError("AIの応答が空でした")
    return text


# ---------------- message handling ----------------
def handle(msg):
    t = msg.get("type")
    if t == "getSettings":
        return settings_dict()
    if t == "setSettings":
        s = load_settings()
        if isinstance(msg.get("mode"), str):
            s["mode"] = msg["mode"]
        if msg.get("apiKey"):
            s["apiKey"] = msg["apiKey"].strip()
        if msg.get("clearKey") is True:
            s.pop("apiKey", None)
        if isinstance(msg.get("cliPath"), str):
            s["cliPath"] = msg["cliPath"].strip()
        if isinstance(msg.get("models"), dict):
            s.setdefault("models", {}).update({k: str(v).strip() for k, v in msg["models"].items()})
        store_settings(s)
        return settings_dict()
    if t == "ask":
        rid = msg.get("id") or secrets.token_hex(6)
        try:
            fn = ask_api if load_settings().get("mode") == "api" else ask_cli
            return fn(rid, msg.get("prompt") or "", msg.get("tier") or "default")
        finally:
            _cancels.pop(rid, None)
    if t == "guideGet":
        return guide_status()
    if t == "guideOpenPdf":
        if not guide_file("guideline.pdf"):
            raise RuntimeError("判断基準のPDFがありません（private/guidelines/guideline.pdf）")
        return {"url": f"/guide.pdf?t={TOKEN}#page={int(msg.get('page') or 1)}"}
    if t == "guideImport":
        raise RuntimeError("Linux版では、判断基準のファイル（criteria.json と guideline.pdf）を private/guidelines/ に置いてから、画面を再読み込みしてください。")
    if t == "cancel":
        c = _cancels.pop(msg.get("id"), None)
        if c:
            c()
        return True
    raise RuntimeError(f"unknown type {t}")


# 作業データ（分析結果・文献など）はサーバに置かず、利用者のブラウザの IndexedDB に保存する。
# 起動時に IndexedDB から読み込んでから画面のスクリプト（遅延させてある）を実行する。
# IndexedDB が使えない場合は app.js 標準の localStorage 保存にそのまま任せる。
BOOT_JS = r"""
(function(){
const IDB='patent-assist', OS='kv', KEY='state';
function idb(){return new Promise((res,rej)=>{const r=indexedDB.open(IDB,1);
  r.onupgradeneeded=()=>r.result.createObjectStore(OS);r.onsuccess=()=>res(r.result);r.onerror=()=>rej(r.error);});}
let dbp=null; const db=()=>(dbp=dbp||idb());
async function idbGet(){const d=await db();return new Promise((res,rej)=>{const q=d.transaction(OS).objectStore(OS).get(KEY);q.onsuccess=()=>res(q.result);q.onerror=()=>rej(q.error);});}
async function idbPut(v){const d=await db();return new Promise((res,rej)=>{const t=d.transaction(OS,'readwrite');t.objectStore(OS).put(v,KEY);t.oncomplete=()=>res(true);t.onerror=()=>rej(t.error);});}
window.__NATIVE__=true; window.__INITIAL_STATE__=null;
let warned=false;
async function post(msg){
  if(msg.type==='save'){try{await idbPut(msg.data);}catch(e){
    if(!warned){warned=true;alert('ブラウザに作業データを保存できませんでした（容量不足・プライベートモード等）。「プロジェクト保存」でファイルに書き出してください。\n'+e);}}
    return true;}
  if(msg.type==='copy'){try{await navigator.clipboard.writeText(msg.text);}catch(e){
    const a=document.createElement('textarea');a.value=msg.text;document.body.appendChild(a);a.select();document.execCommand('copy');a.remove();}return true;}
  if(msg.type==='saveFile'){const b=Uint8Array.from(atob(msg.b64),c=>c.charCodeAt(0));
    const u=URL.createObjectURL(new Blob([b]));const a=document.createElement('a');a.href=u;a.download=msg.filename;
    document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(u),10000);return 'saved';}
  const r=await fetch('/api',{method:'POST',headers:{'Content-Type':'application/json','X-Token':__T__},body:JSON.stringify(msg)});
  const j=await r.json();if(j.error)throw new Error(j.error);return j.result;}
window.webkit={messageHandlers:{native:{postMessage:post}}};
function start(){for(const el of document.querySelectorAll('script[type="text/x-pa-deferred"]')){
  const s=document.createElement('script');s.textContent=el.textContent;el.replaceWith(s);}}
const ready=new Promise(r=>document.readyState==='loading'?document.addEventListener('DOMContentLoaded',r):r());
(async()=>{
  try{const v=await idbGet();if(v){window.__INITIAL_STATE__=JSON.parse(v);}}catch(e){console.warn('IndexedDB 読込失敗',e);}
  try{navigator.storage&&navigator.storage.persist&&navigator.storage.persist();}catch(e){}
  await ready; start();
})();
})();
"""


def boot_script():
    return "<script>" + BOOT_JS.replace("__T__", json.dumps(TOKEN)) + "</script>"


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def _send(self, code, body, ctype):
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _host_ok(self):
        # DNS rebinding 対策: localhost 以外の Host は拒否
        return (self.headers.get("Host") or "").split(":")[0] in ("127.0.0.1", "localhost")

    def do_GET(self):
        if not self._host_ok():
            return self._send(403, b"forbidden", "text/plain")
        path = self.path.split("?")[0]
        if path in ("/", "/index.html"):
            html = (WEB / "index.html").read_text("utf-8")
            # 画面のスクリプトは IndexedDB の読込後に実行するため遅延させる
            html = html.replace("<script>", '<script type="text/x-pa-deferred">')
            i = html.find("<head>")
            i = i + len("<head>") if i >= 0 else 0
            html = html[:i] + boot_script() + html[i:]
            return self._send(200, html.encode("utf-8"), "text/html; charset=utf-8")
        if path == "/guide.pdf":
            q = self.path.split("?", 1)[1] if "?" in self.path else ""
            f = guide_file("guideline.pdf")
            if f and ("t=" + TOKEN) in q.split("&"):
                return self._send(200, f.read_bytes(), "application/pdf")
            return self._send(403, b"forbidden", "text/plain")
        if path.startswith("/vendor/") and "/.." not in path:
            f = WEB / path.lstrip("/")
            if f.is_file():
                return self._send(200, f.read_bytes(), "application/javascript")
        self._send(404, b"not found", "text/plain")

    def do_POST(self):
        if not self._host_ok() or self.path != "/api" or self.headers.get("X-Token") != TOKEN:
            return self._send(403, b"forbidden", "text/plain")
        try:
            msg = json.loads(self.rfile.read(int(self.headers.get("Content-Length") or 0)))
            out = {"result": handle(msg)}
        except Exception as e:
            out = {"error": str(e)}
        self._send(200, json.dumps(out, ensure_ascii=False).encode("utf-8"), "application/json")


def main():
    port = int(os.environ.get("PATENT_ASSIST_PORT", "8765"))
    if not (WEB / "index.html").exists():
        sys.exit("build/linux-web/index.html がありません。先に ./linux/run.sh を使ってください。")
    srv = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    url = f"http://127.0.0.1:{port}/"
    print(f"✅ 特許調査アシスタント: {url}  （終了は Ctrl+C）", flush=True)
    if os.environ.get("PATENT_ASSIST_NO_BROWSER") != "1":
        threading.Timer(0.5, lambda: webbrowser.open(url)).start()
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        print("\n終了しました")


if __name__ == "__main__":
    main()
