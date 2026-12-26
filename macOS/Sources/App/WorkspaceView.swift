import SwiftUI
import UniformTypeIdentifiers
import AppKit

struct PlotWorkspaceView:View {
    @EnvironmentObject var m:WorkspaceModel
    var connectsToCore=true
    var embedded=false
    var onProjectDrop:(([URL])->Void)?=nil
    @State private var dropTarget=false
    @State private var literatureCollections:[Entry]=[]
    @State private var showingFiles=false
    @State private var editingTeam=false
    @State private var handoff: ResearchHandoffScope?
    @State private var showImportDetails=false
    @State private var shortcutIndex=0
    @State private var shortcutDismissed=false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    var body: some View { NavigationStack { workspaceContent } }
    private var workspaceContent: some View {
        GeometryReader {geometry in
            let compact=geometry.size.width<840
            let focused=m.focusMode != "chat" && m.panel=="组图" && m.assemblyFocus
            let historyVisible=m.focusMode=="chat" || (m.showingHistory && !focused)
            let contentWidth=geometry.size.width - 6
            HStack(spacing:0) {
                VStack(spacing:0) {
                    if m.focusMode != "chat" {header(compact:compact)}

                    if let receipt=m.figureExportReceipt {
                        HStack(spacing:8) {
                            Label("\(receipt.count) 张图已导出",systemImage:"checkmark.circle").foregroundStyle(Ink.accent)
                            Spacer(minLength:6)
                            Button(L("在 Finder 中显示")){NSWorkspace.shared.activateFileViewerSelecting([receipt.folder])}
                                .buttonStyle(.link)
                            SmallButton(icon:"xmark",title:"关闭导出结果"){m.figureExportReceipt=nil}
                        }.font(.caption).padding(.horizontal,16).padding(.vertical,4).background(Ink.surface)
                    }

                    if m.focusMode != "chat" && !m.readOnlyCanvas && (!compact || m.figures.filter{$0.raw["hasArtifact"] as? Bool == true}.count>1) && (m.figures.contains(where:{$0.raw["hasArtifact"] as? Bool == true}) || !m.datasets.isEmpty){workspaceObjects}
                    GeometryReader {stage in
                        if m.startingChat || m.runningComparisonExample {
                            ProgressView(L(m.runningComparisonExample ? "正在处理…" : "正在打开新聊天")).controlSize(.small)
                                .frame(maxWidth:.infinity,maxHeight:.infinity)
                        }else if m.focusMode=="chat" {
                            chatWithInspector(size:stage.size,compact:compact)
                        } else if historyVisible && contentWidth>=820 {
                            HStack(spacing:8){
                                canvas
                                VStack(spacing:0){HistoryView();composer(compact:true,historyVisible:historyVisible)}
                                    .frame(width:min(390,max(320,contentWidth*0.36)))
                                    .background(Ink.surface,in:RoundedRectangle(cornerRadius:16))
                                    .overlay(RoundedRectangle(cornerRadius:16).stroke(Ink.line.opacity(0.7),lineWidth:0.5))
                                    .padding(.trailing,10).padding(.bottom,10)
                            }
                        } else {
                            VStack(spacing:0){
                                canvas
                                if historyVisible {HistoryView(compact:true).frame(height:min(210,max(104,(stage.size.height-120)*0.42))).background(Ink.surface,in:RoundedRectangle(cornerRadius:14)).overlay(RoundedRectangle(cornerRadius:14).stroke(Ink.line.opacity(0.65),lineWidth:0.5)).padding(.horizontal,12)}
                                composer(compact:compact,historyVisible:historyVisible)
                            }
                        }
                    }
                }.frame(maxWidth:.infinity,maxHeight:.infinity).background(Ink.canvas).clipped()
            }.background(Ink.sidebar)
            .overlay(alignment:.top){if let error=m.error {HStack(alignment:.top,spacing:10){Image(systemName:"exclamationmark.circle");Text(L(error)).textSelection(.enabled).frame(maxWidth:.infinity,alignment:.leading);SmallButton(icon:"xmark",title:"关闭提示"){m.error=nil}}.font(.custom("Arial",size:12)).padding(14).background(Ink.surface,in:RoundedRectangle(cornerRadius:8)).overlay(RoundedRectangle(cornerRadius:8).stroke(Ink.line)).shadow(color:.black.opacity(0.12),radius:16,y:5).padding(16).frame(maxWidth:650)}}
        }
        .font(.system(size:13)).foregroundStyle(Ink.text)

        .onExitCommand{if !m.showingReferences && !m.figureSelection.isEmpty{m.chooseObject(nil)};m.showingReferences=false}
        .preferredColorScheme(m.appearance=="system" ? nil:m.appearance=="dark" ? .dark:.light)
        .onChange(of:m.appearance){_,theme in NSApp.appearance=theme=="system" ? nil:NSAppearance(named:theme=="dark" ? .darkAqua:.aqua)}
        .sheet(item:$handoff, onDismiss:{
            NotificationCenter.default.post(name:Notification.Name("VoltFigureFocusComposer"),object:nil)
        }) { scope in
            ResearchHandoffEditor(scope:scope).environmentObject(m)
        }
        .sheet(isPresented:$editingTeam){
            ResearchTeamEditor(sessionID:m.selectedID,initial:m.workspace.object("teamConfig"),model:m.model)
                .environmentObject(m)
        }
        .workspacePage(isPresented:$m.showingSkills){PlotSkillsView()}
        .workspacePage(isPresented:$m.showingReferenceStyle){ReferenceStyleView()}
        .workspacePage(isPresented:$m.showingGallery){GalleryView()}
        .onDrop(of:["public.file-url"],isTargeted:$dropTarget){providers in
            let group=DispatchGroup();let lock=NSLock();var urls:[URL]=[]
            for provider in providers {group.enter();_ = provider.loadObject(ofClass:URL.self){url,_ in if let url{lock.lock();urls.append(url);lock.unlock()};group.leave()}}
            group.notify(queue:.main){if !urls.isEmpty{if let onProjectDrop{onProjectDrop(urls)}else{m.importURLs(urls)}}}
            return true
        }
        .overlay{if dropTarget {RoundedRectangle(cornerRadius:8).fill(Ink.soft.opacity(0.96)).overlay(Label(L(embedded ? "添加到当前项目":"添加到当前工作区"),systemImage:"tray.and.arrow.down").font(.custom("Arial",size:22))).padding(12)}}
        .task{if connectsToCore{await m.start()}}
        .task(id:m.section == .chat ? m.selectedID : "") {
            guard m.section == .chat, !m.selectedID.isEmpty else {return}
            do {
                let collections=try await m.call("literatureProjects").objects("projects").map{Entry(raw:$0)}
                if !Task.isCancelled {literatureCollections=collections}
            } catch {if !Task.isCancelled {literatureCollections=[]}}
        }
    }
    // Keep the same composer, selection and scroll state as the inspector changes.
    private func chatWithInspector(size:CGSize,compact:Bool)->some View {
        let open=m.isDots && m.showDotManager
        let sideBySide=size.width >= 810
        let layout=sideBySide ? AnyLayout(HStackLayout(spacing:0)) : AnyLayout(VStackLayout(spacing:0))
        let width=min(540,max(325,size.width*0.34))
        let height=min(400,max(154,size.height*0.44))
        let chatSize=CGSize(width:size.width-(open && sideBySide ? width:0),height:size.height-(open && !sideBySide ? height:0))
        return layout {
            chatStage(size:chatSize,compact:compact || chatSize.width<620)
            if open {
                Divider()
                KnowledgeWorkspace().onDisappear { Task {await m.refreshDots()} }
                    .frame(width:sideBySide ? width:nil,height:sideBySide ? nil:height)
            }
        }
    }
    private func chatStage(size:CGSize,compact:Bool)->some View {
        let home=m.messages.isEmpty && !m.currentChatRunning &&
            m.workspace.object("pendingApproval").isEmpty && m.workspace.string("researchRetentionIssue").isEmpty
        let regular=m.workspace.object("marketAgent").isEmpty
        let composing=m.draft.count>150 || !m.selectedReferences.isEmpty
        let menuSpace:CGFloat = m.showingReferences ? referenceHeight+16 : shortcuts.isEmpty ? 0 : CGFloat(shortcuts.count)*33+26
        let motion=reduceMotion || m.settings.object("preferences")["reduceMotion"] as? Bool == true
        return VStack(spacing:0) {
            if home {
                Spacer(minLength:max(menuSpace, 8))
                if regular && menuSpace == 0 && size.height > (composing ? 520 : 310) {
                    EmptyConversationView().padding(.horizontal, 18).padding(.bottom, 22)
                }
            } else {
                HistoryView(compact:compact,primary:true)
            }
            composer(compact:compact,historyVisible:true)
                .frame(maxWidth:home ? 740:838)
            if home {
                Spacer(minLength:12)
                if menuSpace==0 {Color.clear.frame(height:min(72,size.height*0.09)).accessibilityHidden(true)}
            }
        }.frame(maxWidth:838).frame(maxWidth:.infinity,maxHeight:.infinity)
         .animation(motion ? nil:.easeInOut(duration:0.20),value:home)
         .onChange(of:m.selectedID){_,_ in shortcutIndex=0;shortcutDismissed=false}
    }
    private var shortcuts:[ResearchShortcut] {
        guard !shortcutDismissed,!m.currentChatRunning,!m.busy,!m.navigating,
              m.focusMode=="chat",m.workspace.object("marketAgent").isEmpty,
              !m.showingReferences,m.focusedWorkflowResult==nil,!m.editingPreviousPrompt else{return []}
        guard m.draft.hasPrefix("/") else{return []}
        let available=m.references.contains { item in !m.selectedReferences.contains(where:{$0.id==item.id}) }
        return ResearchShortcut.matches(m.draft,hasReferences:available)
    }
    private func chooseShortcut(_ action:ResearchShortcut){
        guard shortcuts.contains(action) else{return}
        m.draft="";shortcutIndex=0;shortcutDismissed=true
        action.begin(m)
    }
    private func draftChanged(){shortcutIndex=0;shortcutDismissed=false;m.draftChanged()}
    private func submitDraft() {
        if !selectSuggestion(){m.send()}
    }
    private func selectSuggestion()->Bool {
        if m.showingReferences,!m.availableReferences.isEmpty{
            m.addReference(m.availableReferences[min(m.referenceHighlight,m.availableReferences.count-1)])
            return true
        }
        let options=shortcuts
        guard !options.isEmpty else{return false}
        chooseShortcut(options[min(shortcutIndex,options.count-1)])
        return true
    }
    private func moveSuggestion(_ step:Int)->Bool{
        if m.showingReferences {
            m.referenceHighlight=max(0,min(m.availableReferences.count-1,m.referenceHighlight+step))
            return true
        }
        let count=shortcuts.count
        guard count>0 else{return false}
        shortcutIndex=(shortcutIndex+step+count)%count
        return true
    }
    private var shortcutMenu:some View {
        VStack(alignment:.leading,spacing:2){
            ForEach(Array(shortcuts.enumerated()),id:\.element.id){index,item in
                Button{chooseShortcut(item)}label:{
                    HStack(spacing:10) {
                        Image(systemName:item.icon).frame(width:18).foregroundStyle(Ink.muted)
                        Text(L(item.name)).lineLimit(1)
                        Spacer()
                        Text(verbatim:"/"+item.rawValue).font(.system(size:11,design:.monospaced)).foregroundStyle(Ink.muted)
                    }.font(.system(size:13)).padding(.horizontal,10).frame(height:31).contentShape(Rectangle())
                }.buttonStyle(NexoNavigationStyle(active:shortcutIndex==index))
                 .onHover{if $0{shortcutIndex=index}}
                 .accessibilityIdentifier("chat.command."+item.id)
            }
        }.padding(6).frame(maxWidth:310)
         .background(Ink.surface,in:RoundedRectangle(cornerRadius:14,style:.continuous))
         .overlay(RoundedRectangle(cornerRadius:14,style:.continuous).strokeBorder(Ink.line))
         .shadow(color:.black.opacity(0.10),radius:12,y:4)
    }
    private var workspaceObjects:some View {
        HStack(spacing:12){
            ScrollView(.horizontal){HStack(spacing:5){ForEach(m.figures.filter{$0.raw["hasArtifact"] as? Bool == true}){entry in
                let selected=entry.id==m.workspace.string("activeFigureId")
                Button{m.figure(entry.id)}label:{LocalImage(path:entry.raw.string("thumbnail"),maxPixels:180).frame(width:65,height:43).padding(4).background(.white,in:RoundedRectangle(cornerRadius:6)).overlay(RoundedRectangle(cornerRadius:6).stroke(selected ? Ink.accent:Ink.line,lineWidth:selected ? 1.5:0.5)).padding(.vertical,3)}.buttonStyle(.plain).help(entry.title).accessibilityLabel(entry.title).accessibilityAddTraits(selected ? .isSelected:[]).contextMenu{Button(L("重命名")){m.rename(entry,figure:true)};Button(L("在对话中引用")){if let r=m.references.first(where:{$0.id==entry.id}){m.addReference(r)}};Divider();Button(L("删除图表"),role:.destructive){m.delete(entry,figure:true)}}
            }}}.scrollIndicators(.hidden)

            Button{showingFiles.toggle()}label:{HStack(spacing:6){Image(systemName:"folder");Text(L("文件")+" \(m.datasets.count)");Image(systemName:"chevron.down").font(.system(size:8))}.font(.custom("Arial",size:11)).foregroundStyle(m.panel=="数据" ? Ink.text:Ink.muted).padding(.vertical,7)}.buttonStyle(.plain).fixedSize().workspacePage(isPresented:$showingFiles){
                VStack(alignment:.leading,spacing:10){Text(L("工作区文件")).font(.custom("Arial",size:14)).fontWeight(.semibold);if m.datasets.isEmpty{Text(L("在设置的“工作区工具”中导入文件，也可以直接描述项目中的数据。")).font(.custom("Arial",size:12)).foregroundStyle(Ink.muted)}else{ScrollView{LazyVStack(spacing:4){ForEach(m.references.filter{$0.kind != "figure"}){fileRow($0)}}}.frame(maxHeight:330)}}.padding(16).frame(width:310).background(Ink.surface)
            }
        }.padding(.horizontal,14).frame(height:62)
    }
    private var attachmentMenu: some View {
        ChatAttachmentMenu {
            Button(L("添加文件…"), systemImage: "paperclip") { m.chooseWorkflowChatFiles() }
                .disabled(m.currentChatRunning || m.busy)
                .accessibilityIdentifier("chat.workflow.attach")
            Button(L("添加图片…"), systemImage: "photo") { m.chooseChatImages() }
            if !m.references.isEmpty {
                Button(L("引用工作区对象"),systemImage:"at"){m.openReferences()}
            }
            if StoreConfiguration.enabled {
                Button(L("导入数据…"), systemImage: "tablecells") { m.importFiles() }
            }
            Divider()
            LiteratureProjectControl(projects:literatureCollections)
            Menu(L("项目文件夹"), systemImage: "folder") {
                Button(m.pendingFolderMessage == nil ? L("仅授权当前聊天读取文件夹…") : L("授权一个只读文件夹并继续分析…")) { m.grantAgentFolder(resumeMessage:m.pendingFolderMessage) }
                    .disabled(m.interactionBusy)
                Divider()
                Button(L("添加项目并切换聊天…")) { m.openProject() }
                ForEach(m.folderProjects) { project in
                    Button(project.title) {
                        if let chat=m.workspaces.first(where: { $0.id == m.selectedID }) {
                            m.moveChat(chat,projectId:project.id)
                        }
                    }
                }
                if !m.workspace.string("projectRootId").isEmpty {
                    Divider()
                    Menu(L("引用项目文件")) {
                        ForEach(m.projectListing.objects("files").map { $0.string("path") }, id: \.self) { path in
                            Button(path) { m.draft += "\n" + path }
                        }
                        if let next=m.projectListing["nextOffset"] as? Int {
                            Button(L("下一页")) {m.listProject(query:"",offset:next)}
                        }
                        Button(L("刷新并返回首页")) { m.listProject(query:"") }
                    }
                    Button(L("解除当前文件夹关联")) { m.detachProject() }
                }
            }
            let ordinary = m.workspace.object("marketAgent").isEmpty
            if !embedded && ordinary && !m.isDots && m.focusMode == "chat" && m.focusedWorkflowResult == nil {
                Button(L("研究交接…"), systemImage:"list.clipboard") {
                    handoff = ResearchHandoffScope.capture(m)
                }
                .disabled(!ResearchHandoffScope.available(m))
                .accessibilityIdentifier("chat.handoff")
            }
            if !embedded || ordinary || m.teamEnabled {
                Divider()
                ChatAgentOptions(allowsTeam:ordinary || m.teamEnabled,
                                 allowsPermissions:!embedded,editingTeam:$editingTeam)
            }
            if !embedded && ordinary && !m.isDots && m.focusMode == "chat" &&
                m.messages.isEmpty && m.draft.isEmpty && m.selectedReferences.isEmpty &&
                m.workspace.string("projectRootId").isEmpty && m.datasets.isEmpty {
                ComparisonExampleButton()
            }
        }
        .accessibilityIdentifier("chat.attachments")
        .allowsHitTesting(!m.navigating)
    }
    private func fileRow(_ entry:Entry)->some View {
        Button{showingFiles=false;if let d=m.datasets.first(where:{$0.id==entry.id}){m.showData(d)}}label:{HStack(alignment:.top,spacing:9){Image(systemName:entry.kind=="image" ? "photo":"tablecells").foregroundStyle(Ink.accent).frame(width:26,height:28).background(Ink.soft,in:RoundedRectangle(cornerRadius:5));VStack(alignment:.leading,spacing:5){Text(entry.raw.string("filename",entry.title)).lineLimit(1).truncationMode(.middle).font(.custom("Arial",size:11));Text(entry.detail).font(.custom("Arial",size:9)).foregroundStyle(Ink.muted).lineLimit(2)};Spacer(minLength:0)}.padding(.vertical,8).frame(maxWidth:.infinity,alignment:.leading)}.buttonStyle(.plain).help(entry.raw.string("filename",entry.title)).contextMenu{Button(L("在对话中引用")){showingFiles=false;m.addReference(entry)};if let d=m.datasets.first(where:{$0.id==entry.id}),d.raw.object("context").string("kind")=="xrd"{Button(L("添加精修结构与仪器文件…")){m.perform{m.apply(try await m.call("attachRefinement",["id":m.selectedID,"datasetId":entry.id]))}}}}
    }
    private func header(compact:Bool)->some View {
        HStack(spacing:10){
            NexoTitle(L(m.panel=="组图" ? "组图":m.panel=="数据" ? "数据预览":"图表"))
            if m.focusMode != "chat" {Button{m.setFocusMode("chat")}label:{Label(L("返回聊天"),systemImage:"chevron.left").font(.custom("Arial",size:12))}.buttonStyle(.plain).accessibilityLabel(L("返回聊天"))}
            Spacer(minLength:0)
            if !m.artifact.isEmpty,let f=m.activeFigure,m.focusMode != "chat",!m.readOnlyCanvas {Menu{ForEach(f.raw.objects("versions").reversed().map{Entry(raw:$0)}){v in Button("v\(v.raw.int("versionNumber"))"){m.version(v.id)}}}label:{Text("v\(m.artifact.int("versionNumber"))").font(.custom("Arial",size:11)).foregroundStyle(Ink.muted)}.menuStyle(.borderlessButton).fixedSize()}
            if m.focusMode != "chat" && !m.artifact.isEmpty {Button{m.export()}label:{Label(L("导出"),systemImage:"square.and.arrow.up")}.buttonStyle(.plain).disabled(m.currentChatRunning || m.previewingFigure)}
        }.disabled(m.busy).allowsHitTesting(!m.navigating).padding(.horizontal,compact ? 14:24).frame(height:46)
    }
    private var canvas:some View {
        VStack(spacing:0){
            if m.panel=="组图" {AssemblyView()}
            else if m.panel=="数据" {DataPreviewView().background(Ink.surface)}

            else if !m.artifact.isEmpty {FigureWorkspaceCanvas().frame(maxWidth:.infinity,maxHeight:.infinity)}
            else {welcome}
        }.frame(maxWidth:.infinity,maxHeight:.infinity).clipped()
    }
    private var welcome:some View {
        VStack(spacing:15){
            Image(systemName:"chart.xyaxis.line").font(.system(size:32,weight:.light)).foregroundStyle(Ink.muted.opacity(0.6)).padding(.bottom,10)
            Button(L("导入数据…")) { m.importFiles() }.buttonStyle(StudioButton())
        }.frame(maxWidth:530).padding(28).frame(maxWidth:.infinity,maxHeight:.infinity)
    }
    private func composer(compact:Bool,historyVisible:Bool)->some View {
        let hasPendingApproval = !m.workspace.object("pendingApproval").isEmpty
        let agent=m.workspace.object("marketAgent")
        let agentTitle = agent["official"] as? Bool == true ? L(agent.string("title")) : agent.string("title")
        let table = m.selectedReferences.count == 1 && m.selectedReferences.contains { entry in
            let name = entry.raw.string("filename",entry.title).lowercased()
            return name.hasSuffix(".csv") || name.hasSuffix(".tsv")
        }
        let chatPrompt = table ? L("想用这份数据验证什么？") : L("描述任务，输入 / 选择操作，@ 引用数据")
        let prompt = m.focusedWorkflowResult != nil ? "描述对结果的修改…" : m.panel=="组图" ? "描述排版要求…" :
            (m.isDots ? "想跟进什么？" : m.focusMode=="chat" && agent.isEmpty ? chatPrompt : "描述任务…")
        return VStack(alignment:.leading,spacing:7){
            if !m.previewingFigure && (!m.figureSelection.isEmpty || !m.workspace.string("activeSkillId").isEmpty) && m.panel != "组图" {FigureSelectionBar()}
            if !m.workspace.objects("agentFolders").isEmpty {
                ScrollView(.horizontal, showsIndicators:false) {
                    HStack(spacing:12) {
                        ForEach(m.workspace.objects("agentFolders").map{Entry(raw:$0)}) { folder in
                            HStack(spacing:5) {
                                Label("只读 · "+folder.raw.string("name"),systemImage:"folder.badge.checkmark")
                                Button {m.revokeAgentFolder(folder.id)} label:{Image(systemName:"xmark.circle")}
                                    .buttonStyle(.plain).disabled(m.currentChatRunning).help("撤销当前聊天的此目录授权")
                            }.font(.caption).foregroundStyle(Ink.muted)
                        }
                    }.padding(.horizontal,8)
                }.fixedSize(horizontal:false,vertical:true)
            }
            if hasPendingApproval {AgentApprovalCard()}
            else if m.interactionBusy && (!m.currentChatRunning || !historyVisible) {HStack(spacing:7){ProgressView().controlSize(.mini);Text(L(m.currentStatus)).lineLimit(1).font(.custom("Arial",size:10)).foregroundStyle(Ink.muted)}.padding(.horizontal,8)}
            if !historyVisible && !m.messages.isEmpty {RecentReplyView()}
            if !m.importSummary.isEmpty || !m.importWarnings.isEmpty {
                HStack(spacing:8){Image(systemName:m.importWarnings.isEmpty ? "checkmark.circle":"exclamationmark.circle");Text(m.importSummary.isEmpty ? "导入需要处理":m.importSummary).lineLimit(1);Spacer();if !m.importWarnings.isEmpty{Button(L("查看详情")){showImportDetails=true}.buttonStyle(.plain).foregroundStyle(Ink.accent)};SmallButton(icon:"xmark",title:"关闭导入提示"){m.importSummary="";m.importWarnings=[]}}.font(.caption).foregroundStyle(Ink.muted)
                    .workspacePage(isPresented:$showImportDetails){ScrollView{VStack(alignment:.leading,spacing:10){Text(L("导入详情")).font(.headline);ForEach(Array(m.importWarnings.enumerated()),id:\.offset){_,warning in Text(warning).textSelection(.enabled)}}.padding(18).frame(width:390,alignment:.leading)}.frame(maxHeight:350)}
            }
            if let result=m.focusedWorkflowResult {
                HStack(spacing:6) {
                    Label(result.title,systemImage:"pencil").lineLimit(1)
                    SmallButton(icon:"xmark",title:"退出结果编辑"){m.focusWorkflowResult("")}.frame(width:19,height:19)
                        .disabled(m.currentChatRunning)
                }.font(.caption).foregroundStyle(Ink.accent).padding(.horizontal,8).padding(.vertical,4)
                    .background(Ink.soft,in:RoundedRectangle(cornerRadius:7))
                    .padding(.horizontal,9).accessibilityIdentifier("workflow.result.focus")
            }
            ChatComposerNotices()
            if !embedded && m.focusMode=="chat" && (!m.draft.isEmpty || m.currentChatRunning || !m.selectedReferences.isEmpty || m.agentPermission != "workspace") {
                TaskAccessSummary().id(m.selectedID)
            }
            if !m.selectedReferences.filter({$0.kind=="image"}).isEmpty {ChatImageStrip(images:m.selectedReferences.filter{$0.kind=="image"}){item in m.selectedReferences.removeAll{$0.id==item.id}}}
            WorkspaceComposer(
                editor: ComposerEditor(text:$m.draft,placeholder:L(m.currentChatRunning ? "补充本轮任务…" : prompt),contextID:m.selectedID,onSend:submitDraft,onChange:draftChanged,onEscape:{m.showingReferences=false;shortcutDismissed=true},onSelectMention:selectSuggestion,onNavigateMention:moveSuggestion,onPasteImage:{m.attachChatImage(data:$0)},onDropImages:{m.attachDroppedItems(urls:$0,data:$1)}),
                editorHeight:m.focusMode=="chart" && !historyVisible ? 30:48,
                compact:m.focusMode=="chart", highlighting:m.showingReferences || !shortcuts.isEmpty,
                hidesModelPicker:m.teamEnabled, running:m.currentChatRunning, modelsLocked:!m.runningChats.isEmpty, canSend:m.canSendDraft || !shortcuts.isEmpty,
                sendTitle:L(shortcuts.isEmpty ? (m.currentChatRunning ? "发送补充":"发送指令") : shortcuts[min(shortcutIndex,shortcuts.count-1)].name),
                sendHelp:m.currentChatRunning ? L("补充将在当前步骤完成后加入任务"):nil
            ) {
                if !agent.isEmpty {
                    HStack(alignment:.firstTextBaseline,spacing:10) {
                        Label(agentTitle,systemImage:"point.3.connected.trianglepath.dotted")
                            .font(.caption.weight(.medium)).foregroundStyle(Ink.accent).lineLimit(1)
                            .padding(.horizontal,8).padding(.vertical,4).background(Ink.accent.opacity(0.1),in:Capsule())
                            .accessibilityLabel(String(format:L("已启用 %@"),agentTitle)).accessibilityIdentifier("chat.activeAgent")
                        if !agent.string("exampleId").isEmpty {
                            Button(L("用样例试跑")) {
                                let session=m.selectedID
                                m.perform {
                                    let result=try await m.call("marketRun",["id":session,"exampleId":agent.string("exampleId")],timeout:240)
                                    if m.selectedID==session {m.apply(result)}
                                }
                            }.buttonStyle(.link).font(.caption).disabled(m.interactionBusy)
                        }
                        Spacer(minLength:0)
                        SmallButton(icon:"xmark",title:"取消指定工具") {
                            Task {do {try await m.openMarketAgent([:])} catch {m.error=error.localizedDescription}}
                        }.disabled(m.interactionBusy).accessibilityIdentifier("chat.tool.detach")
                    }.padding(.horizontal,14).padding(.top,8)
                    MarketParameterForm(ports:agent.object("inputs"),configuration:agent.object("models"),
                        sampleText:agent.string("sample"),buttonTitle:"运行参数",
                        inputOrder:agent["inputOrder"] as? [String] ?? [],propertyOrder:agent["propertyOrder"] as? [String:[String]] ?? [:])
                        .id(m.selectedID+agent.object("ref").string("digest")).padding(.horizontal,16)
                }
                if !m.selectedReferences.filter({$0.kind != "image"}).isEmpty {ScrollView(.horizontal,showsIndicators:false){HStack(spacing:6){ForEach(m.selectedReferences.filter{$0.kind != "image"}){r in HStack(spacing:5){referenceIcon(r,width:38,height:26);if r.kind != "figure" && r.kind != "image" {Text(r.raw.string("filename",r.title)).lineLimit(1).truncationMode(.middle).frame(maxWidth:150)};SmallButton(icon:"xmark",title:"移除引用"){m.selectedReferences.removeAll{$0.id==r.id}}.frame(width:20,height:24)}.font(.custom("Arial",size:10)).foregroundStyle(Ink.text).padding(.horizontal,6).padding(.vertical,4).background(Ink.selected.opacity(0.6),in:RoundedRectangle(cornerRadius:7)).help(r.raw.string("filename",r.title))}}}.padding(.horizontal,12).padding(.top,9)}
            } leading: {
                    attachmentMenu
                    if m.teamEnabled {
                        Button {editingTeam=true} label:{
                            Label(L("Agent 团队"),systemImage:"person.2").lineLimit(1)
                        }.buttonStyle(.plain).font(.callout).foregroundStyle(Ink.accent)
                    }
                    if !m.workspace.string("literatureProjectName").isEmpty {
                        Text(m.workspace.string("literatureProjectName")).font(.caption2).foregroundStyle(Ink.muted).lineLimit(1)
                    }

                    if m.workspace["readFigure"] as? Bool == true{Image(systemName:"eye").font(.system(size:11)).foregroundStyle(Ink.muted).help(L("读图已开启"))}
            } capacity: {
                if !m.teamEnabled { ContextCapacityControl() }
            } stop: {
                if m.currentChatRunning{Button{m.cancel()}label:{Image(systemName:"stop.fill").font(.system(size:11)).frame(width:26,height:29)}.buttonStyle(.plain).accessibilityLabel(L("停止"))}
            }
        }.onDrop(of:[UTType.fileURL,UTType.image],isTargeted:nil){m.dropChatItems($0)}.padding(.horizontal,compact ? 12:18).padding(.top,3).padding(.bottom,m.focusMode=="chart" ? 7:(compact ? 10:14))
        .overlay(alignment:.topLeading){
            if m.showingReferences {
                referenceMenu.offset(x:compact ? 12:18,y:-referenceHeight-6)
            } else if !shortcuts.isEmpty {
                shortcutMenu.offset(x:compact ? 12:18,y:-CGFloat(shortcuts.count)*33-18)
            }
        }
    }
    @ViewBuilder private func referenceIcon(_ r:Entry,width:CGFloat,height:CGFloat)->some View {
        if (r.kind=="figure" || r.kind=="image"),!r.raw.string("thumbnail").isEmpty {LocalImage(path:r.raw.string("thumbnail"),maxPixels:180).frame(width:width,height:height).background(.white,in:RoundedRectangle(cornerRadius:4))}
        else {Image(systemName:r.kind=="image" ? "photo":"doc.text").foregroundStyle(Ink.muted).frame(width:width,height:height).background(Ink.selected.opacity(0.5),in:RoundedRectangle(cornerRadius:4))}
    }
    @Environment(\.workspaceSize) private var viewport
    private var referenceHeight:CGFloat {
        let cap:CGFloat = viewport.height<650 ? (m.selectedReferences.isEmpty ? 230:160) : 310
        return min(max(90,CGFloat(m.availableReferences.count)*47+45),cap)
    }
    private var referenceMenu:some View {
        VStack(alignment:.leading,spacing:0){HStack{Text(L("引用工作区对象")).font(.custom("Arial",size:11)).fontWeight(.semibold);Spacer();Text(L("↑ ↓ 选择  ·  esc")).font(.custom("Arial",size:9)).foregroundStyle(Ink.muted)}.padding(12)
            if m.availableReferences.isEmpty{Text(L("没有匹配项，请先导入数据或生成图表。")).font(.custom("Arial",size:12)).foregroundStyle(Ink.muted).padding(14)}
            ScrollViewReader { proxy in
            ScrollView{LazyVStack(spacing:2){ForEach(m.availableReferences){r in Button{m.addReference(r)}label:{HStack(spacing:10){referenceIcon(r,width:50,height:34);VStack(alignment:.leading,spacing:3){Text(r.raw.string("filename",r.title)).font(.custom("Arial",size:12)).lineLimit(1).truncationMode(.middle);Text([L(r.kind=="figure" ? "图表":r.kind=="image" ? "图片":"数据"),r.detail].filter{!$0.isEmpty}.joined(separator:" · ")).font(.custom("Arial",size:10)).foregroundStyle(Ink.muted)};Spacer();Image(systemName:"return").font(.system(size:10)).foregroundStyle(Ink.muted)}.padding(.horizontal,10).frame(height:45).background(m.availableReferences.firstIndex(where:{$0.id==r.id})==m.referenceHighlight ? Ink.selected:Color.clear,in:RoundedRectangle(cornerRadius:5)).contentShape(Rectangle())}.buttonStyle(.plain).help(r.raw.string("filename",r.title)).id(r.id)}}.padding(.horizontal,5)}
            .onChange(of:m.referenceHighlight){_,idx in
                if m.availableReferences.indices.contains(idx) {proxy.scrollTo(m.availableReferences[idx].id)}
            }
            }
        }.frame(maxWidth:360).frame(height:referenceHeight).background(Ink.surface,in:RoundedRectangle(cornerRadius:9)).overlay(RoundedRectangle(cornerRadius:9).stroke(Ink.line)).shadow(color:Ink.rail.opacity(0.16),radius:20,y:5)
    }
}
