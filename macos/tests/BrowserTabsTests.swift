@main
struct BrowserTabsTests {
    final class Page {}

    static func main() {
        let opener = Page(), other = Page(), popup = Page()
        var group = BrowserTabs<Page>()
        group.append(opener)
        group.append(other)
        group.selected = 0
        group.append(popup)
        var hidden = group

        // 直前の位置ではなく、別窓を開いたページを選ぶ。
        group.close(popup, returningTo: opener)
        precondition(group.pages.count == 2 && group.pages[group.selected] === opener)
        group.close(popup, returningTo: opener)
        precondition(group.pages.count == 2)

        // 別のタブを選んでいる間に、手前のタブが自分で閉じる。
        hidden.append(Page())
        let active = hidden.pages[hidden.selected]
        hidden.close(popup, returningTo: opener)
        precondition(hidden.pages[hidden.selected] === active)

        // 開いた元を先に閉じていたら、残ったタブを選ぶ。
        group.append(popup)
        group.close(opener, returningTo: nil)
        precondition(group.pages[group.selected] === popup)
        group.close(popup, returningTo: opener)
        precondition(group.pages[group.selected] === other)
        group.close(other, returningTo: nil)
        precondition(group.pages.isEmpty && group.selected == 0)
    }
}
