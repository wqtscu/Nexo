import AppKit
import SwiftUI

struct LiteratureWritingSelection: Equatable {
    let page: Int
    let excerpt: String
    var translation = ""
    var anchor: PDFQuoteLocator.Anchor?
    var raisedMarkers: [String] = []

    init(page: Int, excerpt: String, translation: String = "") {
        self.page=page;self.excerpt=excerpt;self.translation=translation
    }

    init(_ selection: LiteraturePDFPreview.Selection) {
        self.init(page:selection.page,excerpt:selection.text)
        anchor=PDFQuoteLocator.Anchor(text:selection.pageText,range:selection.range,quote:selection.text)
        raisedMarkers=selection.raisedReferenceMarkers
    }

    func arguments(project: String, source: [String:Any]) -> [String:Any] {
        let paper=source.object("document")
        var args: [String:Any] = ["projectId":project,"documentId":paper.string("id"),"page":page,
            "indexRevision":source.string("indexRevision"),"sha256":paper.string("sha256"),
            "excerpt":excerpt,"translation":translation,"raisedMarkers":raisedMarkers]
        args["pdfAnchor"]=anchor?.dictionary
        return args
    }
}

@MainActor struct LiteratureWritingLibrary: View {
    @EnvironmentObject private var model: WorkspaceModel
    @AppStorage("literatureWritingListWidth") private var preferredListWidth = SidebarSizing.defaultWidth
    @State private var kind = "excerpt"
    @State private var query = ""
    @State private var items: [Entry] = []
    @State private var nextOffset: Int?
    @State private var selected: String?
    @State private var excerpt: [String:Any] = [:]
    @State private var source: LiteratureEvidenceSource?
    @State private var remove: Entry?
    @State private var issue = ""
    @State private var loading = false

    var body: some View {
        VStack(spacing:0) {
            HStack(spacing:10) {
                NexoTitle(L("个人素材库"))
                Spacer()
                HStack(spacing:6) {
                    Image(systemName:"magnifyingglass").foregroundStyle(Ink.muted)
                    TextField(L("搜索素材"),text:$query).textFieldStyle(.plain)
                        .accessibilityIdentifier("literature.writing.search")
                }.padding(7).frame(maxWidth:220).background(Ink.soft,in:RoundedRectangle(cornerRadius:7))
            }.padding(.horizontal,18).frame(height:62)
            HStack {
                Picker(L("素材类型"),selection:$kind) {
                    Text(L("写作摘录")).tag("excerpt")
                    Text(L("方法参考")).tag("method")
                }.labelsHidden().pickerStyle(.segmented).fixedSize()
                Spacer()
            }.padding(.horizontal,14).padding(.bottom,8)
            Divider()
            if !issue.isEmpty {
                Text(issue).font(.caption).foregroundStyle(Ink.muted).frame(maxWidth:.infinity,alignment:.leading).padding(9)
            }
            if items.isEmpty {
                if loading {
                    ProgressView().frame(maxWidth:.infinity,maxHeight:.infinity)
                } else {
                    ContentUnavailableView(query.isEmpty ? (kind=="method" ? "还没有方法参考" : "还没有写作摘录") : "没有匹配的素材",systemImage:"bookmark",
                        description:query.isEmpty ? Text(kind=="method" ? "在论文提问框中点击提取并保存方法。" : "在 PDF 选中文字，点击书签保存。") : nil)
                }
            } else {
                GeometryReader { geometry in
                HStack(spacing:0) {
                    VStack(spacing:0) {
                        List(selection:$selected) {
                            ForEach(items) {item in
                                Button {selected=item.id} label: {
                                    VStack(alignment:.leading,spacing:5) {
                                        Text(item.raw.string("materialTitle",item.raw.string("title"))).font(.callout.weight(.semibold)).lineLimit(2)
                                        Text(item.raw.string("preview")).font(.caption).foregroundStyle(.secondary).lineLimit(2)
                                    }.padding(8).frame(maxWidth:.infinity,alignment:.leading).contentShape(Rectangle())
                                }.buttonStyle(.plain).tag(item.id).listRowInsets(EdgeInsets())
                                    .contextMenu {Button("移除素材",role:.destructive){remove=item}}
                            }
                        }.listStyle(.plain).scrollContentBackground(.hidden)
                        if let nextOffset {
                            Button("加载更多"){Task{await load(offset:nextOffset)}}.buttonStyle(.link).padding(8).disabled(loading)
                        }
                    }.frame(width:SidebarSizing.width(preferredListWidth,in:geometry.size.width)).background(Ink.sidebar)
                    SidebarResizeHandle(width:$preferredListWidth,availableWidth:geometry.size.width)
                        .frame(width:SidebarSizing.dividerWidth)
                    detail
                }
                }
            }
        }.frame(maxWidth:.infinity,maxHeight:.infinity).background(Ink.canvas)
            .task(id:[kind,query]){await load()}
            .task(id:selected){await read(selected)}
            .workspacePage(item:$source){LiteratureEvidenceReader(source:$0.resolved)}
            .confirmationDialog("移除这条写作素材？",isPresented:Binding(get:{remove != nil},set:{if !$0 {remove=nil}}),presenting:remove){item in
                Button("移除素材",role:.destructive){Task{await removeExcerpt(item)}}
            }
    }

    @ViewBuilder private var detail: some View {
        if excerpt.string("id") == selected, !excerpt.isEmpty {
            let paper=excerpt.object("paper")
            let method=excerpt.object("method")
            let metadata = [paper.string("journal"), StructuredExperimentDraft.text(paper["year"]),
                            String(format:L("PDF 第 %ld 页"),excerpt.int("page")),excerpt.string("sectionTitle")].filter{!$0.isEmpty}
            ScrollView {
                VStack(alignment:.leading,spacing:14) {
                    Text(method.string("title",paper.string("title"))).font(.title3.weight(.semibold)).textSelection(.enabled)
                    if !method.isEmpty {Text(paper.string("title")).font(.callout).foregroundStyle(Ink.muted).textSelection(.enabled)}
                    Text(metadata.joined(separator:" · ")).font(.caption).foregroundStyle(Ink.muted)
                    if !method.isEmpty {
                        Text(method.string("summary")).font(.body).lineSpacing(4).textSelection(.enabled)
                        let parameters=method.objects("parameters")
                        ForEach(parameters.indices,id:\.self) { index in
                            let parameter=parameters[index]
                            Text(parameter.string("name")+"  "+parameter.string("value")).font(.callout.monospacedDigit()).textSelection(.enabled)
                        }
                        Divider()
                        Text("原文依据").font(.subheadline.weight(.semibold))
                    }
                    Text(excerpt.string("excerpt")).font(.body).lineSpacing(4).textSelection(.enabled)
                    if !excerpt.string("translation").isEmpty {
                        Text(excerpt.string("translation")).font(.callout).lineSpacing(4)
                            .foregroundStyle(Ink.muted).textSelection(.enabled)
                    }
                    let references=excerpt.objects("references")
                    if !references.isEmpty {
                        Divider()
                        Text("选段引文").font(.subheadline.weight(.semibold))
                        ForEach(references.indices,id:\.self) {index in
                            let ref=references[index]
                            VStack(alignment:.leading,spacing:4) {
                                Text(ref.string("marker") + (ref.int("page") > 0 ? " · PDF 第 \(ref.int("page")) 页" : " · 待核对"))
                                    .font(.caption.weight(.semibold)).foregroundStyle(Ink.muted)
                                if !ref.string("entry").isEmpty {Text(ref.string("entry")).font(.callout).textSelection(.enabled)}
                            }
                        }
                    }
                    HStack(spacing:13) {
                        Button {Task{await openOriginal(excerpt)}} label:{Label(L("定位原文"),systemImage:"scope")}
                            .accessibilityIdentifier("literature.writing.open-original")
                        Button {copy(excerpt)} label:{Label(L("复制素材与引文"),systemImage:"doc.on.doc")}
                    }.buttonStyle(.link)
                }.frame(maxWidth:680,alignment:.leading).padding(24).frame(maxWidth:.infinity,alignment:.topLeading)
            }
        } else {
            ProgressView().frame(maxWidth:.infinity,maxHeight:.infinity)
        }
    }

    private func load(offset: Int = 0) async {
        let text=query, category=kind
        loading=true
        defer {if text==query && category==kind && !Task.isCancelled {loading=false}}
        do {
            if !text.isEmpty && offset==0 {try await Task.sleep(for:.milliseconds(180))}
            let result=try await model.call("literatureWritingExcerpts",["query":text,"offset":offset,"kind":category])
            guard !Task.isCancelled,text==query,category==kind else{return}
            let rows=result.objects("items").map{Entry(raw:$0)}
            items=offset==0 ? rows : items+rows
            nextOffset=result["nextOffset"] as? Int
            if !items.contains(where:{$0.id==selected}) {selected=items.first?.id}
            issue=""
        } catch {if !Task.isCancelled,text==query,category==kind {issue=error.localizedDescription}}
    }

    private func read(_ id: String?) async {
        guard let id else {excerpt=[:];return}
        do {
            let result=try await model.call("literatureWritingExcerpt",["id":id])
            if !Task.isCancelled,selected==id {excerpt=result;issue=""}
        } catch {if !Task.isCancelled,selected==id {issue=error.localizedDescription}}
    }

    private func openOriginal(_ item: [String:Any]) async {
        do {
            let result=try await model.call("literatureSource",["projectId":item.string("projectId"),
                "documentId":item.string("documentId"),"page":item.int("page"),"indexRevision":item.string("indexRevision"),
                "includeArchived":true,"expectedSha256":item.string("sha256")])
            source=LiteratureEvidenceSource(resolved:result.merging(["evidenceExcerpt":item.string("excerpt"),
                "pdfAnchor":item.object("pdfAnchor")]){_,new in new})
        } catch {issue=error.localizedDescription}
    }

    private func copy(_ item: [String:Any]) {
        let paper=item.object("paper")
        let fields=[(paper["authors"] as? [String] ?? []).joined(separator:", "),paper.string("title"),
                    paper.string("journal"),StructuredExperimentDraft.text(paper["year"]),paper.string("doi"),
                    "PDF 第 \(item.int("page")) 页",item.string("sectionTitle")].filter{!$0.isEmpty}
        let method=item.object("method")
        var parts=[fields.joined(separator:" · ")]
        if !method.isEmpty {parts += [method.string("title"),method.string("summary")]}
        parts.append(item.string("excerpt"))
        if !item.string("translation").isEmpty {parts.append(item.string("translation"))}
        let refs=item.objects("references").map{ref in
            [ref.string("marker"),ref.string("entry","待核对"),ref.string("doi")].filter{!$0.isEmpty}.joined(separator:" ")
        }
        if !refs.isEmpty {parts.append("选段引文\n"+refs.joined(separator:"\n"))}
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(parts.joined(separator:"\n\n"),forType:.string)
    }

    private func removeExcerpt(_ item: Entry) async {
        do {
            _ = try await model.call("literatureRemoveWritingExcerpt",["id":item.id])
            await load()
        } catch {issue=error.localizedDescription}
    }
}
