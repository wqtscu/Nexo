import SwiftUI
import AppKit

// The preview is a view of stored replies, never a second model request or a copied image.
struct RecentReplyView:View {
    @EnvironmentObject var m:WorkspaceModel
    var body:some View {
        HStack(spacing:8){
            Image(systemName:"text.bubble").font(.system(size:10)).foregroundStyle(Ink.muted)
            if let reply=m.latestReply {
                let result = reply.raw.object("marketResult")
                let preview = result.object("edit").isEmpty ? MarketRunPreview.compactSummary(result) : nil
                if let preview {
                    Text(verbatim:preview).font(.caption).lineLimit(1).foregroundStyle(Ink.muted).frame(maxWidth:.infinity,alignment:.leading)
                } else {
                    let firstLine = MarkdownBlocks.preview(reply.raw.string("text"))
                    Text((try? AttributedString(markdown:firstLine,options:.init(interpretedSyntax:.inlineOnlyPreservingWhitespace))) ?? AttributedString(firstLine))
                        .font(.caption).lineLimit(1).foregroundStyle(Ink.muted).frame(maxWidth:.infinity,alignment:.leading)
                }
            }
            else {Text(L("尚无回复，可以继续描述你的任务。")).font(.caption).foregroundStyle(Ink.muted);Spacer()}
            Button{m.assemblyFocus=false;m.showingHistory=true}label:{Image(systemName:"chevron.up").font(.system(size:10)).frame(width:24,height:24)}.buttonStyle(.plain).foregroundStyle(Ink.muted).help(L("展开对话")).accessibilityLabel(L("展开完整对话"))
        }.padding(.horizontal,10).frame(height:24)
    }
}

private struct ChatFolderSource: View {
    let source: [String:Any]
    @State private var expanded = false
    var body: some View {
        let files = source.objects("files")
        VStack(alignment: .trailing, spacing: 4) {
            Button { expanded.toggle() } label: {
                HStack(spacing: 6) {
                    Image(systemName: "folder")
                    Text(verbatim: source.string("name")).lineLimit(1).truncationMode(.middle)
                    Text(String(format: L("%ld 个文件"), files.count)).fixedSize()
                    Image(systemName: expanded ? "chevron.down" : "chevron.right").font(.caption2)
                }.contentShape(Rectangle())
            }.buttonStyle(.plain).accessibilityIdentifier("chat.folder.source")
            if expanded {
                ForEach(files.indices, id: \.self) { index in
                    let item = files[index]
                    Text(verbatim: item.string("name")+" · "+String(item.string("sha256").prefix(12)))
                        .lineLimit(2).textSelection(.enabled).help(item.string("sha256"))
                }
            }
        }.font(.caption).foregroundStyle(Ink.muted)
    }
}

private struct ConversationBounds: Equatable {
    let frame: CGRect
    let viewport: CGFloat
}

private struct ConversationBottomKey: PreferenceKey {
    static let defaultValue: ConversationBounds? = nil
    static func reduce(value: inout ConversationBounds?, nextValue: () -> ConversationBounds?) {
        value = nextValue() ?? value
    }
}

// Keep geometry bookkeeping out of SwiftUI's update graph. Only a change in
// follow mode should invalidate the rows when someone scrolls through a long chat.
private final class ConversationFollow {
    enum Action { case follow, readHistory, alignEnd, unchanged }
    private var previous: ConversationBounds?
    private var session: String?
    private var newest: String?

    func update(_ next: ConversationBounds, sessionID: String, messageID: String?,
                following: Bool, streaming: Bool) -> Action {
        defer {
            previous = next
            session = sessionID
            newest = messageID
        }
        guard session == sessionID, let old = previous else { return .unchanged }
        let distance = next.frame.maxY - next.viewport
        let isNewMessage = newest != messageID
        let grew = next.frame.height > old.frame.height + 0.5
        let movedUp = next.frame.minY > old.frame.minY + 1
        if distance <= 2 { return .follow }
        // A wheel/trackpad gesture towards earlier text wins over simultaneous arrivals.
        if movedUp && distance > 10 { return .readHistory }
        if following && (isNewMessage || (streaming && grew) || next.viewport < old.viewport - 1) {
            return .alignEnd
        }
        if !streaming && grew && distance > 10 { return .readHistory }
        return .unchanged
    }
}

private struct MessageArrival: ViewModifier {
    let enabled: Bool
    @State private var visible = false

    func body(content: Content) -> some View {
        content.opacity(!enabled || visible ? 1 : 0.45)
            .offset(y: !enabled || visible ? 0 : 5)
            .onAppear {
                guard !visible else { return }
                withAnimation(enabled ? .easeOut(duration: 0.16) : nil) { visible = true }
            }
    }
}

struct HistoryView:View {
    @EnvironmentObject var m:WorkspaceModel
    var compact=false
    var primary=false
    @Environment(\.accessibilityReduceMotion) private var systemReduceMotion
    @State private var follow = ConversationFollow()
    @State private var nearBottom=true
    @State private var citationSelection:LiteratureCitationSelection?
    @State private var researchResult:ResearchResultRequest?
    @State private var evidenceVersion:ResearchRecordVersionRequest?
    var body:some View {
        let animate = !systemReduceMotion && m.settings.object("preferences")["reduceMotion"] as? Bool != true
        let messages = m.messages
        let rows = ConversationGroup.history(messages, marketAgent:m.workspace.object("marketAgent"), running:m.currentChatRunning)
        VStack(spacing:0){
            if !m.workspace.string("researchRetentionIssue").isEmpty{Label(m.workspace.string("researchRetentionIssue"),systemImage:"exclamationmark.triangle").font(.system(size:12)).foregroundStyle(.orange).padding(12)}
            if !primary {HStack(spacing:8){
                Image(systemName:"bubble.left.and.bubble.right").font(.system(size:12)).foregroundStyle(Ink.muted)
                Text(L("对话")).font(.callout).fontWeight(.medium)
                Spacer()
                Menu{Button(L("清空聊天记录（保留图和数据）"),role:.destructive){m.clearMessages()}.disabled(m.busy)}label:{Image(systemName:"ellipsis")}.menuStyle(.borderlessButton).menuIndicator(.hidden).frame(width:22)
                if !primary {SmallButton(icon:"chevron.down",title:"收起对话"){m.showingHistory=false}}
            }.padding(.horizontal,16).frame(height:compact ? 34:46)
            Rectangle().fill(Ink.line.opacity(0.45)).frame(height:0.5).padding(.horizontal,16)}
            GeometryReader {viewport in
                let showsTaskProgress = m.currentChatRunning && m.workspace.object("pendingApproval").isEmpty
                if rows.isEmpty && !showsTaskProgress {
                    if !m.workspace.object("marketAgent").isEmpty { Color.clear }
                    else if primary {EmptyConversationView()}
                    else {Color.clear}
                }else{ScrollViewReader {scroll in
                    ScrollView {
                        // Keep the growing reply and end anchor outside the lazy history. Its
                        // estimated heights can otherwise pull the reader back down on every update.
                        VStack(alignment: .leading, spacing: compact ? 12 : 20) {
                            LazyVStack(alignment: .leading, spacing: compact ? 12 : 20) {
                                if m.workspace.object("historyPage").int("earlier")>0, let first=messages.first {
                                    Button(L("查看更早消息")){m.loadHistory(before:first.id)}.buttonStyle(.plain).foregroundStyle(Ink.accent)
                                }
                                ForEach(rows){row in
                                    if row.isActivity {
                                        AgentStepsView(entries: row.entries, animate: animate).id(row.id)
                                    } else {
                                        ForEach(row.entries) { message in
                                            let sent = message.id == messages.last?.id && message.raw.string("role") == "user"
                                            messageRow(message, width: max(160, viewport.size.width - 36))
                                                .modifier(MessageArrival(enabled: animate && sent && m.currentChatRunning))
                                                .id(message.id)
                                        }
                                    }
                                }
                                let team = m.workspace.object("teamRun")
                                if !team.isEmpty && team.string("status") != "running" && !messages.contains(where: { $0.raw.object("teamRun").string("id") == team.string("id") }) {
                                    ResearchTeamRunView(run: team).id(team.string("id"))
                                }
                            }
                            if m.workspace.object("historyPage").int("newer")>0 {
                                Button(L("回到最新消息")){m.loadHistory()}.buttonStyle(.plain).foregroundStyle(Ink.accent)
                            }
                            if showsTaskProgress {AgentWaitingView().modifier(MessageArrival(enabled:animate))}
                            // The anchor must include the bottom inset. Otherwise reaching it looks like scrolling up.
                            Color.clear.frame(height: 17).id("conversation-end")
                        }.padding(.horizontal,18).padding(.top,14)
                            .background {
                                GeometryReader { content in
                                    Color.clear.preference(key: ConversationBottomKey.self, value: ConversationBounds(
                                        frame: content.frame(in: .named("conversation-scroll")),
                                        viewport: viewport.size.height
                                    ))
                                }
                            }
                    }.coordinateSpace(name:"conversation-scroll").scrollDisabled(messages.isEmpty).scrollIndicators(messages.isEmpty ? .hidden:.automatic)
                    .onPreferenceChange(ConversationBottomKey.self) { bounds in
                        guard let bounds else { return }
                        switch follow.update(bounds, sessionID: m.selectedID, messageID: messages.last?.id,
                                             following: nearBottom, streaming: showsTaskProgress) {
                        case .follow: if !nearBottom { nearBottom = true }
                        case .readHistory: if nearBottom { nearBottom = false }
                        case .alignEnd: scroll.scrollTo("conversation-end", anchor: .bottom)
                        case .unchanged: break
                        }
                    }
                    .task(id:m.chatRunAnchor){
                        if let target=m.chatRunAnchor, target.sessionID==m.selectedID {
                            nearBottom=false
                            await Task.yield()
                            guard !Task.isCancelled else{return}
                            scroll.scrollTo(target.messageID,anchor:.top)
                        } else {
                            nearBottom = true
                            await Task.yield()
                            if !Task.isCancelled && m.chatRunAnchor==nil {scroll.scrollTo("conversation-end",anchor:.bottom)}
                        }
                    }
                    .onChange(of: messages.last?.id) { _, _ in
                        guard nearBottom else { return }
                        scroll.scrollTo("conversation-end", anchor: .bottom)
                    }
                    .onChange(of:m.selectedID){_,_ in if m.chatRunAnchor==nil {nearBottom=true;scroll.scrollTo("conversation-end",anchor:.bottom)}}
                    .overlay(alignment: .bottom) {
                        if !nearBottom {
                            latestButton(running: showsTaskProgress) {
                                withAnimation(animate ? .easeOut(duration: 0.18) : nil) {
                                    scroll.scrollTo("conversation-end", anchor: .bottom)
                                }
                                nearBottom = true
                            }
                        }
                    }
                }
            }}
        }.frame(maxWidth:.infinity,maxHeight:.infinity).foregroundStyle(Ink.text)
        .workspacePage(item:$citationSelection){selection in LiteratureCitationSheet(selection:selection)}
        .workspacePage(item:$evidenceVersion){r in ResearchRecordVersionSheet(projectID:r.projectID,record:r.record).environmentObject(m)}
        .workspacePage(item:$researchResult){r in ResearchResultSheet(request:r).environmentObject(m)}
    }
    private func latestStatus(running: Bool) -> String {
        if running { return L(m.currentStatus) }
        if !m.workspace.object("pendingApproval").isEmpty { return L("待确认") }
        let task = m.workspace.object("agentRun")
        if task["canResume"] as? Bool == true { return L("上次任务未完成") }
        if task.string("status") == "completed" { return L("已完成") }
        return ""
    }

    private func latestButton(running: Bool, action: @escaping () -> Void) -> some View {
        let status = latestStatus(running: running)
        return Button(action: action) {
            HStack(spacing: 8) {
                if !status.isEmpty && !compact {
                    Text(status).font(.system(size: 12, weight: .medium))
                        .lineLimit(1).frame(maxWidth: 210).fixedSize(horizontal: true, vertical: false).foregroundStyle(Ink.text)
                }
                Image(systemName: "arrow.down").font(.system(size: 13, weight: .semibold))
            }
            .padding(.horizontal, 11).frame(height: 34)
            .background(Ink.surface, in: Capsule(style: .continuous))
            .overlay(Capsule(style: .continuous).strokeBorder(Ink.line))
            .shadow(color: .black.opacity(0.08), radius: 6, y: 2)
        }
        .buttonStyle(.plain).help(L("回到最新")).accessibilityLabel(L("回到最新"))
        .accessibilityValue(status).accessibilityIdentifier("chat.latest").padding(.bottom, 10)
    }

    private func taskTime(_ ms:Double)->String {
        if ms<100 {return L("用时")+" < 0.1 s"}
        let seconds=Int(ms/1000)
        let value=seconds<60 ? String(format:"%.1f s",ms/1000) :
            (seconds<3600 ? String(format:"%d:%02d",seconds/60,seconds%60) : String(format:"%d:%02d:%02d",seconds/3600,seconds/60%60,seconds%60))
        return L("用时")+" "+value
    }

    @ViewBuilder private func messageRow(_ message:Entry,width:CGFloat)->some View {
        let user=message.raw.string("role")=="user"
        let text = message.raw.string("text")
        HStack(alignment:.top,spacing:0){
            VStack(alignment:.trailing,spacing:4){
                if user, let source=message.raw["folderSource"] as? [String:Any] {
                    ChatFolderSource(source:source)
                }
                if user,!message.raw.objects("attachments").isEmpty{ChatImageStrip(images:message.raw.objects("attachments").map{Entry(raw:$0)})}
                if user {
                    ForEach(message.raw.objects("workflowFiles").map{Entry(raw:$0)}) { file in
                        Button {m.openChatSource(message.id,file:file.id)} label:{
                            Label(file.raw.string("name"),systemImage:"paperclip").lineLimit(1)
                        }.font(.caption).buttonStyle(.plain).foregroundStyle(Ink.accent).help("在 Finder 中定位已保存的附件")
                    }
                }
                VStack(alignment:.leading,spacing:8){
                if !user, !message.raw.object("marketResult").isEmpty {
                    MarketResultActions(message:message, sessionID:m.selectedID,width:width)
                } else {
                Group {
                    if user {
                        Text(verbatim: text).font(.system(size: compact ? 13 : 15))
                            .lineSpacing(4).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
                    } else {
                        HStack(alignment: .top, spacing: 8) {
                            if message.raw["error"] as? Bool == true {
                                Image(systemName: "exclamationmark.circle")
                                    .foregroundStyle(.orange).accessibilityLabel(L("未完成"))
                            }
                            MarkdownReply(text: text, fontSize: compact ? 13 : 15).equatable()
                        }
                    }
                }
                    .environment(\.openURL,OpenURLAction{url in if url.scheme=="research-assistant",url.host=="literature"{citationSelection=LiteratureCitationSelection(id:url.lastPathComponent,model:m);return .handled};return .systemAction})
                }
                if !user {
                    let receipt=message.raw.object("tableCalculation")
                    if receipt.string("method") == "isolated" { IsolatedEvidence(receipt:receipt) }
                    else if ["stratified","holdout","paired","coincidence"].contains(receipt.string("method")) { ScientificEvidence(receipt:receipt) }
                    else if !receipt.objects("metrics").isEmpty { MeasurementEvidence(receipt:receipt) }
                    ChatEvidenceLinks(message:message)
                }
                if !user, let draftID = message.raw.object("toolDraft")["id"] as? String, !draftID.isEmpty {
                    AgentDraftLink(entry:message)
                }
                if !user, !message.raw.object("teamRun").isEmpty {
                    ResearchTeamRunView(run: message.raw.object("teamRun"))
                }
                if user,message.kind=="agent_supplement" {Text(message.raw.string("delivery")=="received" ? L("补充已加入本轮任务") : L("补充已发送 · 当前步骤后处理")).font(.caption).foregroundStyle(Ink.muted)}
                if !user,!message.raw.object("researchEvidence").objects("records").isEmpty {DisclosureGroup(String(format:L("实验依据 · %ld 条"),message.raw.object("researchEvidence").objects("records").count)){ResearchEvidenceRecords(evidence:message.raw.object("researchEvidence"),openVersion:{evidenceVersion=$0}).environmentObject(m).padding(.top,8)}.font(.system(size:11)).foregroundStyle(Ink.muted)}
                if !user,message.raw.int("researchProposalCount")>0,!message.raw.string("researchResultId").isEmpty {Button{researchResult=ResearchResultRequest(id:message.raw.string("researchResultId"),projectID:message.raw.object("researchEvidence").string("projectId"))}label:{Label(L("查看下一实验建议"),systemImage:"sparkles")}.buttonStyle(StudioButton())}
                if !user,!message.raw.objects("citations").isEmpty {
                    LiteratureCitationList(citations:message.raw.objects("citations").map{Entry(raw:$0)}){c in citationSelection=LiteratureCitationSelection(id:c.id,model:m)}
                }
                if !user, message.raw["groupedFigure"] as? Bool != true {
                    if !message.raw.objects("figureGroup").isEmpty {
                        ConversationGallery(message:message,width:width,compact:compact,primary:primary)
                    } else if m.messageResult(message) != nil {
                        ConversationFigureCard(message:message,width:width,height:compact ? 140:230,showsPreview:primary)
                    }
                }
                }
                .padding(.horizontal, user ? 15 : 0).padding(.vertical, user ? 10 : 0)
                .background(user ? Ink.composer : Color.clear, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
                HStack(spacing:4){
                    if !text.isEmpty {
                        ChatCopyButton(text:text,title:L(user ? "复制消息":"复制回复"))
                            .accessibilityIdentifier(user ? "chat.copy.message":"chat.copy.reply")
                        if !user, let header = message.raw["fieldReplyHeader"] as? String, !header.isEmpty {
                            ChatCopyButton(text:header+"\n\n"+text,title:L("复制到手机"),showsTitle:true)
                                .accessibilityIdentifier("chat.copy.fieldReply")
                        }
                    }
                    if user {
                        Button {m.editPrompt(message)} label:{Image(systemName:"pencil").frame(width:24,height:24).contentShape(Rectangle())}
                            .help(L("编辑后在新分支发送")).accessibilityLabel(L("编辑后重发")).accessibilityIdentifier("chat.edit.message")
                            .disabled(m.currentChatRunning)
                    }
                    if message.raw["turnEnd"] as? Bool == true {
                        Button {m.branchChat(at:message.id)} label:{Image(systemName:"arrow.triangle.branch").frame(width:24,height:24).contentShape(Rectangle())}
                        .help(L("从这里创建对话分支")).accessibilityLabel(L("从这里创建对话分支")).accessibilityIdentifier("chat.branch.message")
                        .disabled(m.currentChatRunning)
                    }
                }.font(.system(size:12)).foregroundStyle(Ink.muted).buttonStyle(.plain)
                    .frame(maxWidth:user ? nil:.infinity,alignment:.leading)
            }
        }
        .contextMenu {
            Button(L("从这里创建对话分支"),systemImage:"arrow.triangle.branch") {m.branchChat(at:message.id)}
                .disabled(m.currentChatRunning)
            if !user, message.raw["turnEnd"] as? Bool == true, let ms=message.raw["durationMs"] as? NSNumber {
                Divider()
                Text(taskTime(ms.doubleValue)).accessibilityIdentifier("chat.duration")
            }
        }
        .frame(maxWidth: user ? min(592, width * 0.8 + 32) : .infinity, alignment: user ? .trailing : .leading)
        .frame(maxWidth: .infinity, alignment: user ? .trailing : .leading)
    }
}

struct ConversationGroup:Identifiable {
    var entries:[Entry]
    let isActivity:Bool
    var id:String { entries[0].id }

    static func history(_ messages:[Entry], marketAgent:[String:Any], running:Bool=false) -> [ConversationGroup] {
        let liveStart = running ? messages.lastIndex(where:{$0.raw.string("role")=="user" && $0.kind != "agent_supplement"}) ?? 0 : messages.count
        var groups:[ConversationGroup] = []
        var activity:[Entry] = []
        var outputs:[Entry] = []
        var currentRun = ""
        // A result may arrive before its tool receipt. Keep independently addressable
        // cards in order and collect only the surrounding activity of this run.
        func flush() {
            if !activity.isEmpty { groups.append(ConversationGroup(entries:activity,isActivity:true)) }
            for output in outputs { groups.append(ConversationGroup(entries:[output],isActivity:false)) }
            activity.removeAll(keepingCapacity:true)
            outputs.removeAll(keepingCapacity:true)
        }
        for (index,message) in messages.enumerated() {
            let raw = message.raw
            if raw["foldedActivity"] as? Bool == true {continue}
            if raw["groupedFigure"] as? Bool == true,!raw.object("workbookSource").isEmpty {continue}
            if index == 0, !marketAgent.isEmpty, marketAgent.string("interface").isEmpty,
               raw.string("role") == "assistant", message.kind == "agent",
               raw.object("marketResult").isEmpty, raw["error"] == nil { continue }
            let run = raw.string("runId")
            if run != currentRun { flush(); currentRun = run }
            let ordinary = raw.string("role") == "assistant" && raw["error"] as? Bool != true
                && raw.objects("citations").isEmpty && raw.object("researchEvidence").isEmpty
                && raw.object("teamRun").isEmpty && raw.int("researchProposalCount") == 0
            let verifiedDraft = message.kind == "agent" && !raw.object("localApplication").isEmpty
                && !raw.object("toolDraft").string("id").isEmpty
            if ordinary && !run.isEmpty && !raw.object("marketResult").isEmpty {
                outputs.append(message)
            } else if ordinary && (["agent_tool","agent_step","agent_progress","agent_update"].contains(message.kind) || verifiedDraft) {
                if index<liveStart {activity.append(message)}
            } else {
                // User supplements, errors, approvals and final answers are boundaries.
                flush()
                groups.append(ConversationGroup(entries:[message],isActivity:false))
            }
        }
        flush()
        return groups
    }
}

struct ConversationImage:View {
    let path:String;let width:CGFloat;let height:CGFloat
    static func fitted(_ path:String,width:CGFloat,height:CGFloat)->CGSize {
        let size=PreviewImages.load(path,pixels:1000)?.size ?? CGSize(width:4,height:3)
        let aspect=max(1,size.width)/max(1,size.height)
        let w=min(max(1,width),620,height*aspect)
        return CGSize(width:w,height:w/aspect)
    }
    var body:some View {
        let size=Self.fitted(path,width:width,height:height)
        LocalImage(path:path,maxPixels:1000).frame(width:size.width,height:size.height)
            .clipShape(RoundedRectangle(cornerRadius:8)).overlay(RoundedRectangle(cornerRadius:8).stroke(Ink.line.opacity(0.5),lineWidth:0.5))
    }
}

private struct AgentStepsView: View {
    let entries: [Entry]
    let animate: Bool
    @State private var expanded = false

    // Fold a validated draft into its receipt, never a failed draft or an arbitrary reply.
    private struct Step: Identifiable {
        var entry: Entry
        var draft: Entry?
        var id: String { entry.id }
    }
    private var steps: [Step] {
        var rows: [Step] = []
        for entry in entries {
            let tool = entry.raw.string("tool")
            if entry.kind == "agent_tool", tool == "build_local_app", entry.raw.string("status") == "completed",
               let draft = rows.last?.entry, !draft.raw.object("localApplication").isEmpty {
                rows.removeLast()
                rows.append(Step(entry:entry,draft:draft))
            } else {
                rows.append(Step(entry:entry))
            }
        }
        return rows
    }
    var body: some View {
        let tools = entries.filter { $0.kind == "agent_tool" }
        let label = L("执行详情")
        let failures = tools.filter { ["failed","blocked","denied"].contains($0.raw.string("status")) }.count
        let drafts = entries.filter { !$0.raw.object("toolDraft").string("id").isEmpty }
        VStack(alignment:.leading,spacing:8) {
            HStack(spacing:12) {
                Button {
                    withAnimation(animate ? .easeInOut(duration:0.16) : nil) { expanded.toggle() }
                } label: {
                    HStack(spacing:7) {
                        Text(label).fontWeight(.medium).lineLimit(1)
                        if failures > 0 {
                            Label(String(failures),systemImage:"exclamationmark.triangle")
                                .foregroundStyle(.orange).fixedSize().accessibilityLabel("\(L("失败")) \(failures)")
                        }
                        Image(systemName:"chevron.right")
                            .rotationEffect(.degrees(expanded ? 90:0))
                            .font(.system(size:10,weight:.semibold)).accessibilityHidden(true)
                    }
                    .frame(minHeight:26).contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityValue(L(expanded ? "已展开":"已收起"))
                .accessibilityIdentifier("chat.activity")
                .layoutPriority(1)
                if drafts.count == 1, let draft = drafts.first, !expanded {
                    Divider().frame(height:12)
                    AgentDraftLink(entry:draft)
                }
            }
            .font(.system(size:12)).foregroundStyle(Ink.muted)
            if expanded {
                let rows = steps
                VStack(alignment:.leading,spacing:0) {
                    ForEach(rows) { step in
                        AgentStepLine(entry:step.entry,draft:step.draft,last:step.id == rows.last?.id)
                    }
                }
                .transition(animate ? .opacity.combined(with:.offset(y:-4)) : .identity)
            }
        }.frame(maxWidth:.infinity,alignment:.leading)
    }
}

private struct AgentDraftLink: View {
    @EnvironmentObject private var model: WorkspaceModel
    let entry: Entry
    var body: some View {
        HStack(spacing:14) {
        if !model.currentChatRunning && model.messages.last(where:{!$0.raw.object("toolDraft").isEmpty})?.id == entry.id {
            Button(model.selectedReferences.isEmpty ? "测试样例":"用附件试跑"){
                model.draft = model.selectedReferences.isEmpty ? "测试工具草稿":"用附件试跑草稿"
                model.send()
            }.buttonStyle(.plain).foregroundStyle(Ink.accent)
             .disabled(!model.draft.isEmpty || model.agentPermission=="read_only")
        }
        Button { model.openToolDraft(entry.raw.object("toolDraft").string("id")) } label: {
            Label(L("展开底层结构"),systemImage:"point.3.connected.trianglepath.dotted")
                .font(.system(size:12)).lineLimit(1).frame(minHeight:24).contentShape(Rectangle())
        }
        .buttonStyle(.plain).foregroundStyle(Ink.muted)
        .help(entry.raw.string("text")).accessibilityIdentifier("chat.toolDraft.open")
        }
    }
}

private struct ChatEvidenceLinks:View {
    @EnvironmentObject var m:WorkspaceModel
    let message:Entry
    var body:some View {
        if let sources=message.raw["sourceSummary"] as? String, !sources.isEmpty {
            Label {Text(verbatim:sources).textSelection(.enabled).fixedSize(horizontal:false,vertical:true)}
            icon: {Image(systemName:"doc.text.magnifyingglass")}
                .font(.caption).foregroundStyle(Ink.muted)
        }
        ForEach(message.raw.objects("chatSources").map{Entry(raw:$0)}){ source in
            VStack(alignment:.leading,spacing:6){
                Button{m.openChatSource(message.id,session:source.id)}label:{Label(source.title,systemImage:"bubble.left").lineLimit(2)}
                if !source.raw.string("artifactId").isEmpty{
                    Button{m.openChatSource(message.id,session:source.id,artifact:source.raw.string("artifactId"))}label:{
                        Label("打开 PDF · \(source.raw.int("pages")) 页",systemImage:"doc.richtext")
                    }
                }
            }.font(.callout).buttonStyle(.plain).foregroundStyle(Ink.accent)
        }
        if message.id==m.pendingFolderMessage {
            Button {m.grantAgentFolder(resumeMessage:message.id)} label:{
                Label("选择一个只读文件夹并继续分析",systemImage:"folder.badge.plus")
            }.buttonStyle(StudioButton()).disabled(m.interactionBusy)
        }
    }
}

extension WorkspaceModel {
    func openChatSource(_ message:String,session:String?=nil,artifact:String?=nil,file:String?=nil){
        let origin=selectedID
        var params:[String:Any]=["id":origin,"messageId":message]
        if let session {params["sessionId"]=session}
        if let artifact {params["artifactId"]=artifact}
        if let file {params["fileId"]=file}
        Task{
            do{
                let result=try await call("chatSource",params,timeout:12)
                guard origin==selectedID else{return}
                if let session,artifact==nil {
                    guard let source=workspaces.first(where:{$0.id==session}) else{throw CocoaError(.fileNoSuchFile)}
                    search="";leaveDetailPage();showDotManager=false;setFocusMode("chat");select(source)
                }else{
                    let url=URL(fileURLWithPath:result.string("path"))
                    if file != nil {NSWorkspace.shared.activateFileViewerSelecting([url])}
                    else if !NSWorkspace.shared.open(url){throw CocoaError(.fileReadUnknown)}
                }
            }catch{self.error="无法打开来源 · "+error.localizedDescription}
        }
    }
}

private struct AgentStepLine: View {
    @State private var expanded=false
    let entry: Entry
    let draft: Entry?
    let last: Bool

    private var symbol: (name: String, color: Color) {
        if entry.kind != "agent_tool" { return ("text.bubble", Ink.muted) }
        switch entry.raw.string("status") {
        case "completed": return ("checkmark.circle", Ink.accent)
        case "failed", "blocked", "denied": return ("exclamationmark.circle", .orange)
        case "interrupted", "cancelled", "skipped": return ("pause.circle", Ink.muted)
        default: return ("clock", Ink.accent)
        }
    }

    var body: some View {
        let count=entry.raw.int("repeatCount")
        let activity = agentActivity(entry.raw)+(count>1 ? " × \(count)":"")
        let icon = symbol
        HStack(alignment:.top,spacing:8) {
            Image(systemName:icon.name).font(.system(size:13))
                .foregroundStyle(icon.color).frame(width:16,height:17).accessibilityHidden(true)
            VStack(alignment:.leading,spacing:3) {
                if entry.kind=="agent_tool" {
                    DisclosureGroup(isExpanded:$expanded) {
                        ForEach(entry.raw.objects("attempts").map{Entry(raw:$0)}){attempt in
                            VStack(alignment:.leading,spacing:4){
                                let info=attempt.raw.string("detail")
                                Text(attempt.raw.string("summary").isEmpty ? entry.raw.string("tool") : attempt.raw.string("summary"))
                                Text(info.isEmpty ? "此历史步骤没有保存对象或范围参数" : info).foregroundStyle(Ink.muted)
                                if !attempt.raw.string("diagnostic").isEmpty {
                                    DisclosureGroup("技术诊断"){
                                        Text(verbatim:attempt.raw.string("diagnostic")).font(.system(size:11,design:.monospaced))
                                    }
                                }
                            }.textSelection(.enabled).fixedSize(horizontal:false,vertical:true).padding(.vertical,3)
                        }
                    } label:{
                        Text(verbatim:activity).frame(maxWidth:.infinity,alignment:.leading).contentShape(Rectangle()).onTapGesture{expanded.toggle()}
                    }.font(.system(size:12)).foregroundStyle(Ink.text.opacity(0.85))
                } else {
                    Text(verbatim:activity).font(.system(size:12)).lineSpacing(4).textSelection(.enabled)
                }
                if let draft { AgentDraftLink(entry:draft) }
                else if !entry.raw.object("toolDraft").string("id").isEmpty { AgentDraftLink(entry:entry) }
            }
        }
        .padding(.bottom,last ? 0:12)
        .background(alignment:.leading) {
            if !last { Rectangle().fill(Ink.line).frame(width:1).padding(.leading,7.5).padding(.top,18) }
        }
    }
}
