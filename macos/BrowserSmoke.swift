
// Temporary macOS UI smoke test, compiled together with the app.
extension Desktop {
    func verifyBrowser(_ chat: WKWebView) async {
        func pause(_ seconds: Double) async {
            try? await Task.sleep(nanoseconds: UInt64(seconds * 1_000_000_000))
        }
        func capture(_ name: String, menu: Bool = false) {
            let process = Process()
            process.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture")
            process.arguments = ["-x"] + (menu ? [] : ["-o", "-l", String(window.windowNumber)]) + ["captures/\(name).png"]
            try? process.run()
            process.waitUntilExit()
            print("capture",name,process.terminationStatus)
            fflush(stdout)
        }
        while !FileManager.default.fileExists(atPath: "captures/seeded") { await pause(0.2) }
        await pause(3)
        window.setFrame(NSMakeRect(0, 50, 1200, 770), display: true)
        window.center()
        func visit(_ id: String) async {
            _ = try? await chat.evaluateJavaScript("history.pushState({}, '', '/c/\(id)'); window.dispatchEvent(new PopStateEvent('popstate'));")
            await pause(3)
            print("thread",thread)
            fflush(stdout)
        }
        chat.reload()
        await pause(4)
        await visit("alpha")
        capture("start")
        let link = "document.querySelector('[data-message-id] a[href^=\"https://example.org\"]')"
        DispatchQueue.main.asyncAfter(deadline: .now() + 1) {
            capture("menu", menu: true)
            NSApp.sendAction(#selector(NSResponder.cancelOperation(_:)), to: nil, from: self)
        }
        let result = try? await chat.evaluateJavaScript("\(link)?.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,button:2}))")
        await pause(2)
        print("contextmenu",String(describing: result))
        showPage(URL(string:"https://example.org/")!)
        await pause(3)
        showPage(URL(string:"https://example.com/")!)
        await pause(3)
        tabs.selectItem(at: 0)
        selectTab()
        await pause(1)
        let first = browser
        capture("tabs")
        await visit("beta")
        capture("other")
        let isolated = thread == "beta" && browser == nil && panel.superview == nil
        await visit("alpha")
        capture("restored")
        guard isolated, thread == "alpha", browser === first, tabs.numberOfItems == 2,
              tabs.indexOfSelectedItem == 0, result as? Bool == false else { exit(1) }
        closeTab()
        guard browser !== first, tabs.numberOfItems == 1 else { exit(1) }
        closeTab()
        guard panel.superview == nil else { exit(1) }
        FileManager.default.createFile(atPath: "captures/done", contents: nil)
    }
}
