import AppKit
import WebKit

@MainActor
final class Desktop: NSObject, NSApplicationDelegate, WKNavigationDelegate, WKUIDelegate {
    let server = Process()
    let window = NSWindow(contentRect: NSMakeRect(0, 0, 1440, 900),
                          styleMask: [.titled, .closable, .resizable, .miniaturizable],
                          backing: .buffered, defer: false)
    let split = NSSplitView()
    let panel = NSStackView()
    let browser = WKWebView(frame: .zero, configuration: WKWebViewConfiguration())
    let address = NSTextField(labelWithString: "")
    var origin: URL?
    var observation: NSKeyValueObservation?

    func applicationDidFinishLaunching(_ notification: Notification) {
        let menu = NSMenu()
        let app = NSMenu()
        menu.addItem(withTitle: "", action: nil, keyEquivalent: "").submenu = app
        app.addItem(withTitle: "monet を終了", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        let edit = NSMenu(title: "編集")
        menu.addItem(withTitle: "", action: nil, keyEquivalent: "").submenu = edit
        for (title, action, key) in [("元に戻す", "undo:", "z"), ("やり直す", "redo:", "Z"),
                                     ("切り取り", "cut:", "x"), ("コピー", "copy:", "c"),
                                     ("貼り付け", "paste:", "v"), ("すべて選択", "selectAll:", "a")] {
            edit.addItem(withTitle: title, action: Selector(action), keyEquivalent: key)
        }
        NSApp.mainMenu = menu
        window.title = "monet"
        window.isReleasedWhenClosed = false
        split.isVertical = true
        split.dividerStyle = .thin
        window.contentView = split
        window.center()
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)

        let config = WKWebViewConfiguration()
        config.applicationNameForUserAgent = "MonetDesktop/1"
        config.websiteDataStore = .nonPersistent()
        let chat = WKWebView(frame: split.bounds, configuration: config)
        chat.navigationDelegate = self
        chat.uiDelegate = self
        split.addArrangedSubview(chat)

        address.isSelectable = true
        address.lineBreakMode = .byTruncatingTail
        address.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        let bar = NSStackView(views: [
            NSButton(title: "戻る", target: self, action: #selector(goBack)),
            NSButton(title: "進む", target: self, action: #selector(goForward)),
            NSButton(title: "再読み込み", target: self, action: #selector(reload)),
            address,
            NSButton(title: "閉じる", target: self, action: #selector(closePanel))
        ])
        bar.edgeInsets = NSEdgeInsets(top: 6, left: 6, bottom: 6, right: 6)
        panel.orientation = .vertical
        panel.alignment = .leading
        panel.addArrangedSubview(bar)
        panel.addArrangedSubview(browser)
        bar.widthAnchor.constraint(equalTo: panel.widthAnchor).isActive = true
        browser.widthAnchor.constraint(equalTo: panel.widthAnchor).isActive = true
        browser.navigationDelegate = self
        browser.uiDelegate = self
        observation = browser.observe(\.url, options: [.new]) { [weak self] view, _ in
            let url = view.url?.absoluteString ?? ""
            DispatchQueue.main.async { self?.address.stringValue = url }
        }

        let output = Pipe()
        server.executableURL = Bundle.main.url(forAuxiliaryExecutable: "monet-server")
        server.arguments = ["--native-server"]
        server.standardOutput = output
        var env = ProcessInfo.processInfo.environment
        let home = NSHomeDirectory()
        env["PATH"] = (env["PATH"] ?? "") + ":/opt/homebrew/bin:/usr/local/bin:\(home)/.local/bin"
        server.environment = env
        if FileManager.default.currentDirectoryPath == "/" {
            server.currentDirectoryURL = FileManager.default.homeDirectoryForCurrentUser
        }
        server.terminationHandler = { _ in
            DispatchQueue.main.async { self.fail("monet サーバーが終了しました。") }
        }
        do {
            try server.run()
            Task {
                for try await line in output.fileHandleForReading.bytes.lines {
                    guard origin == nil, let url = URL(string: line), url.scheme == "http",
                          url.host == "127.0.0.1", url.port != nil,
                          url.fragment?.hasPrefix("token=") == true else { continue }
                    origin = url
                    chat.load(URLRequest(url: url))
                }
            }
        } catch { fail(error.localizedDescription) }
    }

    func fail(_ message: String) {
        let alert = NSAlert()
        alert.messageText = message
        alert.runModal()
        NSApp.terminate(nil)
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }

    func applicationWillTerminate(_ notification: Notification) {
        server.terminationHandler = nil
        if server.isRunning { server.terminate() }
    }

    @objc func goBack() { browser.goBack() }
    @objc func goForward() { browser.goForward() }
    @objc func reload() { browser.reload() }
    @objc func closePanel() {
        browser.stopLoading()
        panel.removeFromSuperview()
        browser.loadHTMLString("", baseURL: nil)
    }

    func isMonet(_ url: URL) -> Bool {
        url.scheme == origin?.scheme && url.host == origin?.host && url.port == origin?.port
    }

    func isWebPage(_ url: URL) -> Bool {
        (url.scheme == "http" || url.scheme == "https") && url.user == nil && url.password == nil
    }

    func webView(_ view: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler decide: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = action.request.url else { return decide(.cancel) }
        if action.targetFrame?.isMainFrame == false || url.absoluteString == "about:blank" {
            return decide(.allow)
        }
        guard isWebPage(url) else { return decide(.cancel) }
        if isMonet(url) { return decide(view === browser ? .cancel : .allow) }
        if view === browser && action.targetFrame != nil { return decide(.allow) }
        decide(.cancel)
        showPage(url)
    }

    func showPage(_ url: URL) {
        if panel.superview == nil {
            panel.frame = split.bounds
            split.addArrangedSubview(panel)
            split.setPosition(split.bounds.width * 0.55, ofDividerAt: 0)
        }
        browser.load(URLRequest(url: url))
    }

    func webView(_ view: WKWebView, createWebViewWith config: WKWebViewConfiguration,
                 for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = action.request.url, url.absoluteString != "about:blank", !isMonet(url) {
            if isWebPage(url) { showPage(url) }
            return nil
        }
        guard view !== browser else { return nil }
        let popup = WKWebView(frame: .zero, configuration: config)
        popup.navigationDelegate = self
        popup.uiDelegate = self
        let child = NSWindow(contentRect: NSMakeRect(0, 0, 880, 760), styleMask: window.styleMask,
                             backing: .buffered, defer: false)
        child.contentView = popup
        child.center()
        child.makeKeyAndOrderFront(nil)
        return popup
    }

    func webViewDidClose(_ view: WKWebView) {
        if view !== browser && view.window !== window { view.window?.close() }
    }

    func webView(_ view: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        guard view !== browser else { return completionHandler(false) }
        let alert = NSAlert()
        alert.messageText = message
        alert.addButton(withTitle: "OK")
        alert.addButton(withTitle: "キャンセル")
        completionHandler(alert.runModal() == .alertFirstButtonReturn)
    }
}

@main
struct MonetApp {
    @MainActor
    static func main() {
        let app = NSApplication.shared
        let desktop = Desktop()
        app.delegate = desktop
        app.setActivationPolicy(.regular)
        withExtendedLifetime(desktop) { app.run() }
    }
}
