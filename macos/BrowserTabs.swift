// スレッドごとのタブ。ページの位置は他のタブを閉じると変わるので、同一性で探す。
struct BrowserTabs<Page: AnyObject> {
    private(set) var pages: [Page] = []
    var selected = 0

    mutating func append(_ page: Page) {
        selected = pages.count
        pages.append(page)
    }

    mutating func close(_ page: Page, returningTo opener: Page?) {
        guard let index = pages.firstIndex(where: { $0 === page }) else { return }
        pages.remove(at: index)
        if index == selected {
            selected = pages.firstIndex(where: { $0 === opener }) ?? max(0, min(index, pages.count - 1))
        } else if index < selected {
            // バックグラウンドで閉じた場合は、利用者が選んだタブを維持する。
            selected -= 1
        }
    }
}
