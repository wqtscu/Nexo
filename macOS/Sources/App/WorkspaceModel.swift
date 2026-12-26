import SwiftUI
import AppKit
import os

struct FigureExportReceipt {
    let folder: URL
    let count: Int
}

struct DatabaseNavigationRequest: Equatable {
    let id = UUID()
    let projectID: String
    let datasetID: String
    let position: DatabaseBrowsingPosition?

    init(projectID: String, datasetID: String) {
        self.projectID = projectID
        self.datasetID = datasetID
        self.position = nil
    }

    init(returningTo position: DatabaseBrowsingPosition) {
        self.projectID = position.archive.projectID
        self.datasetID = position.archive.datasetID
        self.position = position
    }

    func resolve(projectID currentProject:String,datasetIDs:[String]) throws -> String {
        guard currentProject==projectID else {throw NSError(domain:"Database",code:1,userInfo:[NSLocalizedDescriptionKey:"项目已切换，未打开之前项目的数据。请从对应实验记录重新打开。"])}
        guard datasetIDs.contains(datasetID) else {throw NSError(domain:"Database",code:2,userInfo:[NSLocalizedDescriptionKey:"关联的原始数据在当前数据库中已不可用，未自动选择其他数据。"])}
        return datasetID
    }
}

enum WorkspaceSection {
    case chat, research, notebook, database, literature, market
}

struct NotebookBrowsingPosition: Equatable {
    let projectID: String
    let recordID: String
    let tab: String
    var runReceipt: String? = nil
}

struct ChatRunAnchor: Equatable {
    let id = UUID()
    let sessionID: String
    let messageID: String
}

enum ResearchLocation: Equatable {
    case chat(String)
    case project(String)
    case notebook(NotebookBrowsingPosition)
    case database(DatabaseBrowsingPosition)
    case literature(LiteratureBrowsingPosition)

    var section: WorkspaceSection {
        switch self {
        case .chat: return .chat
        case .project: return .research
        case .notebook: return .notebook
        case .database: return .database
        case .literature: return .literature
        }
    }

    var returnTitle: String {
        switch self {
        case .chat: return "返回聊天"
        case .project: return "返回数据库"
        case .notebook: return "返回实验记录"
        case .database: return "返回数据库"
        case .literature: return "返回文献库"
        }
    }
}

@MainActor final class WorkspaceModel:ObservableObject {
    let notebook=NotebookModel()
    @Published var literatureBatchRevision=0
    @Published var literatureRevision=0
    @Published var workspaces:[Entry]=[]
    @Published var folderProjects:[Entry]=[]
    @Published private(set) var archivedFolderProjects:[Entry]=[]
    @Published var expandedFolderProjects:Set<String>=[]
    @Published var researchProjects:[Entry]=[]
    func researchProjectForChat(_ value:[String:Any])->String {
        let explicit=[value.string("researchProjectId"),value.object("experimentContext").string("projectId"),
                      value.object("labRecords").string("project_id")]
        if let direct=explicit.first(where:{!$0.isEmpty}) {return direct}
        let folder=value.string("projectRootId")
        guard !folder.isEmpty else{return ""}
        return (folderProjects+archivedFolderProjects).first{$0.raw.objects("folders").contains(where:{$0.string("id")==folder})}?.id ?? ""
    }
    var visibleWorkspaces:[Entry] {
        let hidden=Set(archivedFolderProjects.map(\.id))
        return workspaces.filter{!hidden.contains(researchProjectForChat($0.raw))}
    }
    private func updateFolderProjects(_ values:[[String:Any]]) {
        let entries=values.map{Entry(raw:$0)}
        archivedFolderProjects=entries.filter{$0.raw["archived"] as? Bool == true}
        folderProjects=entries.filter{$0.raw["archived"] as? Bool != true}
    }
    @Published var backStack:[String]=[]
    @Published var forwardStack:[String]=[]
    @Published var trashedWorkspaces:[Entry]=[]
    @Published var selectedID=""
    @Published var workspace:[String:Any]=[:]
    @Published var showDotManager=false
    func openTools() {
        guard !changingResearchLocation else {return}
        leaveDetailPage()
        showSection(.market)
    }
    func composeTool(_ prompt:String) {
        guard !currentChatRunning else {return}
        showSection(.chat)
        setFocusMode("chat")
        if !draft.hasPrefix(prompt) {draft=prompt+draft}
        NotificationCenter.default.post(name:Notification.Name("VoltFigureFocusComposer"),object:nil)
    }
    @Published var dotUnread=0
    var isDots:Bool { workspace["dotThread"] as? Bool == true }
    func refreshDots() async {
        if let value=try? await call("researchSpace",["action":"dotCount"]),let n=value["count"] as? Int,n != dotUnread {dotUnread=n}
    }
    func leaveDetailPage(){
        showingSettings=false
        showingSkills=false
        showingReferenceStyle=false
        showingGallery=false
    }
    func openDots(){
        leaveDetailPage()
        showDotManager=false
        if isDots {showSection(.chat);setFocusMode("chat");return}
        navigate {
            let value=try await self.call("researchSpace",["action":"dotThread"])
            self.rememberNavigation(to:value.string("id"))
            self.apply(value);self.resetInspection();self.showSection(.chat);self.setFocusMode("chat")
        }
    }
    @Published var references:[Entry]=[]
    @Published var selectedReferences:[Entry]=[]
    @Published var gallery:[Entry]=[]
    @Published var paperGallery:[Entry]=[]
    @Published var settings:[String:Any]=[:]
    @Published var tokens:[String:Any]=[:]
    @Published var draft=""
    @Published var search=""
    @Published var busy=false
    @Published var runningChats:Set<String>=[]
    @Published var chatStartedAt:[String:Date]=[:]
    private var chatGenerations:[String:UUID]=[:]
    @Published var chatStatuses:[String:String]=[:]
    @Published var figurePreview:[String:Any]=[:]
    private var drafts:[String:String]=[:]
    var draftReferences:[String:[Entry]]=[:]
    private var compactingChats:Set<String>=[]
    @Published var importingImages:Set<String>=[]
    var imageImportTasks:[String:Task<Void,Never>]=[:]
    var imageImportTokens:[String:UUID]=[:]
    @Published var supplementSending=false
    var currentChatRunning:Bool {runningChats.contains(selectedID)}
    var interactionBusy:Bool {busy || currentChatRunning}
    var currentStatus:String {currentChatRunning ? chatStatuses[selectedID] ?? "正在理解指令…":status}
    var previewingFigure:Bool {!figurePreview.isEmpty}
    var readOnlyCanvas:Bool {currentChatRunning || previewingFigure}
    @Published var status="本地科研工作区"
    @Published var error:String?
    @Published var figureExportReceipt:FigureExportReceipt?
    @Published var startupIssue:String?
    @Published var startupActivity="正在启动本地工作区…"
    @Published var starting=false
    @Published private var keychainIssues:[String:String]=[:]
    @Published var settingsEntry="模型与连接"
    @Published var showingSettings=false
    @Published var mcpConnection:[String:Any]=[:]
    @Published var mcpDisconnecting=false
    @Published var codexHandoffTask:CodexHandoffTask?
    struct CodexDraftReceipt:Equatable {let projectID:String;let recordID:String}
    @Published private(set) var codexDraftReceipt:CodexDraftReceipt?
    @Published private(set) var codexDraftReviewIssue:String?
    @Published private(set) var chatRunAnchor:ChatRunAnchor?
    @Published private var researchHistory:[ResearchLocation]=[]
    var researchReturn:ResearchLocation? {researchHistory.last}
    @Published private(set) var changingResearchLocation=false
    @Published var showingGallery=false
    @Published var showingHistory=false
    @Published var focusMode="chat"
    @Published var projectListing:[String:Any]=[:]
    @Published var showingReferences=false
    @Published var sidebarVisible=true
    @Published var expandedSearch=false
    @Published var referenceQuery=""
    @Published var referenceHighlight=0
    @Published var panel="图表"
    @Published var preview:[String:Any]=[:]
    @Published var showingSkills=false
    @Published var showingReferenceStyle=false
    @Published private(set) var section:WorkspaceSection = .chat
    var showingLiterature:Bool {section == .literature}
    var showingNotebook:Bool {section == .notebook}
    var showingDatabase:Bool {section == .database}
    var startNotebookCapture=false
    var notebookNavigationRequest:NotebookBrowsingPosition?
    @Published var databaseNavigationRequest:DatabaseNavigationRequest?
    @Published var literatureNavigationRequest:LiteratureBrowsingPosition?
    struct LiteratureReading:Equatable {
        var documentID:String?
        var page:Int
        var chunkID:String
        var indexRevision:String
        var query:String
        var bilingual=false
    }
    var literatureReading:[String:LiteratureReading]=[:]
    private(set) var readerHistory=LiteratureReaderHistory()
    private var readerHistoryFile:URL?

    private func openReaderHistory(directory:String) {
        guard directory.hasPrefix("/") else{return}
        let file=URL(fileURLWithPath:directory,isDirectory:true).appendingPathComponent("reading-position.json")
        guard file != readerHistoryFile else{return}
        readerHistoryFile=file
        readerHistory=(try? JSONDecoder().decode(LiteratureReaderHistory.self,from:Data(contentsOf:file))) ?? LiteratureReaderHistory()
        literatureReading=readerHistory.collections.mapValues {
            LiteratureReading(documentID:$0.documentID,page:max(1,$0.page),chunkID:"",indexRevision:$0.indexRevision,query:"",bilingual:$0.bilingual)
        }
    }

    func rememberLiterature(_ reading:LiteratureReading,in collection:String,archived:Bool) {
        literatureReading[collection]=reading
        guard let file=readerHistoryFile else{return}
        let bookmark=LiteratureReaderHistory.Bookmark(documentID:reading.documentID,page:reading.page,
            indexRevision:reading.indexRevision,bilingual:reading.bilingual)
        guard readerHistory.collectionID != collection || readerHistory.archived != archived ||
              readerHistory.collections[collection] != bookmark else{return}
        var updated=readerHistory
        updated.collectionID=collection
        updated.archived=archived
        updated.collections[collection]=bookmark
        do {
            try JSONEncoder().encode(updated).write(to:file,options:.atomic)
            readerHistory=updated
        } catch {startupLog.error("could not save literature reading position")}
    }
    @Published var chatOperations:[String:String]=[:]
    var currentOperation:String {chatOperations[selectedID] ?? "正在理解指令…"}
    @Published var pendingSkillDraft:[String:Any]?
    @Published var plotSkills:[[String:Any]]=[]
    @Published var workbench:[String:Any]=[:]
    @Published var objectMode="freehand"
    @Published var contextCompacting=false
    @Published var canvasFocusRequest=0
    func selectCanvasTool(_ mode:String){guard !busy && !navigating else{return};objectMode=mode;canvasFocusRequest += 1}
    @Published var figureZoom=1.0
    @Published var figureViewportReset=0
    func zoomFigure(_ factor:Double){figureZoom=max(0.25,min(8,figureZoom*factor))}
    func fitFigure(){figureZoom=1;figureViewportReset += 1}
    @Published var figureSelection:[String:Any]=[:]
    private var selectionSerial=0
    private var selectionTask:Task<Void,Never>?
    @Published var details:[String:Any]=[:]
    @Published var inspection:[String:Any]=[:]
    @Published var assemblyFocus=true
    @Published var navigating=false
    @Published var assemblyDocuments:[String:AssemblyDocument]=[:]
    @Published var assemblyUndo:[String:[AssemblyDocument]]=[:]
    @Published var apiKey=""
    @Published var model="deepseek-flash"
    @Published var reasoningEffort="none"
    @Published var savingModelOptions=false
    @Published var rememberKey=false
    @Published var appearance="system"
    @Published var language = LocaleText.initialLanguage
    @Published var qwenRegion="cn"
    @Published var credentialProvider="deepseek"
    private var started=false
    @Published var importWarnings:[String]=[]
    @Published var importSummary=""
    @Published var settingsNotice=""
    @Published var settingsWorking=false
    @Published var failedPrompts:[String:String]=[:]
    private var failedReferences:[String:[Entry]]=[:]
    private let importPicker=NativeFilePicker()
    @Published var editingPromptIDs:[String:String]=[:]
    private var draftsBeforeEdit:[String:String]=[:]
    private var referencesBeforeEdit:[String:[Entry]]=[:]
    var editingPreviousPrompt:Bool {editingPromptIDs[selectedID] != nil}
    func editPrompt(_ message:Entry){
        guard !currentChatRunning,message.raw.string("role")=="user",messages.contains(where:{$0.id==message.id}) else{return}
        if editingPromptIDs[selectedID]==nil{draftsBeforeEdit[selectedID]=draft;referencesBeforeEdit[selectedID]=selectedReferences}
        editingPromptIDs[selectedID]=message.id
        let address=message.raw.object("folderSource").string("url")
        draft=(address.isEmpty ? "" : address+" ")+message.raw.string("text")
        selectedReferences=message.raw.objects("attachments").compactMap { attachment in
            let id=attachment.string("id")
            guard !id.isEmpty else{return nil}
            return references.first{$0.id==id && $0.kind=="image"} ?? Entry(raw:[
                "id":id,"kind":"image","title":attachment.string("name","图片"),"thumbnail":attachment.string("thumbnail")
            ])
        }
        let files=message.raw.objects("workflowFiles")
        let ids=Set((message.raw["referenceIds"] as? [String] ?? []) + files.map{$0.string("id")})
        for id in ids where !selectedReferences.contains(where:{$0.id==id}) {
            if let item=references.first(where:{$0.id==id}) {selectedReferences.append(item)}
            else {selectedReferences.append(Entry(raw:["id":id,"kind":"workflow_file","title":files.first(where:{$0.string("id")==id})?.string("name") ?? "引用已失效"]))}
        }
        NotificationCenter.default.post(name:Notification.Name("VoltFigureFocusComposer"),object:nil)
    }
    func loadHistory(before:String?=nil, around:String?=nil){
        let id=selectedID
        navigate(refresh:false){
            var args:[String:Any]=["id":id]
            if let before {args["beforeMessageId"]=before}
            if let around {args["aroundMessageId"]=around}
            let page=try await self.call("sessionGet",args)
            guard self.selectedID==id else{return}
            self.apply(page)
            self.chatRunAnchor=around.map{ChatRunAnchor(sessionID:id,messageID:$0)}
        }
    }
    func branchChat(at messageID:String, resend:Bool=false){
        guard !currentChatRunning,!busy,!navigating,!messageID.isEmpty else{return}
        let source=selectedID, text=draft, refs=selectedReferences
        navigating=true
        Task {
            do {
                let result=try await call("branchChat",["id":source,"messageId":messageID,"before":resend,"referenceIds":resend ? refs.map{$0.id}:[]])
                guard source==selectedID else{navigating=false;updateSummary(result);return}
                if resend {cancelPromptEdit()}
                if !resend && text.trimmingCharacters(in:.whitespacesAndNewlines)=="/fork" {draft=""}
                rememberNavigation(to:result.string("id"))
                apply(result);resetInspection()
                if resend {draft=text;selectedReferences=refs}
                try await refreshReferences()
                navigating=false
                guard selectedID==result.string("id") else{return}
                if resend {
                    guard selectedReferences.count==refs.count else{error="部分附件已失效，请核对后再发送。";return}
                    send()
                }
            } catch {navigating=false;self.error=error.localizedDescription}
        }
    }
    func cancelPromptEdit(){
        guard editingPreviousPrompt else{return}
        draft=draftsBeforeEdit.removeValue(forKey:selectedID) ?? ""
        selectedReferences=referencesBeforeEdit.removeValue(forKey:selectedID) ?? []
        editingPromptIDs.removeValue(forKey:selectedID)
    }
    var recoverablePrompt:String? {failedPrompts[selectedID]}
    func recoverPrompt(){
        guard let text=failedPrompts[selectedID],!currentChatRunning else{return}
        var restored=selectedReferences
        for ref in failedReferences[selectedID] ?? [] where !restored.contains(where:{$0.id==ref.id}) {restored.append(ref)}
        guard restored.count<=12,restored.filter({$0.kind=="image"}).count<=8 else {
            error="找回指令后附件会超出上限。请先移除草稿中用不到的附件，再找回指令。"
            return
        }
        if draft.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty{draft=text}
        else if draft != text{draft += "\n\n"+text}
        selectedReferences=restored
        failedPrompts.removeValue(forKey:selectedID);failedReferences.removeValue(forKey:selectedID)
        NotificationCenter.default.post(name:Notification.Name("VoltFigureFocusComposer"),object:nil)
    }
    func settingsOperation(_ success:String,_ task:@escaping () async throws ->Void){
        guard !settingsWorking else{return}
        guard runningChats.isEmpty else{error="请完成或停止正在进行的任务后再修改设置。";return}
        settingsWorking=true;settingsNotice="";error=nil
        Task{defer{settingsWorking=false};do{try await task();settingsNotice=success}catch{self.error=error.localizedDescription}}
    }
    var activeDialog:NSOpenPanel?
    private var storeExportDestinations:[String:URL]=[:]
    var bridge:CoreBridge?
    let root:URL
    let dataRoot:URL?
    var workflowDirectory:URL? {
        IsolatedQA.enabled ? dataRoot?.appendingPathComponent("workflows",isDirectory:true) : nil
    }
    init(){
        let env=ProcessInfo.processInfo.environment["VOLTF_ROOT"]
        let saved=Bundle.main.url(forResource:"project-root",withExtension:"txt").flatMap{try? String(contentsOf:$0,encoding:.utf8).trimmingCharacters(in:.whitespacesAndNewlines)}
        let candidate=Bundle.main.resourceURL?.appendingPathComponent("voltfigure-core",isDirectory:true)
        let packaged=candidate.flatMap{FileManager.default.fileExists(atPath:$0.appendingPathComponent("shared/server.cjs").path) ? $0:nil}
        if StoreConfiguration.enabled {
            root = candidate ?? Bundle.main.bundleURL.appendingPathComponent("Contents/Resources/voltfigure-core")
            dataRoot = FileManager.default.urls(for:.applicationSupportDirectory,in:.userDomainMask).first?
                .appendingPathComponent("Nexo Store",isDirectory:true).appendingPathComponent("native-data",isDirectory:true)
            return
        }
        root=URL(fileURLWithPath:env ?? packaged?.path ?? saved ?? FileManager.default.currentDirectoryPath)
        let explicit=ProcessInfo.processInfo.environment["VOLTF_NATIVE_DATA"]
        let installed=Bundle.main.url(forResource:"data-root",withExtension:"txt").flatMap{try? String(contentsOf:$0,encoding:.utf8).trimmingCharacters(in:.whitespacesAndNewlines)}
        if IsolatedQA.enabled {
            dataRoot=Bundle.main.bundleURL.deletingLastPathComponent().appendingPathComponent("native-data",isDirectory:true)
        }else if let explicit,!explicit.isEmpty{dataRoot=URL(fileURLWithPath:explicit)}
        else if env == nil,let installed,installed.hasPrefix("/") {
            dataRoot=URL(fileURLWithPath:installed)
        }else if env == nil,packaged != nil {
            dataRoot=FileManager.default.urls(for:.applicationSupportDirectory,in:.userDomainMask).first?.appendingPathComponent("Research Assistant",isDirectory:true)
        }else{dataRoot=nil}
    }
    var figures:[Entry] {workspace.objects("figures").map{Entry(raw:$0)}}
    var datasets:[Entry] {workspace.objects("datasets").map{Entry(raw:$0)}}
    var messages:[Entry] {workspace.objects("messages").map{Entry(raw:$0)}}
    var latestReply:Entry? {messages.last{entry in entry.raw.string("role")=="assistant" && entry.kind != "agent_tool" && !entry.raw.string("text").trimmingCharacters(in:.whitespacesAndNewlines).isEmpty}}
    func messageResult(_ message:Entry)->(title:String,figureID:String,artifactID:String?)? {
        let artifactID=message.raw.string("artifactId",message.raw.string("interpretationArtifactId"))
        guard let figure=figures.first(where:{$0.id==message.raw.string("figureId") || (!artifactID.isEmpty && $0.raw.objects("versions").contains{$0.string("id")==artifactID})}),figure.raw["hasArtifact"] as? Bool == true else{return nil}
        let version=figure.raw.objects("versions").first{$0.string("id")==artifactID}
        if !artifactID.isEmpty && version==nil{return nil}
        return (figure.title+(version.map{" · v\($0.int("versionNumber"))"} ?? " · "+L("当前版本")),figure.id,version?.string("id"))
    }
    func messagePreview(_ message:Entry)->String {guard let target=messageResult(message),let f=figures.first(where:{$0.id==target.figureID}) else{return ""};if let id=target.artifactID{return f.raw.objects("versions").first{$0.string("id")==id}?.string("thumbnail") ?? ""};return f.raw.string("thumbnail")}
    func openMessageResult(_ message:Entry){
        guard let target=messageResult(message) else{return}
        if currentChatRunning {
            let id=selectedID
            navigate(refresh:false){
                var args:[String:Any]=["id":id,"figureId":target.figureID]
                if let version=target.artifactID{args["artifactId"]=version}
                let snapshot=try await self.call("figureSnapshot",args)
                guard self.selectedID==id else{return}
                self.figurePreview=snapshot;self.fitFigure();self.panel="图表";self.focusMode="chart"
            }
        } else {
            perform {
                self.figurePreview=[:];self.selectedReferences=[]
                self.apply(try await self.call("selectFigure",["id":self.selectedID,"figureId":target.figureID]))
                if let id=target.artifactID {self.apply(try await self.call("selectVersion",["id":self.selectedID,"artifactId":id]))}
                self.panel="图表";self.focusMode="chart"
            }
        }
    }
    var activeFigure:Entry? {figures.first{$0.id==workspace.string("activeFigureId")}}
    var artifact:[String:Any] {previewingFigure ? figurePreview.object("artifact"):workspace.object("artifact")}
    var ready:Bool {!selectedID.isEmpty && !interactionBusy}
    var providerID:String {modelChoices.first{$0.id==model}?.raw.string("provider") ?? (model.hasPrefix("chatgpt:") ? "chatgpt" : "deepseek")}
    var hasKey:Bool {
        if providerID == "chatgpt" || settings.object("commercial").string("channel") == "managed" { return settings["hasApiKey"] as? Bool == true }
        return (settings["configuredProviders"] as? [String] ?? []).contains(providerID)
    }
    var offline:Bool {settings.string("networkMode",StoreConfiguration.enabled ? "offline":"cloud")=="offline"}
    var literatureOnline:Bool {settings["literatureOnline"] as? Bool ?? !offline}
    var connectionMode:String {
        if !offline {return "cloud"}
        return literatureOnline ? "literature" : "offline"
    }
    var modelReady:Bool {!offline && hasKey}
    private var localWorkbookDraft:Bool {
        guard !teamEnabled,!StoreConfiguration.enabled,workspace.object("marketAgent").isEmpty else{return false}
        let images=selectedReferences.filter{$0.kind=="image"}
        guard images.count>=2,images.count+1==selectedReferences.count else{return false}
        return selectedReferences.contains{$0.kind=="workflow_file" && $0.raw.string("filename",$0.title).lowercased().hasSuffix(".xlsx")}
    }
    private var localLookupOrAnalysis:Bool {
        guard !teamEnabled else{return false}
        if localWorkbookDraft || draft.hasPrefix("溯源") || draft.hasPrefix("追溯") || draft.contains("/Users/") || draft.contains("~/") || draft.contains("file:///") {return true}
        if !selectedReferences.isEmpty && selectedReferences.allSatisfy({ item in
            item.kind=="workflow_file" && ["nda","ndax"].contains((item.raw.string("filename",item.title) as NSString).pathExtension.lowercased())
        }) {return true}
        guard selectedReferences.isEmpty else{return false}
        return draft.range(of:#"组会|研究进展|项目进展|(?:跟进|追踪|跟踪).{0,200}项目|^/(?:跟进问题|记住|研究问题|回忆|跟踪|研究动态|remember|question|recall|watch|research-inbox)|都处理|全部|都画|都做|这个文件夹|该目录|刚才|继续|上次|按之前|以后|今后|科研空间|个人空间|研究问题|记得|记忆里|聊天|对话|会话|重试|再试一次|继续绘图|^(?:请|帮我)?(?:记住|记下|记录一下|实验发现|经验总结|本次结论)|(?:文献库|数据库).*?(?:查|找|搜|检索)|(?:查|搜|找|检索).*?(?:文献库|数据库)"#,options:.regularExpression) != nil
    }
    private var localSourceLookup:Bool {
        selectedReferences.count==1 && draft.trimmingCharacters(in:.whitespacesAndNewlines).range(of:#"^(?:请|帮我)?(?:溯源|追溯来源|查看(?:这张图|附件|文件)的?(?:原始文件|来源)|查找原始文件)[。!！]?$"#,options:.regularExpression) != nil
    }
    var draftNeedsVisionModel:Bool {
        !localSourceLookup && !localWorkbookDraft && !teamEnabled && modelChoices.first{$0.id==model}?.raw["vision"] as? Bool == false && selectedReferences.contains{$0.kind=="image"}
    }
    var configuredVisionModels:[Entry] {
        let configured=Set(settings["configuredProviders"] as? [String] ?? [])
        let managed=settings.object("commercial").string("channel") == "managed"
        return composerModelChoices.filter { item in
            item.raw["vision"] as? Bool == true && (managed || configured.contains(item.raw.string("provider")) || (providerID == "chatgpt" && hasKey))
        }
    }
    var canSendDraft:Bool {
        let hasActiveTool = !teamEnabled && !workspace.object("marketAgent").isEmpty
        let localFile = !teamEnabled && selectedReferences.count==1 && selectedReferences.contains {["workflow_file","workflow_result"].contains($0.kind)}
        let priorResult=workspace.objects("messages").last{!$0.object("marketResult").isEmpty}?.object("marketResult") ?? [:]
        let localResultEdit=selectedReferences.contains{$0.kind=="workflow_result"} || !workspace.string("workflowArtifactFocus").isEmpty ||
            (!priorResult.isEmpty && draft.range(of:#"编辑|去掉|去除|不要|背景|背底|透明|缩放|原子点|原子列|取向|染色|伪彩|着色|隐藏|只保留|image edit|remove background"#,options:[.regularExpression,.caseInsensitive]) != nil)
        return !selectedID.isEmpty && !busy && !navigating && !savingModelOptions && !supplementSending &&
            !importingImages.contains(selectedID) && (currentChatRunning || (teamEnabled ? teamModelsReady : modelReady) || hasActiveTool || localFile || localSourceLookup || localResultEdit || localLookupOrAnalysis || isLocalAgentInstruction ||
              draft.range(of:#"^(?:/fork|(?:合并工具|融合工具|拆分工具)|(?:查看|清空|列出|忘记).*(?:教学记忆|纠错记忆)|(?:请|帮我)?(?:测试|试跑|查看|保存|用附件试跑|用样例试跑).*(?:修改稿|草稿)|(?:溯源|追溯来源)|记住.*(?:方法|操作|流程|步骤|风格)|(?:这版|这张图).*满意)"#,options:.regularExpression) != nil) &&
            !draftNeedsVisionModel &&
            !draft.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty
    }
    var providers:[Entry] {settings.object("modelOptions").objects("providers").map{Entry(raw:$0)}}
    var agentEnabled:Bool {true}
    var agentPermission:String {workspace.string("agentPermission","workspace")}
    var permissionProfiles:[[String:Any]] {let values=workspace.objects("permissionProfiles");return values.isEmpty ? [["id":"workspace","title":"自动执行"],["id":"confirm","title":"修改前确认"],["id":"read_only","title":"只读分析"]]:values}
    var permissionTitle:String {L(permissionProfiles.first{$0.string("id")==agentPermission}?.string("title") ?? "自动执行")}
    var modelChoices:[Entry] {settings.object("modelOptions").objects("models").map{Entry(raw:$0)}}
    var composerModelChoices:[Entry] {
        let commercial=settings.object("commercial")
        let platformModels=Set(commercial["modelIDs"] as? [String] ?? [])
        return modelChoices.filter { item in
            guard item.raw["unavailable"] as? Bool != true else {return false}
            if providerID == "chatgpt" {return item.raw.string("provider") == "chatgpt"}
            if commercial.string("channel") == "managed" {return platformModels.contains(item.id)}
            return item.raw.string("provider") != "chatgpt"
        }
    }
    var effortChoices:[Entry] {let ids=modelChoices.first{$0.id==model}?.raw["efforts"] as? [String] ?? ["none"];let choices=settings.object("modelOptions").objects("efforts");return ids.compactMap{id in choices.first{$0.string("id")==id}.map{Entry(raw:$0)}}}
    var modelTitle:String {modelChoices.first{$0.id==model}?.title ?? (model.isEmpty ? L("选择模型") : model)}
    var effortTitle:String {L(effortChoices.first{$0.id==reasoningEffort}?.title ?? "快速")}
    var availableReferences:[Entry] {references.filter{x in !selectedReferences.contains{$0.id==x.id} && (referenceQuery.isEmpty || x.title.localizedCaseInsensitiveContains(referenceQuery) || x.raw.string("filename").localizedCaseInsensitiveContains(referenceQuery) || x.detail.localizedCaseInsensitiveContains(referenceQuery))}}
    func start() async {
        guard !started else{return};started=true;starting=true;startupIssue=nil;startupActivity="正在启动本地工作区…"
        startupLog.info("workspace connecting")
        defer{starting=false}
        do {
            bridge=try CoreBridge(root:root,dataRoot:dataRoot,workflowDirectory:workflowDirectory)
            notebook.call = { [weak self] method,args in guard let self else{throw CancellationError()};return try await self.call(method,args) }
            notebook.onProjectChange = { [weak self] id in guard let self else{return};Task{try? await self.refreshResearchProjects()} }
            bridge?.onEvent={ [weak self] event,data in self?.event(event,data) }
            bridge?.onDisconnect={ [weak self] issue in
                guard let self,!self.starting else{return}
                startupLog.error("workspace disconnected")
                self.mcpConnection=[:]
                self.startupIssue=issue;self.status="连接已断开";self.started=false
            }
            try await reload()
            if selectedID.isEmpty {apply(try await call("createSession"))}
            else {apply(try await call("focusMode",["id":selectedID,"mode":"chat"]))}
            startupLog.info("workspace ready")
            await restoreKeychainCredentials()
        } catch {startupLog.error("workspace initialization failed");startupIssue=error.localizedDescription+"\n停在："+startupActivity;status="启动未完成";bridge?.stop();bridge=nil;started=false}
    }
    func retryStartup() async {guard !starting else{return};bridge?.stop();bridge=nil;started=false;error=nil;mcpConnection=[:];await start()}
    func call(_ method:String,_ args:[String:Any]=[:],timeout:TimeInterval?=nil) async throws ->[String:Any] {
        guard let bridge else {throw NSError(domain:"VoltFigure",code:1,userInfo:[NSLocalizedDescriptionKey:"绘图核心尚未连接"])}
        if StoreConfiguration.enabled,let dataRoot {
            return try await callWithStoreInputs(bridge,method,args,root:dataRoot,timeout:timeout)
        }
        return try await bridge.call(method,args,timeout:timeout)
    }
    func reload() async throws {
        let data=try await call("bootstrap",["summaries":true,"historyPageSize":80])
        openReaderHistory(directory:data.string("literatureDirectory"))
        if !data.string("recoveryNotice").isEmpty {error=data.string("recoveryNotice")}
        updateFolderProjects(data.objects("folderProjects"));workspaces=data.objects("sessions").map{Entry(raw:$0)};trashedWorkspaces=data.objects("trash").map{Entry(raw:$0)};settings=data.object("settings");tokens=data.object("theme")
        model=settings.string("model","deepseek-flash")
        reasoningEffort=settings.string("reasoningEffort","none")
        appearance=settings.object("preferences").string("theme","system")
        language=settings.object("preferences").string("language",LocaleText.initialLanguage);LocaleText.shared.configure(language:language);qwenRegion=settings.string("qwenRegion","cn")
        paperGallery=data.object("catalog").objects("items").map{Entry(raw:$0)}
        if starting{startupActivity="正在读取绘图资源…"}
        let result=try await call("researchCatalog");gallery=(result["value"] as? [[String:Any]] ?? []).map{Entry(raw:$0)}
        if starting{startupActivity="正在读取数据库…"}
        try await refreshResearchProjects()
        // Restore the document without turning its context into a global filter.
        let visible=visibleWorkspaces
        let targetID=visible.contains(where:{$0.id==selectedID}) ? selectedID : visible.first?.id ?? ""
        if starting{startupActivity="正在恢复聊天…"}
        if !targetID.isEmpty {apply(try await call("sessionGet",["id":targetID]))}
        else if !selectedID.isEmpty {apply(try await call("createSession",["excludeId":selectedID]))}
        if starting{startupActivity="正在整理关联资料…"}
        try await refreshReferences()
    }
    func updateSummary(_ value:[String:Any]){
        let summary=Entry(raw:value.filter{["id","title","createdAt","updatedAt","titleSource","titleStatus","projectName","projectRootId","researchProjectId","researchProjectName","focusMode","pinned","dotThread","branchOf"].contains($0.key)})
        if let index=workspaces.firstIndex(where:{$0.id==summary.id}){if !NSDictionary(dictionary:workspaces[index].raw).isEqual(to:summary.raw){workspaces[index]=summary}}else{workspaces.insert(summary,at:0)}
    }
    func apply(_ value:[String:Any],preserveFocus:Bool=true) {
        let id=value.string("id");guard !id.isEmpty else{return}
        let changed=selectedID != id
        if workspace.string("activeFigureId") != value.string("activeFigureId") || changed{if !previewingFigure{fitFigure()}}
        if changed {chatRunAnchor=nil;showDotManager=false}
        if changed {
            if !selectedID.isEmpty{drafts[selectedID]=draft;draftReferences[selectedID]=selectedReferences}
            draft=drafts[id] ?? "";selectedReferences=draftReferences[id] ?? [];figurePreview=[:]
            showingReferences=false;contextCompacting=compactingChats.contains(id)
        }
        workspace=value;selectedID=id
        // A chat's research context belongs to the chat. Browsing another chat
        // must never silently hide unrelated chats or literature collections.
        if changed{focusMode="chat"}else if !preserveFocus{focusMode=value.string("focusMode","chat")}
        figureSelection=value.object("selection");updateSummary(value)
    }
    func refreshReferences() async throws {
        let id=selectedID;guard !id.isEmpty else {references=[];return}
        let result=try await call("referenceIndex",["id":id],timeout:15)
        // Older code figures recover their selectable objects with a local replay.
        let scene=try await call("workbenchState",["id":id],timeout:135)
        let skills=try await call("plotSkills",timeout:15)
        guard selectedID==id else{return}
        references=(result["value"] as? [[String:Any]] ?? []).map{Entry(raw:$0)}
        selectedReferences=selectedReferences.filter{s in references.contains{$0.id==s.id}}
        if scene.string("artifactId").isEmpty || scene.string("artifactId")==artifact.string("id"){workbench=scene}
        plotSkills=skills.objects("items")
    }
    func perform(_ task:@escaping () async throws -> Void){
        guard !interactionBusy && !navigating else{return};busy=true;error=nil;status="正在处理"
        Task {do{await selectionTask?.value;try await task();try await refreshReferences();status="已就绪"}catch{self.error=error.localizedDescription;status="操作未完成"};busy=false}
    }
    // Local navigation serializes actions without dimming the whole chat shell.
    // Pointer gating lives in the views; these guards also cover keyboard/AX actions.
    func navigate(refresh:Bool=true,_ task:@escaping () async throws -> Void){
        guard !changingResearchLocation else{return}
        showSection(.chat)
        guard !busy && !navigating else{return};navigating=true;error=nil
        Task {defer{navigating=false};do{await selectionTask?.value;try await task();if refresh{try await refreshReferences()}}catch{self.error=error.localizedDescription}}
    }
    private func resetInspection(){figurePreview=[:];preview=[:];details=[:];inspection=[:];importWarnings=[];importSummary="";panel="图表"}
    func openLiteratureCollectionChat(_ collectionID:String) {
        navigate {
            let session=try await self.call("moduleConversation",["scope":"literature","libraryId":collectionID])
            let id=session.string("id")
            guard id != self.selectedID else{return}
            self.rememberNavigation(to:id);self.apply(session);self.resetInspection()
        }
    }
    @Published var startingChat=false
    func newWorkspace(projectId:String=""){
        guard !busy,!navigating,!changingResearchLocation else{return}
        startingChat=true
        leaveDetailPage()
        showDotManager=false
        navigate(refresh:false) {
            defer {self.startingChat=false}
            let s=try await self.call("createSession",["projectId":projectId])
            // The core reuses untouched drafts. Re-selecting the current one is
            // not a state change: preserve its editor, references and sidebar.
            guard s.string("id") != self.selectedID else{return}
            self.rememberNavigation(to:s.string("id"));self.apply(s)
            self.resetInspection()
            try await self.refreshReferences()
        }
    }
    @Published var methodDraftToEdit: String?

    func showPreviousMethodRun(_ receipt:String) {
        if let previous=messages.last(where:{$0.raw.object("marketResult").string("receipt")==receipt}) {
            chatRunAnchor=ChatRunAnchor(sessionID:selectedID,messageID:previous.id)
        }
    }

    @Published private(set) var runningComparisonExample=false
    func startComparisonExample() {
        navigate {
            self.runningComparisonExample=true
            defer { self.runningComparisonExample=false }
            let session = try await self.call("marketStartComparisonExample", timeout: 180)
            self.rememberNavigation(to:session.string("id"))
            self.apply(session)
            self.resetInspection()
            self.showSection(.chat)
        }
    }

    func openMarketAgent(_ ref:[String:Any]) async throws {
        guard !interactionBusy && !navigating && !changingResearchLocation && !selectedID.isEmpty else {
            throw NSError(domain:"Nexo",code:1,userInfo:[NSLocalizedDescriptionKey:"请等待当前工作区操作完成"])
        }
        navigating=true
        defer {navigating=false}
        let id=selectedID
        let session=try await call("marketStart",["id":id,"ref":ref,"detach":ref.isEmpty])
        guard selectedID==id else{return}
        error=nil
        apply(session)
        showSection(.chat)
        setFocusMode("chat")
        NotificationCenter.default.post(name:Notification.Name("VoltFigureFocusComposer"),object:nil)
    }
    func refreshResearchProjects() async throws {
        let result=try await call("researchProjects")
        researchProjects=result.objects("projects").filter{$0["archived"] as? Bool != true}.map{Entry(raw:$0)}
        updateFolderProjects(result.objects("workspaceProjects"))
    }
    func openProjectHub() {
        let project = section == .chat ? researchProjectForChat(workspace) : ""
        showSection(.research)
        if !project.isEmpty, notebook.projectID != project { notebook.openProject(project) }
    }
    func openResearchDestination(_ destination: ResearchNavigationDestination) {
        guard !navigating else{return}
        let database=destination == .database
        let project=section == .chat ? researchProjectForChat(workspace) : ""
        if project.isEmpty {startNotebookCapture = !database;showSection(database ? .database : .notebook)}
        else {openResearchProject(project,database:database,startCapture:!database)}
    }
    func openResearchProject(_ id:String,database:Bool,startCapture:Bool=false) {
        guard !id.isEmpty,!navigating,!changingResearchLocation else{return}
        let fromChat=section == .chat
        guard !notebook.busy else {
            if fromChat {error="实验记录正在保存，请稍后再打开"}
            return
        }
        if fromChat {error=nil}
        changingResearchLocation=true
        notebook.run {
            defer {self.changingResearchLocation=false}
            do {
                if self.notebook.projectID != id {try await self.notebook.switchProject(id)}
                else if fromChat {try await self.notebook.load()}
                self.startNotebookCapture=startCapture
                self.visit(database ? .database : .notebook)
            } catch {
                if fromChat {self.error=error.localizedDescription}
                throw error
            }
        }
    }
    func openChatTool(_ tool:ReferenceWritableKeyPath<WorkspaceModel,Bool>) {
        guard !changingResearchLocation else {return}
        showingSettings=false
        showSection(.chat)
        self[keyPath:tool]=true
    }
    func showSection(_ destination: WorkspaceSection) {
        guard !changingResearchLocation,section != destination else{return}
        visit(destination)
    }
    private func visit(_ destination: WorkspaceSection, from origin: ResearchLocation? = nil) {
        if destination != .chat {chatRunAnchor=nil;showDotManager=false}
        if let origin {researchHistory.append(origin)}
        else if section != destination {researchHistory.removeAll()}
        section=destination
    }
    func openResearchDataset(projectID:String,datasetID:String,from position:NotebookBrowsingPosition? = nil,fromProjectHub:Bool = false) async throws {
        guard !projectID.isEmpty,!datasetID.isEmpty,notebook.projectID==projectID,!changingResearchLocation else {
            throw NSError(domain:"Database",code:1,userInfo:[NSLocalizedDescriptionKey:"数据所属项目已改变，请重新打开关联。"])
        }
        let origin:ResearchLocation?=fromProjectHub ? .project(projectID) : position.map(ResearchLocation.notebook)
        if let origin,!isShowing(origin) {
            throw NSError(domain:"Research",code:1,userInfo:[NSLocalizedDescriptionKey:"当前记录已切换，请重新打开关联。"])
        }
        changingResearchLocation=true
        defer {changingResearchLocation=false}
        try await notebook.save()
        guard notebook.projectID==projectID,origin.map(isShowing) ?? true else {
            throw NSError(domain:"Database",code:1,userInfo:[NSLocalizedDescriptionKey:"保存期间记录已切换，请重新打开关联。"])
        }
        databaseNavigationRequest=DatabaseNavigationRequest(projectID:projectID,datasetID:datasetID)
        visit(.database,from:origin)
    }
    func openArchivedRunSource(projectID:String,resourceID:String,receipt:String,from origin:ResearchLocation?) async throws {
        guard !busy,!navigating,!notebook.busy,!changingResearchLocation else {
            throw NSError(domain:"Research",code:1,userInfo:[NSLocalizedDescriptionKey:L("请等待当前操作完成")])
        }
        let initialSection=section
        changingResearchLocation=true
        defer {changingResearchLocation=false}
        try await notebook.save()
        let response=try await call("researchOpenRunSource",["project_id":projectID,"resourceId":resourceID])
        let session=response.object("session"), messageID=response.string("messageId"), sessionID=session.string("id")
        guard section==initialSection,origin.map(isShowing) ?? true,!sessionID.isEmpty,!messageID.isEmpty,
              session.objects("messages").contains(where:{$0.string("id")==messageID && $0.object("marketResult").string("receipt")==receipt}) else {
            throw NSError(domain:"Research",code:2,userInfo:[NSLocalizedDescriptionKey:L("来源消息已不可用")])
        }
        if selectedID != sessionID {rememberNavigation(to:sessionID);resetInspection()}
        apply(session)
        chatRunAnchor=ChatRunAnchor(sessionID:sessionID,messageID:messageID)
        visit(.chat,from:origin)
        setFocusMode("chat")
        Task {try? await refreshReferences()}
    }
    func openResearchRecord(projectID:String,recordID:String,runReceipt:String? = nil,from origin:ResearchLocation? = nil) async throws {
        guard !notebook.busy,!changingResearchLocation else{throw NSError(domain:"Research",code:1,userInfo:[NSLocalizedDescriptionKey:"实验记录正在保存，请稍后再打开"])}
        if let origin,!isShowing(origin) {
            throw NSError(domain:"Research",code:1,userInfo:[NSLocalizedDescriptionKey:"当前研究位置已改变，请重新打开关联。"])
        }
        changingResearchLocation=true
        defer {changingResearchLocation=false}
        try await selectResearchRecord(projectID:projectID,recordID:recordID)
        notebookNavigationRequest=runReceipt.map { NotebookBrowsingPosition(projectID:projectID,recordID:recordID,tab:"related",runReceipt:$0) }
        visit(.notebook,from:origin)
    }
    private func selectResearchRecord(projectID:String,recordID:String) async throws {
        if notebook.projectID != projectID {
            try await notebook.switchProject(projectID,requiringRecord:recordID)
        } else {
            try await notebook.save()
            try await notebook.load()
            try await notebook.save()
        }
        guard notebook.projectID==projectID,let record=notebook.records.first(where:{$0.id==recordID}) else{throw NSError(domain:"Research",code:2,userInfo:[NSLocalizedDescriptionKey:"关联实验已不可用"])}
        notebook.accept(record.raw)
        researchRecordOpened(projectID:projectID,recordID:recordID)
    }
    private func isShowing(_ origin: ResearchLocation) -> Bool {
        guard section==origin.section else{return false}
        switch origin {
        case .chat(let id):
            return selectedID==id
        case .project(let id):
            return notebook.projectID==id
        case .notebook(let position):
            return notebook.projectID==position.projectID && notebook.selectedID==position.recordID
        case .database(let position):
            return notebook.projectID==position.archive.projectID
        case .literature:
            return true
        }
    }
    func reviewCodexDraft(from position: ResearchLocation? = nil) {
        guard let receipt=codexDraftReceipt,!changingResearchLocation else{return}
        let origin=position.flatMap {isShowing($0) ? $0 : nil}
        notebook.run {
            guard self.codexDraftReceipt==receipt,!self.changingResearchLocation else{return}
            if let origin, !self.isShowing(origin) {return}
            self.changingResearchLocation=true
            defer {self.changingResearchLocation=false}
            self.codexDraftReviewIssue=nil
            do {
                try await self.selectResearchRecord(projectID:receipt.projectID,recordID:receipt.recordID)
                self.visit(.notebook,from:origin)
            } catch {
                if self.codexDraftReceipt==receipt {self.codexDraftReviewIssue=error.localizedDescription}
            }
        }
    }
    func returnToResearchLocation() {
        guard let origin=researchReturn,!changingResearchLocation else{return}
        notebook.run {
            guard self.researchReturn==origin,!self.changingResearchLocation else{return}
            self.changingResearchLocation=true
            defer {self.changingResearchLocation=false}
            switch origin {
            case .chat(let sessionID):
                try await self.notebook.save()
                if self.selectedID != sessionID {
                    let session=try await self.call("sessionGet",["id":sessionID])
                    guard session.string("id")==sessionID else {throw NSError(domain:"Research",code:2,userInfo:[NSLocalizedDescriptionKey:L("聊天不存在")])}
                    self.apply(session)
                    self.resetInspection()
                    try? await self.refreshReferences()
                }
            case .project(let projectID):
                if self.notebook.projectID==projectID {try await self.notebook.save()}
                else {try await self.notebook.switchProject(projectID)}
            case .notebook(let position):
                try await self.selectResearchRecord(projectID:position.projectID,recordID:position.recordID)
                self.notebookNavigationRequest=position
            case .database(let position):
                if self.notebook.projectID==position.archive.projectID {
                    try await self.notebook.save()
                } else {
                    try await self.notebook.switchProject(position.archive.projectID)
                }
                self.databaseNavigationRequest=DatabaseNavigationRequest(returningTo:position)
            case .literature(let position):
                try await self.notebook.save()
                self.literatureNavigationRequest=position
            }
            self.researchHistory.removeLast()
            self.section=origin.section
        }
    }
    func acceptPreparedProjectChat(_ session:[String:Any]) {
        guard !session.string("id").isEmpty else {return}
        rememberNavigation(to:session.string("id"))
        apply(session)
        resetInspection()
        showSection(.chat)
        Task {try? await refreshReferences()}
    }
    func researchRecordOpened(projectID:String,recordID:String) {
        if codexDraftReceipt==CodexDraftReceipt(projectID:projectID,recordID:recordID) {dismissCodexDraftReceipt()}
    }
    func dismissCodexDraftReceipt() {
        codexDraftReceipt=nil
        codexDraftReviewIssue=nil
    }
    func select(_ entry:Entry){guard entry.id != selectedID else{if !busy && !navigating{showSection(.chat)};return};navigate{self.rememberNavigation(to:entry.id);self.apply(try await self.call("sessionGet",["id":entry.id]));self.resetInspection()}}
    func figure(_ id:String){navigate{self.selectedReferences=[];self.apply(try await self.call("selectFigure",["id":self.selectedID,"figureId":id]));self.panel="图表"}}
    func version(_ id:String){navigate{self.apply(try await self.call("selectVersion",["id":self.selectedID,"artifactId":id]))}}
    func rename(_ entry:Entry,figure:Bool){
        guard !busy && !navigating else{return}
        let alert=NSAlert();alert.messageText=L(figure ? "重命名图表" : "重命名聊天");alert.addButton(withTitle:L("保存"));alert.addButton(withTitle:L("取消"))
        let input=NSTextField(string:entry.title);input.frame=NSRect(x:0,y:0,width:320,height:26);alert.accessoryView=input
        guard alert.runModal() == .alertFirstButtonReturn else{return}
        perform{var args:[String:Any]=["id":self.selectedID,"title":input.stringValue];if figure{args["figureId"]=entry.id}else{args["id"]=entry.id};self.apply(try await self.call(figure ? "renameFigure" : "renameSession",args))}
    }
    func delete(_ entry:Entry,figure:Bool){
        if figure {perform{self.apply(try await self.call("deleteFigure",["id":self.selectedID,"figureId":entry.id]))};return}
        guard !runningChats.contains(entry.id) else{error="请先停止这个聊天中正在进行的任务";return}
        navigate(refresh:false){
            // Load the destination before removing the current chat. The UI keeps
            // its document and editor until the deletion has actually succeeded.
            let changesSelection=entry.id==self.selectedID
            var replacement:[String:Any]=[:]
            if changesSelection {
                let ordered=self.visibleWorkspaces.sorted{$0.raw.double("updatedAt",$0.raw.double("createdAt")) > $1.raw.double("updatedAt",$1.raw.double("createdAt"))}
                let index=ordered.firstIndex{$0.id==entry.id} ?? 0
                let remaining=ordered.filter{$0.id != entry.id}
                if !remaining.isEmpty {replacement=try await self.call("sessionGet",["id":remaining[min(index,remaining.count-1)].id])}
                else {replacement=try await self.call("createSession",["excludeId":entry.id])}
            }
            let result=try await self.call("deleteSession",["id":entry.id,"includeSummary":true])
            self.workspaces.removeAll{$0.id==entry.id}
            if !result.object("trash").isEmpty {self.trashedWorkspaces.insert(Entry(raw:result.object("trash")),at:0)}
            self.backStack.removeAll{$0==entry.id};self.forwardStack.removeAll{$0==entry.id}
            if changesSelection {self.apply(replacement);self.resetInspection()}
            self.drafts.removeValue(forKey:entry.id);self.draftReferences.removeValue(forKey:entry.id)
            self.failedPrompts.removeValue(forKey:entry.id);self.failedReferences.removeValue(forKey:entry.id)
            if changesSelection {try await self.refreshReferences()}
        }
    }
    func setFocusMode(_ mode:String){focusMode=mode;if mode=="chat"{figurePreview=[:];panel="图表"}}
    func openProject(){openProject(projectID:nil)}
    func openProject(projectID:String?){perform{
        let response=try await self.call("projectOpen",projectID.map{["projectId":$0,"activate":false]} ?? [:])
        if response["canceled"] as? Bool != true {
            self.updateFolderProjects(response.objects("projects"))
            self.projectListing=[:]
            guard let session=response["session"] as? [String:Any] else{return}
            self.expandedFolderProjects.insert(response.string("projectId"))
            self.rememberNavigation(to:session.string("id"));self.apply(session);self.selectedReferences=[];self.draft="";self.panel="图表"
        }
    }}
    func addProjectFolderToDatabase() async throws -> String? {
        let result=try await call("projectOpen",["activate":false])
        guard let id=result["projectId"] as? String,!id.isEmpty else{return nil}
        updateFolderProjects(result.objects("projects"))
        return id
    }
    func createChatProject(_ name:String) {
        navigate(refresh:false) {
            let project=try await self.call("notebookProjectCreate",["name":name])
            let id=project.string("id")
            try await self.refreshResearchProjects()
            let session=try await self.call("createSession",["projectId":id])
            self.expandedFolderProjects.insert(id)
            self.rememberNavigation(to:session.string("id"));self.apply(session);self.resetInspection()
            try await self.refreshReferences()
        }
    }
    private func rememberNavigation(to id:String){if !selectedID.isEmpty && id != selectedID{backStack.append(selectedID);if backStack.count>80{backStack.removeFirst()};forwardStack=[]}}
    func travel(back:Bool){navigate{var stack=back ? self.backStack:self.forwardStack;while let id=stack.popLast(){if self.visibleWorkspaces.contains(where:{$0.id==id}){if back{self.backStack=stack;self.forwardStack.append(self.selectedID)}else{self.forwardStack=stack;self.backStack.append(self.selectedID)};self.apply(try await self.call("sessionGet",["id":id]));self.resetInspection();break}}}}
    func openFolderChat(_ id:String){if let recent=workspaces.filter({researchProjectForChat($0.raw)==id}).sorted(by:{$0.raw.double("updatedAt",$0.raw.double("createdAt")) > $1.raw.double("updatedAt",$1.raw.double("createdAt"))}).first{select(recent)}else{newWorkspace(projectId:id)}}
    func pin(_ entry:Entry){navigate(refresh:false){let value=try await self.call("pinSession",["id":entry.id,"pinned":!(entry.raw["pinned"] as? Bool ?? false)]);if entry.id==self.selectedID{self.apply(value)};try await self.reload()}}
    func moveChat(_ entry:Entry,projectId:String){navigate{_ = try await self.call("moveSession",["id":entry.id,"projectId":projectId]);try await self.reload()}}
    func removeFolder(_ id:String){navigate{_ = try await self.call("projectRemove",["projectId":id]);try await self.reload()}}
    func changeProjectVisibility(_ entry:Entry,action:String) {
        guard !busy && !navigating && !notebook.busy else{return}
        if action=="delete" {
            let confirm=NSAlert()
            confirm.messageText=L("删除项目？")
            confirm.informativeText=L("项目聊天将移入回收站。文件夹原件和数据库资料保留。")
            confirm.addButton(withTitle:L("删除项目"));confirm.addButton(withTitle:L("取消"))
            guard confirm.runModal() == .alertFirstButtonReturn else{return}
        }
        perform {
            try await self.notebook.save()
            let result=try await self.call("projectVisibility",["projectId":entry.id,"action":action])
            self.updateFolderProjects(result.objects("projects"))
            let deleted=Set(result["deletedChatIds"] as? [String] ?? [])
            self.backStack.removeAll{deleted.contains($0)};self.forwardStack.removeAll{deleted.contains($0)}
            for id in deleted {
                self.drafts.removeValue(forKey:id);self.draftReferences.removeValue(forKey:id)
                self.failedPrompts.removeValue(forKey:id);self.failedReferences.removeValue(forKey:id)
            }
            if action != "restore" {
                self.expandedFolderProjects.remove(entry.id)
                if self.notebook.projectID==entry.id {try await self.notebook.switchProject(self.folderProjects.first?.id ?? "")}
            }
            try await self.reload()
            try await self.notebook.load()
        }
    }
    func pinFolder(_ entry:Entry){navigate(refresh:false){_ = try await self.call("projectUpdate",["projectId":entry.id,"pinned":!(entry.raw["pinned"] as? Bool ?? false)]);try await self.reload()}}
    func renameFolder(_ entry:Entry){
        guard !busy && !navigating else{return}
        let alert=NSAlert();alert.messageText="重命名项目";alert.addButton(withTitle:"保存");alert.addButton(withTitle:"取消");let input=NSTextField(string:entry.title);input.frame=NSRect(x:0,y:0,width:300,height:26);alert.accessoryView=input;guard alert.runModal() == .alertFirstButtonReturn else{return};navigate(refresh:false){_ = try await self.call("projectUpdate",["projectId":entry.id,"name":input.stringValue]);try await self.reload()}
    }
    func revealFolder(_ entry:Entry){NSWorkspace.shared.open(URL(fileURLWithPath:entry.raw.string("path")))}
    func listProject(query:String="",offset:Int=0){navigate(refresh:false){self.projectListing=try await self.call("projectFiles",["id":self.selectedID,"query":query,"offset":offset])}}
    func detachProject(){perform{self.apply(try await self.call("projectDetach",["id":self.selectedID]));self.projectListing=[:]}}
    func clearMessages(){perform{self.apply(try await self.call("clearMessages",["id":self.selectedID]))}}
    func openReferences(){
        if showingReferences {showingReferences=false}
        else {if !draft.hasSuffix("@") {draft += draft.isEmpty || draft.hasSuffix(" ") ? "@":" @"};referenceQuery="";referenceHighlight=0;showingReferences=true}
        NotificationCenter.default.post(name:Notification.Name("VoltFigureFocusComposer"),object:nil)
    }
    var focusedWorkflowResult: Entry? {
        let reference=workspace.string("workflowArtifactFocus")
        guard !reference.isEmpty else {return nil}
        return references.first { $0.id==reference && $0.kind=="workflow_result" }
    }

    func focusWorkflowResult(_ reference: String) {
        let chat=selectedID
        guard !chat.isEmpty,!currentChatRunning else{return}
        navigate(refresh:false) {
            let result=try await self.call("marketFocusResult",["id":chat,"referenceId":reference])
            guard self.selectedID==chat else {return}
            self.apply(result)
            if !reference.isEmpty {
                NotificationCenter.default.post(name:Notification.Name("VoltFigureFocusComposer"),object:nil)
            }
        }
    }

    func addReference(_ entry:Entry){
        if selectedReferences.count>=12{return}
        if !selectedReferences.contains(where:{$0.id==entry.id}){
            if entry.kind=="image",selectedReferences.filter({$0.kind=="image"}).count>=8 {
                error="每条消息最多 8 张图片";return
            }
            selectedReferences.append(entry)
        }
        if let range=draft.range(of:"@",options:.backwards), !draft[range.upperBound...].contains("\n") {draft.removeSubrange(range.lowerBound...)}
        showingReferences=false;referenceQuery="";NotificationCenter.default.post(name:Notification.Name("VoltFigureFocusComposer"),object:nil)
    }
    func draftChanged(){
        if let range=draft.range(of:"@",options:.backwards){let tail=String(draft[range.upperBound...]);if !tail.contains("\n") && tail.count<60 {referenceQuery=tail;referenceHighlight=0;showingReferences=true;return}}
        showingReferences=false
    }
    // A task opens its own conversation. Never borrow an unsent draft or its attachments.
    func openAssistantTask(id:String, instruction:String) async throws {
        guard !busy && !navigating else {throw NSError(domain:"Nexo",code:1,userInfo:[NSLocalizedDescriptionKey:"请等待当前操作结束。"])}
        guard id.isEmpty || visibleWorkspaces.contains(where:{$0.id==id}) else {throw NSError(domain:"Nexo",code:2,userInfo:[NSLocalizedDescriptionKey:"对话已移除或归档，请刷新。"])}
        let value = try await call(id.isEmpty ? "createSession":"sessionGet",id.isEmpty ? ["excludeId":selectedID]:["id":id])
        let target=value.string("id")
        let hasDraft = target==selectedID ? (!draft.isEmpty || !selectedReferences.isEmpty) : (!(drafts[target] ?? "").isEmpty || !(draftReferences[target] ?? []).isEmpty)
        if !instruction.isEmpty && (hasDraft || runningChats.contains(target)) {
            throw NSError(domain:"Nexo",code:3,userInfo:[NSLocalizedDescriptionKey:"此对话有草稿或正在执行。请先打开对话处理，草稿已保留。"])
        }
        if selectedID != target {rememberNavigation(to:target)}
        showDotManager=false;apply(value); resetInspection();showSection(.chat)
        try await refreshReferences()
        guard !instruction.isEmpty, selectedID==target, draft.isEmpty, selectedReferences.isEmpty,!currentChatRunning else {return}
        draft=instruction
        if canSendDraft {send()}else{status="任务已放入输入框，请确认模型和权限。"}
    }

    func send(){send(retryFolder:nil)}
    private func send(retryFolder:String?){
        let text=draft.trimmingCharacters(in:.whitespacesAndNewlines)
        guard canSendDraft else{return}
        if currentChatRunning{sendSupplement(text);return}
        if let edit=editingPromptIDs[selectedID]{branchChat(at:edit,resend:true);return}
        if text=="/fork",let last=messages.last{branchChat(at:last.id);return}
        if focusMode != "chat",panel=="组图",assembly != nil {polishAssembly(text:text,fromComposer:true);return}
        let sentReferences=selectedReferences
        let id=selectedID,viewedFigure=figurePreview,nonFigureReferences=selectedReferences.filter{$0.kind != "figure"}.map{$0.id}
        var args:[String:Any]=["id":id,"text":text,"userPathIntent":true,"figureId":workspace.string("activeFigureId"),"references":selectedReferences.map{$0.id}]
        if let root=retryFolder {args["retryFolderId"]=root;args["userPathIntent"]=false}
        if (inspection["suggestions"] as? [String] ?? []).contains(text){args["intent"]="interpretation"}
        failedPrompts.removeValue(forKey:id);failedReferences.removeValue(forKey:id)
        runningChats.insert(id);chatStartedAt[id]=Date();chatStatuses[id]="正在理解指令…";error=nil
        draft="";drafts[id]="";showingReferences=false
        selectedReferences=[]
        var pending=workspace.objects("messages");pending.append(["id":UUID().uuidString,"role":"user","text":text,"workflowFiles":sentReferences.filter{$0.kind=="workflow_file"}.map{["id":$0.id,"name":$0.raw.string("filename",$0.title)]},"attachments":sentReferences.filter{$0.kind=="image"}.map{["id":$0.id,"thumbnail":$0.raw.string("thumbnail"),"name":$0.title]}]);workspace["messages"]=pending
        let generation=UUID();chatGenerations[id]=generation
        Task {
            @MainActor func releaseSending(){
                guard chatGenerations[id]==generation else{return}
                runningChats.remove(id);chatStartedAt.removeValue(forKey:id);chatStatuses.removeValue(forKey:id);chatOperations.removeValue(forKey:id)
            }
            defer{releaseSending()}
            do {
                await selectionTask?.value
                // Editing a previously opened snapshot explicitly selects that saved
                // target only after the prior task has finished, never while viewing it.
                if !viewedFigure.isEmpty {
                    var selected=try await call("selectFigure",["id":id,"figureId":viewedFigure.string("figureId")])
                    selected=try await call("selectVersion",["id":id,"artifactId":viewedFigure.object("artifact").string("id")])
                    args["figureId"]=viewedFigure.string("figureId")
                    args["references"]=[viewedFigure.string("figureId")]+nonFigureReferences
                    if selectedID==id{figurePreview=[:];apply(selected,preserveFocus:true)}
                }
                let s=try await call("chat",args)
                if s.objects("messages").last(where:{$0.string("role")=="assistant"})?["error"] as? Bool == true || ["cancelled","incomplete","limit","denied","failed"].contains(s.object("agentRun").string("status")) {
                    failedPrompts[id]=text;failedReferences[id]=sentReferences
                }
                if selectedID==id {
                    apply(s,preserveFocus:true)
                    if let fresh=try? await call("settingsGet"){settings=fresh}
                    if s.object("uiRequest").string("type")=="plot_skill" {pendingSkillDraft=s.object("uiRequest").object("draft");showingSkills=true}
                    if s.object("uiRequest").string("type")=="import_data"{importWarnings=["请用顶部“导入数据”选择文件，再继续这条指令。"]}
                    // Sending is finished. Auxiliary reads must not keep the
                    // composer locked, and cannot turn a successful reply into a failure.
                    releaseSending()
                    do{try await refreshReferences()}catch{if selectedID==id && chatGenerations[id]==generation{self.error="回复已保存，但关联资料刷新失败："+error.localizedDescription}}
                }else{updateSummary(s)}
            } catch {
                // Retain the submitted instruction even if failure happened before persistence.
                failedPrompts[id]=text;failedReferences[id]=sentReferences
                let failure=error.localizedDescription
                releaseSending()
                if selectedID==id{self.error=failure}
                // Recovery cannot block the next prompt or overwrite a newer task.
                if let s=try? await call("sessionGet",["id":id],timeout:15),chatGenerations[id]==generation{if selectedID==id{apply(s,preserveFocus:true)}else{updateSummary(s)}}
            }
        }
    }
    func sendSupplement(_ text:String){
        let id=selectedID,refs=selectedReferences
        supplementSending=true;draft="";selectedReferences=[]
        Task {
            defer{supplementSending=false}
            let issue:String
            do {
                let result=try await call("supplementChat",["id":id,"text":text,"references":refs.map{$0.id}],timeout:20)
                if result["accepted"] as? Bool == true {return}
                issue="本轮任务已结束。可以找回补充内容与附件，再作为新指令发送。"
            } catch {
                issue="未能确认补充是否收到。请先查看聊天记录。"+error.localizedDescription
            }
            failedPrompts[id]=text;failedReferences[id]=refs
            if selectedID==id{error=issue}
        }
    }
    func cancel(){
        let id=selectedID;guard runningChats.contains(id) || busy else{return};activeDialog?.cancel(nil)
        chatStatuses[id]="正在停止，已完成的结果会保留…"
        Task{do{_ = try await call("cancelChat",["id":id],timeout:5)}catch{if selectedID==id{self.error="停止请求未确认："+error.localizedDescription}}}
    }
    func importFiles(folder:Bool=false){
        guard !interactionBusy else{return}
        importPicker.choose(configure:{picker in
            picker.canChooseFiles = !folder;picker.canChooseDirectories=folder;picker.allowsMultipleSelection = !folder;picker.prompt=L("导入工作区")
            picker.message="支持 CSV、Excel、新威 NDA/NDAX、XRD 文本和图像。论文 PDF 请从文献库导入。"
        },onSelection:{[weak self] urls in self?.importURLs(urls,folder:folder)})
    }
    func chooseWorkflowChatFiles() {
        guard !interactionBusy && !navigating, !selectedID.isEmpty else { return }
        let id=selectedID
        importPicker.choose(configure:{ picker in
            picker.title="添加聊天文件"
            picker.canChooseFiles=true
            picker.canChooseDirectories=false
            picker.allowsMultipleSelection=true
        },onSelection:{ [weak self] urls in
            guard let self, self.selectedID==id else { return }
            self.attachChatItems(files:urls)
        })
    }
    func importURLs(_ urls:[URL],folder:Bool=false){perform {
        if self.selectedID.isEmpty{self.apply(try await self.call("createSession"))}
        self.importWarnings=[];self.importSummary="";self.status="正在检查所选文件…"
        let captured=await self.captureDataImport(urls,folder:folder)
        defer {captured.files.forEach{$0.release()}}
        self.importWarnings=captured.warnings
        guard !captured.files.isEmpty else {throw StoreSelectedInputs.issue("未能读取所选文件。请展开导入详情或重新选择。")}
        let selection=try await self.call("prepareImportPaths",["paths":captured.files.map{$0.url.path}])
        let paths=selection["paths"] as? [String] ?? []
        self.importWarnings += selection["warnings"] as? [String] ?? []
        var imported=0,failed=0
        for start in stride(from:0,to:paths.count,by:50){
            self.status="正在导入 \(start+1)–\(min(start+50,paths.count)) / \(paths.count)…"
            let result=try await self.call("importPaths",["id":self.selectedID,"paths":Array(paths[start..<min(start+50,paths.count)])])
            self.apply(result.object("session"));self.importWarnings += result["warnings"] as? [String] ?? []
            imported += result.int("imported");failed += result.int("failed")
            self.importSummary="已导入 \(imported) 项数据"+(failed>0 ? "，\(failed) 项未成功":"")
        }
        if selection.int("skipped")>0{self.importWarnings.append("已跳过 \(selection.int("skipped")) 个不支持的文件或链接。")}
        if imported==0{throw NSError(domain:"Import",code:1,userInfo:[NSLocalizedDescriptionKey:"没有成功导入数据，请展开导入详情查看原因。"])}
    }}
    func example(_ item:Entry,paper:Bool=false){showingGallery=false;perform {
        self.selectedReferences=[]
        if self.selectedID.isEmpty{self.apply(try await self.call("createSession"))}
        if paper{self.apply(try await self.call("selectTemplate",["id":self.selectedID,"cardId":item.id,"template":item.raw.string("template"),"plotType":item.raw.string("plotType",item.raw.string("plot_type"))]))}
        else{self.apply(try await self.call("researchExample",["id":self.selectedID,"preset":item.id]))}
        self.panel="图表";self.focusMode="chart";self.fitFigure()
    }}
    func export(all:Bool=false,format:String="png",project:Bool=false){perform{
        if self.panel=="组图",let document=self.assembly,document.dirty || document.figureID.isEmpty {
            self.apply(try await self.call("saveComposition",["id":self.selectedID,"draft":document.raw,"baseArtifactId":document.baseArtifactID]))
            self.assemblyDocuments[self.selectedID]=AssemblyDocument(try await self.call("compositionEditor",["id":self.selectedID]));self.assemblyUndo[self.selectedID]=[]
        }
        let fs=all ? self.figures : self.figures.filter{$0.id==self.workspace.string("activeFigureId")}
        let selections=fs.filter{$0.raw["hasArtifact"] as? Bool ?? false}.map{["figureId":$0.id,"artifactId":$0.raw.string("selectedVersionId")]}
        let result=try await self.call("exportSelected",["id":self.selectedID,"format":format,"includeProject":project,"selections":selections])
        self.recordFigureExport(result)
    }}
    func recordFigureExport(_ result:[String:Any]) {
        let path=result.string("path"),count=result.int("count")
        guard path.hasPrefix("/"),count>0 else{return}
        figureExportReceipt=FigureExportReceipt(folder:URL(fileURLWithPath:path,isDirectory:true),count:count)
    }
    func showData(_ entry:Entry){perform{self.apply(try await self.call("focusMode",["id":self.selectedID,"mode":"chart"]));self.focusMode="chart";self.preview=try await self.call("dataPreview",["id":self.selectedID,"datasetId":entry.id]);self.panel="数据"}}
    func showMethods(){perform{self.inspection=try await self.call("inspectionView",["id":self.selectedID,"kind":"methods"]);self.panel="方法"}}
    func showInterpretation(){perform{self.inspection=try await self.call("inspectionView",["id":self.selectedID,"kind":"interpretation"]);self.panel="解读"}}
    var interpretationAnswer:String {messages.reversed().first{let x=$0.raw;return x.string("kind")=="interpretation" && x.string("role")=="assistant" && x.string("interpretationArtifactId")==artifact.string("id") && x["error"] as? Bool != true}?.raw.string("text") ?? ""}
    var credentialHasKey:Bool {(settings["configuredProviders"] as? [String] ?? []).contains(credentialProvider)}
    var credentialSource:String {settings.object("credentialSources").string(credentialProvider)}
    var credentialKeychainIssue:String? {keychainIssues[credentialProvider]}
    private func restoreKeychainCredentials() async {
        guard settings.string("networkMode") != "offline" else{return}
        let managedCredential = settings.object("commercial").string("credentialID")
        if !managedCredential.isEmpty, case .saved(let token) = await KeyStore.readAsync(provider:managedCredential) {
            if let refreshed = try? await call("commercialCredentialLoad",["token":token]) { settings = refreshed }
        }
        for provider in providers where provider.id != "chatgpt" && settings.object("credentialSources").string(provider.id).isEmpty {
            do {try await loadKeychainCredential(provider.id)}
            catch {keychainIssues[provider.id]="钥匙串密钥暂时不可用，可重新连接。"}
        }
    }
    func setNetworkMode(_ mode:String, cloudConsent:Bool=false) {
        let message:String
        switch mode {
        case "offline":message="已切换为严格离线。"
        case "literature":message="已启用文献联网，可查询 DOI 和公开全文。"
        case "cloud":message="已启用云端模型。"
        default:return
        }
        settingsOperation(message) {
            var values:[String:Any]=["networkMode":mode=="cloud" ? "cloud" : "offline","literatureOnline":mode != "offline"]
            if cloudConsent{values["cloudConsentVersion"]=1}
            self.settings=try await self.call("settingsSave",values)
            await self.restoreKeychainCredentials()
        }
    }
    private func loadKeychainCredential(_ provider:String,interactive:Bool=false) async throws {
        switch await KeyStore.readAsync(provider:provider,interactive:interactive) {
        case .saved(let value):
            settings=try await call("credentialsKeychainLoad",["provider":provider,"apiKey":value])
            keychainIssues[provider]=nil
        case .missing:
            settings=try await call("credentialsKeychainLoad",["provider":provider])
            keychainIssues[provider]=nil
            if interactive {throw NSError(domain:"Nexo",code:1,userInfo:[NSLocalizedDescriptionKey:"系统钥匙串没有此服务商的密钥。"])}
        case .unavailable:
            keychainIssues[provider]="系统钥匙串暂时无法读取。请解锁或授权后重新连接。"
            if interactive {throw NSError(domain:"Nexo",code:2,userInfo:[NSLocalizedDescriptionKey:keychainIssues[provider]!])}
        }
    }
    func reconnectKeychain(){
        let provider=credentialProvider
        settingsOperation("已连接系统钥匙串"){try await self.loadKeychainCredential(provider,interactive:true)}
    }
    func saveSettings(){
        let provider=credentialProvider,value=apiKey,save=rememberKey,region=qwenRegion
        settingsOperation(save ? "已保存到系统钥匙串。":"已应用临时密钥，仅本次运行有效。"){
            self.settings=try await self.call("credentialsSave",["provider":provider,"apiKey":value,"qwenRegion":region])
            if save {
                try await KeyStore.saveAsync(value,provider:provider)
                if (self.settings.object("keyFile")["configuredProviders"] as? [String] ?? []).contains(provider) {
                    self.settings=try await self.call("credentialsFileSave",["provider":provider,"apiKey":"","qwenRegion":region])
                }
                self.settings=try await self.call("credentialsKeychainLoad",["provider":provider,"apiKey":value,"supersedesTemporary":true])
                self.keychainIssues[provider]=nil
            }
            self.apiKey=""
        }
    }
    func saveProviderRegion(){settingsOperation("服务地域已保存，密钥保持不变。"){self.settings=try await self.call("credentialsRegionSave",["qwenRegion":self.qwenRegion])}}
    func openKeyFile(){settingsOperation("已打开本机密钥文件"){self.settings=try await self.call("credentialsFileOpen")}}
    func reloadKeyFile(){settingsOperation("已重新读取密钥文件"){
        self.settings=try await self.call("credentialsFileReload")
        await self.restoreKeychainCredentials()
        let issue=self.settings.object("keyFile").string("error")
        if !issue.isEmpty {throw NSError(domain:"Nexo",code:3,userInfo:[NSLocalizedDescriptionKey:issue])}
    }}
    func saveKeyFile(){settingsOperation("已保存到本机密钥文件，下次启动会自动读取。"){self.settings=try await self.call("credentialsFileSave",["provider":self.credentialProvider,"apiKey":self.apiKey,"qwenRegion":self.qwenRegion]);self.apiKey=""}}
    func dismissSettings(){settingsEntry="模型与连接";appearance=settings.object("preferences").string("theme","system");qwenRegion=settings.string("qwenRegion","cn");apiKey="";rememberKey=false;codexHandoffTask=nil}
    func saveAppearance(){settingsOperation("外观已保存"){self.settings=try await self.call("preferencesSave",["patch":["theme":self.appearance]])}}
    func clearProviderKey(){
        let provider=credentialProvider
        settingsOperation("当前服务商密钥已移除"){
            try await KeyStore.deleteAsync(provider:provider)
            self.settings=try await self.call("credentialsClear",["provider":provider])
            self.keychainIssues[provider]=nil;self.apiKey=""
        }
    }
    func chooseModelOptions(model selectedModel:String?=nil,effort:String?=nil){
        guard !busy,runningChats.isEmpty,!savingModelOptions else{return}
        savingModelOptions=true
        Task {
            do {
                settings=try await call("settingsSave",["model":selectedModel ?? model,"reasoningEffort":effort ?? ((modelChoices.first{$0.id==(selectedModel ?? model)}?.raw["efforts"] as? [String] ?? []).contains(reasoningEffort) ? reasoningEffort:"none")])
                model=settings.string("model","deepseek-flash");reasoningEffort=settings.string("reasoningEffort","none")
                if !selectedID.isEmpty{workspace["contextUsage"]=try await call("contextStatus",["id":selectedID])}
            }catch{self.error=error.localizedDescription}
            savingModelOptions=false
        }
    }
    func setLanguage(_ value:String){perform{self.settings=try await self.call("preferencesSave",["patch":["language":value]]);self.language=value;LocaleText.shared.configure(language:value)}}
    func setAgentPermission(_ mode:String){guard !currentChatRunning else{return};navigate(refresh:false){if self.selectedID.isEmpty{self.apply(try await self.call("createSession"))};self.apply(try await self.call("agentPermission",["id":self.selectedID,"mode":mode]))}}
    func answerApproval(_ decision:String){let request=workspace.object("pendingApproval");guard !request.isEmpty else{return};Task{do{_ = try await call("agentApproval",["id":selectedID,"requestId":request.string("id"),"runId":request.string("runId"),"decision":decision])}catch{self.error=error.localizedDescription}}}
    var pendingFolderMessage:String? {
        guard let last=messages.last,last.raw.string("role")=="assistant" else{return nil}
        let text=last.raw.string("text")
        return last.raw["needsFolder"] as? Bool == true || (text.contains("授权") && text.contains("文件夹") && workspace.objects("agentFolders").isEmpty && (text.contains("未完成") || text.contains("无法"))) ? last.id:nil
    }
    func grantAgentFolder(resumeMessage:String?=nil){
        guard !interactionBusy,!navigating else{return}
        let origin=selectedID
        busy=true;error=nil
        Task {
            defer {busy=false}
            do {
                if origin.isEmpty {apply(try await call("createSession"))}
                let id=origin.isEmpty ? selectedID:origin
                let result=try await call("agentGrantFolder",["id":id])
                guard id==selectedID else{return}
                if result["grantCancelled"] as? Bool == true {status="已取消，文件夹范围未变";return}
                let key=result.string("grantedFolderId")
                guard !key.isEmpty,let folder=result.objects("agentFolders").first(where:{$0.string("id")==key}) else{throw CocoaError(.fileReadNoPermission)}
                apply(result)
                status="已绑定只读文件夹 · "+folder.string("name")
                if let messageID=resumeMessage,let last=messages.last,last.id==messageID,
                   let request=messages.last(where:{$0.raw.string("role")=="user"}),
                   draft.isEmpty,selectedReferences.isEmpty,editingPromptIDs[id]==nil {
                    draft="请只读继续刚才未完成的文件检索和分析，限刚授权的「"+folder.string("name")+"」目录。跳过已完成操作，不重复写入。原任务如下\n"+request.raw.string("text")
                    busy=false
                    if canSendDraft {send(retryFolder:key)}else{error="目录已绑定，原任务已放回输入框，请检查模型和权限。"}
                }else if resumeMessage != nil {error="目录已绑定。会话或草稿已有变化，已保留草稿，未自动发送。"}
            }catch{self.error="未能确认文件夹授权 · "+error.localizedDescription}
        }
    }
    func revokeAgentFolder(_ id:String){perform{self.apply(try await self.call("agentRevokeFolder",["id":self.selectedID,"rootId":id]))}}
    func testKey(){settingsOperation("模型连接成功"){_ = try await self.call("credentialsTest",["provider":self.credentialProvider])}}
    func moveStorage(){perform{self.settings=try await self.call("chooseStorage");try await self.reload()}}
    func restoreWorkspace(_ entry:Entry){perform{self.apply(try await self.call("restoreSession",["id":entry.id]));try await self.reload()}}
    func event(_ event:String,_ data:[String:Any]){
        if event=="studio:notebook-updated" {
            let projectID=data.string("projectId"),recordID=data.string("recordId")
            guard !projectID.isEmpty else{return}
            if !recordID.isEmpty {
                codexDraftReviewIssue=nil
                codexDraftReceipt=CodexDraftReceipt(projectID:projectID,recordID:recordID)
            }
            if notebook.projectID==projectID {Task{try? await self.notebook.load()}}
            return
        }
        if event=="studio:literature-batch" {literatureBatchRevision+=1;return}
        if event=="studio:literature-metadata" {literatureRevision+=1;return}
        if event=="studio:startup" {
            guard starting else{return}
            let labels=["workspace_lock":"正在连接本地工作区…","folders":"正在读取工作区文件…","settings":"正在读取偏好设置…","chats":"正在读取聊天记录…","research_index":"正在读取实验资料索引…","restore":"正在恢复已保存的工作…","folder_index":"正在读取数据文件夹…","ready":"正在打开聊天…"]
            if let label=labels[data.string("phase")]{startupActivity=label};return
        }
        let id=data.string("id")
        if event=="studio:agent" {chatOperations[id]=data.string("status")=="completed" ? "正在整理结果…":agentActivity(data);chatStatuses[id]=chatOperations[id];if id==selectedID{status=chatOperations[id] ?? ""};return}
        if event=="studio:session" {
            let s=data.object("session");guard !s.string("id").isEmpty else{return}
            if id==selectedID{apply(s,preserveFocus:true)}else{updateSummary(s)};return
        }
        if event=="studio:context" {
            if data["compacting"] as? Bool == true{compactingChats.insert(id)}else{compactingChats.remove(id)}
            if id==selectedID {contextCompacting=compactingChats.contains(id);if !data.object("usage").isEmpty{workspace["contextUsage"]=data.object("usage")}};return
        }
        if event=="studio:approval",id==selectedID {workspace["pendingApproval"]=data.object("approval");return}
        if event=="studio:message",id==selectedID {var list=workspace.objects("messages");let message=data.object("message");if !list.contains(where:{$0.string("id")==message.string("id")}){list.append(message);workspace["messages"]=list};return}
        if event=="studio:progress" {
            let raw=data.string("text")
            let text = data.string("phase")=="responding" ? "正在组织回复…" :
                (raw.isEmpty || raw.hasPrefix("Agent ·") ? chatOperations[id] ?? "正在分析…" : raw)
            chatStatuses[id]=text.components(separatedBy:.newlines).first
            if id==selectedID{status=chatStatuses[id] ?? ""}
            return
        }
        guard event=="host" else{return}
        let requestID=data.string("requestId"),args=data.object("args")
        switch data.string("method") {
        case "dialog":
            let picker=NSOpenPanel();let props=args["properties"] as? [String] ?? []
            picker.canChooseDirectories=props.contains("openDirectory");picker.canChooseFiles=props.contains("openFile");picker.canCreateDirectories=props.contains("createDirectory");picker.allowsMultipleSelection=props.contains("multiSelections");picker.message=L(args.string("title"))
            let extras=args["exportOptions"] as? Bool == true ? ExportAccessory(defaults:args["defaultFormats"] as? [String] ?? ["png"],supported:args["supportedFormats"] as? [String] ?? ["png","svg","pdf","pptx"],project:args["includeProject"] as? Bool ?? false):nil
            if let extras {picker.accessoryView=extras;picker.isAccessoryViewDisclosed=true;picker.prompt=L("导出")}
            activeDialog=picker
            let completion:(NSApplication.ModalResponse)->Void={result in
                self.activeDialog=nil
                var reply:[String:Any]=["canceled":result != .OK,"filePaths":result == .OK ? picker.urls.map{$0.path}:[]]
                if let extras {reply["formats"]=extras.formats;reply["includeProject"]=extras.project.state == .on}
                if StoreConfiguration.enabled,args["storeProject"] as? Bool == true,result == .OK,
                   let root=self.dataRoot,let folder=picker.url {
                    do {
                        reply["projectBookmark"]=try StoreProjectFiles.remember(folder,root:root)
                        reply["filePaths"]=[folder.resolvingSymlinksInPath().path]
                    } catch {
                        reply["error"]="无法保留项目目录权限，请重新选择。"
                    }
                }
                if StoreConfiguration.enabled,args["storeExport"] as? Bool == true,result == .OK,let destination=picker.url {
                    let token=UUID().uuidString
                    if self.storeExportDestinations.count>=16 {self.storeExportDestinations.removeAll()}
                    self.storeExportDestinations[token]=destination
                    reply["filePaths"]=[]
                    reply["exportToken"]=token
                }
                self.bridge?.reply(requestID,reply)
            }
            if let parent=NSApp.mainWindow ?? NSApp.keyWindow {picker.beginSheetModal(for:parent,completionHandler:completion)}else{picker.begin(completionHandler:completion)}
        case "projectFileAccess":
            guard StoreConfiguration.enabled,let root=dataRoot else {
                bridge?.reply(requestID,["error":"项目目录权限不可用。"]);return
            }
            let action=args.string("action"),bookmarkID=args.string("bookmarkId"),relative=args.string("path")
            let query=args.string("query"),offset=args.int("offset")
            Task {
                do {
                    let result=try await Task.detached(priority:.userInitiated){() throws -> [String:Any] in
                        if action=="forget" {try StoreProjectFiles.forget(bookmarkID,root:root);return [:]}
                        return try StoreProjectFiles.access(bookmarkID,root:root){directory in
                            switch action {
                            case "folder":return ["path":directory.resolvingSymlinksInPath().path]
                            case "list":return try StoreProjectFiles.list(directory,query:query,offset:offset)
                            case "stage":return ["path":try StoreProjectFiles.stage(relative,from:directory,root:root).path]
                            case "check":try StoreProjectFiles.check(relative,from:directory);return [:]
                            default:throw CocoaError(.featureUnsupported)
                            }
                        }
                    }.value
                    self.bridge?.reply(requestID,result)
                } catch {
                    let error=error as NSError
                    let missing=error.domain==NSCocoaErrorDomain && error.code==NSFileReadNoSuchFileError
                    self.bridge?.reply(requestID,["error":error.localizedDescription,"code":missing ? "ENOENT":"PROJECT_ACCESS"])
                }
            }
        case "commitExport":
            let destination=storeExportDestinations.removeValue(forKey:args.string("token"))
            let staged=args.string("path")
            if staged.isEmpty {bridge?.reply(requestID,true);return}
            guard StoreConfiguration.enabled,let root=dataRoot,let destination else {
                bridge?.reply(requestID,["error":"导出目录的授权已失效，请重新选择。"]);return
            }
            Task {
                do {
                    let result=try await Task.detached(priority:.userInitiated){try StoreExport.deliver(staged:staged,root:root,to:destination)}.value
                    self.bridge?.reply(requestID,["path":result])
                }catch{self.bridge?.reply(requestID,["error":error.localizedDescription])}
            }
        case "openPath":NSWorkspace.shared.open(URL(fileURLWithPath:args.string("path")));bridge?.reply(requestID,true)
        case "openExternal":
            let opened = URL(string:args.string("url")).map { $0.scheme == "https" && NSWorkspace.shared.open($0) } ?? false
            bridge?.reply(requestID, opened)
        default:bridge?.reply(requestID,false)
        }
    }
}
// Opt-in system vault. No key in logs, arguments, workspace state or transfer archive.
extension WorkspaceModel {
    // Selection has its own compact, serialized lane. No navigation state, whole-session
    // assignment, reference reload, skill reload, image decode or chart re-render.
    func applySketch(_ action:String){perform{await self.selectionTask?.value;self.apply(try await self.call("applySketch",["id":self.selectedID,"artifactId":self.artifact.string("id"),"action":action]))}}
    func chooseObject(_ objectID:String?,roi:[Int]?=nil,region:[Double]?=nil,stroke:[String:Any]?=nil,sketch:[String:Any]?=nil,additive:Bool=false,scope:String?=nil){
        guard !interactionBusy,!previewingFigure,!navigating,!selectedID.isEmpty else{return}
        let sessionID=selectedID,artifactID=artifact.string("id")
        selectionSerial+=1;let serial=selectionSerial,previous=selectionTask
        var args:[String:Any]=["id":sessionID,"artifactId":artifactID,"objectId":objectID as Any? ?? NSNull(),"selectionOnly":true,"additive":additive]
        if let scope{args["scope"]=scope};if let roi{args["roi"]=roi};if let region{args["region"]=region};if let stroke{args["stroke"]=stroke};if let sketch{args["sketch"]=sketch}
        selectionTask=Task {
            await previous?.value
            guard sessionID==selectedID,artifactID==artifact.string("id") else{return}
            do {let value=try await call("selectObject",args)
                guard serial==selectionSerial,sessionID==selectedID,artifactID==artifact.string("id") else{return}
                figureSelection=value.object("selection")
            }catch{if serial==selectionSerial{self.error=error.localizedDescription}}
        }
    }

    func lockEdit(_ key:String){navigate{self.apply(try await self.call("setEditLocks",["id":self.selectedID,"locks":[key:!(self.workspace.object("editLocks")[key] as? Bool ?? false)]]))}}
    func quickEdit(_ key:String,_ value:Double){perform{self.apply(try await self.call("quickEdit",["id":self.selectedID,"artifactId":self.artifact.string("id"),"key":key,"value":value]))}}
    func undoEdit(groups:[String]?=nil){perform{var a:[String:Any]=["id":self.selectedID,"artifactId":self.artifact.string("id")];if let groups{a["groups"]=groups};self.apply(try await self.call("undoEdit",a))}}
}
