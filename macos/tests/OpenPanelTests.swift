import AppKit
import WebKit

@MainActor
private final class UploadHarness: NSObject, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler {
    var loaded = false
    var openedRequests: [OpenPanelRequest] = []
    var nextSelection: [URL]?
    var onOpenPanel: ((NSOpenPanel, OpenPanelRequest) -> Void)?
    var lastResult: [String: Any]?

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        loaded = true
    }

    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        let request = OpenPanelRequest(parameters)
        openedRequests.append(request)
        let panel = OpenPanel.make(for: request)
        onOpenPanel?(panel, request)
        let selection = nextSelection
        DispatchQueue.main.async {
            completionHandler(selection)
        }
    }

    func userContentController(_ userContentController: WKUserContentController,
                               didReceive message: WKScriptMessage) {
        if let body = message.body as? [String: Any] {
            lastResult = body
        }
    }
}

@MainActor
private func waitUntil(timeout: TimeInterval = 15, label: String, condition: () -> Bool) {
    let deadline = Date().addingTimeInterval(timeout)
    while !condition() {
        if Date() >= deadline {
            preconditionFailure("Timed out waiting for: \(label)")
        }
        RunLoop.main.run(mode: .default, before: Date().addingTimeInterval(0.05))
    }
}

@MainActor
private func evalJS(_ webView: WKWebView, _ script: String, label: String) -> Any? {
    var done = false
    var output: Any?
    var failure: Error?
    webView.evaluateJavaScript(script) { value, error in
        output = value
        failure = error
        done = true
    }
    waitUntil(label: label) { done }
    if let failure {
        preconditionFailure("JS error (\(label)): \(failure)")
    }
    return output
}

@MainActor
private func testPanelConfiguration() {
    let single = OpenPanel.make(for: OpenPanelRequest(allowsMultipleSelection: false, allowsDirectories: false))
    precondition(single.canChooseFiles && !single.canChooseDirectories && !single.allowsMultipleSelection)

    let multi = OpenPanel.make(for: OpenPanelRequest(allowsMultipleSelection: true, allowsDirectories: false))
    precondition(multi.canChooseFiles && !multi.canChooseDirectories && multi.allowsMultipleSelection)

    let dir = OpenPanel.make(for: OpenPanelRequest(allowsMultipleSelection: false, allowsDirectories: true))
    precondition(!dir.canChooseFiles && dir.canChooseDirectories && !dir.allowsMultipleSelection)

    let multiDir = OpenPanel.make(for: OpenPanelRequest(allowsMultipleSelection: true, allowsDirectories: true))
    precondition(!multiDir.canChooseFiles && multiDir.canChooseDirectories && multiDir.allowsMultipleSelection)

    let sample = [URL(fileURLWithPath: "/tmp/sample.txt")]
    precondition(OpenPanel.selectedURLs(response: .OK, urls: sample) == sample)
    precondition(OpenPanel.selectedURLs(response: .OK, urls: []) == nil)
    precondition(OpenPanel.selectedURLs(response: .cancel, urls: sample) == nil)
}

@MainActor
private func testPresentationGuards() {
    let request = OpenPanelRequest(allowsMultipleSelection: true, allowsDirectories: false)

    // ウィンドウなしでは開かずキャンセルを返す。
    var calledSheet = false
    var result: [URL]? = [URL(fileURLWithPath: "/tmp/placeholder")]
    OpenPanel.present(for: request, in: nil, isActiveTab: true, presentSheet: { _, _, _ in
        calledSheet = true
    }) { urls in
        result = urls
    }
    precondition(!calledSheet && result == nil)

    let window = NSWindow(contentRect: NSMakeRect(0, 0, 320, 240),
                          styleMask: [.titled, .closable, .miniaturizable],
                          backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false

    // 非表示ウィンドウでは開かない。
    precondition(!OpenPanel.canPresent(in: window, isActiveTab: true))
    calledSheet = false
    result = [URL(fileURLWithPath: "/tmp/placeholder")]
    OpenPanel.present(for: request, in: window, isActiveTab: true, presentSheet: { _, _, _ in
        calledSheet = true
    }) { urls in
        result = urls
    }
    precondition(!calledSheet && result == nil)

    window.orderFront(nil)
    defer { window.orderOut(nil) }

    // 非アクティブな内蔵ブラウザタブからは開かない。
    precondition(!OpenPanel.canPresent(in: window, isActiveTab: false))
    calledSheet = false
    result = [URL(fileURLWithPath: "/tmp/placeholder")]
    OpenPanel.present(for: request, in: window, isActiveTab: false, presentSheet: { _, _, _ in
        calledSheet = true
    }) { urls in
        result = urls
    }
    precondition(!calledSheet && result == nil)

    // 表示中ウィンドウかつアクティブタブならシート表示が呼ばれる。
    precondition(OpenPanel.canPresent(in: window, isActiveTab: true))
    var capturedPanel: NSOpenPanel?
    var capturedHost: NSWindow?
    result = [URL(fileURLWithPath: "/tmp/placeholder")]
    OpenPanel.present(for: request, in: window, isActiveTab: true, presentSheet: { panel, host, done in
        capturedPanel = panel
        capturedHost = host
        done(.cancel)
    }) { urls in
        result = urls
    }
    precondition(capturedPanel != nil && capturedHost === window)
    precondition(capturedPanel?.allowsMultipleSelection == true)
    precondition(capturedPanel?.canChooseFiles == true && capturedPanel?.canChooseDirectories == false)
    precondition(result == nil)

    // すでにシート表示中なら多重に開かない。
    let sheet = NSWindow(contentRect: NSMakeRect(0, 0, 200, 120),
                         styleMask: [.titled], backing: .buffered, defer: false)
    sheet.isReleasedWhenClosed = false
    window.beginSheet(sheet, completionHandler: nil)
    waitUntil(label: "attachedSheet") { window.attachedSheet != nil }
    precondition(!OpenPanel.canPresent(in: window, isActiveTab: true))
    window.endSheet(sheet)
    waitUntil(label: "detachedSheet") { window.attachedSheet == nil }
}

@MainActor
private func testWebViewFileUpload() {
    let fm = FileManager.default
    let tempDir = fm.temporaryDirectory.appendingPathComponent("monet-open-panel-\(UUID().uuidString)")
    try! fm.createDirectory(at: tempDir, withIntermediateDirectories: true)
    defer { try? fm.removeItem(at: tempDir) }

    let fileA = tempDir.appendingPathComponent("first.txt")
    let fileB = tempDir.appendingPathComponent("second.txt")
    try! "hello monet".write(to: fileA, atomically: true, encoding: .utf8)
    try! "second file".write(to: fileB, atomically: true, encoding: .utf8)

    let harness = UploadHarness()
    let config = WKWebViewConfiguration()
    config.websiteDataStore = .nonPersistent()
    config.userContentController.add(harness, name: "uploadTest")

    let window = NSWindow(contentRect: NSMakeRect(0, 0, 480, 320),
                          styleMask: [.titled, .closable], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    let webView = WKWebView(frame: window.contentLayoutRect, configuration: config)
    webView.navigationDelegate = harness
    webView.uiDelegate = harness
    window.contentView = webView
    window.orderFront(nil)
    defer {
        config.userContentController.removeScriptMessageHandler(forName: "uploadTest")
        window.orderOut(nil)
    }

    let html = """
    <!doctype html>
    <html><body>
      <input id="single" type="file">
      <input id="multi" type="file" multiple>
      <input id="dir" type="file" webkitdirectory>
      <input id="cancel" type="file">
      <script>
        async function report(id, input) {
          const items = [];
          const fd = new FormData();
          for (const file of Array.from(input.files)) {
            items.push({ name: file.name, text: await file.text() });
            fd.append("file", file);
          }
          items.sort((a, b) => a.name.localeCompare(b.name));
          const multipart = await new Response(fd).text();
          window.webkit.messageHandlers.uploadTest.postMessage({ id, items, multipart });
        }
        for (const id of ["single", "multi", "dir", "cancel"]) {
          const el = document.getElementById(id);
          el.addEventListener("change", () => { void report(id, el); });
        }
      </script>
    </body></html>
    """
    webView.loadHTMLString(html, baseURL: URL(string: "https://example.test/")!)
    waitUntil(label: "page load") { harness.loaded }

    // 1. 単一ファイルの選択と multipart/form-data への変換
    harness.lastResult = nil
    harness.nextSelection = [fileA]
    harness.onOpenPanel = { panel, request in
        precondition(request == OpenPanelRequest(allowsMultipleSelection: false, allowsDirectories: false))
        precondition(panel.canChooseFiles && !panel.canChooseDirectories && !panel.allowsMultipleSelection)
    }
    _ = evalJS(webView, "document.getElementById('single').click(); true", label: "click single")
    waitUntil(label: "single change") { harness.lastResult != nil }
    let singleItems = harness.lastResult?["items"] as? [[String: String]] ?? []
    let singleMultipart = harness.lastResult?["multipart"] as? String ?? ""
    precondition(singleItems.count == 1)
    precondition(singleItems[0]["name"] == "first.txt" && singleItems[0]["text"] == "hello monet")
    precondition(singleMultipart.contains("filename=\"first.txt\"") && singleMultipart.contains("hello monet"))

    // 2. 複数ファイルの選択
    harness.lastResult = nil
    harness.nextSelection = [fileA, fileB]
    harness.onOpenPanel = { panel, request in
        precondition(request == OpenPanelRequest(allowsMultipleSelection: true, allowsDirectories: false))
        precondition(panel.canChooseFiles && !panel.canChooseDirectories && panel.allowsMultipleSelection)
    }
    _ = evalJS(webView, "document.getElementById('multi').click(); true", label: "click multi")
    waitUntil(label: "multi change") { harness.lastResult != nil }
    let multiItems = harness.lastResult?["items"] as? [[String: String]] ?? []
    precondition(multiItems.count == 2)
    precondition(multiItems[0]["name"] == "first.txt" && multiItems[0]["text"] == "hello monet")
    precondition(multiItems[1]["name"] == "second.txt" && multiItems[1]["text"] == "second file")

    // 3. ディレクトリ選択 (webkitdirectory)
    harness.lastResult = nil
    harness.nextSelection = [tempDir]
    harness.onOpenPanel = { panel, request in
        precondition(request.allowsDirectories)
        precondition(!panel.canChooseFiles && panel.canChooseDirectories)
    }
    _ = evalJS(webView, "document.getElementById('dir').click(); true", label: "click dir")
    waitUntil(label: "dir change") { harness.lastResult != nil }
    let dirItems = harness.lastResult?["items"] as? [[String: String]] ?? []
    precondition(dirItems.count == 2)
    precondition(dirItems[0]["name"] == "first.txt" && dirItems[1]["name"] == "second.txt")

    // 4. キャンセル時
    let openedBeforeCancel = harness.openedRequests.count
    harness.nextSelection = nil
    harness.onOpenPanel = nil
    _ = evalJS(webView, "document.getElementById('cancel').click(); true", label: "click cancel")
    waitUntil(label: "cancel open panel") { harness.openedRequests.count == openedBeforeCancel + 1 }
    let cancelCount = evalJS(webView, "document.getElementById('cancel').files.length", label: "cancel count") as? Int
    precondition(cancelCount == 0)
}

@main
struct OpenPanelTests {
    @MainActor
    static func main() {
        let app = NSApplication.shared
        app.setActivationPolicy(.accessory)
        app.finishLaunching()

        testPanelConfiguration()
        testPresentationGuards()
        testWebViewFileUpload()
        print("OpenPanelTests passed")
    }
}
