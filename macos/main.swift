import AppKit
import Carbon.HIToolbox
import WebKit
import UserNotifications

private final class BrowserView: WKWebView {
    weak var openingTab: BrowserView?
}

@MainActor
final class Desktop: NSObject, NSApplicationDelegate, NSWindowDelegate, WKScriptMessageHandler, UNUserNotificationCenterDelegate, WKNavigationDelegate, WKUIDelegate {
    let server = Process()
    let window = NSWindow(contentRect: NSMakeRect(0, 0, 1440, 900),
                          styleMask: [.titled, .closable, .resizable, .miniaturizable],
                          backing: .buffered, defer: false)
    let split = NSSplitView()
    let panel = NSStackView()
    private func icon(_ symbol: String, _ label: String, _ action: Selector) -> NSButton {
        let image = NSImage(systemSymbolName: symbol, accessibilityDescription: label)!
        let button = NSButton(image: image, target: self, action: action)
        button.toolTip = label
        button.setAccessibilityLabel(label)
        return button
    }

    private var thread = ""
    private var groups: [String: BrowserTabs<BrowserView>] = [:]
    private var browser: BrowserView?
    private let tabs = NSPopUpButton()
    private var titleObservation: NSKeyValueObservation?

    private func makeBrowser() -> BrowserView {
        let config = WKWebViewConfiguration()
        // Slack などが対応ブラウザを判定できるよう、外部ページ用の WebView に
        // Safari のバージョンと、Safari が UA で固定している製品トークンを付ける。
        if let safari = Bundle(path: "/Applications/Safari.app"),
           let version = safari.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String,
           !version.isEmpty {
            config.applicationNameForUserAgent = "Version/\(version) Safari/605.1.15"
        }
        return BrowserView(frame: .zero, configuration: config)
    }
    let address = NSTextField(labelWithString: "")
    private var statusItem: NSStatusItem?
    private var activeCount = 0
    private var chatView: WKWebView?
    private var ready = false
    private var pending: [[String: Any]] = []
    var origin: URL?
    var observation: NSKeyValueObservation?

    func applicationDidFinishLaunching(_ notification: Notification) {
        if noticesEnabled {
            let center = UNUserNotificationCenter.current()
            center.delegate = self
            center.requestAuthorization(options: [.alert, .badge]) { _, _ in }
        }
        let menu = NSMenu()
        let app = NSMenu()
        menu.addItem(withTitle: "", action: nil, keyEquivalent: "").submenu = app
        app.autoenablesItems = false
        app.addItem(withTitle: "アップデートを確認", action: #selector(checkForUpdates(_:)), keyEquivalent: "").target = self
        app.addItem(withTitle: "クイック入力", action: #selector(quick), keyEquivalent: "").target = self
        let shortcuts = NSMenu()
        app.addItem(withTitle: "クイック入力のショートカット", action: nil, keyEquivalent: "").submenu = shortcuts
        for (index, name) in ["無効", "⌃⌥M", "⌃⌥J", "⌃⌥K"].enumerated() {
            let item = shortcuts.addItem(withTitle: name, action: #selector(changeShortcut(_:)), keyEquivalent: "")
            item.target = self
            item.tag = index
        }
        installShortcut(shortcuts)
        app.addItem(.separator())
        app.addItem(withTitle: "monet を終了", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        let edit = NSMenu(title: "編集")
        menu.addItem(withTitle: "", action: nil, keyEquivalent: "").submenu = edit
        for (title, action, key) in [("元に戻す", "undo:", "z"), ("やり直す", "redo:", "Z"),
                                     ("切り取り", "cut:", "x"), ("コピー", "copy:", "c"),
                                     ("貼り付け", "paste:", "v"), ("すべて選択", "selectAll:", "a")] {
            edit.addItem(withTitle: title, action: Selector(action), keyEquivalent: key)
        }
        NSApp.mainMenu = menu
        let services = NSMenu()
        app.addItem(withTitle: "サービス", action: nil, keyEquivalent: "").submenu = services
        NSApp.servicesMenu = services
        NSApp.servicesProvider = self
        let status = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        status.button?.title = "monet"
        let actions = NSMenu()
        actions.addItem(withTitle: "monet を開く", action: #selector(showMainWindow), keyEquivalent: "").target = self
        actions.addItem(.separator())
        actions.addItem(withTitle: "monet を終了", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "").target = NSApp
        status.menu = actions
        statusItem = status

        let windows = NSMenu(title: "ウィンドウ")
        menu.addItem(withTitle: "", action: nil, keyEquivalent: "").submenu = windows
        windows.addItem(withTitle: "閉じる", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
        window.delegate = self
        window.title = "monet"
        window.isReleasedWhenClosed = false
        split.isVertical = true
        split.dividerStyle = .thin
        window.contentView = split
        window.center()
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)

        let config = WKWebViewConfiguration()
        if #available(macOS 14.0, *) { config.preferences.inactiveSchedulingPolicy = .none }
        config.applicationNameForUserAgent = "MonetDesktop/1"
        config.websiteDataStore = .nonPersistent()
        config.userContentController.add(self, name: "monet")
        let chat = WKWebView(frame: split.bounds, configuration: config)
        chatView = chat
        chat.navigationDelegate = self
        chat.uiDelegate = self
        split.addArrangedSubview(chat)

        address.isSelectable = true
        address.lineBreakMode = .byTruncatingTail
        address.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        let bar = NSStackView(views: [
            icon("chevron.left", "戻る", #selector(goBack)),
            icon("chevron.right", "進む", #selector(goForward)),
            icon("arrow.clockwise", "再読み込み", #selector(reload)),
            address,
            icon("paperclip", "ページを添付", #selector(attachPage)),
            icon("text.quote", "選択範囲を引用", #selector(attachQuote))
        ])
        bar.edgeInsets = NSEdgeInsets(top: 6, left: 6, bottom: 6, right: 6)
        panel.orientation = .vertical
        panel.alignment = .leading
        tabs.target = self
        tabs.action = #selector(selectTab)
        tabs.setAccessibilityLabel("ブラウザタブ")
        tabs.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        let row = NSStackView(views: [tabs, icon("xmark", "タブを閉じる", #selector(closeTab))])
        row.edgeInsets = NSEdgeInsets(top: 6, left: 6, bottom: 0, right: 6)
        panel.addArrangedSubview(row)
        panel.addArrangedSubview(bar)
        row.widthAnchor.constraint(equalTo: panel.widthAnchor).isActive = true
        bar.widthAnchor.constraint(equalTo: panel.widthAnchor).isActive = true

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
                    // 同梱サーバーだけが出力する生成件数。承認待ちも含む。
                    if line.hasPrefix("monet:active="),
                       let count = Int(line.dropFirst("monet:active=".count)), count >= 0 {
                        activeCount = count
                        continue
                    }
                    if line.hasPrefix("monet:answer="),
                       let row = try? JSONSerialization.jsonObject(with: Data(line.dropFirst("monet:answer=".count).utf8)) as? [String: Any] {
                        notify(row, title: "回答が完了しました")
                        continue
                    }
                    guard origin == nil, let url = URL(string: line), url.scheme == "http",
                          url.host == "127.0.0.1", url.port != nil,
                          url.fragment?.hasPrefix("token=") == true else { continue }
                    origin = url
                    chat.load(URLRequest(url: url))
                }
            }
        } catch { fail(error.localizedDescription) }
    }

    func application(_ application: NSApplication, open urls: [URL]) {
        guard let url = urls.last, url.scheme == "monet" else { return }
        openLink(url.absoluteString)
    }

    func openLink(_ link: String) {
        if chatView != nil { showMainWindow() }
        sendToChat(["kind": "link", "url": link])
    }

    func sendToChat(_ event: [String: Any]) {
        guard ready, let view = chatView, let url = view.url, isMonet(url) else {
            pending.append(event)
            return
        }
        view.callAsyncJavaScript(
            "window.dispatchEvent(new CustomEvent('monet-desktop', {detail: payload}))",
            arguments: ["payload": event], in: nil, in: .page, completionHandler: nil)
    }

    func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
        if webView === chatView { ready = false }
        if webView === browser { pageVersion += 1 }
    }

    func userContentController(_ userContentController: WKUserContentController,
                               didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame,
              let url = message.frameInfo.request.url, isMonet(url),
              let body = message.body as? [String: Any], let kind = body["kind"] as? String else { return }
        if kind == "linkMenu", let view = message.webView, !(view is BrowserView),
           let raw = body["url"] as? String, let link = URL(string: raw),
           isWebPage(link), !isMonet(link) {
            let menu = NSMenu()
            for (title, action) in [("内蔵ブラウザで開く", #selector(openInPanel(_:))),
                                    ("デフォルトのブラウザで開く", #selector(openExternally(_:))),
                                    ("URL をコピー", #selector(copyURL(_:)))] {
                let item = menu.addItem(withTitle: title, action: action, keyEquivalent: "")
                item.target = self
                item.representedObject = link
            }
            menu.popUp(positioning: nil, at: NSEvent.mouseLocation, in: nil)
            return
        }
        guard message.webView === chatView else { return }
        switch kind {
        case "browserThread":
            guard let id = body["id"] as? String, thread != id else { return }
            thread = id
            displayTab()
        case "ready":
            ready = true
            let events = pending
            pending.removeAll()
            events.forEach { sendToChat($0) }
        case "activity":
            if let rows = body["rows"] as? [[String: Any]] {
                visibleChats = Set(body["visible"] as? [String] ?? [])
                updateNotices(rows)
                updateMenu(rows, limits: body["limits"] as? [String] ?? [])
            }
        case "capture":
            captureSelection()
        case "quickClosed":
            if restoreHidden { window.orderOut(nil) }
            previousApp?.activate(options: [.activateIgnoringOtherApps])
            previousApp = nil
            restoreHidden = false
        case "copy":
            guard let value = body["url"] as? String, value.hasPrefix("monet://") else { return }
            NSPasteboard.general.clearContents()
            NSPasteboard.general.setString(value, forType: .string)
        default: break
        }
    }

    private var capturing = false

    private func captureSelection() {
        guard !capturing else { return }
        capturing = true
        window.orderOut(nil)
        Task {
            defer {
                capturing = false
                showMainWindow()
            }
            do {
                let png = try await Self.selectedPNG()
                if let png {
                    sendToChat(["kind": "capture", "png": png.base64EncodedString()])
                } else {
                    sendToChat(["kind": "capture", "error": "撮影をキャンセルしました。撮影できない場合はシステム設定の「プライバシーとセキュリティ」→「画面収録」を確認してください。"])
                }
            } catch {
                sendToChat(["kind": "capture", "error": "撮影に失敗しました。画面収録の許可と空き容量を確認してください。"])
            }
        }
    }

    nonisolated static func selectedPNG() async throws -> Data? {
        let manager = FileManager.default
        let directory = manager.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try manager.createDirectory(at: directory, withIntermediateDirectories: false,
                                    attributes: [.posixPermissions: 0o700])
        defer { try? manager.removeItem(at: directory) }
        let file = directory.appendingPathComponent("selection.png")
        let capture = Process()
        capture.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture")
        capture.arguments = ["-i", "-s", "-x", "-t", "png", file.path]
        try capture.run()
        capture.waitUntilExit()
        guard capture.terminationStatus == 0, manager.fileExists(atPath: file.path) else { return nil }
        return try Data(contentsOf: file)
    }

    private var hotKey: EventHotKeyRef?
    private var previousApp: NSRunningApplication?
    private var restoreHidden = false

    @objc func receiveSelection(_ pasteboard: NSPasteboard, userData: String?,
                                error: AutoreleasingUnsafeMutablePointer<NSString?>) {
        guard let value = pasteboard.string(forType: .string),
              !value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            error.pointee = "テキストを選択してください。"
            return
        }
        presentQuick(["kind": "quick", "selection": value])
    }

    @objc func quick() {
        presentQuick(["kind": "quick"])
    }

    func presentQuick(_ data: [String: Any]) {
        if !NSApp.isActive {
            previousApp = NSWorkspace.shared.frontmostApplication
            restoreHidden = !window.isVisible
        }
        showMainWindow()
        sendToChat(data)
    }

    func installShortcut(_ menu: NSMenu) {
        var spec = EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))
        InstallEventHandler(GetApplicationEventTarget(), { _, event, _ in
            var key = EventHotKeyID(signature: 0, id: 0)
            guard GetEventParameter(event, EventParamName(kEventParamDirectObject), EventParamType(typeEventHotKeyID),
                nil, MemoryLayout<EventHotKeyID>.size, nil, &key) == noErr, key.signature == 0x4D4F4E54
            else { return OSStatus(eventNotHandledErr) }
            DispatchQueue.main.async { (NSApp.delegate as? Desktop)?.quick() }
            return noErr
        }, 1, &spec, nil, nil)
        UserDefaults.standard.register(defaults: ["quickKey": 1])
        if let selected = menu.item(withTag: UserDefaults.standard.integer(forKey: "quickKey")) {
            changeShortcut(selected)
        }
    }

    @objc func changeShortcut(_ item: NSMenuItem) {
        if let key = hotKey { UnregisterEventHotKey(key); hotKey = nil }
        let keys = [0, kVK_ANSI_M, kVK_ANSI_J, kVK_ANSI_K]
        if item.tag != 0 {
            let result = RegisterEventHotKey(UInt32(keys[item.tag]), UInt32(controlKey | optionKey),
                EventHotKeyID(signature: 0x4D4F4E54, id: 1), GetApplicationEventTarget(), 0, &hotKey)
            if result != noErr {
                let alert = NSAlert()
                alert.messageText = "ショートカットを登録できません。monet メニューで別のキーを選んでください。"
                alert.runModal()
                hotKey = nil
            }
        }
        let selected = hotKey == nil ? 0 : item.tag
        UserDefaults.standard.set(selected, forKey: "quickKey")
        item.menu?.items.forEach { $0.state = $0.tag == selected ? .on : .off }
    }

    private var visibleChats = Set<String>()
    private var priorStates: [String: String]?
    private let noticesEnabled = (ProcessInfo.processInfo.environment["MONET_NO_NOTIFY"]
        ?? ProcessInfo.processInfo.environment["CC_MANABU_NO_NOTIFY"]) != "1"

    private func updateNotices(_ rows: [[String: Any]]) {
        var states = [String: String]()
        var count = 0
        for row in rows {
            guard let id = row["id"] as? String, let state = row["state"] as? String else { continue }
            if state == "unread" { count += 1 }
            states[id] = state
            guard let previous = priorStates, previous[id] != state else { continue }
            if state == "error" { notify(row, title: "回答がエラーで停止しました") }
            if state == "awaiting_approval" { notify(row, title: "承認待ちです") }
        }
        NSApp.dockTile.badgeLabel = count > 0 ? String(count) : nil
        priorStates = states
    }

    private func notify(_ row: [String: Any], title: String) {
        guard noticesEnabled, let id = row["id"] as? String, !visibleChats.contains(id) else { return }
        let content = UNMutableNotificationContent()
        content.title = title
        content.body = String((row["title"] as? String ?? "新しいスレッド").prefix(80))
        content.threadIdentifier = row["group"] as? String ?? id
        content.userInfo = ["chat": id]
        UNUserNotificationCenter.current().add(UNNotificationRequest(
            identifier: id, content: content, trigger: nil), withCompletionHandler: nil)
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter,
        willPresent notification: UNNotification,
        withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
        completionHandler([.banner, .list])
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter,
        didReceive response: UNNotificationResponse,
        withCompletionHandler completionHandler: @escaping () -> Void) {
        if response.actionIdentifier == UNNotificationDefaultActionIdentifier,
           let id = response.notification.request.content.userInfo["chat"] as? String {
            DispatchQueue.main.async { self.openLink("monet://thread/" + id) }
        }
        completionHandler()
    }

    @objc func openActivity(_ item: NSMenuItem) {
        if let id = item.representedObject as? String { openLink("monet://thread/" + id) }
    }

    private func updateMenu(_ rows: [[String: Any]], limits: [String]) {
        guard let status = statusItem, let menu = status.menu else { return }
        let approvals = rows.filter { $0["state"] as? String == "awaiting_approval" }.count
        status.button?.title = approvals == 0 ? "monet" : "monet ⚠ \(approvals)"
        // 固定の「開く」、区切り、終了を残す。
        while menu.items.first?.action != #selector(showMainWindow), menu.numberOfItems > 0 {
            menu.removeItem(at: 0)
        }
        var index = 0
        for (key, label) in [("awaiting_approval","承認待ち"),("running","実行中"),("unread","未確認"),("error","エラー")] {
            let group = rows.filter { $0["state"] as? String == key }
            guard !group.isEmpty else { continue }
            menu.insertItem(withTitle: "\(label)  \(group.count)", action: nil, keyEquivalent: "", at: index)
            index += 1
            for row in group {
                guard let id = row["id"] as? String, let title = row["title"] as? String else { continue }
                let item = menu.insertItem(withTitle: String(title.prefix(55)), action: #selector(openActivity(_:)), keyEquivalent: "", at: index)
                item.target = self
                item.representedObject = id
                item.indentationLevel = 1
                index += 1
            }
        }
        for limit in limits {
            menu.insertItem(withTitle: limit, action: nil, keyEquivalent: "", at: index)
            index += 1
        }
        if index > 0 { menu.insertItem(.separator(), at: index) }
    }

    private var restartURL: URL?

    @objc func checkForUpdates(_ item: NSMenuItem) {
        guard let executable = server.executableURL,
              let current = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String
        else { return }
        // 更新中に旧バンドルが退避される前に、再起動先を記録する。
        let appURL = Bundle.main.bundleURL
        item.isEnabled = false
        item.title = "アップデートを確認中…"
        let title = window.title
        window.title = item.title
        Task {
            defer {
                item.title = "アップデートを確認"
                item.isEnabled = true
                window.title = title
            }
            let alert = NSAlert()
            do {
                let version = try await Self.runUpdater(executable, check: true)
                if version == current {
                    alert.messageText = "monet は最新版です（v\(current)）。"
                } else {
                    alert.messageText = "monet を v\(current) から v\(version) に更新しますか？"
                    alert.informativeText = "アプリ全体を入れ替えます。更新後に monet を再起動するタイミングを選べます。"
                    alert.addButton(withTitle: "更新する")
                    alert.addButton(withTitle: "キャンセル")
                    guard alert.runModal() == .alertFirstButtonReturn else { return }
                    item.title = "アップデート中…"
                    window.title = item.title
                    let result = try await Self.runUpdater(executable, check: false)
                    let done = NSAlert()
                    done.messageText = result
                    done.informativeText = "monet を再起動すると、新しいバージョンが使えます。"
                    done.addButton(withTitle: "今すぐ再起動")
                    done.addButton(withTitle: "あとで").keyEquivalent = "\u{1b}"
                    guard done.runModal() == .alertFirstButtonReturn else { return }
                    restartURL = appURL
                    defer { restartURL = nil }
                    NSApp.terminate(nil)
                    return
                }
            } catch {
                let failure = NSAlert()
                failure.messageText = "アップデートに失敗しました"
                failure.informativeText = error.localizedDescription
                failure.runModal()
                return
            }
            alert.runModal()
        }
    }

    // ダウンロードと署名の検証は CLI と共有し、画面の操作を止めない。
    nonisolated static func runUpdater(_ executable: URL, check: Bool) async throws -> String {
        let process = Process()
        let output = Pipe()
        process.executableURL = executable
        process.arguments = ["update", "--app"] + (check ? ["--check"] : [])
        process.standardOutput = output
        process.standardError = output
        try process.run()
        let data = output.fileHandleForReading.readDataToEndOfFile()
        process.waitUntilExit()
        let text = String(decoding: data, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines)
        guard process.terminationStatus == 0, let result = text.split(separator: "\n").last else {
            throw NSError(domain: "monet", code: 1, userInfo: [
                NSLocalizedDescriptionKey: text.isEmpty ? "更新処理が終了しました。" : text
            ])
        }
        return String(result)
    }

    func fail(_ message: String) {
        let alert = NSAlert()
        alert.messageText = message
        alert.runModal()
        NSApp.terminate(nil)
    }

    // WebView と下書きを維持し、ポップアウトしたウィンドウは通常どおり閉じる。
    func windowShouldClose(_ sender: NSWindow) -> Bool {
        guard sender === window else { return true }
        sender.orderOut(nil)
        return false
    }

    // 閉じたあともウィンドウやページがしばらく残ることがある。ページも閉じて、開いた側に伝える。
    func windowWillClose(_ notification: Notification) {
        guard let closing = notification.object as? NSWindow, closing !== window,
              let page = closing.contentView as? WKWebView else { return }
        closing.contentView = nil
        page.evaluateJavaScript("window.close()")
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { false }

    @objc func showMainWindow() {
        NSApp.unhide(nil)
        if window.isMiniaturized { window.deminiaturize(nil) }
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        showMainWindow()
        return false
    }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        if server.isRunning && activeCount > 0 {
            sender.activate(ignoringOtherApps: true)
            let alert = NSAlert()
            alert.alertStyle = .warning
            let action = restartURL == nil ? "終了" : "再起動"
            alert.messageText = "monet を\(action)しますか？"
            alert.informativeText = "\(action)すると実行中の会話（承認待ちを含む）\(activeCount) 件が中断されます。ウィンドウを閉じるだけなら生成を続けられます。"
            alert.addButton(withTitle: "キャンセル").keyEquivalent = "\u{1b}"
            alert.addButton(withTitle: "\(action)する")
            guard alert.runModal() == .alertSecondButtonReturn else { return .terminateCancel }
        }
        if let url = restartURL {
            do {
                try scheduleRestart(url)
            } catch {
                let alert = NSAlert()
                alert.messageText = "再起動を開始できませんでした"
                alert.informativeText = "\(error.localizedDescription)\nmonet を終了して開き直してください。"
                alert.runModal()
                return .terminateCancel
            }
        }
        return .terminateNow
    }

    // 終了の確認後にだけ起動する。旧アプリへの再アクティブ化とサーバーの二重起動を避ける。
    private func scheduleRestart(_ url: URL) throws {
        let helper = Process()
        helper.executableURL = URL(fileURLWithPath: "/bin/sh")
        helper.arguments = ["-c", """
            remaining=300
            while kill -0 "$1" 2>/dev/null || kill -0 "$2" 2>/dev/null; do
                [ "$remaining" -gt 0 ] || break
                /bin/sleep 0.1
                remaining=$((remaining - 1))
            done
            if [ "$remaining" -gt 0 ] && /usr/bin/open "$3"; then exit 0; fi
            /usr/bin/osascript -e 'display alert "monet を再起動できませんでした" message "monet を手動で開き直してください。"'
            """, "monet-restart", String(ProcessInfo.processInfo.processIdentifier),
            String(server.processIdentifier), url.path]
        try helper.run()
    }

    func applicationWillTerminate(_ notification: Notification) {
        server.terminationHandler = nil
        if server.isRunning { server.terminate() }
    }

    private var pageVersion = 0
    @objc func attachPage() { importPage(quoted: false) }
    @objc func attachQuote() { importPage(quoted: true) }

    private func importPage(quoted: Bool) {
        func explain(_ message: String) {
            let alert = NSAlert()
            alert.messageText = message
            alert.runModal()
        }
        guard let browser, let url = browser.url, isWebPage(url), !browser.isLoading else {
            return explain("ページの読み込みが終わってからお試しください。")
        }
        let version = pageVersion
        // 外部サイトのスクリプトと分離したコンテンツワールドで明示された選択だけを取得する。
        browser.callAsyncJavaScript("return quoted ? window.getSelection().toString() : ''",
            arguments: ["quoted": quoted], in: nil, in: .defaultClient) { [weak self] result in
            guard let self else { return }
            guard self.pageVersion == version, self.browser === browser, browser.url == url, !browser.isLoading,
                  case .success(let value) = result, let text = value as? String else {
                return explain("ページが変わったか、読み取れませんでした。もう一度お試しください。")
            }
            if quoted && text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                return explain("引用する文章をページ内で選択してください。")
            }
            self.presentQuick(["kind": "quick", "source": [
                "title": browser.title ?? url.host ?? "", "url": url.absoluteString, "quote": text
            ]])
        }
    }

    @objc func goBack() { browser?.goBack() }
    @objc func goForward() { browser?.goForward() }
    @objc func reload() { browser?.reload() }

    @objc private func selectTab() {
        guard let group = groups[thread], group.pages.indices.contains(tabs.indexOfSelectedItem) else { return }
        groups[thread]?.selected = tabs.indexOfSelectedItem
        displayTab()
    }

    @objc private func closeTab() {
        if let browser { removeTab(browser) }
    }

    private func removeTab(_ page: BrowserView) {
        // ログイン中に表示スレッドを切り替えていても、別窓が属するグループだけを更新する。
        guard let (owner, tabs) = groups.first(where: { entry in
            entry.value.pages.contains(where: { $0 === page })
        }) else { return }
        var group = tabs
        group.close(page, returningTo: page.openingTab)
        groups[owner] = group.pages.isEmpty ? nil : group
        page.stopLoading()
        guard owner == thread else { return }
        if page === browser { displayTab() } else { refreshTabs() }
    }

    private func refreshTabs() {
        guard let group = groups[thread] else { return }
        address.stringValue = browser?.url?.absoluteString ?? ""
        tabs.removeAllItems()
        for (index, page) in group.pages.enumerated() {
            let title = page.title ?? page.url?.host ?? "読み込み中…"
            tabs.addItem(withTitle: "\(index + 1) / \(group.pages.count)  \(title.prefix(60))")
        }
        tabs.selectItem(at: group.selected)
    }

    private func displayTab() {
        pageVersion += 1
        observation = nil
        titleObservation = nil
        browser?.removeFromSuperview()
        browser = nil
        guard let group = groups[thread] else {
            panel.removeFromSuperview()
            return
        }
        let page = group.pages[group.selected]
        browser = page
        panel.addArrangedSubview(page)
        page.widthAnchor.constraint(equalTo: panel.widthAnchor).isActive = true
        if panel.superview == nil {
            panel.frame = split.bounds
            split.addArrangedSubview(panel)
            split.setPosition(split.bounds.width * 0.55, ofDividerAt: 0)
        }
        refreshTabs()
        observation = page.observe(\.url, options: [.new]) { [weak self] _, _ in
            DispatchQueue.main.async { self?.refreshTabs() }
        }
        titleObservation = page.observe(\.title, options: [.new]) { [weak self] _, _ in
            DispatchQueue.main.async { self?.refreshTabs() }
        }
    }

    @objc private func openInPanel(_ item: NSMenuItem) {
        if let url = item.representedObject as? URL { showPage(url) }
    }

    @objc private func openExternally(_ item: NSMenuItem) {
        if let url = item.representedObject as? URL { NSWorkspace.shared.open(url) }
    }

    @objc private func copyURL(_ item: NSMenuItem) {
        guard let url = item.representedObject as? URL else { return }
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(url.absoluteString, forType: .string)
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
        if isMonet(url) { return decide(view is BrowserView ? .cancel : .allow) }
        if view is BrowserView {
            // 新しいウィンドウの要求もここで開き直さず、createWebViewWith に渡す。
            return decide(action.targetFrame != nil || view === browser ? .allow : .cancel)
        }
        decide(.cancel)
        showPage(url)
    }

    private func showPage(_ url: URL) {
        let page = makeBrowser()
        addTab(page)
        page.load(URLRequest(url: url))
    }

    private func addTab(_ page: BrowserView) {
        page.navigationDelegate = self
        page.uiDelegate = self
        groups[thread, default: BrowserTabs()].append(page)
        displayTab()
    }

    func webView(_ view: WKWebView, createWebViewWith config: WKWebViewConfiguration,
                 for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let opener = view as? BrowserView {
            guard opener === browser, let url = action.request.url,
                  isWebPage(url), !isMonet(url) else { return nil }
            // WebKit に読み込みを任せ、window.opener とログイン結果の受け渡しを保つ。
            let popup = BrowserView(frame: .zero, configuration: config)
            popup.openingTab = opener
            addTab(popup)
            return popup
        }
        // window.open("") の URL は、空文字で届く
        if let url = action.request.url, !["", "about:blank"].contains(url.absoluteString), !isMonet(url) {
            if isWebPage(url) { showPage(url) }
            return nil
        }
        let popup = WKWebView(frame: .zero, configuration: config)
        popup.navigationDelegate = self
        popup.uiDelegate = self
        let child = NSWindow(contentRect: NSMakeRect(0, 0, 880, 760), styleMask: window.styleMask,
                             backing: .buffered, defer: false)
        // 既定の true だと、閉じたときの解放が ARC の解放と重なってクラッシュする。
        child.isReleasedWhenClosed = false
        child.delegate = self
        child.contentView = popup
        child.center()
        child.makeKeyAndOrderFront(nil)
        return popup
    }

    func webViewDidClose(_ view: WKWebView) {
        if let page = view as? BrowserView {
            removeTab(page)
        } else if view.window !== window {
            view.window?.close()
        }
    }

    func webView(_ view: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        guard !(view is BrowserView) else { return completionHandler(false) }
        let alert = NSAlert()
        alert.messageText = message
        alert.addButton(withTitle: "OK")
        alert.addButton(withTitle: "キャンセル")
        completionHandler(alert.runModal() == .alertFirstButtonReturn)
    }

    func webView(_ view: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        let isActiveTab = (view as? BrowserView).map { $0 === browser } ?? true
        OpenPanel.present(for: parameters, in: view.window, isActiveTab: isActiveTab,
                          completionHandler: completionHandler)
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
