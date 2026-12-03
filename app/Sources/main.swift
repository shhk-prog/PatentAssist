// 特許調査アシスタント — macOS app (WKWebView + native bridge)
import Cocoa
import WebKit
import Security
import PDFKit

// MARK: - Keychain

enum Keychain {
    static let service = "jp.local.patentassist"
    static func get(_ account: String) -> String? {
        let q: [String: Any] = [kSecClass as String: kSecClassGenericPassword,
                                kSecAttrService as String: service,
                                kSecAttrAccount as String: account,
                                kSecReturnData as String: true,
                                kSecMatchLimit as String: kSecMatchLimitOne]
        var out: AnyObject?
        guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let d = out as? Data else { return nil }
        return String(data: d, encoding: .utf8)
    }
    static func set(_ account: String, _ value: String?) {
        let base: [String: Any] = [kSecClass as String: kSecClassGenericPassword,
                                   kSecAttrService as String: service,
                                   kSecAttrAccount as String: account]
        SecItemDelete(base as CFDictionary)
        guard let v = value, !v.isEmpty else { return }
        var add = base
        add[kSecValueData as String] = v.data(using: .utf8)!
        SecItemAdd(add as CFDictionary, nil)
    }
}

// MARK: - Settings

enum Settings {
    static let d = UserDefaults.standard
    static var mode: String { get { d.string(forKey: "aiMode") ?? "cli" } set { d.set(newValue, forKey: "aiMode") } }
    static var cliOverride: String { get { d.string(forKey: "cliPath") ?? "" } set { d.set(newValue, forKey: "cliPath") } }
    static func model(_ tier: String) -> String {
        if let m = d.string(forKey: "model_" + tier), !m.isEmpty { return m }
        switch tier { case "quick": return "claude-haiku-5-5"; case "complex": return "claude-opus-5-5"; default: return "claude-sonnet-5-5" }
    }
    static func setModel(_ tier: String, _ v: String) { d.set(v, forKey: "model_" + tier) }
    static var apiKey: String? { Keychain.get("anthropic-api-key") }
    static var dbURL: String { get { d.string(forKey: "dbURL") ?? "" } set { d.set(newValue, forKey: "dbURL") } }
    static var dbName: String { get { d.string(forKey: "dbName") ?? "特許DB" } set { d.set(newValue, forKey: "dbName") } }
}

// MARK: - helpers

func shellQuote(_ s: String) -> String { "'" + s.replacingOccurrences(of: "'", with: "'\\''") + "'" }

func runShell(_ cmd: String) -> String {
    let p = Process()
    p.executableURL = URL(fileURLWithPath: "/bin/zsh")
    p.arguments = ["-lc", cmd]
    let out = Pipe(); p.standardOutput = out; p.standardError = Pipe()
    do { try p.run() } catch { return "" }
    let data = out.fileHandleForReading.readDataToEndOfFile()
    p.waitUntilExit()
    return String(data: data, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
}

func findClaudeCLI() -> String {
    let fm = FileManager.default
    let ov = Settings.cliOverride
    if !ov.isEmpty, fm.isExecutableFile(atPath: ov) { return ov }
    let home = NSHomeDirectory()
    for c in ["\(home)/.claude/local/claude", "\(home)/.local/bin/claude", "/opt/homebrew/bin/claude", "/usr/local/bin/claude"] where fm.isExecutableFile(atPath: c) { return c }
    let found = runShell("command -v claude").components(separatedBy: "\n").last ?? ""
    return found.hasPrefix("/") ? found : ""
}

// MARK: - Native bridge

final class Bridge: NSObject, WKScriptMessageHandlerWithReply {
    weak var window: NSWindow?
    var db: DBController?
    var cancels: [String: () -> Void] = [:]
    var cliPathCache: String?
    static var supportDir: URL = {
        let u = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("PatentAssist", isDirectory: true)
        try? FileManager.default.createDirectory(at: u, withIntermediateDirectories: true)
        return u
    }()
    static var stateURL: URL { supportDir.appendingPathComponent("state.json") }

    func userContentController(_ uc: WKUserContentController, didReceive message: WKScriptMessage, replyHandler: @escaping (Any?, String?) -> Void) {
        guard let body = message.body as? [String: Any], let type = body["type"] as? String else { replyHandler(nil, "bad message"); return }
        switch type {
        case "save":
            let s = body["data"] as? String ?? ""
            DispatchQueue.global(qos: .utility).async {
                let tmp = Bridge.supportDir.appendingPathComponent("state.tmp")
                do {
                    try s.data(using: .utf8)!.write(to: tmp)
                    _ = try? FileManager.default.removeItem(at: Bridge.stateURL)
                    try FileManager.default.moveItem(at: tmp, to: Bridge.stateURL)
                } catch { NSLog("save failed: \(error)") }
            }
            replyHandler(true, nil)
        case "getSettings":
            replyHandler(settingsDict(refresh: body["refresh"] as? Bool ?? false), nil)
        case "setSettings":
            if let m = body["mode"] as? String { Settings.mode = m }
            if let k = body["apiKey"] as? String, !k.isEmpty { Keychain.set("anthropic-api-key", k.trimmingCharacters(in: .whitespacesAndNewlines)) }
            if body["clearKey"] as? Bool == true { Keychain.set("anthropic-api-key", nil) }
            if let c = body["cliPath"] as? String { Settings.cliOverride = c.trimmingCharacters(in: .whitespaces) }
            if let ms = body["models"] as? [String: String] { for (k, v) in ms { Settings.setModel(k, v.trimmingCharacters(in: .whitespaces)) } }
            if let u = body["dbURL"] as? String { Settings.dbURL = u.trimmingCharacters(in: .whitespacesAndNewlines) }
            if let n = body["dbName"] as? String, !n.isEmpty { Settings.dbName = n }
            replyHandler(settingsDict(refresh: body["mode"] != nil || body["cliPath"] != nil), nil)
        case "guideGet":
            replyHandler(Guidelines.status(), nil)
        case "guideOpenPdf":
            if Guidelines.openPDF(page: body["page"] as? Int ?? 1) { replyHandler(true, nil) }
            else { replyHandler(nil, "判断基準のPDFがありません") }
        case "guideImport":
            Guidelines.importFiles(window: window) { replyHandler(Guidelines.status(), nil) }
        case "dbOpen":
            let url = (body["url"] as? String) ?? Settings.dbURL
            guard let db = db, let u = URL(string: url), u.scheme?.hasPrefix("http") == true else { replyHandler(nil, "接続先URLを設定してください"); return }
            db.open(u, reload: body["reload"] as? Bool ?? false)
            replyHandler(true, nil)
        case "dbRun":
            guard let db = db else { replyHandler(nil, "not ready"); return }
            guard db.isOpen else { replyHandler(nil, "先に「開く・ログイン」でDBの画面を開いてください"); return }
            db.run(action: body["action"] as? String ?? "status", payload: body["payload"] as? String ?? "{}") { result, err in replyHandler(result, err) }
        case "ask":
            let id = body["id"] as? String ?? UUID().uuidString
            let prompt = body["prompt"] as? String ?? ""
            let tier = body["tier"] as? String ?? "default"
            let done: (String?, String?) -> Void = { [weak self] text, err in
                DispatchQueue.main.async { self?.cancels[id] = nil; replyHandler(text, err) }
            }
            if Settings.mode == "api" { askAPI(id: id, prompt: prompt, tier: tier, done: done) }
            else { askCLI(id: id, prompt: prompt, tier: tier, done: done) }
        case "cancel":
            if let id = body["id"] as? String { cancels[id]?(); cancels[id] = nil }
            replyHandler(true, nil)
        case "saveFile":
            saveFile(name: body["filename"] as? String ?? "file", b64: body["b64"] as? String ?? "", reply: replyHandler)
        case "copy":
            NSPasteboard.general.clearContents()
            NSPasteboard.general.setString(body["text"] as? String ?? "", forType: .string)
            replyHandler(true, nil)
        default:
            replyHandler(nil, "unknown type \(type)")
        }
    }

    func settingsDict(refresh: Bool) -> [String: Any] {
        if refresh || cliPathCache == nil { cliPathCache = findClaudeCLI() }
        let cli = cliPathCache ?? ""
        let hasKey = (Settings.apiKey ?? "").isEmpty == false
        let mode = Settings.mode
        return ["mode": mode, "cliPath": cli, "cliOverride": Settings.cliOverride, "hasKey": hasKey,
                "dbURL": Settings.dbURL, "dbName": Settings.dbName, "dbSupported": true,
                "ready": mode == "api" ? hasKey : !cli.isEmpty,
                "models": ["quick": Settings.model("quick"), "default": Settings.model("default"), "complex": Settings.model("complex")]]
    }

    // --- Claude Code CLI (uses the user's own Claude login) ---
    func askCLI(id: String, prompt: String, tier: String, done: @escaping (String?, String?) -> Void) {
        let cli = cliPathCache ?? findClaudeCLI()
        guard !cli.isEmpty else { done(nil, "claude コマンドが見つかりません。AI設定でパスを指定するか、APIキー方式に切り替えてください。"); return }
        let alias = tier == "quick" ? "haiku" : tier == "complex" ? "opus" : "sonnet"
        let work = Bridge.supportDir.appendingPathComponent("cli-work", isDirectory: true)
        try? FileManager.default.createDirectory(at: work, withIntermediateDirectories: true)
        let p = Process()
        p.executableURL = URL(fileURLWithPath: "/bin/zsh")
        p.arguments = ["-lc", "\(shellQuote(cli)) -p --output-format text --model \(alias)"]
        p.currentDirectoryURL = work
        let inP = Pipe(), outP = Pipe(), errP = Pipe()
        p.standardInput = inP; p.standardOutput = outP; p.standardError = errP
        var outData = Data(), errData = Data()
        let group = DispatchGroup()
        var cancelled = false
        cancels[id] = { cancelled = true; if p.isRunning { p.terminate() } }
        do { try p.run() } catch { done(nil, "claude コマンドを起動できません: \(error.localizedDescription)"); return }
        group.enter(); DispatchQueue.global().async { outData = outP.fileHandleForReading.readDataToEndOfFile(); group.leave() }
        group.enter(); DispatchQueue.global().async { errData = errP.fileHandleForReading.readDataToEndOfFile(); group.leave() }
        DispatchQueue.global().async {
            inP.fileHandleForWriting.write(prompt.data(using: .utf8)!)
            try? inP.fileHandleForWriting.close()
        }
        // safety timeout: 10 minutes
        DispatchQueue.global().asyncAfter(deadline: .now() + 600) { if p.isRunning { p.terminate() } }
        DispatchQueue.global().async {
            p.waitUntilExit(); group.wait()
            if cancelled { done(nil, "cancelled"); return }
            let out = String(data: outData, encoding: .utf8) ?? ""
            let err = String(data: errData, encoding: .utf8) ?? ""
            if p.terminationStatus == 0, !out.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { done(out, nil) }
            else { done(nil, "Claude Code エラー（終了コード \(p.terminationStatus)）: " + String((err.isEmpty ? out : err).prefix(600))) }
        }
    }

    // --- Anthropic API (API key) ---
    func askAPI(id: String, prompt: String, tier: String, done: @escaping (String?, String?) -> Void) {
        guard let key = Settings.apiKey, !key.isEmpty else { done(nil, "APIキーが設定されていません（AI設定）"); return }
        var req = URLRequest(url: URL(string: "https://api.anthropic.com/v1/messages")!)
        req.httpMethod = "POST"
        req.timeoutInterval = 600
        req.setValue(key, forHTTPHeaderField: "x-api-key")
        req.setValue("2023-06-01", forHTTPHeaderField: "anthropic-version")
        req.setValue("application/json", forHTTPHeaderField: "content-type")
        let payload: [String: Any] = ["model": Settings.model(tier), "max_tokens": 16000,
                                      "messages": [["role": "user", "content": prompt]]]
        req.httpBody = try? JSONSerialization.data(withJSONObject: payload)
        let task = URLSession.shared.dataTask(with: req) { data, resp, error in
            if let e = error as NSError? {
                done(nil, e.code == NSURLErrorCancelled ? "cancelled" : "通信エラー: \(e.localizedDescription)"); return
            }
            let status = (resp as? HTTPURLResponse)?.statusCode ?? 0
            guard let data = data, let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
                done(nil, "APIの応答を読めませんでした（HTTP \(status)）"); return
            }
            if status != 200 {
                let msg = (obj["error"] as? [String: Any])?["message"] as? String ?? "HTTP \(status)"
                done(nil, "APIエラー: \(msg)"); return
            }
            let blocks = obj["content"] as? [[String: Any]] ?? []
            let text = blocks.compactMap { $0["type"] as? String == "text" ? $0["text"] as? String : nil }.joined()
            text.isEmpty ? done(nil, "AIの応答が空でした") : done(text, nil)
        }
        cancels[id] = { task.cancel() }
        task.resume()
    }

    func saveFile(name: String, b64: String, reply: @escaping (Any?, String?) -> Void) {
        guard let data = Data(base64Encoded: b64) else { reply(nil, "bad data"); return }
        let panel = NSSavePanel()
        panel.nameFieldStringValue = name
        panel.canCreateDirectories = true
        let handler: (NSApplication.ModalResponse) -> Void = { r in
            guard r == .OK, let url = panel.url else { reply("declined", nil); return }
            do { try data.write(to: url); reply("saved", nil) } catch { reply(nil, "保存できませんでした: \(error.localizedDescription)") }
        }
        if let w = window { panel.beginSheetModal(for: w, completionHandler: handler) } else { handler(panel.runModal()) }
    }
}

// MARK: - Web view delegates

final class WebDelegate: NSObject, WKNavigationDelegate, WKUIDelegate {
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = action.request.url else { decisionHandler(.cancel); return }
        if url.isFileURL && action.navigationType != .linkActivated && action.targetFrame?.isMainFrame == true && url.lastPathComponent == "index.html" {
            decisionHandler(.allow); return
        }
        if url.scheme == "about" || url.scheme == "blob" || url.scheme == "data" { decisionHandler(.allow); return }
        if url.scheme == "https" || url.scheme == "http" || url.scheme == "mailto" { NSWorkspace.shared.open(url) }
        decisionHandler(.cancel) // never navigate away (e.g. dropped files)
    }
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = action.request.url, url.scheme?.hasPrefix("http") == true { NSWorkspace.shared.open(url) }
        return nil
    }
    // <input type="file">
    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        let panel = NSOpenPanel()
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        panel.canChooseDirectories = false
        panel.canChooseFiles = true
        if let w = webView.window { panel.beginSheetModal(for: w) { r in completionHandler(r == .OK ? panel.urls : nil) } }
        else { completionHandler(panel.runModal() == .OK ? panel.urls : nil) }
    }
    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
        let a = NSAlert(); a.messageText = message; a.runModal(); completionHandler()
    }
}

// MARK: - Local (non-git) judging criteria: criteria.json + guideline.pdf

enum Guidelines {
    static var userDir: URL {
        let u = Bridge.supportDir.appendingPathComponent("guidelines", isDirectory: true)
        try? FileManager.default.createDirectory(at: u, withIntermediateDirectories: true)
        return u
    }
    static var bundleDir: URL? { Bundle.main.resourceURL?.appendingPathComponent("guidelines", isDirectory: true) }
    /// user-imported files win over the ones bundled at build time (from private/guidelines)
    static func find(_ name: String) -> URL? {
        for d in [userDir, bundleDir].compactMap({ $0 }) {
            let u = d.appendingPathComponent(name)
            if FileManager.default.fileExists(atPath: u.path) { return u }
        }
        return nil
    }
    static func status() -> [String: Any] {
        var out: [String: Any] = ["hasPdf": find("guideline.pdf") != nil]
        if let u = find("criteria.json"), let s = try? String(contentsOf: u, encoding: .utf8) { out["criteria"] = s }
        return out
    }
    static var pdfWindow: NSWindow?
    static var pdfView: PDFView?
    static func openPDF(page: Int) -> Bool {
        guard let u = find("guideline.pdf"), let doc = PDFDocument(url: u) else { return false }
        if pdfWindow == nil {
            let v = PDFView(); v.autoScales = true; v.displayMode = .singlePageContinuous
            let w = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 980, height: 720),
                             styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
            w.title = "判断基準"; w.contentView = v; w.isReleasedWhenClosed = false
            w.setFrameAutosaveName("GuideWindow"); if w.frame.origin == .zero { w.center() }
            pdfWindow = w; pdfView = v
        }
        if pdfView?.document?.documentURL != u { pdfView?.document = doc }
        if let pg = pdfView?.document?.page(at: max(0, page - 1)) { pdfView?.go(to: pg) }
        pdfWindow?.makeKeyAndOrderFront(nil)
        return true
    }
    static func importFiles(window: NSWindow?, done: @escaping () -> Void) {
        let p = NSOpenPanel()
        p.allowsMultipleSelection = true; p.canChooseDirectories = false
        p.allowedFileTypes = ["pdf", "json"]
        p.message = "判断基準のPDF（研修資料など）と criteria.json を選んでください"
        let handle: (NSApplication.ModalResponse) -> Void = { r in
            if r == .OK {
                for u in p.urls {
                    let name = u.pathExtension.lowercased() == "pdf" ? "guideline.pdf" : "criteria.json"
                    let dst = userDir.appendingPathComponent(name)
                    try? FileManager.default.removeItem(at: dst)
                    try? FileManager.default.copyItem(at: u, to: dst)
                }
            }
            done()
        }
        if let w = window { p.beginSheetModal(for: w, completionHandler: handle) } else { handle(p.runModal()) }
    }
}

// MARK: - Patent DB window (Shareresearch-like search site), automated by princess-agent.js

final class DBController: NSObject, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate, NSWindowDelegate {
    var window: NSWindow?
    var webView: WKWebView?
    var popups: [(NSWindow, WKWebView)] = []
    let agentSource: String
    let onFile: (String, Data) -> Void
    var destinations: [ObjectIdentifier: URL] = [:]
    lazy var config: WKWebViewConfiguration = {
        let c = WKWebViewConfiguration()
        c.websiteDataStore = .default()   // keep the login session (cookies)
        c.preferences.javaScriptCanOpenWindowsAutomatically = true
        c.preferences.setValue(true, forKey: "developerExtrasEnabled")
        return c
    }()

    init(agentSource: String, onFile: @escaping (String, Data) -> Void) {
        self.agentSource = agentSource; self.onFile = onFile
    }
    var isOpen: Bool { window != nil && webView != nil }

    func open(_ url: URL, reload: Bool) {
        if window == nil {
            let wv = WKWebView(frame: .zero, configuration: config)
            wv.navigationDelegate = self; wv.uiDelegate = self
            if #available(macOS 13.3, *) { wv.isInspectable = true }
            let w = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1280, height: 860),
                             styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
            w.title = Settings.dbName
            w.contentView = wv
            w.isReleasedWhenClosed = false
            w.delegate = self
            w.setFrameAutosaveName("DBWindow")
            if w.frame.origin == .zero { w.center() }
            window = w; webView = wv
            wv.load(URLRequest(url: url))
        } else if reload {
            webView?.load(URLRequest(url: url))
        }
        window?.makeKeyAndOrderFront(nil)
    }
    func windowWillClose(_ n: Notification) {
        if (n.object as? NSWindow) === window { window = nil; webView = nil }
        popups.removeAll { $0.0 === (n.object as? NSWindow) }
    }

    /// Run the automation agent in the DB window (it walks same-origin frames itself)
    func run(action: String, payload: String, done: @escaping (String?, String?) -> Void) {
        guard let wv = webView else { done(nil, "DBの画面が開いていません"); return }
        let body = "return await (\(agentSource))(action, payload);"
        wv.callAsyncJavaScript(body, arguments: ["action": action, "payload": payload], in: nil, in: .page) { [weak self] r in
            switch r {
            case .success(let v): done(v as? String ?? "{}", nil)
            case .failure(let e): done(nil, "画面の操作に失敗しました: \(e.localizedDescription)")
            }
            // a CSV confirmation may appear in a popup window
            if action == "csv", let self = self {
                DispatchQueue.main.asyncAfter(deadline: .now() + 2.0) {
                    for (_, p) in self.popups {
                        p.callAsyncJavaScript(body, arguments: ["action": "confirmDownload", "payload": "{}"], in: nil, in: .page) { _ in }
                    }
                }
            }
        }
    }

    // ---- downloads (CSV保存 etc.) ----
    func webView(_ webView: WKWebView, decidePolicyFor navigationResponse: WKNavigationResponse, decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        var attachment = false
        if let h = navigationResponse.response as? HTTPURLResponse,
           let cd = h.value(forHTTPHeaderField: "Content-Disposition"), cd.lowercased().contains("attachment") { attachment = true }
        let mime = navigationResponse.response.mimeType ?? ""
        if attachment || !navigationResponse.canShowMIMEType || mime.contains("csv") || mime.contains("octet-stream") {
            decisionHandler(.download)
        } else { decisionHandler(.allow) }
    }
    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        decisionHandler(navigationAction.shouldPerformDownload ? .download : .allow)
    }
    func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) { download.delegate = self }
    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) { download.delegate = self }
    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String, completionHandler: @escaping (URL?) -> Void) {
        let dir = Bridge.supportDir.appendingPathComponent("downloads", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let stamp = Int(Date().timeIntervalSince1970)
        let name = suggestedFilename.isEmpty ? "result.csv" : suggestedFilename
        let url = dir.appendingPathComponent("\(stamp)_\(name)")
        try? FileManager.default.removeItem(at: url)
        destinations[ObjectIdentifier(download)] = url
        completionHandler(url)
    }
    func downloadDidFinish(_ download: WKDownload) {
        guard let url = destinations.removeValue(forKey: ObjectIdentifier(download)), let data = try? Data(contentsOf: url) else { return }
        let name = url.lastPathComponent.replacingOccurrences(of: "^\\d+_", with: "", options: .regularExpression)
        onFile(name, data)
    }
    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        destinations.removeValue(forKey: ObjectIdentifier(download))
        NSLog("download failed: \(error)")
    }

    // ---- popups / dialogs / auth ----
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        let wv = WKWebView(frame: .zero, configuration: configuration)
        wv.navigationDelegate = self; wv.uiDelegate = self
        let w = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 900, height: 700),
                         styleMask: [.titled, .closable, .resizable], backing: .buffered, defer: false)
        w.title = Settings.dbName; w.contentView = wv; w.isReleasedWhenClosed = false; w.delegate = self
        w.center(); w.makeKeyAndOrderFront(nil)
        popups.append((w, wv))
        return wv
    }
    func webViewDidClose(_ webView: WKWebView) {
        if let i = popups.firstIndex(where: { $0.1 === webView }) { popups[i].0.close() }
    }
    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
        let a = NSAlert(); a.messageText = message; a.runModal(); completionHandler()
    }
    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        let a = NSAlert(); a.messageText = message; a.addButton(withTitle: "OK"); a.addButton(withTitle: "キャンセル")
        completionHandler(a.runModal() == .alertFirstButtonReturn)
    }
    func webView(_ webView: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String, defaultText: String?, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (String?) -> Void) {
        let a = NSAlert(); a.messageText = prompt; a.addButton(withTitle: "OK"); a.addButton(withTitle: "キャンセル")
        let f = NSTextField(frame: NSRect(x: 0, y: 0, width: 300, height: 24)); f.stringValue = defaultText ?? ""; a.accessoryView = f
        completionHandler(a.runModal() == .alertFirstButtonReturn ? f.stringValue : nil)
    }
    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        let p = NSOpenPanel(); p.allowsMultipleSelection = parameters.allowsMultipleSelection
        completionHandler(p.runModal() == .OK ? p.urls : nil)
    }
    func webView(_ webView: WKWebView, didReceive challenge: URLAuthenticationChallenge, completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        let m = challenge.protectionSpace.authenticationMethod
        guard [NSURLAuthenticationMethodHTTPBasic, NSURLAuthenticationMethodHTTPDigest, NSURLAuthenticationMethodNTLM, NSURLAuthenticationMethodNegotiate].contains(m),
              challenge.previousFailureCount < 3 else { completionHandler(.performDefaultHandling, nil); return }
        let a = NSAlert(); a.messageText = "\(challenge.protectionSpace.host) にログイン"
        a.addButton(withTitle: "ログイン"); a.addButton(withTitle: "キャンセル")
        let u = NSTextField(frame: NSRect(x: 0, y: 30, width: 260, height: 24)); u.placeholderString = "ユーザー名"
        let pw = NSSecureTextField(frame: NSRect(x: 0, y: 0, width: 260, height: 24)); pw.placeholderString = "パスワード"
        let v = NSView(frame: NSRect(x: 0, y: 0, width: 260, height: 56)); v.addSubview(u); v.addSubview(pw); a.accessoryView = v
        if a.runModal() == .alertFirstButtonReturn {
            completionHandler(.useCredential, URLCredential(user: u.stringValue, password: pw.stringValue, persistence: .forSession))
        } else { completionHandler(.cancelAuthenticationChallenge, nil) }
    }
}

// MARK: - App

final class AppDelegate: NSObject, NSApplicationDelegate {
    var window: NSWindow!
    var webView: WKWebView!
    let bridge = Bridge()
    let webDelegate = WebDelegate()

    func applicationDidFinishLaunching(_ n: Notification) {
        buildMenu()
        let cfg = WKWebViewConfiguration()
        let uc = WKUserContentController()
        uc.addScriptMessageHandler(bridge, contentWorld: .page, name: "native")
        var initial = "null"
        if let d = try? Data(contentsOf: Bridge.stateURL), let s = String(data: d, encoding: .utf8), (try? JSONSerialization.jsonObject(with: d)) != nil { initial = s }
        let boot = "window.__NATIVE__ = true; window.__INITIAL_STATE__ = \(initial);"
        uc.addUserScript(WKUserScript(source: boot, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        cfg.userContentController = uc
        cfg.preferences.setValue(true, forKey: "developerExtrasEnabled")
        cfg.preferences.setValue(true, forKey: "allowFileAccessFromFileURLs")

        webView = WKWebView(frame: .zero, configuration: cfg)
        webView.navigationDelegate = webDelegate
        webView.uiDelegate = webDelegate
        if #available(macOS 13.3, *) { webView.isInspectable = true }

        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1320, height: 900),
                          styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
        window.title = "特許調査アシスタント"
        window.contentView = webView
        window.setFrameAutosaveName("MainWindow")
        if window.frame.origin == .zero { window.center() }
        window.makeKeyAndOrderFront(nil)
        bridge.window = window
        let agentURL = Bundle.main.resourceURL!.appendingPathComponent("web/princess-agent.js")
        let agent = (try? String(contentsOf: agentURL, encoding: .utf8)) ?? "(async () => JSON.stringify({ok:false,reason:'agent_missing'}))"
        bridge.db = DBController(agentSource: agent) { [weak self] name, data in
            guard let wv = self?.webView else { return }
            wv.callAsyncJavaScript("if (window.__onDBFile) window.__onDBFile(name, b64);",
                                   arguments: ["name": name, "b64": data.base64EncodedString()], in: nil, in: .page) { _ in }
            self?.window.makeKeyAndOrderFront(nil)
        }

        let web = Bundle.main.resourceURL!.appendingPathComponent("web", isDirectory: true)
        webView.loadFileURL(web.appendingPathComponent("index.html"), allowingReadAccessTo: web)
        NSApp.activate(ignoringOtherApps: true)
    }
    func applicationShouldTerminateAfterLastWindowClosed(_ s: NSApplication) -> Bool { true }

    @objc func reload(_ s: Any?) { webView.reload() }

    func buildMenu() {
        let main = NSMenu()
        func item(_ menu: NSMenu, _ t: String, _ a: Selector?, _ k: String, _ mods: NSEvent.ModifierFlags = .command) {
            let i = NSMenuItem(title: t, action: a, keyEquivalent: k); i.keyEquivalentModifierMask = mods; menu.addItem(i)
        }
        let appItem = NSMenuItem(); main.addItem(appItem)
        let appMenu = NSMenu()
        item(appMenu, "特許調査アシスタントを隠す", #selector(NSApplication.hide(_:)), "h")
        appMenu.addItem(.separator())
        item(appMenu, "特許調査アシスタントを終了", #selector(NSApplication.terminate(_:)), "q")
        appItem.submenu = appMenu

        let editItem = NSMenuItem(); main.addItem(editItem)
        let edit = NSMenu(title: "編集")
        item(edit, "取り消す", Selector(("undo:")), "z")
        item(edit, "やり直す", Selector(("redo:")), "z", [.command, .shift])
        edit.addItem(.separator())
        item(edit, "カット", #selector(NSText.cut(_:)), "x")
        item(edit, "コピー", #selector(NSText.copy(_:)), "c")
        item(edit, "ペースト", #selector(NSText.paste(_:)), "v")
        item(edit, "すべてを選択", #selector(NSText.selectAll(_:)), "a")
        editItem.submenu = edit

        let viewItem = NSMenuItem(); main.addItem(viewItem)
        let view = NSMenu(title: "表示")
        let r = NSMenuItem(title: "再読み込み", action: #selector(reload(_:)), keyEquivalent: "r"); r.target = self; view.addItem(r)
        viewItem.submenu = view

        let winItem = NSMenuItem(); main.addItem(winItem)
        let win = NSMenu(title: "ウインドウ")
        item(win, "しまう", #selector(NSWindow.performMiniaturize(_:)), "m")
        item(win, "閉じる", #selector(NSWindow.performClose(_:)), "w")
        winItem.submenu = win
        NSApp.windowsMenu = win
        NSApp.mainMenu = main
    }
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
