// 特許調査アシスタント — macOS app (WKWebView + native bridge)
import Cocoa
import WebKit
import Security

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
            replyHandler(settingsDict(refresh: true), nil)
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
