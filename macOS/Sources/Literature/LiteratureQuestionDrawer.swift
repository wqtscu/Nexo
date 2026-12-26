import ImageIO
import SwiftUI

// Reserve space for the reader itself. The PDF remains mounted during resizing.
struct ReaderQuestionLayout<Panel:View>:ViewModifier {
    var enabled=true
    @ViewBuilder var panel:(Binding<Bool>) -> Panel
    @State private var open=false
    @State private var width:CGFloat=370
    @State private var height:CGFloat=310
    @GestureState private var drag:CGSize = .zero
    func body(content:Content)->some View {
        GeometryReader { proxy in
            let size=proxy.size
            let stacked=size.width<660
            let preferred=stacked ? height-drag.height : width-drag.width
            let limit=stacked ? max(200,size.height-148) : max(308,size.width-320)
            let space=open && enabled ? min(limit,max(stacked ? 220:308,preferred)) : 0
            ZStack(alignment:.bottomTrailing) {
                content.frame(width:max(0,size.width-(stacked ? 0:space)),height:max(0,size.height-(stacked ? space:0)))
                    .clipped().frame(width:size.width,height:size.height,alignment:.topLeading)
                panel($open).frame(width:open ? (stacked ? size.width:space):nil,height:open ? (stacked ? space:size.height):nil)
                if open && enabled {
                    let area=stacked ? CGSize(width:size.width,height:space):CGSize(width:space,height:size.height)
                    Rectangle().fill(Ink.line).frame(width:stacked ? area.width:1,height:stacked ? 1:area.height)
                        .frame(width:stacked ? area.width:10,height:stacked ? 10:area.height).contentShape(Rectangle())
                        .gesture(DragGesture().updating($drag){value,state,_ in state=value.translation}.onEnded{value in
                            if stacked {height=min(limit,max(220,height-value.translation.height))}
                            else {width=min(limit,max(308,width-value.translation.width))}
                        })
                        .accessibilityLabel("调整论文问答大小")
                        .accessibilityAdjustableAction {direction in
                            let delta:CGFloat=direction == .increment ? 24 : -24
                            if stacked {height=min(limit,max(220,height+delta))}
                            else {width=min(limit,max(308,width+delta))}
                        }
                        .frame(width:area.width,height:area.height,alignment:.topLeading)
                }
            }
        }
    }
}

@MainActor struct LiteratureQuestionDrawer<Controls:View>: View {
    @EnvironmentObject private var model: WorkspaceModel
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.scenePhase) private var phase
    @Environment(\.workspaceSize) private var workspaceSize
    let project: String
    let document: String
    let page: Int
    let revision: String
    let sha256: String
    let selection: LiteratureWritingSelection?
    let locate: (LiteraturePDFPreview.Target) -> Void
    @Binding var open:Bool
    @ViewBuilder var controls: () -> Controls
    @State private var turns:[[String:Any]]=[]
    @State private var retryable=false
    @State private var confirmClear=false
    @State private var restored=false
    @State private var hovered=false
    @Namespace private var owlFlight
    @State private var task: Task<Void,Never>?
    @State private var working=false
    @State private var question=""
    @State private var asked=""
    @State private var answer=""
    @State private var status=""
    @State private var citations: [Entry]=[]
    @State private var savedCitations: Set<String>=[]

    private var request:[String:Any] { ["projectId":project,"documentId":document,"page":page,"indexRevision":revision,"sha256":sha256] }
    private var prompt: String {question.trimmingCharacters(in:.whitespacesAndNewlines)}
    private var reduceAnimation: Bool {reduceMotion || (model.settings.object("preferences")["reduceMotion"] as? Bool ?? false)}

    var body: some View {
        ZStack(alignment:.bottomTrailing) {
            if open {
                panel
            } else {
                Button {
                    show(true)
                } label: {
                    owl(play:hovered)
                        .frame(height:hovered ? 52 : 25,alignment:.top)
                        .clipped()
                        .frame(width:56,height:52,alignment:.bottom)
                        .contentShape(Rectangle())
                }.buttonStyle(.plain).help(L("论文提问")).accessibilityLabel(L("展开论文提问"))
                    .accessibilityIdentifier("literature.reader.question-tab")
                    .onHover { value in
                        withAnimation(reduceAnimation ? nil : .easeOut(duration:0.17)) {hovered=value}
                    }
            }
        }.padding(.trailing,open ? 0:12)
            .task(id:open) {
                guard open,!working,!restored else {return}
                do {
                    let value=try await model.call("literatureQuestionHistory",request)
                    guard !Task.isCancelled,!working,asked.isEmpty else {return}
                    turns=value.objects("turns")
                    if let last=turns.last {restore(last)}
                    restored=true
                } catch {if !Task.isCancelled {status="未读取到本版本问答历史，请稍后重试。"}}
            }
            .confirmationDialog("清除当前论文版本的本机问答历史？",isPresented:$confirmClear) {
                Button("清除历史",role:.destructive){run {
                    _=try await model.call("literatureClearQuestionHistory",request)
                    turns=[];asked="";answer="";citations=[];retryable=false
                }}
                Button("取消",role:.cancel){}
            }
            .onDisappear {task?.cancel();working=false}
    }

    private func restore(_ row:[String:Any]) {
        asked=row.string("question");answer=row.string("answer")
        citations=row.objects("citations").enumerated().map{Entry(raw:$0.element.merging(["id":String($0.offset)]){_,new in new})}
        savedCitations=[];status="";retryable=false
    }

    private func owl(play:Bool) -> some View {
        LiteratureQuestionOwl(play:play && phase == .active && !reduceAnimation)
            .frame(width:53,height:53)
            .matchedGeometryEffect(id:"reader.owl",in:owlFlight)
            .allowsHitTesting(false)
    }

    private var panel: some View {
        VStack(alignment:.leading,spacing:9) {
            HStack(spacing:7) {
                Menu {
                    Text("本机 · 当前 PDF 版本 · 最近 12 轮")
                    ForEach(turns.indices.reversed(),id:\.self){i in
                        let t=turns[i]
                        Button("第 \(t.int("page")) 页 · "+String(t.string("question").prefix(48))){restore(t)}
                    }
                    if !turns.isEmpty {
                        Divider()
                        Button("清除本版本问答历史…",role:.destructive){confirmClear=true}
                    }
                } label:{Label("问答历史 \(turns.count)",systemImage:"clock.arrow.circlepath").lineLimit(1)}
                    .menuStyle(.borderlessButton).disabled(working).help("仅保存当前 PDF 版本最近 12 轮，其他论文与聊天分开")
                Spacer(minLength:4)
                if let selection {
                    SmallButton(icon:"bookmark",title:"保存选段到个人素材库"){save(selection)}
                        .disabled(working).accessibilityIdentifier("literature.reader.save-excerpt")
                }
                SmallButton(icon:"sparkles",title:"提取并保存论文方法"){extractMethods()}
                    .disabled(working || !model.modelReady).accessibilityIdentifier("literature.reader.extract-methods")
                controls()
                SmallButton(icon:"xmark",title:"收起论文提问",action:close)
            }
            replyPane
            if retryable && !working && !asked.isEmpty {
                Button("重新核查本次提问"){question=asked;submit()}.buttonStyle(.link).disabled(!question.isEmpty)
            }
            if model.modelReady {
                Text(model.modelTitle+" · 提问与相关原文片段可能发送给模型").font(.caption).foregroundStyle(Ink.muted).lineLimit(2)
                    .help("只使用当前论文，保留本机最近 12 轮。续问可能包含前两轮提问。")
            } else {
                Text(L("可查看本机历史，连接模型后可提问。"))
                    .font(.caption).foregroundStyle(Ink.muted)
            }
            composer
        }.padding(12).frame(maxWidth:.infinity,maxHeight:.infinity)
            .background(Ink.surface)
            .accessibilityIdentifier("literature.reader.question-drawer")
    }

    private var replyPane: some View {
        ScrollView {
            VStack(alignment:.leading,spacing:9) {
                if !asked.isEmpty {
                    Text(asked).font(.callout).textSelection(.enabled)
                        .padding(.horizontal,12).padding(.vertical,8)
                        .background(Ink.selected,in:RoundedRectangle(cornerRadius:12))
                        .frame(maxWidth:.infinity,alignment:.trailing)
                }
                if !answer.isEmpty {MarkdownReply(text:answer).textSelection(.enabled)}
                ForEach(Array(citations.enumerated()), id:\.element.id) {index,citation in
                    citationRow(citation, number:index + 1)
                }
                if !status.isEmpty {Text(status).font(.caption).foregroundStyle(Ink.muted).lineLimit(3)}
                if working && answer.isEmpty {ProgressView().controlSize(.mini)}
            }.frame(maxWidth:.infinity,alignment:.leading)
        }.frame(maxWidth:.infinity,maxHeight:.infinity)
            .accessibilityIdentifier("literature.reader.reply")
    }

    private var composer: some View {
        WorkspaceComposer(editor:ComposerEditor(text:$question,placeholder:L("问这篇论文…"),contextID:document+revision,
                          onSend:submit,onChange:{},onEscape:close,onSelectMention:{false},onNavigateMention:{_ in false},
                          focusOnAppear:true,inputLabel:L("问这篇论文…")),
            editorIdentifier:"literature.reader.question",modelsLocked:working,
            canSend:!working && !prompt.isEmpty && (model.modelReady || saveCommand(prompt) || recallCommand(prompt)),
            sendTitle:L("询问原文"),sendIdentifier:"literature.reader.ask") {
            EmptyView()
        } leading: {
            EmptyView()
        } capacity: {
            EmptyView()
        } stop: {
            EmptyView()
        }
    }

    private func citationRow(_ row: Entry, number:Int) -> some View {
        let item=row.raw
        let excerpt=LiteratureWritingSelection(page:item.int("page"),excerpt:item.string("quote"))
        let saved=savedCitations.contains(row.id)
        return HStack(alignment:.top,spacing:6) {
            Button {
                locate(.init(page:excerpt.page,quote:excerpt.excerpt,context:item.string("context"),
                             anchor:PDFQuoteLocator.Anchor(item.object("pdfAnchor"))))
            } label:{
                HStack(alignment:.top,spacing:5) {
                    Text("[\(number)]").monospacedDigit()
                    Text("p.\(excerpt.page)  "+item.string("title",excerpt.excerpt)).lineLimit(2)
                }.frame(maxWidth:.infinity,alignment:.leading)
            }.font(.caption).buttonStyle(.link).accessibilityLabel("定位原文，第 \(excerpt.page) 页")
                .accessibilityIdentifier("literature.reader.citation.\(number)")
            SmallButton(icon:saved ? "bookmark.fill" : "bookmark",title:saved ? "已保存到个人素材库" : "保存这条原文引文"){
                save(excerpt,citation:row.id)
            }.disabled(working || saved)
        }
    }

    private func show(_ value: Bool) {
        withAnimation(reduceAnimation ? nil : .spring(response:0.35,dampingFraction:0.8)) {open=value}
    }

    private func close() {
        hovered=false
        show(false)
    }

    private func saveCommand(_ text: String) -> Bool {
        let action = #"^(?:(?:请|帮我|请帮我|please\s+|could you\s+|can you\s+))*\s*(?:保存|收录|记下|存到|save\s+|bookmark\s+|(?:提取|extract\s+).*(?:保存|save\b))"#
        return text.range(of:action,options:[.regularExpression,.caseInsensitive]) != nil
    }

    private func recallCommand(_ text:String) -> Bool {
        text.range(of:#"(?:刚才|之前|上次|上一个|上一轮|历史).{0,12}(?:问了什么|问的什么|问过什么|的问题|的提问)|问答历史|历史提问|what did I ask"#,options:[.caseInsensitive,.regularExpression]) != nil
    }
    private func submit() {
        let text=prompt
        guard !text.isEmpty, !working else{return}
        if saveCommand(text) {
            if ["方法","工艺","模型","实验条件","method","protocol","recipe"].contains(where:{text.lowercased().contains($0)}) {
                extractMethods(focus:text)
            } else if let selection {save(selection);question=""}
            else if citations.count==1,let citation=citations.first {
                save(.init(page:citation.raw.int("page"),excerpt:citation.raw.string("quote")),citation:citation.id)
                question=""
            } else {status=L("选中原文，或点击回答下方引文旁的书签。")}
            return
        }
        guard model.modelReady || recallCommand(text) else{return}
        var args=request
        args["question"]=text
        if let selection,selection.page==page {args["selected"]=selection.excerpt}
        asked=text;question="";answer="";citations=[];savedCitations=[];retryable=false
        run {
            let result=try await model.call("literatureAskReader",args,timeout:120)
            guard !Task.isCancelled else{return}
            turns=result.objects("turns");restored=true
            retryable=result["retryable"] as? Bool == true
            status=result.string("notice")
            answer=result.string("answer")
            citations=result.objects("citations").enumerated().map{Entry(raw:$0.element.merging(["id":String($0.offset)]){_,new in new})}
        }
    }

    private func save(_ excerpt: LiteratureWritingSelection,citation: String? = nil) {
        var args=request
        args["page"]=excerpt.page;args["excerpt"]=excerpt.excerpt;args["translation"]=excerpt.translation
        args["pdfAnchor"]=excerpt.anchor?.dictionary;args["raisedMarkers"]=excerpt.raisedMarkers
        run {
            _=try await model.call("literatureSaveWritingExcerpt",args)
            guard !Task.isCancelled else{return}
            if let citation {savedCitations.insert(citation)}
            status=L("已保存到个人素材库")
        }
    }

    private func extractMethods(focus: String = "") {
        guard model.modelReady else{status="请连接模型后提取方法。";return}
        var args=request
        args["focus"]=focus
        run {
            let result=try await model.call("literatureExtractMethods",args,timeout:160)
            guard !Task.isCancelled else{return}
            let items=result.objects("items")
            if items.isEmpty {status="未找到可核对的方法段落。";return}
            status="已保存 \(items.count) 条方法参考"
            asked=focus
            answer=items.map{ "**"+$0.string("title")+"**\n"+$0.string("summary") }.joined(separator:"\n\n")
            citations=items.map(Entry.init)
            savedCitations=Set(citations.map(\.id))
            if question==focus {question=""}
        }
    }

    private func run(_ operation: @escaping @MainActor () async throws -> Void) {
        guard !working else{return}
        working=true;status="";show(true)
        task=Task {
            defer {if !Task.isCancelled {working=false}}
            do {try await operation()}
            catch {if !Task.isCancelled {status=error.localizedDescription;retryable = !asked.isEmpty && answer.isEmpty}}
        }
    }
}

private struct LiteratureQuestionOwl: View {
    let play: Bool
    @State private var frame = 0

    private static let frames: [CGImage] = {
        guard let url = Bundle.main.url(forResource:"reader-owl",withExtension:"png",subdirectory:"ambient/companion"),
              let source = CGImageSourceCreateWithURL(url as CFURL,nil),
              let atlas = CGImageSourceCreateImageAtIndex(source,0,nil), atlas.height > 0,
              atlas.width % atlas.height == 0 else { return [] }
        let side = atlas.height
        return (0..<(atlas.width / side)).compactMap {
            atlas.cropping(to:CGRect(x:$0 * side,y:0,width:side,height:side))
        }
    }()

    var body: some View {
        Group {
            if Self.frames.indices.contains(frame) {
                Image(decorative:Self.frames[frame],scale:2).resizable().scaledToFit()
                    .frame(width:49,height:49)
            } else {
                Image(systemName:"text.bubble").font(.system(size:16,weight:.medium)).foregroundStyle(Ink.muted)
            }
        }
        .accessibilityHidden(true)
        .task(id:play) {
            frame=0
            guard play else { return }
            for next in Self.frames.indices.dropFirst() {
                do { try await Task.sleep(for:.milliseconds(180)) }
                catch { return }
                guard !Task.isCancelled else { return }
                frame=next
            }
            do { try await Task.sleep(for:.milliseconds(180)) }
            catch { return }
            if !Task.isCancelled { frame=0 }
        }
    }
}
