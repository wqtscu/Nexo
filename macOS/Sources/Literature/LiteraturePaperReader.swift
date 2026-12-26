import SwiftUI

struct LiteraturePageControls<Chapters: View>: View {
    let page: Int
    let count: Int
    let bilingual: Bool
    let turn: (Int) -> Void
    let toggleBilingual: () -> Void
    @ViewBuilder var chapters: () -> Chapters

    var body: some View {
        SmallButton(icon:"chevron.left",title:"上一页"){turn(page - 1)}
            .disabled(page <= 1).help(L("上一页")).accessibilityLabel(L("上一页"))
        Text("\(page) / \(count)").font(.caption.monospacedDigit()).fixedSize()
        SmallButton(icon:"chevron.right",title:"下一页"){turn(page + 1)}
            .disabled(page >= count).help(L("下一页")).accessibilityLabel(L("下一页"))
        chapters()
        Spacer(minLength: 0)
        Button(action: toggleBilingual) {
            Label(L("对照阅读"), systemImage: "character.book.closed")
                .fixedSize().foregroundStyle(bilingual ? Ink.accent : Ink.text)
        }
        .help(L(bilingual ? "阅读 PDF" : "中英对照阅读")).accessibilityLabel(L("中英对照阅读"))
        if bilingual { LiteratureTranslationFontControl() }
    }
}

// Both the collection and a saved citation use the same PDF/translation layout and selection logic.
struct LiteraturePaperPane: View {
    let project: String
    let source: [String: Any]
    let requestedPage: Int
    let quote: String
    var anchor: PDFQuoteLocator.Anchor? = nil
    var navigationSequence = 0
    let bilingual: Bool
    @Binding var page: Int
    @Binding var selection: LiteraturePDFPreview.Selection?
    @Binding var viewport: LiteraturePDFPreview.Viewport?
    @Binding var target: LiteraturePDFPreview.Target?
    var acceptsEvents: () -> Bool = { true }
    var writingSelection: ((LiteratureWritingSelection?) -> Void)? = nil
    @StateObject private var readingPair = PDFReadingPair()

    var body: some View {
        GeometryReader { geometry in
            let paneWidth = max(0, (geometry.size.width - 1) / 2)
            let document = source.object("document")
            let revision = source.string("indexRevision")
            HStack(spacing:0) {
                LiteraturePDFPreview(path: source.string("path"), page: requestedPage, quote: quote, anchor: anchor,
                    navigationSequence: navigationSequence, target: target, openingPage: page,
                    physicalViewportOnly:bilingual,readingPair:bilingual ? readingPair : nil,
                    onSelectionChanged: { value in
                        guard acceptsEvents(), selection != value else { return }
                        selection = value
                        if let value {
                            writingSelection?(nil)
                            target = nil
                            if bilingual { page = value.page }
                        }
                    }, onVisiblePageChanged: { value in
                        if acceptsEvents(), page != value { page = value }
                    }, onViewportChanged: bilingual ? { value in
                        if acceptsEvents(), page != value.page { page = value.page }
                    } : nil)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .frame(width: bilingual ? paneWidth : nil)
                    .modifier(ReaderQuestionLayout(enabled:!bilingual) { presented in
                        if !bilingual && !revision.isEmpty {
                            LiteratureQuestionDrawer(project:project,document:document.string("id"),page:page,
                                revision:revision,sha256:document.string("sha256"),
                                selection:selection.map(LiteratureWritingSelection.init),locate:{ destination in
                                    if acceptsEvents() {target=destination}
                                },open:presented) {EmptyView()}.id(document.string("id")+revision)
                        }
                    })
                    .onDisappear { if acceptsEvents() { selection = nil; viewport = nil } }
                if bilingual {
                    Rectangle().fill(Color(nsColor: .separatorColor))
                        .frame(width:1).accessibilityHidden(true)
                    LiteratureBilingualReader(project: project, document: document.string("id"), page: page,
                        revision: revision, pageCount: document.int("pageCount"),
                        pdfSelection: selection, viewport: viewport, pdfPath: source.string("path"), readingPair: readingPair, resumeSync: {
                            guard acceptsEvents() else { return }
                            viewport = nil
                            readingPair.align()
                        }, locate: { destination in
                            guard acceptsEvents() else { return }
                            if destination.scrollPosition != nil {
                                viewport=nil
                                if destination.page != page {page=destination.page}
                            }
                            target=destination
                        }, writingSelection: writingSelection, sha256: document.string("sha256"))
                        .id(document.string("id") + revision)
                        .frame(width:paneWidth)
                }
            }
        }
        .onChange(of:bilingual) { _,enabled in if !enabled {writingSelection?(nil)} }
    }
}

struct LiteratureEvidenceSource: Identifiable {
    let id = UUID()
    let resolved: [String: Any]
}

// Kept on the caller's navigation stack so Back returns to the originating record and tab.
// The source was resolved using the citation's saved revision and digest. Page changes use that PDF only.
struct LiteratureEvidenceReader: View {
    let source: [String: Any]
    @Environment(\.dismiss) private var dismiss
    @State private var requestedPage: Int
    @State private var page: Int
    @State private var navigationSequence = 0
    @State private var bilingual = false
    @State private var selection: LiteraturePDFPreview.Selection?
    @State private var viewport: LiteraturePDFPreview.Viewport?
    @State private var target: LiteraturePDFPreview.Target?

    init(source: [String: Any]) {
        self.source = source
        let start = max(1, source.int("page"))
        _requestedPage = State(initialValue: start)
        _page = State(initialValue: start)
    }

    var body: some View {
        let document = source.object("document")
        let title = document.string("title")
        let hasPDF = !source.string("path").isEmpty
        let atCitation = requestedPage == source.int("page")
        VStack(spacing: 0) {
            HStack(spacing: 8) {
                Text(title).font(.subheadline.weight(.medium)).lineLimit(1).help(title)
                Spacer(minLength: 0)
                if hasPDF {
                    LiteraturePageControls(page: page, count: document.int("pageCount"), bilingual: bilingual,
                        turn: { destination in
                            selection = nil; target = nil; viewport = nil
                            page = destination; requestedPage = destination
                            navigationSequence += 1
                        }, toggleBilingual: {
                            if requestedPage != page { requestedPage = page; navigationSequence += 1 }
                            target = nil; viewport = nil; bilingual.toggle()
                        }) { EmptyView() }
                }
            }
            .buttonStyle(.plain).padding(.horizontal, 12).frame(height: 36)
            Divider()
            if hasPDF {
                LiteraturePaperPane(project: document.string("projectId"), source: source, requestedPage: requestedPage,
                    quote: atCitation ? source.string("evidenceExcerpt") : "",
                    anchor: atCitation ? PDFQuoteLocator.Anchor(source.object("pdfAnchor")) : nil,
                    navigationSequence: navigationSequence, bilingual: bilingual, page: $page,
                    selection: $selection, viewport: $viewport, target: $target)
            } else {
                Text(L("此文献暂无可用 PDF")).foregroundStyle(Ink.muted)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Ink.surface).clipShape(RoundedRectangle(cornerRadius: 16))
        .onExitCommand { dismiss() }
    }
}
