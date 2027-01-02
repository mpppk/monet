import AppKit
import WebKit

struct OpenPanelRequest: Equatable {
    let allowsMultipleSelection: Bool
    let allowsDirectories: Bool

    init(allowsMultipleSelection: Bool, allowsDirectories: Bool) {
        self.allowsMultipleSelection = allowsMultipleSelection
        self.allowsDirectories = allowsDirectories
    }

    init(_ parameters: WKOpenPanelParameters) {
        self.allowsMultipleSelection = parameters.allowsMultipleSelection
        self.allowsDirectories = parameters.allowsDirectories
    }
}

@MainActor
enum OpenPanel {
    static func make(for request: OpenPanelRequest) -> NSOpenPanel {
        let panel = NSOpenPanel()
        panel.allowsMultipleSelection = request.allowsMultipleSelection
        panel.canChooseDirectories = request.allowsDirectories
        panel.canChooseFiles = !request.allowsDirectories
        return panel
    }

    static func selectedURLs(response: NSApplication.ModalResponse, urls: [URL]) -> [URL]? {
        response == .OK && !urls.isEmpty ? urls : nil
    }

    static func canPresent(in window: NSWindow?, isActiveTab: Bool) -> Bool {
        guard isActiveTab, let window, window.isVisible, !window.isMiniaturized,
              window.attachedSheet == nil else {
            return false
        }
        return true
    }

    static func present(
        for parameters: WKOpenPanelParameters,
        in window: NSWindow?,
        isActiveTab: Bool,
        completionHandler: @escaping ([URL]?) -> Void
    ) {
        present(
            for: OpenPanelRequest(parameters),
            in: window,
            isActiveTab: isActiveTab,
            completionHandler: completionHandler
        )
    }

    static func present(
        for request: OpenPanelRequest,
        in window: NSWindow?,
        isActiveTab: Bool,
        presentSheet: (@MainActor (NSOpenPanel, NSWindow, @escaping (NSApplication.ModalResponse) -> Void) -> Void)? = nil,
        completionHandler: @escaping ([URL]?) -> Void
    ) {
        guard canPresent(in: window, isActiveTab: isActiveTab), let host = window else {
            completionHandler(nil)
            return
        }
        let panel = make(for: request)
        let finish: (NSApplication.ModalResponse) -> Void = { response in
            completionHandler(selectedURLs(response: response, urls: panel.urls))
        }
        if let presentSheet {
            presentSheet(panel, host, finish)
        } else {
            panel.beginSheetModal(for: host, completionHandler: finish)
        }
    }
}
