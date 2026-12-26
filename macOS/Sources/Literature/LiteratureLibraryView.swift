import SwiftUI
import AppKit
import PDFKit
import UniformTypeIdentifiers

private struct LiteratureNameRequest:Identifiable {
    let id=UUID()
    let action:String
    let projectID:String
    let initialName:String
}
private enum LiteratureImportChoice: CaseIterable, Identifiable {
    case zotero, endNote, pdf, folder

    var id: Self { self }
    var title: String {
        switch self {
        case .zotero: return "Zotero"
        case .endNote: return "EndNote / RIS"
        case .pdf: return L("PDF 文件")
        case .folder: return L("文件夹")
        }
    }
    var icon: String {
        switch self {
        case .zotero, .endNote: return "books.vertical"
        case .pdf: return "doc"
        case .folder: return "folder"
        }
    }
}

private struct LiteratureConnectorRequest:Identifiable {
    let id=UUID()
    let kind:String
    let projectID:String
    let projectName:String
}

struct LiteratureBrowsingPosition: Equatable {
    let collectionID: String
    let archived: Bool
    let folder: String
    let reading: WorkspaceModel.LiteratureReading
    let showsGraph: Bool
    let readingFromGraph: Bool
    let graph: LiteratureGraphSelection
}

struct LiteratureReaderHistory:Codable {
    struct Bookmark:Codable,Equatable {
        let documentID:String?
        let page:Int
        let indexRevision:String
        let bilingual:Bool
    }
    var collectionID=""
    var archived=false
    var collections:[String:Bookmark]=[:]
}

@MainActor struct LiteratureLibraryView: View {
    @EnvironmentObject var m:WorkspaceModel
    @AppStorage("literatureDetailWidth") private var detailWidth=420.0
    @AppStorage("literatureCollectionWidth") private var preferredSidebarWidth=SidebarSizing.defaultWidth
    @AppStorage("literatureCollectionsCollapsed") private var collectionsCollapsed=false
    @StateObject private var filePicker=NativeFilePicker()
    @State private var projects:[[String:Any]]=[]
    @State private var documents:[[String:Any]]=[]
    @State private var hits:[[String:Any]]=[]
    @Binding var projectID:String
    @Binding var showArchived:Bool
    @Binding var projectNavigationPresented:Bool
    var connectsToCore=true
    @State private var selectedDocumentID:String?
    @State private var organizing=false
    @State private var overview=false
    @State private var graphSelection=LiteratureGraphSelection()
    @State private var readingFromGraph=false
    @State private var batchState:[String:Any]=[:]
    @State private var batchExpanded:Bool?
    @State private var batchDetails=false
    @State private var batchStarting=false
    @State private var batchPausing=false
    @State private var autoFullTextProject=""
    @State private var autoFullTextEnabled=false
    @State private var changingAutoFullText=false
    @State private var editingMetadata=false
    @State private var folderFilter=""
    @State private var folderPaths:[String]=[]
    @State private var source:[String:Any]=[:]
    @State private var bilingual=false
    @State private var chineseOnly=false
    @State private var references=false
    @State private var translatedWritingSelection:LiteratureWritingSelection?
    @State private var savedWritingSelection:LiteratureWritingSelection?
    @State private var savingWritingExcerpt=false
    @State private var openInReaderID:String?
    @State private var showingSourceDetails=false
    @State private var pdfSelection:LiteraturePDFPreview.Selection?
    @State private var pdfViewport:LiteraturePDFPreview.Viewport?
    @State private var readingTarget:LiteraturePDFPreview.Target?
    @State private var evidenceRequest:ResearchEvidenceRequest?
    @State private var comparison:ConditionComparisonRequest?
    @State private var backlinkRequest:ResearchBacklinkRequest?
    @State private var displayedProjectID=""
    @State private var collectionLoadID=UUID()
    @State private var restoringReading=true
    @State private var visibleReadingPage=1
    @State private var query=""
    @State private var collectionsLoading=true
    @State private var collectionsRequest=UUID()
    @State private var searchRequest=UUID()
    @State private var collectionsIssue=""
    @State private var documentsIssue=""
    @State private var searchIssue=""
    @State private var documentsLoading=false
    @State private var searchLoading=false
    @State private var documentsRequest=0
    @State private var working=false
    @State private var fetchingDocumentID=""
    @State private var fetchingProjectID=""
    @State private var error:String?
    @State private var job:[String:Any]=[:]
    @State private var total=0
    @State private var nextOffset:Int?
    @State private var sourceRequest=0
    @State private var pendingSourceID=""
    @State private var resumeDocumentID:String?
    @State private var pendingSourcePage=1
    @State private var pendingChunkID=""
    @State private var pendingIndexRevision=""
    @State private var readingIndexRevision=""
    @State private var nameRequest:LiteratureNameRequest?
    @State private var showingArchive=false
    @State private var showingJobDetails=false
    @State private var connectorRequest:LiteratureConnectorRequest?
    @State private var pollTask:Task<Void,Never>?
    @State private var searchTask:Task<Void,Never>?
    private var visibleProjects:[[String:Any]] {projects.filter{p in
        return (showArchived ? p["archivedAt"] != nil && !(p["archivedAt"] is NSNull):p["archivedAt"] == nil || p["archivedAt"] is NSNull)
    }}
    private var project:[String:Any] {projects.first{$0.string("id")==projectID} ?? [:]}
    private var mayNeedFullText:Bool {project.int("documentCount")>project.int("indexedCount")}
    private var archived:Bool {project["archivedAt"] != nil && !(project["archivedAt"] is NSNull)}
    private var jobActive:Bool {["queued","pending","running","parsing","indexing","cancelling"].contains(job.string("status"))}
    private var loading:Bool {documentsLoading || searchLoading}
    private var jobProcessed:Int {min(job.int("total"),job.int("completed")+job.int("failed"))}
    private var hasQuery:Bool {!query.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty}
    private var readingPosition:WorkspaceModel.LiteratureReading {
        guard selectedDocumentID != nil else {
            return .init(documentID:nil,page:1,chunkID:"",indexRevision:"",query:query)
        }
        return WorkspaceModel.LiteratureReading(documentID:selectedDocumentID,page:max(1,visibleReadingPage),
            chunkID:visibleReadingPage==source.int("page") ? source.object("chunk").string("id"):"",
            indexRevision:source.string("indexRevision",readingIndexRevision),query:query,bilingual:bilingual)
    }
    private var browsingPosition:LiteratureBrowsingPosition? {
        guard !project.isEmpty,projectID==displayedProjectID else{return nil}
        var reading=readingPosition
        reading.indexRevision=source.string("indexRevision",reading.indexRevision)
        return LiteratureBrowsingPosition(collectionID:projectID,archived:archived,folder:folderFilter,
            reading:reading,showsGraph:overview,readingFromGraph:readingFromGraph,graph:graphSelection)
    }
    private var batch:[String:Any] {batchState.string("projectId")==projectID ? batchState:[:]}
    private var batchCanResume:Bool {batch["canResume"] as? Bool == true}
    private var batchRunning:Bool {batch.string("status")=="running"}
    private var batchNeedsAttention:Bool {
        batch.string("status") != "completed" || batch.int("saved") < batch.int("total") || !batch.string("issue").isEmpty
    }
    private var showBatchBar:Bool {
        guard !batch.isEmpty else {return false}
        return batchRunning || (batchExpanded ?? batchNeedsAttention)
    }
    #if VOLT_NATIVE_TESTS
    static func layoutFixture(projectID:Binding<String>,showArchived:Binding<Bool>,navigation:Binding<Bool>,activeJob:Bool=false,batch:[String:Any]=[:])->Self {
        var view=Self(projectID:projectID,showArchived:showArchived,projectNavigationPresented:navigation,connectsToCore:false)
        view._projects=State(initialValue:[["id":"fixture-a","name":"电池循环研究","documentCount":3,"indexedCount":2],["id":"fixture-b","name":"跨材料验证与统计方法","documentCount":3,"indexedCount":2]])
        view._documents=State(initialValue:[["id":"paper-1","title":"Reliable estimation across independently measured material systems","authors":["Example, A.","Fixture, B."],"year":2026,"status":"indexed"],["id":"paper-2","title":"不同循环条件下的性能对比与不确定性分析","authors":["仅用于界面布局的合成条目"],"year":2025,"status":"partial"],["id":"paper-3","title":"Supplementary methods and source metadata","authors":["Synthetic Fixture"],"status":"metadata_only"]])
        view._displayedProjectID=State(initialValue:projectID.wrappedValue)
        view._total=State(initialValue:3)
        view._job=State(initialValue:["id":"fixture-job","status":activeJob ? "running":"completed","completed":activeJob ? 1:3,"total":3,"failed":0,"items":[]])
        view._batchState=State(initialValue:batch)
        return view
    }
    #endif
    var body:some View { libraryLifecycle }
    private var libraryLayout:some View {
        GeometryReader {geometry in
            let canShowSidebar=geometry.size.width>=841
            let sidebar=canShowSidebar && !collectionsCollapsed
            let sidebarWidth=SidebarSizing.width(preferredSidebarWidth,in:geometry.size.width)
            let contentWidth=geometry.size.width-(sidebar ? sidebarWidth+SidebarSizing.dividerWidth:0)
            let details=canShowSidebar && contentWidth>=600+SidebarSizing.dividerWidth
            HStack(spacing:0){
                if sidebar {
                    projectList.frame(width:sidebarWidth)
                    SidebarResizeHandle(width:$preferredSidebarWidth,availableWidth:geometry.size.width)
                        .frame(width:SidebarSizing.dividerWidth)
                }
                VStack(spacing:0){
                    if let error {errorBanner(error)}
                    if jobActive {jobBar}
                    else if job.int("failed") > 0 && (selectedDocumentID == nil || job.objects("items").contains(where:{$0.string("documentId")==selectedDocumentID && !$0.string("error").isEmpty})) {importFailures}
                    if showBatchBar {batchBar}
                    mainPane(details:details,contentWidth:contentWidth,sidebar:sidebar,canShowSidebar:canShowSidebar)
                }.frame(maxWidth:.infinity,maxHeight:.infinity,alignment:.topLeading).background(Ink.canvas)
            }.background(Ink.sidebar)
        }
    }
    @ViewBuilder private func mainPane(details: Bool, contentWidth: CGFloat, sidebar: Bool, canShowSidebar: Bool) -> some View {
        let hasDocument = selectedDocumentID != nil
        let focusReading = canShowSidebar && collectionsCollapsed
        let readerOnly = (overview && readingFromGraph) || (hasDocument && (bilingual || chineseOnly || references || focusReading || !details))
        if !projectID.isEmpty && projectID != displayedProjectID {
            ProgressView("正在切换文献集合…").frame(maxWidth:.infinity,maxHeight:.infinity)
        } else if overview && !readingFromGraph && !(hasDocument && (bilingual || chineseOnly || references)) && !projectID.isEmpty {
            let collection = projectID
            VStack(spacing: 0) {
                listToolbar(sidebar: sidebar, canShowSidebar: canShowSidebar, showingGraph: true)
                LiteratureOverviewView(projectID: collection, selection: $graphSelection, open: { id, page, revision in
                    source = [:]
                    readingFromGraph = true
                    selectHit(["documentId":id,"page":page,"indexRevision":revision])
                }).id(collection)
            }.frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        } else {
            let split = details && hasDocument && !readerOnly
            HStack(spacing: 0) {
                if !readerOnly { documentPane(sidebar: sidebar, canShowSidebar: canShowSidebar) }
                if split {
                    SidebarResizeHandle(width:$detailWidth,availableWidth:contentWidth,edge:.paperPreview)
                        .frame(width:SidebarSizing.dividerWidth)
                }
                if split || readerOnly {
                    detailPane(canGoBack: readerOnly, canToggleSidebar: readerOnly && canShowSidebar, sidebar: sidebar)
                        .frame(width:split ? SidebarResizeHandle.Edge.paperPreview.width(detailWidth,in:contentWidth) : nil)
                }
            }.frame(maxWidth: .infinity, maxHeight: .infinity)
        }
    }
    private var libraryLifecycle:some View {
        NavigationStack { content }
        .font(.system(size:12)).foregroundStyle(Ink.text)
        .preference(key:ResearchLocationKey.self,value:browsingPosition.map(ResearchLocation.literature))
        .task {
            guard connectsToCore else{return}
            let selection=projectID
            let destination=m.literatureNavigationRequest
            let restore=selection.isEmpty && !m.readerHistory.collectionID.isEmpty
            if let destination {showArchived=destination.archived}
            else if restore {showArchived=m.readerHistory.archived}
            await reloadProjects(prefer:destination?.collectionID ?? (restore ? m.readerHistory.collectionID:""))
            if !Task.isCancelled && projectID==selection {changeProject()}
        }
        .onChange(of:projectID){old,_ in rememberReading(project:old);changeProject()}
        .onChange(of:overview){_,active in if !active{readingFromGraph=false};bilingual=false;chineseOnly=false;references=false}
        .onChange(of:selectedDocumentID){_,id in
            references=false
            readingTarget=nil
            translatedWritingSelection=nil
            savedWritingSelection=nil
            bilingual=(id != nil && openInReaderID==id)
            chineseOnly=false
            openInReaderID=nil
            if let id {
                let matching=pendingSourceID==id
                restoringReading=false
                loadSource(id,page:matching ? pendingSourcePage:1,chunkID:matching ? pendingChunkID:"",indexRevision:matching ? pendingIndexRevision:"",resume:resumeDocumentID==id)
                resumeDocumentID=nil
                pendingSourceID="";pendingChunkID="";pendingIndexRevision=""
            } else {sourceRequest += 1;source=[:];readingIndexRevision="";pdfSelection=nil;showingSourceDetails=false;backlinkRequest=nil}
        }
        .onChange(of:m.currentChatRunning){old,current in if old && !current{Task{await reloadDocuments();await reloadProjects()}}}
        .onChange(of:query){_,_ in scheduleSearch()}
        .onChange(of:readingPosition){_,_ in rememberReading(project:projectID)}
        .onChange(of:showArchived){_,_ in if !projects.isEmpty {chooseVisibleProject()}}
        .onChange(of:m.literatureRevision){_,_ in Task{await reloadDocuments();await reloadProjects();if let id=selectedDocumentID {loadSource(id,page:visibleReadingPage)}}}
        .task(id:projectID) {
            guard connectsToCore else { return }
            batchState=[:];batchExpanded=nil;batchDetails=false;autoFullTextProject=""
            await updateAutoFullText()
            if !Task.isCancelled { await refreshBatch() }
        }
        .onChange(of:m.literatureBatchRevision){_,_ in
            Task {
                let target=projectID
                let previous=batch.int("saved")
                await refreshBatch()
                if target==projectID && batch.int("saved") != previous {
                    await reloadDocuments();await reloadProjects()
                    if let id=selectedDocumentID {loadSource(id,page:visibleReadingPage)}
                }
            }
        }
        .onDisappear{rememberReading(project:displayedProjectID);collectionLoadID=UUID();filePicker.cancel();pollTask?.cancel();searchTask?.cancel();sourceRequest += 1}
    }
    private var content:some View {
        libraryLayout
        .disabled(nameRequest != nil)
        .accessibilityHidden(nameRequest != nil)
        .overlay {
            if let request = nameRequest {
                ZStack {
                    Color.black.opacity(0.34).contentShape(Rectangle()).accessibilityHidden(true)
                    LiteratureCollectionDialog(request: request, working: working, issue: error,
                        cancel: { filePicker.cancel(); nameRequest=nil }, chooseFiles: pickLocalSource, openConnector: { choice in
                            nameRequest=nil
                            startImport(choice,target:"",name:"")
                        }) { name, choice, urls in
                        saveName(request, name: name, importChoice: choice, urls: urls)
                    }.id(request.id)
                }
            }
        }
        .confirmationDialog("归档这个文献集合？",isPresented:$showingArchive,titleVisibility:.visible){
            Button("归档文献集合"){archiveProject(true)}
        } message:{Text("归档后仍可打开历史引用，也可从归档列表恢复。")}
        .workspacePage(isPresented:$showingJobDetails){jobDetails}
        .workspacePage(isPresented:$organizing){
            LiteratureOrganizeView(projectID:projectID,documents:documents,initialID:selectedDocumentID ?? ""){
                Task{await reloadDocuments()}
            }.environmentObject(m)
        }
        .workspacePage(item:$backlinkRequest){request in
            ResearchBacklinksView(projectID:request.projectID,kind:request.kind,targetID:request.targetID,
                                  projectName:request.projectName,origin:browsingPosition.map(ResearchLocation.literature),
                                  opened:{backlinkRequest=nil}).id(request.id).environmentObject(m)
        }
        .workspacePage(isPresented:$editingMetadata){
            LiteratureMetadataEditor(projectID:projectID,document:source.object("document").merging(
                documents.first(where:{$0.string("id")==selectedDocumentID}) ?? [:]){_,listed in listed}){
                Task{await reloadDocuments();if let id=selectedDocumentID{loadSource(id)}}
            }.environmentObject(m)
        }
        .workspacePage(item:$evidenceRequest){ResearchEvidenceSheet(n:m.notebook,request:$0).environmentObject(m)}
        .workspacePage(item:$comparison){ConditionComparisonView(request:$0).environmentObject(m)}
        .workspacePage(item:$connectorRequest){request in
            LiteratureSourceImportPage(kind:request.kind,projectID:request.projectID,projectName:request.projectName){value in
                let target=value.string("projectId",projectID)
                Task {
                    if request.projectID.isEmpty {overview=false;showArchived=false}
                    await reloadProjects(prefer:request.projectID.isEmpty ? target : "")
                    if projectID==target {startPolling(value.string("jobId",value.string("id")),project:target)}
                }
            }
        }
    }
    private func sidebarToggle(_ sidebar: Bool) -> some View {
        SmallButton(icon: "sidebar.left", title: sidebar ? "收起集合侧栏" : "展开集合侧栏") {
            collectionsCollapsed.toggle()
        }.keyboardShortcut("s", modifiers: [.control,.command])
            .accessibilityIdentifier("literature.collectionSidebar")
    }

    private var collectionSelector: some View {
        Menu {
            ForEach(visibleProjects.indices, id: \.self) { i in
                let item = visibleProjects[i]
                Button {
                    projectID = item.string("id")
                } label: {
                    if item.string("id") == projectID {
                        Label(item.string("name"), systemImage: "checkmark")
                    } else { Text(item.string("name")) }
                }
            }
            Divider()
            if !showArchived && !visibleProjects.isEmpty {
                Button(L("新建文献集合") + "…") { beginName("create") }
            }
            Button(L(showArchived ? "查看当前集合" : "查看归档")) { showArchived.toggle() }
        } label: { Text(project.string("name", L("选择集合"))).lineLimit(1).truncationMode(.middle) }
            .menuStyle(.borderlessButton).frame(maxWidth: 150, alignment: .leading)
            .accessibilityLabel(L("选择集合"))
    }

    private var importMenu: some View {
        Menu { importOptions } label: {
            Label(L("导入文献"), systemImage: "tray.and.arrow.down")
                .labelStyle(.iconOnly).frame(width: 26, height: 30)
        }.menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize()
            .help(L("导入文献")).disabled(working || jobActive)
            .accessibilityIdentifier("literature.import")
    }

    private var collectionMenu: some View {
        Menu { collectionActions } label: {
            Label(L("集合操作"), systemImage: "ellipsis")
                .labelStyle(.iconOnly).frame(width: 26, height: 30)
        }.menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize()
            .help(L("集合操作")).accessibilityIdentifier("literature.collection.actions")
    }

    private func listToolbar(sidebar: Bool, canShowSidebar: Bool, showingGraph: Bool) -> some View {
        HStack(spacing: 4) {
            if canShowSidebar { sidebarToggle(sidebar) }
            if !sidebar { collectionSelector }
            if showingGraph {
                Button {
                    overview = false
                } label: { Label(L("文献列表"), systemImage: "chevron.left") }
                    .buttonStyle(.plain).accessibilityIdentifier("literature.graph-back")
                Spacer(minLength: 0)
            } else if !projectID.isEmpty && (!documents.isEmpty || hasQuery || !folderPaths.isEmpty || !folderFilter.isEmpty) {
                HStack(spacing: 6) {
                    searchField
                    if !folderPaths.isEmpty || !folderFilter.isEmpty { Divider().frame(height: 13); folderMenu }
                }.padding(.horizontal, 9).frame(height: 32)
                    .background(Ink.composer, in: RoundedRectangle(cornerRadius: 10))
                SmallButton(icon: "point.3.connected.trianglepath.dotted", title: "关系图") { overview = true }
                    .accessibilityIdentifier("literature.graph")
            } else {
                Spacer(minLength: 0)
            }
            if !projectID.isEmpty {
                if !archived && (!documents.isEmpty || hasQuery || showingGraph) {
                    importMenu
                    SmallButton(icon: "bubble.left.and.bubble.right", title: "在聊天中打开此集合") {
                        m.openLiteratureCollectionChat(projectID)
                    }.disabled(m.busy || m.navigating).accessibilityIdentifier("literature.chat")
                }
                collectionMenu
            }
        }.padding(.horizontal, 10).frame(height: 48).background(Ink.canvas).overlay(alignment: .bottom) { Divider() }
    }

    private var folderMenu:some View {
        Menu {
            Button("全部文件夹"){folderFilter="";Task{await reloadDocuments()}}
            ForEach(folderPaths,id:\.self){folder in Button(folder){folderFilter=folder;Task{await reloadDocuments()}}}
        } label:{Image(systemName:folderFilter.isEmpty ? "folder" : "folder.fill")}
        .menuStyle(.borderlessButton).fixedSize().help(folderFilter.isEmpty ? "全部文件夹" : folderFilter)
        .accessibilityLabel("筛选文献文件夹")
    }
    private var importOptions: some View {
        ForEach(LiteratureImportChoice.allCases) { choice in
            Button(choice.title + "…", systemImage: choice.icon) {
                startImport(choice, target: projectID, name: project.string("name"))
            }
        }
    }
    private var collectionFooter: some View {
        Button { showArchived.toggle() } label: {
            Label(L(showArchived ? "查看当前集合" : "查看归档"),
                  systemImage: showArchived ? "books.vertical" : "archivebox")
                .frame(maxWidth: .infinity, alignment: .leading).frame(height: 34)
                .contentShape(Rectangle())
        }.buttonStyle(.plain).foregroundStyle(Ink.muted).padding(.horizontal, 16).frame(height: 48)
    }

    private var batchBar: some View {
        let status=batch.string("status")
        let count=batch.int("attemptCompleted"), total=batch.int("attemptTotal")
        let items=batch.objects("items")
        let folder=batch.string("folder")
        let scope=folder.isEmpty && !folderFilter.isEmpty ? "整个集合" : folder
        let summary=batchPausing ? "正在暂停…" : batchSummary
        let text=scope.isEmpty ? summary : summary+" · "+scope
        return VStack(alignment:.leading,spacing:7){
            HStack(spacing:10){
                if batchRunning {
                    ProgressView(value:Double(count),total:Double(max(1,total))).frame(width:62)
                        .accessibilityLabel("本轮全文处理进度")
                }
                Text(text).lineLimit(2).help(text)
                Spacer(minLength:6)
                if batchRunning {Button("暂停"){cancelBatch()}.buttonStyle(.link).fixedSize().disabled(batchPausing)}
                else {
                    if batchCanResume {
                        if m.literatureOnline {batchResumeButton(status)}
                        else {enableLiteratureNetwork.buttonStyle(.link).fixedSize()}
                    }
                    if !items.isEmpty {Button(batchDetails ? "收起结果":"查看结果"){batchDetails.toggle()}.buttonStyle(.link).fixedSize()}
                    SmallButton(icon:"xmark",title:"收起全文状态"){batchExpanded=false;batchDetails=false}
                }
            }
            if batch.int("queuedImports")>0 {
                Text(String(format:L("另有 %ld 篇新题录等待补充全文"),batch.int("queuedImports"))).foregroundStyle(Ink.muted)
            }
            if !batch.string("issue").isEmpty {Text(batch.string("issue")).foregroundStyle(.orange)}
            if let retryAt=batch["nextRetryAt"] as? Double,retryAt>0 {
                TimelineView(.periodic(from:.now,by:5)) { context in
                    let next=Date(timeIntervalSince1970:retryAt/1000)
                    if next>context.date {
                        Label("最早可在 "+next.formatted(date:.abbreviated,time:.shortened)+" 重试受限来源",systemImage:"clock")
                            .foregroundStyle(Ink.muted)
                    } else if status != "running" {
                        Label("已到重试时间，可继续获取",systemImage:"arrow.clockwise").foregroundStyle(Ink.accent)
                    }
                }
            }
            if batchDetails && !items.isEmpty {
                let entries=items.map{Entry(raw:["id":$0.string("documentId"),"result":$0])}
                if items.count<=4 && items.allSatisfy({$0.string("reason").isEmpty}) {
                    VStack(alignment:.leading,spacing:6){batchResultRows(entries)}
                        .fixedSize(horizontal:false,vertical:true)
                } else {
                    ScrollView{LazyVStack(alignment:.leading,spacing:6){batchResultRows(entries)}}.frame(maxHeight:132)
                }
            }
        }.font(.caption).padding(.horizontal,16).padding(.vertical,7).background(Ink.soft.opacity(0.7))
    }
    private func batchResultRows(_ entries:[Entry])->some View {
        ForEach(entries){entry in
            let row=entry.raw.object("result")
            VStack(alignment:.leading,spacing:3){
                HStack{
                    Button(row.string("title","查看题录")){
                        batchDetails=false
                        if !batchNeedsAttention {batchExpanded=false}
                        overview=false;query=""
                        selectHit(["documentId":entry.id])
                    }
                        .buttonStyle(.link).lineLimit(1)
                    Spacer()
                    Text(row["indexing"] as? Bool == true ? L("正在本机索引") : batchStatus(row.string("status"))).foregroundStyle(Ink.muted)
                }
                if !row.string("reason").isEmpty {
                    Text(row.string("reason")).foregroundStyle(Ink.muted).textSelection(.enabled)
                }
            }
        }
    }
    private func batchResumeButton(_ status:String)->some View {
        TimelineView(.periodic(from:.now,by:2)) { context in
            let retry=Date(timeIntervalSince1970:batch.double("nextRetryAt")/1000)
            Button(status=="completed" ? "重试未完成":"继续"){startBatch(resume:true)}
                .buttonStyle(.link).disabled(batchStarting || !m.literatureOnline ||
                    (batch.int("ready")==0 && retry>context.date))
        }.fixedSize()
    }
    private var enableLiteratureNetwork: some View {
        Button("仅启用文献联网"){m.setNetworkMode("literature")}
            .disabled(m.settingsWorking || !m.runningChats.isEmpty)
    }
    private var batchSummary:String {
        let total=batch.int("total"),saved=batch.int("saved"),remaining=batch.int("remaining")
        if batch.string("status") != "running" && batch.int("indexingCount") > 0 {
            return String(format:L("正在本机索引 %@ 篇 · 已保存 %@ / %@ 篇"),
                          String(batch.int("indexingCount")),String(saved),String(total))
        }
        switch batch.string("status") {
        case "running" where batch["automatic"] as? Bool == true:
            return String(format:L("自动获取开放全文 · %ld / %ld"),batch.int("attemptCompleted"),batch.int("attemptTotal"))
        case "running": return "后台补充全文 · 本轮 \(batch.int("attemptCompleted")) / \(batch.int("attemptTotal"))"
        case "paused":
            let reason=batch.string("pauseReason")=="offline" && !m.literatureOnline ? "文献联网已关闭" : "全文队列已暂停"
            return "\(reason) · \(remaining) 篇待继续"
        case "waiting": return "等待站点冷却 · 已保存 \(saved) / \(total) 篇"
        case "failed": return "开放全文批次未完成"
        default: return total==0 ? "没有可按 DOI 补充的缺失全文" : "开放全文 · \(saved) / \(total) 篇已保存"
        }
    }
    private func batchStatus(_ status:String)->String {
        ["indexed":"已获取","partial":"已保存 · 部分页面可检索","already_attached":"已有全文","manual_pdf_needed":"待补挂","failed":"可重试","pending":"待完成索引","waiting":"等待站点","needs_verification":"需手动处理","needs_ocr":"已保存 · 待 OCR"][status] ?? status
    }
    private func updateAutoFullText(_ enabled:Bool?=nil) async {
        let target=projectID
        guard !target.isEmpty else {return}
        var args:[String:Any]=["projectId":target]
        if let enabled {args["enabled"]=enabled;changingAutoFullText=true}
        defer {if enabled != nil {changingAutoFullText=false}}
        do {
            let state=try await m.call("literatureAutoFullText",args,timeout:25)
            guard target==projectID,!Task.isCancelled else {return}
            autoFullTextEnabled=state["enabled"] as? Bool == true
            autoFullTextProject=target
            if enabled != nil {await refreshBatch()}
        } catch {
            if target==projectID,!Task.isCancelled {self.error=error.localizedDescription}
        }
    }
    private func refreshBatch(reveal:Bool=false) async {
        let target=projectID
        guard !target.isEmpty else{return}
        do {
            let state=try await m.call("literatureBatchStatus",["projectId":target],timeout:10)
            guard target==projectID,!Task.isCancelled else {return}
            if reveal || state.string("status")=="running" || state.int("indexingCount")>0 {batchExpanded=true}
            batchState=state
        } catch {
            if target==projectID,!Task.isCancelled {self.error=error.localizedDescription}
        }
    }
    private func startBatch(resume:Bool=false) {
        let target=projectID,folder=folderFilter
        guard !target.isEmpty,!batchStarting else{return}
        batchStarting=true;batchDetails=false;error=nil
        Task{
            defer{batchStarting=false}
            do{
                _ = try await m.call(resume ? "literatureBatchResume":"literatureBatchStart",["projectId":target,"folder":folder],timeout:35)
                if target==projectID {await refreshBatch(reveal:true)}
            }catch{if target==projectID {self.error=error.localizedDescription}}
        }
    }
    private func cancelBatch() {
        let target=projectID
        guard !batchPausing else{return}
        batchPausing=true
        Task{defer{batchPausing=false}
             do{_ = try await m.call("literatureBatchCancel",["projectId":target],timeout:20);if target==projectID {await refreshBatch()}}
             catch{if target==projectID {self.error=error.localizedDescription}}}
    }
    private var projectList:some View {
        VStack(alignment:.leading,spacing:0){
            HStack {
                NexoTitle(L(showArchived ? "文献归档" : "文献库"))
                Spacer()
                if !showArchived && !visibleProjects.isEmpty {
                    SmallButton(icon: "plus", title: "新建文献集合") { beginName("create") }
                }
            }.padding(.horizontal, 16).frame(height: 48)
            ScrollView {
                LazyVStack(spacing: 3) {
                    ForEach(visibleProjects.indices, id: \.self) { index in
                        let item = visibleProjects[index], id = item.string("id")
                        Button {
                            projectID = id
                            projectNavigationPresented = false
                        } label: {
                            HStack(alignment: .top, spacing: 8) {
                                Image(systemName: showArchived ? "archivebox" : "books.vertical").foregroundStyle(projectID == id ? Ink.accent : Ink.muted)
                                VStack(alignment: .leading, spacing: 5) {
                                    Text(item.string("name")).font(.system(size: 13, weight: projectID == id ? .semibold : .regular)).lineLimit(2)
                                    Text(String(format:L("%ld 篇可检索 · %ld 条"),item.int("indexedCount"),item.int("documentCount"))).font(.caption).foregroundStyle(Ink.muted)
                                }
                                Spacer(minLength: 0)
                            }.workspaceSidebarRow(selected:projectID == id)
                        }.buttonStyle(.plain).accessibilityAddTraits(projectID == id ? .isSelected : [])
                            .accessibilityIdentifier("literature.collection."+id)
                            .contextMenu {
                                if projectID == id {
                                    if !archived {
                                        Menu(L("导入文献")) { importOptions }.disabled(working || jobActive)
                                        Button(L("在聊天中打开此集合")) { m.openLiteratureCollectionChat(id) }
                                            .disabled(m.busy || m.navigating)
                                        Divider()
                                    }
                                    collectionActions
                                }
                                else {
                                    Button("打开集合") { projectID = id }
                                    if !showArchived && !working {
                                        Menu(L("导入文献")) {
                                            ForEach(LiteratureImportChoice.allCases) { choice in
                                                Button(choice.title + "…") {
                                                    startImport(choice, target: id, name: item.string("name"))
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                    }
                }.padding(.horizontal, 7)
            }
            Divider();collectionFooter
        }.background(Ink.sidebar)
    }
    @ViewBuilder private var collectionActions: some View {
            if !archived && !documents.isEmpty {
                Button("按内容重新分类…") { organizing = true }
            }
            Button("查看条件对照…"){comparison=ConditionComparisonRequest(projectID:comparisonProject)}
            if !archived && !projectID.isEmpty {
                Toggle(L("导入后自动获取开放全文"),isOn:Binding(
                    get:{autoFullTextProject==projectID && autoFullTextEnabled},
                    set:{value in Task {await updateAutoFullText(value)}}
                ))
                .disabled(autoFullTextProject != projectID || changingAutoFullText)
                .help(L("仅为本集合新导入的缺失全文题录查询 DOI。离线时暂停，已有附件不会被替换。"))
                .accessibilityIdentifier("literature.autoFullText")
            }
            if !m.literatureOnline && !(batchCanResume && showBatchBar) {
                enableLiteratureNetwork
            }
            if !batch.isEmpty && !showBatchBar {
                Button("查看上次全文队列"){batchExpanded=true;batchDetails=true}
            }
            if mayNeedFullText && !batchCanResume && !batchRunning {
                Button(folderFilter.isEmpty ? "批量补充开放全文" : "补充当前文件夹的开放全文"){startBatch()}
                    .disabled(projectID.isEmpty || archived || batchStarting || !m.literatureOnline)
                    .accessibilityIdentifier("literature.fetchMissing")
            }
            Divider()
            Button("重命名集合…"){beginName("rename")}.disabled(projectID.isEmpty)
            if archived {Button("恢复集合"){archiveProject(false)}}else{Button("归档集合…"){showingArchive=true}.disabled(projectID.isEmpty || jobActive || working || batch.string("status")=="running")}
            Divider()
            Button("刷新文献库"){Task{await reloadProjects();await reloadDocuments()}}.disabled(loading)
            if let documentID=selectedDocumentID,!source.string("path").isEmpty,!archived {
                Button("重建所选 PDF 的索引…"){
                    let target=projectID
                    operation{
                        let value=try await m.call("literatureReindex",["projectId":target,"documentId":documentID])
                        if projectID==target {startPolling(value.string("jobId"),project:target)}
                    }
                }.disabled(working || jobActive)
            }
            if !job.isEmpty {
                Button(job.int("failed")>0 ? "最近导入记录 · 有未完成项…":"最近导入记录…"){showingJobDetails=true}
                if job["canResume"] as? Bool == true {Button("继续未完成导入"){jobAction("literatureJobResume")}.disabled(archived || working)}
            }
    }
    private var searchField:some View {
        HStack(spacing:6){
            Image(systemName:"magnifyingglass").foregroundStyle(Ink.muted)
            TextField(L("搜索集合全文"),text:$query).textFieldStyle(.plain).accessibilityIdentifier("literature.search").disabled(archived).onSubmit{scheduleSearch(immediate:true)}
            if !query.isEmpty {SmallButton(icon:"xmark.circle.fill",title:"清除搜索"){query=""}}
        }
    }
    private func documentPane(sidebar: Bool, canShowSidebar: Bool) -> some View {
        VStack(spacing:0){
            listToolbar(sidebar: sidebar, canShowSidebar: canShowSidebar, showingGraph: false)
            if collectionsLoading && projectID.isEmpty {ProgressView("正在读取文献集合…").padding()}
            else if !collectionsIssue.isEmpty {VStack {Text(collectionsIssue);Button("重试"){Task{await reloadProjects()}}}.padding()}
            else if projectID.isEmpty {empty(icon:"books.vertical",title:showArchived ? "没有归档集合":"建立你的文献集合",detail:showArchived ? "归档的文献集合可在这里恢复。":"创建集合后即可导入 PDF 或文件夹。",action:showArchived ? nil:{beginName("create")})}
            else {
                if loading || hasQuery {
                    HStack {
                        Spacer()
                        if hasQuery && (loading || restoringReading) {Text("正在检索全文…")}
                        else if hasQuery && searchIssue.isEmpty {Text(hits.count == 40 ? "显示前 40 条匹配" : String(format:L("%ld 条匹配"),hits.count)).foregroundStyle(Ink.muted)}
                        else if documentsLoading {Text("正在读取文献…")}
                        if loading {ProgressView().controlSize(.small)}
                    }.font(.caption).padding(.horizontal,14).padding(.vertical,5)
                }
                if hasQuery && !searchIssue.isEmpty {
                    VStack {Text(searchIssue);Button("重试检索"){scheduleSearch(immediate:true)}}.padding()
                } else if !hasQuery && !documentsIssue.isEmpty {
                    VStack {Text(documentsIssue);Button("重试加载"){Task{await reloadDocuments()}}}.padding()
                } else if hasQuery {
                    if hits.isEmpty && !loading && !restoringReading {empty(icon:"text.magnifyingglass",title:"没有找到匹配片段",detail:"换一个关键词，或确认文献已经完成全文索引。")}
                    else {ScrollView{LazyVStack(alignment:.leading,spacing:0){ForEach(hits.indices,id:\.self){index in let hit=hits[index];searchHitRow(hit).id(hit.string("chunkId"));Divider().padding(.horizontal,15)}}}}
                } else if documents.isEmpty && !loading {emptyCollection}
                else {
                    List(selection:$selectedDocumentID) {
                        ForEach(documents.indices,id:\.self) { index in
                            let item=documents[index], id=item.string("id")
                            Button {selectedDocumentID=id} label:{
                                documentRow(item).padding(.horizontal,9).contentShape(Rectangle())
                            }.buttonStyle(.plain).tag(id).listRowInsets(EdgeInsets())
                        }
                    }.listStyle(.plain).scrollContentBackground(.hidden)
                    if let offset=nextOffset {Button("加载更多文献"){Task{await reloadDocuments(offset:offset)}}.buttonStyle(.plain).padding(10).disabled(loading)}
                }
            }
        }.frame(maxWidth:.infinity,maxHeight:.infinity)
    }
    private var emptyCollection: some View {
        VStack(spacing: 12) {
            Image(systemName: "books.vertical").font(.system(size: 30, weight: .light)).foregroundStyle(Ink.muted)
            Text(L("此集合还没有文献")).font(.headline)
            if !archived {
                Menu(L("导入文献")) { importOptions }.fixedSize().disabled(working || jobActive)
            }
        }.frame(maxWidth: .infinity, maxHeight: .infinity)
    }
    private func searchHitRow(_ hit:[String:Any])->some View {
        VStack(alignment:.leading,spacing:7){
            Button{selectHit(hit)}label:{
                VStack(alignment:.leading,spacing:7){
                    HStack{Text(hit.string("title")).font(.system(size:13,weight:.medium)).lineLimit(2);Spacer();Text(pageTitle(hit)).font(.caption).foregroundStyle(Ink.accent)}
                    LiteratureEvidenceContext(metadata:hit,compact:true,showWarnings:false)
                    Text(hit.string("quote")).font(.system(size:12)).foregroundStyle(Ink.muted).lineLimit(5).multilineTextAlignment(.leading)
                }.padding(.horizontal,15).padding(.vertical,7)
                    .frame(maxWidth:.infinity,alignment:.leading).contentShape(Rectangle())
            }.buttonStyle(.plain)
            // Keep disclosure outside the row button so expanding a warning
            // does not also navigate to a different PDF page.
            LiteratureEvidenceContext(metadata:hit,compact:true,showSection:false)
                .padding(.horizontal,15)
        }.padding(.vertical,8)
    }
    private func documentRow(_ item:[String:Any])->some View {
        let authors = item["authors"] as? [String] ?? []
        let firstAuthor = authors.first ?? item.string("authors", item.string("authorText"))
        let author = authors.count > 1 ? String(format: L("%@ 等"), firstAuthor) : firstAuthor
        let citation = [author, StructuredExperimentDraft.text(item["year"]), item.string("journal")]
            .filter { !$0.isEmpty }.joined(separator: " · ")
        let factor = item.object("impactFactor")
        let factorValue = StructuredExperimentDraft.text(factor["value"])
        let edition = StructuredExperimentDraft.text(factor["edition"])
        let status = displayStatus(item)
        let showsStatus = !["indexed", "ready"].contains(status)
        return VStack(alignment:.leading,spacing:5) {
            Text(item.string("title","未命名文献")).font(.system(size:13,weight:.semibold)).lineLimit(3)
            if !citation.isEmpty {
                Text(citation).font(.system(size:11)).foregroundStyle(.secondary).lineLimit(2).help(citation)
            }
            if !factorValue.isEmpty || showsStatus {
                HStack(spacing:7) {
                    if !factorValue.isEmpty {
                        Text("IF " + factorValue + (edition.isEmpty ? "" : " (" + edition + ")"))
                            .help(factor.string("source"))
                    }
                    if showsStatus { statusBadge(status) }
                }.font(.system(size:10,weight:.medium)).foregroundStyle(.secondary)
            }
        }.padding(.vertical,8).frame(maxWidth:.infinity,alignment:.leading).accessibilityElement(children:.combine)
    }
    private func detailPane(canGoBack: Bool, canToggleSidebar: Bool, sidebar: Bool) -> some View {
        Group {
            if selectedDocumentID == nil || source.isEmpty {
                VStack(spacing:14) {
                    if canGoBack {readerBackButton}
                    if selectedDocumentID == nil && !loading {
                        Text(L("选择文献查看来源")).foregroundStyle(Ink.muted)
                    } else {
                        ProgressView("正在打开来源…")
                    }
                }.frame(maxWidth:.infinity,maxHeight:.infinity)
            } else {
                let doc=source.object("document")
                let hasPDF = !source.string("path").isEmpty
                let pageReference=ResearchEvidenceDraft.pageReference(projectID:projectID,source:source,visiblePage:visibleReadingPage)
                VStack(alignment:.leading,spacing:0){
                    readerHeader(doc,canGoBack:canGoBack,canToggleSidebar:canToggleSidebar,sidebar:sidebar,hasPDF:hasPDF,pageReference:pageReference)
                    Divider()
                    if showingSourceDetails {sourceDetails(doc);Divider()}
                    if references {
                        LiteratureReferenceList(project:projectID,document:doc.string("id"),archived:archived,open:{id,page,revision in
                            references=false
                            if selectedDocumentID==id {bilingual=true} else {openInReaderID=id}
                            selectHit(["documentId":id,"page":page,"indexRevision":revision])
                        },trackJob:{startPolling($0,project:projectID,refreshGraphOnCompletion:true)}).id(doc.string("id"))
                    } else if hasPDF && chineseOnly {
                        let request=sourceRequest
                        LiteratureChinesePDFReader(project:projectID,source:source,page:visibleReadingPage,jump:readingTarget,
                            locate:{ destination in
                                guard request==sourceRequest,chineseOnly else{return}
                                if visibleReadingPage != destination.page {visibleReadingPage=destination.page}
                                if destination.scrollPosition != nil {
                                    readingTarget=nil
                                } else {
                                    chineseOnly=false
                                    pdfViewport=nil
                                    translatedWritingSelection=nil
                                    readingTarget=destination
                                }
                            },writingSelection:{ if request==sourceRequest,chineseOnly {translatedWritingSelection=$0} })
                            .id(doc.string("id")+source.string("indexRevision"))
                    } else if hasPDF {
                        let request=sourceRequest
                        LiteraturePaperPane(project:projectID,source:source,requestedPage:max(1,source.int("page")),
                            quote:source.object("chunk").string("text"),bilingual:bilingual,page:$visibleReadingPage,
                            selection:$pdfSelection,viewport:$pdfViewport,target:$readingTarget,acceptsEvents:{request==sourceRequest},
                            writingSelection:{if request==sourceRequest {translatedWritingSelection=$0}})
                    }
                    else {metadataOnlyReader(doc)}
                }.background(Ink.surface)
            }
        }.frame(maxWidth:.infinity,maxHeight:.infinity)
    }
    private var readerBackButton:some View {
        Button {
            if references {references=false}
            else if readingFromGraph {readingFromGraph=false;bilingual=false;chineseOnly=false}
            else if chineseOnly {toggleChinese()}
            else if bilingual {toggleBilingual()}
            else {selectedDocumentID=nil}
        } label:{Label(L(references ? "返回原文" : readingFromGraph ? "返回关系图" : (bilingual || chineseOnly) ? "返回原文" : "文献列表"),
                       systemImage:references ? "doc.richtext" : readingFromGraph ? "point.3.connected.trianglepath.dotted" : (bilingual || chineseOnly) ? "doc.richtext" : "list.bullet")}
        .buttonStyle(.plain)
    }
    private func toggleBilingual() {
        let page=visibleReadingPage
        references=false
        chineseOnly=false
        bilingual.toggle()
        pdfViewport=nil
        readingTarget=nil
        translatedWritingSelection=nil
        if let id=selectedDocumentID, source.int("page") != page {
            loadSource(id,page:page)
        }
    }
    private func toggleChinese() {
        chineseOnly.toggle()
        bilingual=false;references=false
        pdfSelection=nil;pdfViewport=nil;readingTarget=nil
        translatedWritingSelection=nil
        if !chineseOnly,let id=selectedDocumentID,source.int("page") != visibleReadingPage {
            loadSource(id,page:visibleReadingPage)
        }
    }
    private func readerHeader(_ doc: [String: Any], canGoBack: Bool, canToggleSidebar: Bool, sidebar: Bool,
                              hasPDF: Bool, pageReference: [String:Any]?) -> some View {
        HStack(spacing: 6) {
            if canGoBack {readerBackButton.labelStyle(.iconOnly).frame(width: 25, height: 30)}
            if canToggleSidebar {sidebarToggle(sidebar)}
            if hasPDF {
                HStack(spacing: 5) {
                    if !chineseOnly {
                        Button { loadSource(doc.string("id"), page: visibleReadingPage - 1) } label: { Image(systemName: "chevron.left") }
                            .disabled(visibleReadingPage<=1).accessibilityLabel(L("上一页"))
                    }
                    Text("\(visibleReadingPage) / \(doc.int("pageCount"))").font(.caption.monospacedDigit()).fixedSize()
                    if !chineseOnly {
                        Button { loadSource(doc.string("id"), page: visibleReadingPage + 1) } label: { Image(systemName: "chevron.right") }
                            .disabled(visibleReadingPage>=doc.int("pageCount")).accessibilityLabel(L("下一页"))
                    }
                    sectionMenu(doc)
                }.padding(.horizontal, 7).frame(height: 28)
            }
            Spacer(minLength: 0)
            if hasPDF {
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 2) {
                        readingModeButton("对照阅读", icon: "rectangle.split.2x1", selected: bilingual, id: "bilingual", action: toggleBilingual)
                        readingModeButton("纯中文", icon: "character.book.closed", selected: chineseOnly, id: "chinese", action: toggleChinese)
                    }.fixedSize()
                    HStack(spacing: 1) {
                        SmallButton(icon: "rectangle.split.2x1", title: "对照阅读", selected: bilingual, action: toggleBilingual)
                            .accessibilityIdentifier("literature.reader.bilingual")
                        SmallButton(icon: "character.book.closed", title: "纯中文", selected: chineseOnly, action: toggleChinese)
                            .accessibilityIdentifier("literature.reader.chinese")
                    }
                }
            }
            if hasPDF && (bilingual || chineseOnly) { LiteratureTranslationFontControl() }
            if hasPDF && !references {
                if let selection=translatedWritingSelection ?? pdfSelection.map(LiteratureWritingSelection.init) {
                    let saved=selection==savedWritingSelection
                    SmallButton(icon:saved ? "bookmark.fill" : "bookmark",title:saved ? "已保存到写作素材" : "保存选段到写作素材") {
                        saveWritingExcerpt(selection)
                    }.disabled(savingWritingExcerpt || saved).accessibilityIdentifier("literature.writing.save-selection")
                }
            }
            readerActions(doc, hasPDF: hasPDF, pageReference: pageReference)
        }.buttonStyle(.plain).padding(.horizontal, 10).frame(height: 48).background(Ink.canvas)
    }

    private func saveWritingExcerpt(_ selection:LiteratureWritingSelection) {
        guard !savingWritingExcerpt else{return}
        savingWritingExcerpt=true
        let args=selection.arguments(project:projectID,source:source)
        Task {
            defer {savingWritingExcerpt=false}
            do {
                _ = try await m.call("literatureSaveWritingExcerpt",args)
                if source.string("indexRevision")==args["indexRevision"] as? String {savedWritingSelection=selection}
            } catch {self.error=error.localizedDescription}
        }
    }

    private func readingModeButton(_ title: String, icon: String, selected: Bool, id: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Label(L(title), systemImage: icon).font(.caption.weight(.medium)).lineLimit(1)
                .foregroundStyle(selected ? Ink.accent : Ink.text)
                .padding(.horizontal, 7).frame(height: 28)
                .background(selected ? Ink.soft : Color.clear, in: RoundedRectangle(cornerRadius: 6))
        }.help(L(title)).accessibilityAddTraits(selected ? .isSelected : [])
            .accessibilityIdentifier("literature.reader." + id)
    }

    private func sourceDetails(_ doc:[String:Any])->some View {
        let atSourcePage=visibleReadingPage==source.int("page")
        let chunk=atSourcePage ? source.object("chunk") : [:]
        let context=atSourcePage ? source : ["qualityWarnings":doc["qualityWarnings"] ?? []]
        return ScrollView {
                VStack(alignment:.leading,spacing:10) {
                    Text(doc.string("title","未命名文献")).font(.headline)
                    Text(authorLine(doc)).foregroundStyle(Ink.muted)
                    bibliographyDetails(doc)
                    statusBadge(displayStatus(doc))
                    if !doc.string("doi").isEmpty {Text("DOI · "+doc.string("doi"))}
                    let acquisition=doc.object("pdfAttachment").object("acquisition")
                    let provider=acquisition.string("provider")
                    let label=doc.string("sourceLabel",doc.string("sourceType"))
                    let attribution=[label,provider==label ? "":provider,acquisition.string("license")].filter{!$0.isEmpty}
                    if !attribution.isEmpty {Text(attribution.joined(separator:" · "))}
                    let snapshot=doc.object("zotero")
                    if !snapshot.isEmpty {
                        DisclosureGroup(L("Zotero 原始题录")) {
                            let fields=snapshot.object("fields")
                            ForEach(fields.keys.sorted(),id:\.self) { key in
                                LabeledContent(key) {Text(fields.string(key)).multilineTextAlignment(.trailing)}
                            }
                            ForEach(Array(snapshot.objects("notes").enumerated()),id:\.offset) { _,note in
                                Label(note.string("title",L("Zotero 笔记")),systemImage:"note.text")
                                Text(note.string("html").replacingOccurrences(of:"<[^>]*>",with:" ",options:.regularExpression))
                            }
                            ForEach(Array(snapshot.objects("annotations").enumerated()),id:\.offset) { _,mark in
                                let content=[mark.string("text"),mark.string("comment")].filter{!$0.isEmpty}.joined(separator:"\n")
                                if !content.isEmpty {
                                    LabeledContent(mark.string("pageLabel",L("批注"))) {Text(content)}
                                }
                            }
                        }
                    }
                    let issue=doc.string("error",doc.string("warning"))
                    if !issue.isEmpty {Text(issue).foregroundStyle(.orange)}
                    if atSourcePage,!source.string("pageLabel").isEmpty,source.string("pageLabel") != String(visibleReadingPage) {
                        Text(pageTitle(source)).foregroundStyle(Ink.muted)
                    }
                    LiteratureEvidenceContext(metadata:chunk,fallback:context,excludingWarnings:[doc.string("error"),doc.string("warning")])
                }.font(.system(size:12)).textSelection(.enabled).padding(16).frame(maxWidth:.infinity,alignment:.leading)
            }.frame(maxHeight:160)
    }
    private var comparisonProject:String {
        let linked=m.researchProjects.filter{($0.raw["literatureProjectIds"] as? [String] ?? []).contains(projectID)}
        return linked.count==1 ? linked[0].id : ""
    }
    @ViewBuilder private func readerActions(_ doc:[String:Any],hasPDF:Bool,pageReference:[String:Any]?) -> some View {
        let attachments=doc.objects("attachments").map{Entry(raw:$0)}
        if hasPDF || !archived || !attachments.isEmpty || !m.researchProjects.isEmpty {
            Menu {
                Button(showingSourceDetails ? "收起来源详情" : "来源详情"){showingSourceDetails.toggle()}
                Button("查看参考文献"){bilingual=false;chineseOnly=false;references=true}
                if hasPDF {
                    if let pageReference {
                        Button(pdfSelection==nil ? L("引用此页到实验记录"):L("引用摘录到实验记录")) {
                            var link=pageReference
                            if let excerpt=pdfSelection {
                                link["page"]=excerpt.page;link["excerpt"]=excerpt.text;link["_excerptOrigin"]="pdf_selection"
                                link["pdfAnchor"]=PDFQuoteLocator.Anchor(text:excerpt.pageText,range:excerpt.range,quote:excerpt.text)?.dictionary
                            }
                            evidenceRequest=ResearchEvidenceRequest(link:link)
                        }
                    }
                    if let pageReference,!archived {
                        Button(L("加入条件对照")) {comparison=ConditionComparisonRequest(projectID:comparisonProject,source:pageReference)}
                    }
                    Button(L("打开原文")) {NSWorkspace.shared.open(URL(fileURLWithPath:source.string("path")))}
                }
                if !m.researchProjects.isEmpty {
                    Menu(L("已关联实验")) {
                        ForEach(m.researchProjects){project in
                            Button(project.raw.string("name")){
                                backlinkRequest=ResearchBacklinkRequest(projectID:project.id,kind:"literature",targetID:doc.string("id"),projectName:project.raw.string("name"))
                            }
                        }
                    }
                }
                if !attachments.isEmpty {
                    Menu(L("PDF 附件")) {
                        ForEach(attachments){attachment in
                            let label=attachment.raw.string("attachmentRole") == "si" ? "SI · " + attachment.title : attachment.title
                            Button(label){selectedDocumentID=attachment.id}
                        }
                    }
                }
                if !archived {
                    Divider()
                    Button("补全公开题录"){
                        let id=doc.string("id"),target=projectID
                        operation{
                            _ = try await m.call("literatureEnrichMetadata",["projectId":target,"documentId":id])
                            guard target==projectID else{return}
                            await reloadDocuments()
                            if target==projectID,selectedDocumentID==id {loadSource(id,page:visibleReadingPage)}
                        }
                    }.disabled(working || !m.literatureOnline)
                    Button("编辑题录与文件夹…"){editingMetadata=true}
                    if hasPDF {Button("替换正文 PDF…"){attachPDF(doc,replace:true)}}
                    Button("添加 SI 附件…"){attachPDF(doc,role:"si")}
                    ForEach(attachments){attachment in Button("替换 "+attachment.title){attachPDF(doc,role:"si",replaceID:attachment.id)}}
                }
            } label:{
                Label(L("文献操作"),systemImage:"ellipsis").labelStyle(.iconOnly).frame(width:26,height:26)
            }.menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize().help(L("文献操作"))
                .accessibilityIdentifier("literature.document.actions")

        }
    }
    private func metadataOnlyReader(_ doc:[String:Any])->some View {
        ScrollView {
            VStack(alignment:.leading,spacing:12) {
                statusBadge(displayStatus(doc))
                Text(authorLine(doc)).foregroundStyle(Ink.muted)
                bibliographyDetails(doc)
                if !doc.string("doi").isEmpty {Text("DOI · "+doc.string("doi")).textSelection(.enabled)}
                if !archived {
                    ViewThatFits(in:.horizontal) {
                        HStack(spacing:10){fullTextActions(doc)}
                        VStack(alignment:.leading,spacing:8){fullTextActions(doc)}
                    }
                    Text(doc.object("manualPDF").string("reason",m.literatureOnline ? "使用 DOI 查询 PMC、OpenAlex 和 Crossref 的开放全文。":"可以启用文献联网，或补挂本地 PDF。"))
                        .font(.caption).foregroundStyle(Ink.muted)
                }
                let pageText=source.string("pageText")
                if !pageText.isEmpty {Text(pageText).textSelection(.enabled)}
            }.padding(16).frame(maxWidth:.infinity,alignment:.leading)
        }
    }
    @ViewBuilder private func fullTextActions(_ doc:[String:Any])->some View {
        Button("补挂 PDF…"){attachPDF(doc)}.disabled(working || jobActive || !fetchingDocumentID.isEmpty)
        if fetchingDocumentID==doc.string("id") {
            ProgressView().controlSize(.small)
            Button("取消获取"){cancelFullText()}
        } else {
            let unavailable=working || jobActive || doc.string("doi").isEmpty || !m.literatureOnline
            Button("获取开放全文"){fetchFullText(doc)}.disabled(unavailable || !fetchingDocumentID.isEmpty)
        }
        if !doc.string("doi").isEmpty,let url=URL(string:"https://doi.org/"+doc.string("doi")){Link(L("打开出版页"),destination:url).fixedSize()}
    }
    @ViewBuilder private func sectionMenu(_ document:[String:Any])->some View {
        let outline=document.objects("outline").filter{!$0.string("title").trimmingCharacters(in:.whitespacesAndNewlines).isEmpty && $0.int("page")>0}
        let tables=document.objects("tableDirectory")
        if !outline.isEmpty || !tables.isEmpty {
            Menu {
                if !outline.isEmpty { Section("章节") { jumpItems(outline) } }
                if !tables.isEmpty { Menu("识别到的表格") { jumpItems(tables) } }
            } label:{Label("章节与表格",systemImage:"list.bullet.indent").labelStyle(.iconOnly).frame(width:28,height:28)}
                .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize().help("按原文章节或表格跳转")
                .accessibilityIdentifier("literature.document.chapters")
        }
    }
    private func jumpItems(_ entries:[[String:Any]]) -> some View {
        ForEach(entries.indices,id:\.self) { index in
            let item=entries[index],page=item.int("page")
            Button(item.string("title")+" · PDF 第 \(page) 页") {
                if chineseOnly {
                    visibleReadingPage=page
                    translatedWritingSelection=nil
                    readingTarget = .init(page:page,quote:"",context:"",
                        scrollPosition:.init(original:"",unitFraction:0,pageFraction:0,viewportFraction:0))
                } else if let id=selectedDocumentID {loadSource(id,page:page)}
            }
        }
    }
    private var jobBar:some View {
        HStack(spacing:8){
            ProgressView().controlSize(.small)
            Text(job.string("status")=="cancelling" ? L("正在停止导入") : String(format:L("正在导入 · %ld / %ld"),jobProcessed,job.int("total"))).font(.system(size:11)).foregroundStyle(Ink.muted)
            Spacer(minLength:6)
            Button(L("记录")){showingJobDetails=true}.buttonStyle(.plain).font(.system(size:11))
            Button(L("停止")){jobAction("literatureJobCancel")}.buttonStyle(.plain).font(.system(size:11)).disabled(job.string("status")=="cancelling")
        }.padding(.horizontal,16).frame(height:34).background(Ink.soft.opacity(0.35)).overlay(alignment:.bottom){Divider()}
    }
    private var importFailures:some View {
        let failures=job.objects("items").filter{!$0.string("error").isEmpty || $0.string("status")=="failed"}
        return VStack(alignment:.leading,spacing:8){
            Button {showingJobDetails=true} label:{
                Label("最近批次导入失败 · \(job.int("failed")) · 查看详情",systemImage:"exclamationmark.circle")
            }.buttonStyle(.plain).foregroundStyle(.orange).frame(minHeight:28)
                .accessibilityIdentifier("literature.import.failures")
            ForEach(Array(failures.prefix(3).enumerated()),id:\.offset){_,entry in
                let file=URL(fileURLWithPath:entry.string("path")).lastPathComponent
                let name=entry.string("title").isEmpty ? file:entry.string("title")
                let reason=entry.string("error")
                Text((name.isEmpty ? "来源未标":name)+" · "+(reason.isEmpty ? "未返回详细原因":reason))
                    .lineLimit(3).textSelection(.enabled)
            }
            if failures.isEmpty {Text("请查看导入记录，核对文件权限、PDF 格式和网络状态。")}
            HStack(spacing:12){
                if job["canResume"] as? Bool == true {Button("重试未完成项"){jobAction("literatureJobResume")}}
                Button("重新选择 PDF…"){choosePDFs(target:projectID)}
            }.disabled(archived || working)
        }.font(.caption).padding(12).frame(maxWidth:.infinity,alignment:.leading)
    }
    private var jobDetails:some View {
        VStack(alignment:.leading,spacing:16){HStack{Text(L("文献导入记录")).font(.system(size:18,weight:.semibold));Spacer();Button(L("完成")){showingJobDetails=false}}
            HStack{Text(String(format:L("已处理 %ld / %ld · 未完成 %ld"),jobProcessed,job.int("total"),job.int("failed"))).foregroundStyle(Ink.muted);Spacer();if job["canResume"] as? Bool == true {Button(L("继续导入")){jobAction("literatureJobResume")}.disabled(archived || working)}}
            ScrollView{LazyVStack(alignment:.leading,spacing:10){ForEach(Array((job["warnings"] as? [String] ?? []).enumerated()),id:\.offset){_,warning in Text(warning).foregroundStyle(.orange)};ForEach(job.objects("items").indices,id:\.self){index in let item=job.objects("items")[index];VStack(alignment:.leading,spacing:4){Text(item.string("title").isEmpty ? URL(fileURLWithPath:item.string("path")).lastPathComponent:item.string("title")).fontWeight(.medium);Text(item.string("error",jobItemStatus(item.string("status")))).foregroundStyle(Ink.muted).textSelection(.enabled)}.frame(maxWidth:.infinity,alignment:.leading);Divider()}}}
        }.padding(22).frame(maxWidth:.infinity,maxHeight:.infinity,alignment:.topLeading).background(Ink.surface).foregroundStyle(Ink.text).font(.system(size:12))
    }
    private func empty(icon:String,title:String,detail:String,actionTitle:String="新建文献集合",action:(()->Void)?=nil)->some View {
        VStack(spacing:13){Image(systemName:icon).font(.system(size:31,weight:.ultraLight)).foregroundStyle(Ink.muted);Text(L(title)).font(.system(size:15,weight:.medium));Text(L(detail)).font(.system(size:12)).foregroundStyle(Ink.muted).multilineTextAlignment(.center).frame(maxWidth:300);if let action{Button(L(actionTitle),action:action).buttonStyle(StudioButton(primary:true))}}.padding(22).frame(maxWidth:.infinity,maxHeight:.infinity)
    }
    private func errorBanner(_ message:String)->some View {HStack(alignment:.top,spacing:9){Image(systemName:"exclamationmark.circle").foregroundStyle(.orange);Text(message).font(.system(size:12)).textSelection(.enabled);Spacer();SmallButton(icon:"xmark",title:"关闭文献提示"){error=nil}}.padding(13).background(Ink.soft.opacity(0.35))}
    private func displayStatus(_ document:[String:Any])->String {
        document.object("manualPDF").isEmpty ? document.string("status") : "manual_pdf_needed"
    }
    private func statusBadge(_ status:String)->some View {
        let title:[String:String]=["indexed":"已索引","ready":"已索引","partial":"部分索引","needs_ocr":"待OCR","failed":"解析失败","metadata_only":"仅题录","missing":"附件缺失","queued":"等待解析","running":"正在解析","manual_pdf_needed":"待补挂 PDF"]
        let warning=["partial","needs_ocr","failed","missing","manual_pdf_needed"].contains(status)
        return Text(title[status] ?? (status.isEmpty ? "待索引":status)).font(.system(size:10,weight:.medium)).foregroundStyle(warning ? Color.orange:Ink.muted).padding(.horizontal,7).padding(.vertical,4).background(warning ? Color.orange.opacity(0.10):Ink.selected.opacity(0.45),in:RoundedRectangle(cornerRadius:5)).fixedSize()
    }
    private func jobItemStatus(_ status:String)->String {
        ["pending":"等待处理","running":"正在解析","indexed":"已索引","partial":"部分索引","needs_ocr":"待 OCR","failed":"解析失败","metadata_only":"仅题录","missing":"附件缺失","reused":"已复用相同文件","cancelled":"已停止"][status] ?? status
    }
    private func authorLine(_ item:[String:Any])->String {
        let authors=(item["authors"] as? [String])?.joined(separator:", ") ?? item.string("authors",item.string("authorText"))
        let year=(item["year"] as? String) ?? ((item["year"] as? NSNumber)?.stringValue ?? "")
        let values=[item.string("journal"),authors,year,(item["affiliations"] as? [String] ?? []).joined(separator:"; ")].filter{!$0.isEmpty}
        return values.isEmpty ? "题录信息待补充":values.joined(separator:" · ")
    }
    @ViewBuilder private func bibliographyDetails(_ item: [String:Any]) -> some View {
        let values = [("卷","volume"), ("期","issue"), ("页码","pages"), ("文章编号","articleNumber"),
                      ("出版商","publisher"), ("ISSN","issn")].compactMap { label, key -> String? in
            let value = item.string(key)
            return value.isEmpty ? nil : L(label) + " " + value
        }
        if !values.isEmpty { Text(values.joined(separator:" · ")).foregroundStyle(Ink.muted) }
    }
    private func pageTitle(_ item:[String:Any])->String {let page=max(1,item.int("page"));let label=item.string("pageLabel");return label.isEmpty || label==String(page) ? String(format:L("第 %ld 页"),page):String(format:L("第 %ld 页 · 页标 %@"),page,label)}
    private func beginName(_ action:String){projectNavigationPresented=false;error=nil;nameRequest=LiteratureNameRequest(action:action,projectID:projectID,initialName:action=="rename" ? project.string("name"):"")}
    private func startImport(_ choice: LiteratureImportChoice, target: String, name: String) {
        switch choice {
        case .pdf: choosePDFs(target: target)
        case .folder: chooseFolder(target: target)
        case .zotero, .endNote:
            connectorRequest = LiteratureConnectorRequest(kind:choice == .zotero ? "zotero" : "endnote_ris",projectID:target,projectName:name)
        }
    }

    private func saveName(_ request: LiteratureNameRequest, name: String, importChoice: LiteratureImportChoice?, urls: [URL]) {
        let name = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !name.isEmpty else { return }
        let creating = request.action == "create"
        operation {
            let value = try await m.call(creating ? "literatureProjectCreate" : "literatureProjectUpdate",
                                         creating ? ["name":name] : ["projectId":request.projectID,"name":name])
            let id = value.object("project").string("id",value.string("id",request.projectID))
            guard !id.isEmpty else { throw WorkflowInputError("未收到新集合编号，请刷新文献库。") }
            if creating {overview=false}
            showArchived = false
            await reloadProjects(prefer:id)
            nameRequest = nil
            if let importChoice {
                if let url = urls.first {
                    let input: [String:Any] = importChoice == .folder ? ["folder":url.path] : ["paths":urls.map(\.path)]
                    try await enqueueImport(input, project: id)
                } else {
                    startImport(importChoice, target: id, name: name)
                }
            }
        }
    }
    private func archiveProject(_ archive:Bool){operation{_ = try await m.call("literatureProjectArchive",["projectId":projectID,"archived":archive]);projectID="";await reloadProjects()}}
    private func operation(_ action:@escaping () async throws -> Void){guard !working else{return};working=true;error=nil;Task{do{try await action()}catch{self.error=error.localizedDescription};working=false}}
    private func attachPDF(_ document:[String:Any],role:String="main",replace:Bool=false,replaceID:String="") {
        let target=projectID,id=document.string("id"),title=document.string("title")
        filePicker.choose(configure:{panel in
            panel.title=role=="si" ? "添加或替换 SI 附件":"添加或替换论文正文";panel.message=title;panel.prompt="添加并更新索引"
            panel.allowedContentTypes=[.pdf];panel.allowsMultipleSelection=false;panel.canChooseDirectories=false
        }){urls in
            guard let url=urls.first else{return}
            operation{let value=try await m.call("literatureAttachPDF",["projectId":target,"documentId":id,"path":url.path,"role":role,"replace":replace,"replaceAttachmentId":replaceID]);if projectID==target{startPolling(value.string("jobId"),project:target)}}
        }
    }
    private func fetchFullText(_ document:[String:Any]) {
        guard fetchingDocumentID.isEmpty else{return}
        let target=projectID,id=document.string("id");fetchingDocumentID=id;fetchingProjectID=target;error=nil
        Task{defer{fetchingDocumentID="";fetchingProjectID=""}
            do {
                let value=try await m.call("literatureFetchFullText",["projectId":target,"documentId":id])
                guard projectID==target else{return}
                let jobID=value.string("jobId")
                if !jobID.isEmpty {startPolling(jobID,project:target)}
                else {
                    await reloadDocuments()
                    if projectID==target,selectedDocumentID==id {loadSource(id)}
                }
            }catch{self.error=error.localizedDescription}
        }
    }
    private func cancelFullText(){let target=fetchingProjectID,id=fetchingDocumentID;Task{_ = try? await m.call("literatureFetchCancel",["projectId":target,"documentId":id])}}
    private func pickLocalSource(_ choice: LiteratureImportChoice, _ completion: @escaping ([URL]) -> Void) {
        let folder = choice == .folder
        filePicker.choose(configure: { panel in
            panel.title = L(folder ? "选择文献文件夹" : "选择要导入的 PDF 文献")
            panel.canChooseFiles = !folder
            panel.canChooseDirectories = folder
            panel.allowsMultipleSelection = !folder
            if !folder { panel.allowedContentTypes = [.pdf] }
        }, onSelection: completion)
    }
    private func choosePDFs(target:String){pickLocalSource(.pdf){urls in guard !urls.isEmpty else{return};importFiles(["paths":urls.map(\.path)],project:target)}}
    private func chooseFolder(target:String){pickLocalSource(.folder){urls in if let url=urls.first{importFiles(["folder":url.path],project:target)}}}
    private func importFiles(_ arguments:[String:Any],project target:String){operation{try await enqueueImport(arguments,project:target)}}
    private func enqueueImport(_ arguments:[String:Any],project target:String) async throws {
        let value=try await m.call("literatureImport",arguments.merging(["projectId":target]){_,new in new})
        if projectID==target{startPolling(value.string("jobId",value.string("id")),project:target)}
        await reloadProjects(prefer:projectID==target ? target:"")
    }
    private func jobAction(_ method:String){let id=job.string("id"),target=projectID;operation{let value=try await m.call(method,["jobId":id]);if projectID==target{job=value;startPolling(id,project:target)}}}
    private func chooseVisibleProject(prefer:String=""){let proposed=prefer.isEmpty ? projectID:prefer;if visibleProjects.contains(where:{$0.string("id")==proposed}){projectID=proposed}else{projectID=visibleProjects.first?.string("id") ?? ""}}
    private func reloadProjects(prefer:String="") async {
        let selection=projectID,request=UUID()
        collectionsRequest=request;collectionsLoading=true;collectionsIssue=""
        defer {if request==collectionsRequest {collectionsLoading=false}}
        do {
            let result=try await m.call("literatureProjects",["includeArchived":true])
            guard !Task.isCancelled,request==collectionsRequest else{return}
            projects=result.objects("projects")
            let requested=prefer.isEmpty && projectID.isEmpty ? m.workspace.string("literatureProjectId"):prefer
            chooseVisibleProject(prefer:projectID==selection ? requested:"")
        } catch {
            if !Task.isCancelled,request==collectionsRequest {collectionsIssue=error.localizedDescription}
        }
    }
    private func rememberReading(project id:String) {
        guard !restoringReading,!id.isEmpty,id==displayedProjectID,
              let collection=projects.first(where:{$0.string("id")==id}) else{return}
        if let selectedDocumentID,source.object("document").string("id") != selectedDocumentID {return}
        let isArchived=collection["archivedAt"] != nil && !(collection["archivedAt"] is NSNull)
        m.rememberLiterature(readingPosition,in:id,archived:isArchived)
    }
    private func changeProject() {
        let transition=UUID()
        collectionLoadID=transition
        restoringReading=true
        pollTask?.cancel()
        searchTask?.cancel()
        sourceRequest += 1
        documentsRequest += 1
        documentsLoading = !projectID.isEmpty;documentsIssue=""
        searchLoading=false;searchRequest=UUID();searchIssue=""
        selectedDocumentID=nil
        bilingual=false
        openInReaderID=nil
        resumeDocumentID=nil
        visibleReadingPage=1
        source=[:]
        readingIndexRevision=""
        documents=[]
        hits=[]
        folderPaths=[]
        job=[:]
        total=0
        nextOffset=nil

        let target=projectID
        let request=m.literatureNavigationRequest
        m.literatureNavigationRequest=nil
        let position=request.flatMap {
            !project.isEmpty && target==$0.collectionID && archived==$0.archived ? $0 : nil
        }
        if request != nil && position==nil && error==nil {error=L("原文献集合已不可用。")}

        if let position {overview=position.showsGraph}
        readingFromGraph=position?.readingFromGraph ?? false
        graphSelection=position?.graph ?? LiteratureGraphSelection()
        folderFilter=position?.folder ?? ""
        let saved=request==nil ? m.literatureReading[target] : position?.reading
        query=saved?.query ?? ""
        displayedProjectID=target
        guard !target.isEmpty else{return}
        if request==nil,!project.isEmpty {
            // Remember a collection switch even if the user quits while its list is loading.
            m.rememberLiterature(saved ?? readingPosition,in:target,archived:archived)
        }

        Task {
            guard target==projectID,collectionLoadID==transition else{return}
            await reloadDocuments()
            guard target==projectID,collectionLoadID==transition else{return}
            if selectedDocumentID==nil,let saved,let selected=saved.documentID {
                openInReaderID=saved.bilingual ? selected:nil
                resumeDocumentID=request==nil ? selected:nil
                pendingSourceID=selected
                pendingSourcePage=saved.page
                pendingChunkID=saved.chunkID
                pendingIndexRevision=saved.indexRevision
                selectedDocumentID=selected
            }
            restoringReading=false
            rememberReading(project:target)
            if hasQuery {scheduleSearch(immediate:true)}
            let id=project.string("activeJobId",project.string("latestJobId"))
            if !id.isEmpty {startPolling(id,project:target)}
        }
    }
    private func reloadDocuments(offset:Int=0) async {
        guard !projectID.isEmpty else{return}
        documentsRequest += 1
        let request=documentsRequest,target=projectID,folder=folderFilter,transition=collectionLoadID,showArchive=archived
        func current()->Bool {
            !Task.isCancelled && request==documentsRequest && target==projectID && transition==collectionLoadID &&
                showArchive==archived && folderFilter==folder
        }
        documentsLoading=true;documentsIssue=""
        defer {if request==documentsRequest{documentsLoading=false}}
        do {
            let folders=try await m.call("literatureFolders",["projectId":target,"includeArchived":showArchive])
            guard current() else{return}
            let result=try await m.call("literatureDocuments",["folder":folder,"projectId":target,"offset":offset,"limit":100])
            guard current() else{return}
            let rows=result.objects("items")
            guard rows.allSatisfy({$0.string("projectId").isEmpty || $0.string("projectId")==target}) else{
                documentsIssue="集合标识不一致，请重新加载";return
            }
            folderPaths=folders["folders"] as? [String] ?? []
            if offset==0{documents=rows}else{documents += rows}
            total=result.int("total");nextOffset=result["nextOffset"] as? Int
        }catch{if current(){documentsIssue=error.localizedDescription}}
    }
    private func scheduleSearch(immediate:Bool=false) {
        searchTask?.cancel();searchRequest=UUID()
        hits=[];searchIssue="";searchLoading=false
        guard hasQuery,!projectID.isEmpty,!archived else{return}
        let token=searchRequest,target=projectID,text=query
        searchLoading=true
        searchTask=Task {
            defer {if token==searchRequest {searchLoading=false}}
            do {
                if !immediate {try await Task.sleep(nanoseconds:300_000_000)}
                guard !Task.isCancelled,token==searchRequest else{return}
                let result=try await m.call("literatureSearch",["projectId":target,"query":text,"limit":40])
                guard !Task.isCancelled,target==projectID,text==query,token==searchRequest else{return}
                hits=result.objects("items")
            } catch {if !Task.isCancelled,token==searchRequest,target==projectID {searchIssue=error.localizedDescription}}
        }
    }
    private func loadSource(_ id:String,page:Int=1,chunkID:String="",indexRevision:String?=nil,resume:Bool=false) {
        sourceRequest += 1
        let request=sourceRequest, target=projectID,transition=collectionLoadID
        let revision=indexRevision ?? readingIndexRevision
        readingIndexRevision=revision
        visibleReadingPage=max(1,page)
        if source.object("document").string("id") != id || (!revision.isEmpty && source.string("indexRevision") != revision) {source=[:]}
        readingTarget=nil
        pdfSelection=nil
        translatedWritingSelection=nil
        showingSourceDetails=false
        backlinkRequest=nil
        Task {
            do {
                var args:[String:Any]=["projectId":target,"documentId":id,"page":page,"includeArchived":archived,"tableDirectory":true]
                if resume {args["resumeReadingPosition"]=true}
                else if !chunkID.isEmpty {args["chunkId"]=chunkID}
                if !revision.isEmpty {args["indexRevision"]=revision}
                let result=try await m.call("literatureSource",args)
                guard request==sourceRequest,target==projectID,selectedDocumentID==id,transition==collectionLoadID else{return}
                if result["documentUnavailable"] as? Bool==true {
                    error=result.string("notice")
                    readingFromGraph=false
                    selectedDocumentID=nil
                    rememberReading(project:target)
                    return
                }
                if resume {readingIndexRevision=result.string("indexRevision")}
                source=result
                visibleReadingPage=max(1,result.int("page"))
                rememberReading(project:target)
            } catch {
                if request==sourceRequest {
                    // A temporarily inaccessible PDF should retain its bookmark for the next visit.
                    if resume {restoringReading=true}
                    self.error=error.localizedDescription;readingFromGraph=false;selectedDocumentID=nil
                }
            }
        }
    }

    private func selectHit(_ hit:[String:Any]) {
        resumeDocumentID=nil
        let id=hit.string("documentId"), page=max(1,hit.int("page")), chunk=hit.string("chunkId"), revision=hit.string("indexRevision")
        if selectedDocumentID==id {loadSource(id,page:page,chunkID:chunk,indexRevision:revision)}
        else {
            pendingSourceID=id;pendingSourcePage=page;pendingChunkID=chunk;pendingIndexRevision=revision
            selectedDocumentID=id
        }
    }

    private func startPolling(_ id:String,project target:String,refreshGraphOnCompletion:Bool=false) {
        guard !id.isEmpty else { return }
        pollTask?.cancel()
        pollTask=Task {
            while !Task.isCancelled && projectID==target {
                do {
                    let value=try await m.call("literatureJob",["jobId":id])
                    guard !Task.isCancelled, projectID==target else { return }
                    let changed=job.int("completed") != value.int("completed")
                    job=value
                    if changed || !jobActive {
                        await reloadDocuments()
                        guard !Task.isCancelled, projectID==target else { return }
                        await reloadProjects(prefer:target)
                    }
                    guard !Task.isCancelled, projectID==target else { return }
                    if !jobActive {
                        if refreshGraphOnCompletion {m.literatureRevision+=1}
                        if let selected=selectedDocumentID {
                            loadSource(selected,page:visibleReadingPage)
                        }
                        return
                    }
                    try await Task.sleep(nanoseconds:900_000_000)
                } catch {
                    if !Task.isCancelled { self.error=error.localizedDescription }
                    return
                }
            }
        }
    }
}

@MainActor private struct LiteratureCollectionDialog: View {
    let request: LiteratureNameRequest
    let working: Bool
    let issue: String?
    let cancel: () -> Void
    let chooseFiles: (LiteratureImportChoice, @escaping ([URL]) -> Void) -> Void
    let openConnector: (LiteratureImportChoice) -> Void
    let onSave: (String, LiteratureImportChoice?, [URL]) -> Void
    @State private var name: String
    @State private var choice: LiteratureImportChoice?
    @State private var urls: [URL] = []
    @State private var naming = false
    @FocusState private var nameFocused: Bool

    init(request: LiteratureNameRequest, working: Bool, issue: String?, cancel: @escaping () -> Void,
         chooseFiles: @escaping (LiteratureImportChoice, @escaping ([URL]) -> Void) -> Void,
         openConnector: @escaping (LiteratureImportChoice) -> Void,
         onSave: @escaping (String, LiteratureImportChoice?, [URL]) -> Void) {
        self.request = request
        self.working = working
        self.issue = issue
        self.cancel = cancel
        self.chooseFiles = chooseFiles
        self.openConnector = openConnector
        self.onSave = onSave
        _name = State(initialValue:request.initialName)
        _naming = State(initialValue:request.action != "create")
    }

    private var creating: Bool { request.action == "create" }

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            Text(L(creating ? "新建文献集合" : "重命名文献集合")).font(.system(size:18,weight:.semibold))
            if naming {
                if creating {
                    HStack {
                        Label(choice?.title ?? L("空白集合"), systemImage: choice?.icon ?? "folder.badge.plus")
                        if let url = urls.first {
                            Text(urls.count == 1 ? url.lastPathComponent : String(format: L("%ld 个 PDF"), urls.count))
                                .lineLimit(1).foregroundStyle(Ink.muted)
                        }
                        Spacer()
                        Button(L("更换来源")) { naming = false; nameFocused = false }
                            .buttonStyle(.plain).foregroundStyle(Ink.accent)
                    }.font(.caption)
                }
                TextField(L("集合名称"), text: $name).textFieldStyle(.roundedBorder)
                    .focused($nameFocused).onSubmit(save).accessibilityIdentifier("literature.collection-name")
                    .onAppear { nameFocused = true }
            } else {
                VStack(alignment: .leading, spacing: 8) {
                    Text(L("选择导入来源")).font(.caption.weight(.medium)).foregroundStyle(Ink.muted)
                    LazyVGrid(columns: [GridItem(.flexible()),GridItem(.flexible())], spacing: 7) {
                        ForEach(LiteratureImportChoice.allCases) { item in
                            Button {
                                select(item)
                            } label: {
                                HStack {
                                    Label(item.title, systemImage: item.icon)
                                    Spacer(minLength: 4)
                                    if choice == item { Image(systemName: "checkmark") }
                                }.padding(.horizontal,10).frame(height: 34)
                                    .background(choice == item ? Ink.soft : Ink.sidebar, in: RoundedRectangle(cornerRadius: 7))
                                    .foregroundStyle(choice == item ? Ink.accent : Ink.text)
                                    .contentShape(Rectangle())
                            }.buttonStyle(.plain).accessibilityAddTraits(choice == item ? .isSelected : [])
                        }
                    }
                }
            }
            if let issue {Text(issue).font(.caption).foregroundStyle(.orange).textSelection(.enabled)}
            HStack(spacing: 10) {
                if working {ProgressView().controlSize(.small)}
                Spacer()
                Button(L("取消"), action: cancel).buttonStyle(StudioButton()).keyboardShortcut(.cancelAction)
                if naming {
                    Button(L(creating ? (choice == nil ? "创建" : "创建并导入") : "保存"), action: save)
                        .buttonStyle(StudioButton(primary: true))
                        .disabled(name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                        .accessibilityIdentifier("literature.collection-confirm")
                } else {
                    Button(L("创建空白集合")) { select(nil) }.buttonStyle(StudioButton())
                }
            }
        }.disabled(working).padding(23).frame(width: 390)
            .background(Ink.surface, in: RoundedRectangle(cornerRadius: 15))
            .overlay(RoundedRectangle(cornerRadius: 15).strokeBorder(Ink.line).allowsHitTesting(false))
            .shadow(color: .black.opacity(0.24), radius: 22, y: 9).foregroundStyle(Ink.text)
            .accessibilityElement(children: .contain).accessibilityIdentifier("literature.collection-dialog")
    }

    private func select(_ item: LiteratureImportChoice?) {
        if let item {
            guard item == .pdf || item == .folder else { openConnector(item); return }
            chooseFiles(item) { picked in
                guard let first = picked.first else { return }
                choice = item
                urls = picked
                if name.isEmpty && picked.count == 1 { name = item == .folder ? first.lastPathComponent : first.deletingPathExtension().lastPathComponent }
                naming = true
            }
        } else {
            choice = item
            urls = []
            naming = true
        }
    }

    private func save() {
        guard naming, !working, !name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
        onSave(name, choice, urls)
    }
}

// Shared by library results, page details and verified citation previews.
// All labels come from backend evidence; absent/unknown sections stay absent.
struct LiteratureEvidenceContext:View {
    let metadata:[String:Any]
    var fallback:[String:Any]=[:]
    var compact=false
    var showSection=true
    var showWarnings=true
    var excludingWarnings:[String]=[]
    @State private var expanded=false
    private func value(_ key:String)->String {
        let primary=metadata.string(key).trimmingCharacters(in:.whitespacesAndNewlines)
        return primary.isEmpty ? fallback.string(key).trimmingCharacters(in:.whitespacesAndNewlines):primary
    }
    private var sectionTitle:String {value("sectionTitle")}
    private var sectionRole:String {
        ["abstract":"摘要","introduction":"引言","main":"正文","methods":"方法","results":"结果","discussion":"讨论","conclusion":"结论","references":"参考文献"][value("sectionRole")] ?? ""
    }
    private var warnings:[String] {
        let primary=metadata["qualityWarnings"] as? [String] ?? []
        let values=primary.isEmpty ? (fallback["qualityWarnings"] as? [String] ?? []):primary
        let excluded=Set(excludingWarnings.map{$0.trimmingCharacters(in:.whitespacesAndNewlines)})
        var seen=Set<String>()
        return values.compactMap{value in let text=value.trimmingCharacters(in:.whitespacesAndNewlines);return text.isEmpty || excluded.contains(text) || !seen.insert(text).inserted ? nil:text}
    }
    var body:some View {
        if (showSection && (!sectionTitle.isEmpty || !sectionRole.isEmpty)) || (showWarnings && !warnings.isEmpty) {
            VStack(alignment:.leading,spacing:6){
                if showSection && (!sectionTitle.isEmpty || !sectionRole.isEmpty) {
                    HStack(alignment:.firstTextBaseline,spacing:6){
                        if !sectionRole.isEmpty{Text(sectionRole).font(.system(size:10,weight:.medium)).padding(.horizontal,5).padding(.vertical,3).background(Ink.selected.opacity(0.6),in:RoundedRectangle(cornerRadius:4)).fixedSize()}
                        if !sectionTitle.isEmpty{Text(sectionTitle).font(.system(size:compact ? 10:11)).lineLimit(compact ? 1:2).help(sectionTitle)}
                    }.foregroundStyle(Ink.muted).accessibilityElement(children:.combine)
                }
                if showWarnings && !warnings.isEmpty {
                    DisclosureGroup(isExpanded:$expanded){
                        VStack(alignment:.leading,spacing:6){ForEach(Array(warnings.enumerated()),id:\.offset){_,warning in Text(warning).font(.system(size:compact ? 10:11)).textSelection(.enabled).fixedSize(horizontal:false,vertical:true).frame(maxWidth:.infinity,alignment:.leading)}}.padding(.top,4)
                    }label:{Label(warnings.count==1 ? "阅读提示":"阅读提示 · \(warnings.count) 项",systemImage:"exclamationmark.circle").font(.system(size:compact ? 10:11))}.foregroundStyle(.orange)
                }
            }.frame(maxWidth:.infinity,alignment:.leading)
        }
    }
}

// Only paths returned by literatureSource enter this view. It never writes PDF data.
struct LiteraturePDFPreview:NSViewRepresentable {
    struct Selection:Equatable {
        let page:Int
        let text:String
        var range:NSRange? = nil
        var pageText:String = ""
        var ranges:[NSRange] = []
        var raisedReferenceMarkers:[String] = []
        struct ReadingLine: Equatable {
            let windowPoint: CGPoint
            let viewportFraction: CGFloat
        }
        var readingLine: ReadingLine? = nil
        var physicalRanges:[NSRange] {ranges.isEmpty ? range.map{[$0]} ?? [] : ranges}

        /// PDFKit may split a drag into printed lines or multiple disjoint ranges.
        func covers(_ target:NSRange)->Bool {
            let source=pageText as NSString
            guard target.length>0,target.location>=0,NSMaxRange(target)<=source.length else{return false}
            var cursor=target.location
            func hasText(_ start:Int,_ end:Int)->Bool {
                guard end>start else{return false}
                return !source.substring(with:NSRange(location:start,length:end-start)).trimmingCharacters(in:.whitespacesAndNewlines).isEmpty
            }
            for span in physicalRanges.sorted(by:{$0.location<$1.location}) {
                let part=NSIntersectionRange(target,span)
                guard part.length>0 else{continue}
                if hasText(cursor,part.location) {return false}
                cursor=max(cursor,NSMaxRange(part))
            }
            return !hasText(cursor,NSMaxRange(target))
        }
    }
    struct Target:Equatable {
        struct Fragment:Equatable {let quote:String;let context:String;var heading=false}
        let id=UUID()
        let page:Int
        let quote:String
        let context:String
        var fromTranslation=false
        var fragments:[Fragment]?=nil
        var scrollPosition: TranslationScroll? = nil
        var anchor: PDFQuoteLocator.Anchor? = nil
    }
    let path:String
    var page:Int=1
    var quote:String=""
    var anchor:PDFQuoteLocator.Anchor?=nil
    var navigationSequence = 0
    var target:Target?=nil
    var openingPage:Int?=nil
    var viewportRefresh = 0
    var physicalViewportOnly = false
    var readingPair: PDFReadingPair?
    var onSelectionChanged:((Selection?)->Void)?=nil
    var onVisiblePageChanged:((Int)->Void)?=nil
    var onViewportChanged:((Viewport)->Void)?=nil
    final class Coordinator {var navigationSequence = 0;var viewportRefresh = 0;var path="";var page=1;var openingPage:Int?;var quote="";var located="";var anchor:PDFQuoteLocator.Anchor?;var token=UUID();var target:Target?;var applied:UUID?}
    final class PreviewView:NSView {
        let pdf=LiteratureReadingPDFView()
        let viewport=PDFReadingViewportObserver()
        let status=NSTextField(wrappingLabelWithString:"")
        var onSelectionChanged:((Selection?)->Void)?
        var onVisiblePageChanged:((Int)->Void)?
        var retryScrollAfterLayout: (() -> Void)?
        weak var readingPair: PDFReadingPair? {
            didSet {if oldValue !== readingPair {oldValue?.detach(.source,view:pdf)}}
        }
        private var selectionObserver:NSObjectProtocol?
        private var pageObserver:NSObjectProtocol?
        override init(frame:NSRect){
            super.init(frame:frame)
            pdf.reflowChanged={ [weak self] active in
                guard let self else{return}
                if active {
                    self.viewport.beginReflow()
                } else {
                    self.viewport.endReflow(keptSelection:self.pdf.hasVisibleReadingSelection)
                    DispatchQueue.main.async { [weak self] in
                        guard let self,!self.pdf.isKeepingPosition,self.viewport.publish == nil,
                              let doc=self.pdf.document,let page=self.pdf.visibleReadingPage else{return}
                        self.onVisiblePageChanged?(doc.index(for:page)+1)
                    }
                }
            }
            pdf.autoScales=true;pdf.displayMode = .singlePageContinuous;pdf.displaysPageBreaks=true;pdf.backgroundColor=NSColor.windowBackgroundColor
            status.alignment = .center;status.textColor = .secondaryLabelColor;status.font = .systemFont(ofSize:12)
            status.drawsBackground=true;status.backgroundColor = .windowBackgroundColor
            for child in [pdf,status] {child.translatesAutoresizingMaskIntoConstraints=false;addSubview(child)}
            NSLayoutConstraint.activate([
                pdf.leadingAnchor.constraint(equalTo:leadingAnchor),pdf.trailingAnchor.constraint(equalTo:trailingAnchor),
                pdf.topAnchor.constraint(equalTo:topAnchor),pdf.bottomAnchor.constraint(equalTo:bottomAnchor),
                status.centerXAnchor.constraint(equalTo:centerXAnchor),status.topAnchor.constraint(equalTo:topAnchor,constant:8),
                status.leadingAnchor.constraint(greaterThanOrEqualTo:leadingAnchor,constant:22),
                status.trailingAnchor.constraint(lessThanOrEqualTo:trailingAnchor,constant:-22)
            ])
            selectionObserver=NotificationCenter.default.addObserver(forName:.PDFViewSelectionChanged,object:pdf,queue:.main){[weak self] _ in
                DispatchQueue.main.async{[weak self] in
                    guard let self,let publish=self.onSelectionChanged else{return}
                    let quote = self.selectedQuote
                    if let quote {
                        if let line = quote.readingLine { self.viewport.rememberColumn(at: self.pdf.convert(line.windowPoint, from: nil).x) }
                        self.viewport.preserveReadingSelection()
                    }
                    publish(quote)
                }
            }
            pageObserver=NotificationCenter.default.addObserver(forName:.PDFViewPageChanged,object:pdf,queue:.main){[weak self] _ in
                DispatchQueue.main.async { [weak self] in
                    guard let self,!self.pdf.isKeepingPosition,let doc=self.pdf.document,let page=self.pdf.visibleReadingPage else{return}
                    if self.viewport.publish != nil {self.viewport.attach(to:self.pdf);self.viewport.schedule()}
                    else {self.onVisiblePageChanged?(doc.index(for:page)+1)}
                }
            }
        }
        override func layout(){
            super.layout()
            viewport.attach(to:pdf)
            readingPair?.attach(pdf,side:.source)
            retryScrollAfterLayout?()
        }
        required init?(coder:NSCoder){nil}
        deinit{if let selectionObserver{NotificationCenter.default.removeObserver(selectionObserver)};if let pageObserver{NotificationCenter.default.removeObserver(pageObserver)}}
        var selectedQuote:Selection? {
            guard let selection=pdf.currentSelection,let text=selection.string,
                  !text.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty,
                  selection.pages.count==1,let page=selection.pages.first,let document=pdf.document else{return nil}
            let index=document.index(for:page)
            guard (0..<document.pageCount).contains(index) else{return nil}
            let count=selection.numberOfTextRanges(on:page)
            guard count>0 else{return nil}
            let ranges=(0..<count).map{selection.range(at:$0,on:page)}.sorted{$0.location<$1.location}
            let range=ranges.dropFirst().reduce(ranges[0],NSUnionRange)
            let visible = pdf.paperViewport
            var readingLine: Selection.ReadingLine?
            if let first = selection.selectionsByLine().first, visible.height > 0 {
                let rect = pdf.convert(first.bounds(for: page), from: page)
                if visible.intersects(rect) {
                    let point = CGPoint(x: rect.midX, y: rect.midY)
                    let fromTop = pdf.isFlipped ? point.y - visible.minY : visible.maxY - point.y
                    readingLine = .init(windowPoint: pdf.convert(point, to: nil),
                                        viewportFraction: min(1, max(0, fromTop / visible.height)))
                }
            }
            let pageText=page.string ?? ""
            return Selection(page:index+1,text:text,range:range,pageText:pageText,ranges:ranges,
                raisedReferenceMarkers:Self.raisedReferences(on:page,text:pageText,ranges:ranges),readingLine:readingLine)
        }

        private static func raisedReferences(on page:PDFPage,text:String,ranges:[NSRange])->[String] {
            let source=text as NSString
            let pattern = #"(?<![\d+−–-])[0-9]{1,4}(?:[,−–-][0-9]{1,4})*(?![\d+−–-])"#
            guard let regex=try? NSRegularExpression(pattern:pattern) else{return []}
            var result:[String]=[]
            for range in ranges where range.location != NSNotFound && NSMaxRange(range)<=source.length {
                let remaining=min(18,source.length-NSMaxRange(range))
                let bounds=NSRange(location:range.location,length:range.length+remaining)
                for match in regex.matches(in:text,range:bounds) {
                    let token=match.range
                    guard token.location>0 else{continue}
                    if token.location>=NSMaxRange(range) {
                        let gap=NSRange(location:NSMaxRange(range),length:token.location-NSMaxRange(range))
                        guard source.substring(with:gap).trimmingCharacters(in:.whitespaces)=="" else{continue}
                    }
                    var preceding=token.location-1
                    while preceding>0 && token.location-preceding<8 &&
                        CharacterSet.whitespacesAndNewlines.contains(UnicodeScalar(source.character(at:preceding)) ?? "\u{fffd}") {
                        preceding-=1
                    }
                    let base=page.characterBounds(at:preceding)
                    let raised=page.characterBounds(at:token.location)
                    guard !base.isEmpty,!raised.isEmpty,raised.height<=base.height*0.92,
                          raised.midY>base.midY+0.8,raised.minX>=base.minX,raised.minX-base.maxX<5 else{continue}
                    let value=source.substring(with:token)
                    if !result.contains(value) {result.append(value)}
                }
            }
            return result
        }
        func message(_ value:String){status.stringValue=value;status.isHidden=value.isEmpty}
    }
    func makeCoordinator()->Coordinator{Coordinator()}
    func makeNSView(context:Context)->PreviewView{PreviewView(frame:.zero)}
    func updateNSView(_ view:PreviewView,context:Context){
        view.onSelectionChanged=onSelectionChanged;view.onVisiblePageChanged=onVisiblePageChanged
        view.readingPair=readingPair
        readingPair?.attach(view.pdf, side:.source)
        view.viewport.physicalOnly=physicalViewportOnly
        view.viewport.publish=onViewportChanged
        view.viewport.attach(to:view.pdf)
        let coordinator=context.coordinator
        if coordinator.viewportRefresh != viewportRefresh {
            coordinator.viewportRefresh=viewportRefresh
            view.viewport.refreshFromPDF()
        }
        if coordinator.navigationSequence != navigationSequence {
            coordinator.navigationSequence=navigationSequence;coordinator.located=""
        }
        if coordinator.anchor != anchor { coordinator.anchor=anchor;coordinator.located="" }
        coordinator.page=max(1,page);coordinator.openingPage=openingPage;coordinator.quote=quote;coordinator.target=target
        if coordinator.path != path {
            coordinator.path=path;let token=UUID();coordinator.token=token;view.pdf.finishReflow();view.viewport.detach();view.pdf.document=nil
            guard !path.isEmpty else{view.message("没有可预览的 PDF。");return}
            view.message("正在读取 PDF…")
            let url=URL(fileURLWithPath:path)
            DispatchQueue.global(qos:.userInitiated).async{[weak view] in
                let document=PDFDocument(url:url)
                DispatchQueue.main.async{[weak view] in
                    guard coordinator.token==token,let view else{return}
                    guard let document else{view.message("PDF 无法预览，可通过“打开原文”检查文件。");return}
                    guard !document.isLocked else{view.message("PDF 已加密，请提供可以读取的副本。");return}
                    guard document.pageCount>0 else{view.message("PDF 没有可显示的页面。");return}
                    view.pdf.document=document;coordinator.applied=nil;view.message("")
                    Self.locate(view,coordinator,opening:true);Self.applyTarget(view,coordinator)
                    view.viewport.attach(to:view.pdf)
                    view.readingPair?.attach(view.pdf,side:.source)
                    view.readingPair?.align()
                }
            }
        } else {
            if coordinator.located != "\(page)|\(quote)" {Self.locate(view,coordinator)}
            Self.applyTarget(view,coordinator)
        }
    }
    static func applyTarget(_ view:PreviewView,_ coordinator:Coordinator) {
        view.retryScrollAfterLayout = nil
        guard coordinator.applied != coordinator.target?.id, let doc=view.pdf.document else{return}
        if let target = coordinator.target, let position = target.scrollPosition {
            guard target.page > 0, target.page <= doc.pageCount, let page = doc.page(at:target.page-1) else{return}
            view.pdf.finishReflow()
            view.viewport.attach(to:view.pdf)
            if view.pdf.scrollTranslation(position, on:page, positionedAt: view.viewport.rememberColumn(at:)) {
                coordinator.applied = target.id
                view.viewport.preserveReadingSelection()
            } else {
                view.retryScrollAfterLayout = { [weak view, weak coordinator] in
                    guard let view, let coordinator else{return}
                    Self.applyTarget(view, coordinator)
                }
            }
            return
        }
        coordinator.applied=coordinator.target?.id
        view.viewport.resumeFollowing()
        view.pdf.highlightedSelections=[];view.message("")
        guard let target=coordinator.target,let page=doc.page(at:target.page-1) else{return}
        view.pdf.finishReflow()
        defer {if target.fromTranslation {view.viewport.preserveReadingSelection()}}
        if view.pdf.currentSelection != nil {view.pdf.clearSelection()}
        let parts:[PDFSelection]
        if let fragments=target.fragments {
            guard !fragments.isEmpty else{return}
            parts=fragments.compactMap { fragment in
                guard let match=PDFQuoteLocator.readerMatch(page:page,quote:fragment.quote,context:fragment.context,heading:fragment.heading),!match.isPartial else{return nil}
                return match.selection
            }
        } else if let match=target.anchor?.match(page:page,quote:target.quote)
                    ?? PDFQuoteLocator.readerMatch(page:page,quote:target.quote,context:target.context) {
            parts=[match.selection]
            if match.isPartial {view.message("已标出可核对的上下文。")}
        } else {parts=[]}
        guard let first=parts.first else {
            view.pdf.go(to:page);view.message("已到原页，未能唯一定位这段文字。");return
        }
        for part in parts {part.color=NSColor.systemYellow.withAlphaComponent(0.52)}
        view.pdf.highlightedSelections=parts
        let bounds=view.pdf.convert(first.bounds(for:page),from:page)
        if !(target.fromTranslation && view.readingPair != nil),
           !view.pdf.paperViewport.insetBy(dx:4,dy:4).contains(bounds) {view.pdf.go(to:first.selectionsByLine().first ?? first)}
    }
    static func locate(_ view:PreviewView,_ coordinator:Coordinator,opening:Bool=false){
        guard let doc=view.pdf.document else{return}
        view.pdf.finishReflow()
        view.viewport.resumeFollowing()
        if view.pdf.currentSelection != nil {view.pdf.clearSelection()}
        coordinator.located="\(coordinator.page)|\(coordinator.quote)";view.pdf.highlightedSelections=[];view.message("")
        let pageNumber = opening && coordinator.quote.isEmpty ? (coordinator.openingPage ?? coordinator.page) : coordinator.page
        guard let page=doc.page(at:max(1,pageNumber)-1) else {
            view.message("引用的 PDF 页码超出文件范围，无法定位。");return
        }
        view.pdf.go(to:page)
        guard !coordinator.quote.isEmpty else{return}
        if let match=coordinator.anchor?.match(page:page,quote:coordinator.quote) ?? PDFQuoteLocator.match(page:page,quote:coordinator.quote) {
            let selection=match.selection
            selection.color=NSColor.systemYellow.withAlphaComponent(0.48)
            view.pdf.highlightedSelections=[selection]
            view.pdf.go(to:selection.selectionsByLine().first ?? selection)
            if match.isPartial {view.message("已标出该页能核对的文字，部分片段未能定位。")}
        }else{view.message("已跳到引用页，未找到可唯一定位的原文。")}
    }
    static func dismantleNSView(_ view:PreviewView,coordinator:Coordinator){
        coordinator.token=UUID()
        view.retryScrollAfterLayout=nil
        view.readingPair=nil
        view.pdf.reflowChanged=nil;view.pdf.finishReflow();view.viewport.publish=nil;view.viewport.detach()
        view.onSelectionChanged=nil;view.onVisiblePageChanged=nil;view.pdf.document=nil
    }
}

@MainActor private struct LiteratureSourceImportPage:View {
    @EnvironmentObject var m:WorkspaceModel
    @Environment(\.dismiss) private var dismiss
    let kind:String
    let projectID:String
    let projectName:String
    var onImported:([String:Any])->Void
    @StateObject private var filePicker=NativeFilePicker()
    @State private var path=""
    @State private var risFile:URL?
    @State private var attachmentsFolder:URL?
    @State private var preview:[String:Any]=[:]
    @State private var selected:Set<String>=[]
    @State private var collectionSearch=""
    @State private var includeChildren=true
    @State private var items:[[String:Any]]=[]
    @State private var total=0
    @State private var busy=false
    @State private var loadingItems=false
    @State private var error:String?
    @State private var warnings:[String]=[]
    @State private var itemsTask:Task<Void,Never>?
    @State private var active=true
    @State private var rememberZotero=false
    @State private var savedZotero=false
    @State private var storeGrant:URL?
    @State private var localZotero:URL?
    @State private var collectionName=""
    @State private var createdProject=""
    private var zotero:Bool{kind=="zotero"}
    private var scopedZotero:Bool{zotero && StoreConfiguration.enabled}
    private var sourceID:String{preview.string("sourceId")}
    var body:some View {
        VStack(alignment:.leading,spacing:14){
            HStack(alignment:.top){
                VStack(alignment:.leading,spacing:5) {
                    Text(zotero ? "导入 Zotero 集合":"导入 EndNote / RIS").font(.system(size:19,weight:.semibold))
                    if !projectName.isEmpty {Text("添加到文献集合："+projectName).foregroundStyle(Ink.muted).lineLimit(1)}
                }
                Spacer()
                Button("取消"){dismiss()}.disabled(busy)
            }
            if preview.isEmpty && (localZotero == nil || !zotero) {
                Text(zotero ? "选择包含 zotero.sqlite 的目录。" : "请选择 RIS 文件，或 EndNote 导出的 RefMan（RIS）文本。").font(.system(size:11)).foregroundStyle(Ink.muted)
            }
            HStack{
                if let localZotero {
                    Button("本机 Zotero"){path=localZotero.path;refreshPreview()}
                        .buttonStyle(StudioButton(primary:true))
                        .help("读取本机 Zotero 的集合，勾选后才导入")
                }
                Button(scopedZotero ? "选择 Zotero 数据目录…" : zotero ? (localZotero == nil ? "选择 Zotero 文件夹或数据库…":"选择其他位置…"):"选择题录…"){chooseSource()}.buttonStyle(StudioButton())
                Text(path.isEmpty ? (localZotero == nil ? "尚未选择来源":"已找到本机文库"):URL(fileURLWithPath:path).lastPathComponent).font(.system(size:11)).foregroundStyle(Ink.muted).lineLimit(1).truncationMode(.middle)
                Spacer()
            }.disabled(busy)
            if scopedZotero {
                HStack{
                    Toggle("记住此目录的只读权限",isOn:$rememberZotero).toggleStyle(.checkbox)
                    Spacer()
                    if savedZotero {
                        Button("使用已授权目录"){refreshScopedZotero(nil)}
                        Button("忘记权限"){forgetZotero()}
                    }
                }.font(.system(size:11)).disabled(busy)
            }
            if !scopedZotero || storeGrant != nil {
                HStack {
                    Button(zotero ? "关联 PDF 的基准文件夹…" : "PDF 附件文件夹…"){chooseAttachments()}.buttonStyle(.plain)
                    let detected=preview.string("linkedFilesRoot")
                    Text(attachmentsFolder?.lastPathComponent ?? (detected.isEmpty ? "可选" : URL(fileURLWithPath:detected).lastPathComponent))
                        .foregroundStyle(Ink.muted).lineLimit(1)
                    if attachmentsFolder != nil {Button("清除"){setAttachments(nil)}.buttonStyle(.plain)}
                    Spacer()
                }.font(.system(size:11)).disabled(busy)
            }
            if let error{Text(error).font(.system(size:11)).foregroundStyle(.orange).textSelection(.enabled).lineLimit(4)}
            if busy && preview.isEmpty{ProgressView("正在读取所选来源…").frame(maxWidth:.infinity,maxHeight:.infinity)}
            else if preview.isEmpty{VStack(spacing:10){Image(systemName:"books.vertical").font(.system(size:30,weight:.ultraLight));Text("只读来源，不修改原文库或原PDF。").font(.system(size:12))}.foregroundStyle(Ink.muted).frame(maxWidth:.infinity,maxHeight:.infinity)}
            else {
                HStack(alignment:.top,spacing:0){
                    if zotero {
                        VStack(alignment:.leading,spacing:8){
                            TextField("搜索 Zotero 集合",text:$collectionSearch)
                                .textFieldStyle(.roundedBorder).accessibilityLabel("搜索 Zotero 集合")
                            ScrollView{CollectionOutline(collections:preview.objects("collections"),search:collectionSearch,selected:$selected,includeChildren:includeChildren,changed:refreshItems).disabled(busy)}
                            Toggle("包含子集合",isOn:$includeChildren).toggleStyle(.checkbox).font(.system(size:11)).onChange(of:includeChildren){_,_ in refreshItems()}.disabled(busy)
                        }.padding(12).frame(width:215)
                        Divider()
                    }
                    previewItems
                }.background(Ink.canvas,in:RoundedRectangle(cornerRadius:10)).overlay(RoundedRectangle(cornerRadius:10).stroke(Ink.line)).frame(maxHeight:.infinity)
            }
            if !warnings.isEmpty{Text(warnings.prefix(3).joined(separator:"\n")).font(.system(size:10)).foregroundStyle(.orange).lineLimit(4)}
            HStack {
                if projectID.isEmpty && total>0 {
                    TextField(L("集合名称"),text:$collectionName).textFieldStyle(.roundedBorder)
                        .frame(maxWidth:300).disabled(busy || !createdProject.isEmpty)
                        .accessibilityIdentifier("literature.collection-name")
                }
                Spacer()
                if busy {ProgressView().controlSize(.small)}
                Button(total>0 ? "导入 \(total) 条文献":"导入文献") {startImport()}
                    .buttonStyle(StudioButton(primary:true))
                    .disabled(sourceID.isEmpty || selected.isEmpty || total==0 || busy || loadingItems ||
                              (projectID.isEmpty && collectionName.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty))
            }
        }.padding(22).frame(maxWidth:.infinity,maxHeight:.infinity,alignment:.topLeading).background(Ink.surface).foregroundStyle(Ink.text).font(.system(size:12))
        .interactiveDismissDisabled(busy)
        .onAppear{
            if scopedZotero,let root=m.dataRoot {savedZotero=StoreZoteroAccess.hasBookmark(root:root)}
            else if zotero {
                let directory=FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Zotero",isDirectory:true)
                if FileManager.default.fileExists(atPath:directory.appendingPathComponent("zotero.sqlite").path){localZotero=directory}
            }
        }
        .onDisappear{filePicker.cancel();active=false;itemsTask?.cancel();let id=sourceID;if !id.isEmpty{Task{_ = try? await m.call("librarySourceClose",["sourceId":id])}}}
    }
    private var previewItems: some View {
        VStack(alignment:.leading,spacing:8) {
            if loadingItems {ProgressView("正在读取题录…").controlSize(.small)}
            else if selected.isEmpty {Text("勾选集合后预览条目").font(.system(size:12,weight:.medium))}
            ScrollView {
                LazyVStack(alignment:.leading,spacing:10) {
                    ForEach(items.indices,id:\.self) { index in
                        let item=items[index],count=item.int("pdfCount")
                        VStack(alignment:.leading,spacing:4){
                            Text(item.string("title","未命名文献")).font(.system(size:12)).lineLimit(2)
                            if count>0 {
                                Text(StoreConfiguration.enabled ? "\(count) 个 PDF 附件引用" : "含 \(count) 份 PDF")
                                    .font(.system(size:10)).foregroundStyle(Ink.muted)
                            } else if item.string("status")=="missing" {
                                Text("附件缺失").font(.system(size:10)).foregroundStyle(.orange)
                            } else {
                                Text("仅题录").font(.system(size:10)).foregroundStyle(Ink.muted)
                            }
                        }.frame(maxWidth:.infinity,alignment:.leading)
                        Divider()
                    }
                    if total>items.count {
                        Text("显示前 \(items.count) 条，共 \(total) 条。").font(.system(size:10)).foregroundStyle(Ink.muted)
                    }
                }
            }
        }.padding(12).frame(maxWidth:.infinity,alignment:.leading)
    }
    private func chooseSource(){
        filePicker.choose(configure:{panel in
            panel.title=zotero ? "选择 Zotero 数据来源":"选择 RIS 或 TXT 题录"
            panel.canChooseDirectories=zotero
            panel.canChooseFiles = !scopedZotero
            panel.allowsMultipleSelection=false
            // RIS type declarations vary with the installed reference managers.
            // Check the suffix after selection and validate the contents in the parser.
            if let localZotero {panel.directoryURL=localZotero}
        }){urls in
            guard let url=urls.first else{return}
            if scopedZotero {refreshScopedZotero(url)}
            else {
                if !zotero {
                    guard ["ris","txt"].contains(url.pathExtension.lowercased()) else {
                        error="请选择 .ris 或以 RefMan（RIS）样式导出的 .txt 文件。"
                        return
                    }
                    risFile=url
                }
                path=url.path;refreshPreview()
            }
        }
    }
    private func forgetZotero(){
        guard let root=m.dataRoot else{return}
        do {try StoreZoteroAccess.forget(root:root);savedZotero=false;rememberZotero=false}
        catch {self.error=error.localizedDescription}
    }
    private func refreshScopedZotero(_ source:URL?,keepSelection:Bool=false){
        guard !busy,let root=m.dataRoot else{return}
        let remember=source != nil && rememberZotero && !keepSelection
        busy=true;error=nil;itemsTask?.cancel()
        let old=sourceID,previous=keepSelection ? selected : []
        preview=[:];selected=[];items=[];warnings=[];total=0;storeGrant=nil
        Task {
            defer {busy=false;savedZotero=StoreZoteroAccess.hasBookmark(root:root)}
            do {
                if !old.isEmpty {_ = try? await m.call("librarySourceClose",["sourceId":old])}
                let capture=try await Task.detached(priority:.userInitiated){
                    try StoreZoteroAccess.capture(root:root,selected:source,remember:remember)
                }.value
                defer {try? FileManager.default.removeItem(at:capture.directory)}
                var args:[String:Any]=["kind":"zotero","path":capture.source.path,"sourceNamespace":capture.namespace]
                if let attachmentsFolder {args["linkedFilesRoot"]=attachmentsFolder.path}
                let value=try await m.call("librarySourcePreview",args)
                guard active else{_ = try? await m.call("librarySourceClose",["sourceId":value.string("sourceId")]);return}
                storeGrant=capture.grant;path=capture.grant.path;preview=value
                warnings=value["warnings"] as? [String] ?? []
                selected=previous.intersection(value.objects("collections").map{$0.string("id")})
                if !selected.isEmpty {refreshItems()}
            }catch{self.error=error.localizedDescription}
        }
    }
    private func chooseAttachments(){
        filePicker.choose(configure:{panel in
            panel.title=zotero ? "选择关联 PDF 的基准文件夹":"选择 PDF 附件文件夹"
            panel.canChooseFiles=false;panel.canChooseDirectories=true
        }){urls in
            if let url=urls.first {setAttachments(url)}
        }
    }
    private func setAttachments(_ folder:URL?) {
        attachmentsFolder=folder
        if scopedZotero,let grant=storeGrant {refreshScopedZotero(grant,keepSelection:true)}
        else {refreshPreview(keepSelection:true)}
    }
    private func refreshPreview(keepSelection:Bool=false){
        guard !path.isEmpty,!busy else{return}
        busy=true;error=nil;itemsTask?.cancel()
        let old=sourceID, previous=keepSelection ? selected : []
        if !keepSelection {collectionSearch=""}
        preview=[:];selected=[];items=[];total=0;warnings=[]
        Task {
            defer {busy=false}
            do {
                if !old.isEmpty {_ = try? await m.call("librarySourceClose",["sourceId":old])}
                var args:[String:Any]=["kind":kind,"path":path]
                var capture:StoreSelectedInputs.Copy?
                defer {capture?.release()}
                if StoreConfiguration.enabled,let risFile,let root=m.dataRoot {
                    let file=try await Task.detached {
                        try StoreSelectedInputs.file(risFile,root:root,maxBytes:StoreSelectedInputs.risBytes)
                    }.value
                    capture=file
                    args["path"]=file.url.path
                    args["sourceNamespace"]=StoreZoteroAccess.sourceNamespace(risFile)
                }
                if let attachmentsFolder {args[zotero ? "linkedFilesRoot":"attachmentsRoot"]=attachmentsFolder.path}
                let value=try await m.call("librarySourcePreview",args)
                guard active else {
                    _ = try? await m.call("librarySourceClose",["sourceId":value.string("sourceId")])
                    return
                }
                preview=value;warnings=value["warnings"] as? [String] ?? []
                selected=zotero ? previous.intersection(value.objects("collections").map{$0.string("id")}) : ["ris:export"]
                if !selected.isEmpty {refreshItems()}
            } catch {self.error=error.localizedDescription}
        }
    }
    private func refreshItems(){itemsTask?.cancel();items=[];total=0;guard !sourceID.isEmpty,!selected.isEmpty else{loadingItems=false;return};let id=sourceID,collections=selected.sorted(),recursive=includeChildren;loadingItems=true;itemsTask=Task{try? await Task.sleep(nanoseconds:180_000_000);guard !Task.isCancelled else{return};do{let value=try await m.call("librarySourceItems",["sourceId":id,"collectionIds":collections,"includeChildren":recursive,"offset":0,"limit":200]);guard !Task.isCancelled,sourceID==id,selected.sorted()==collections,includeChildren==recursive else{return};items=value.objects("items");total=value.int("total");warnings=(preview["warnings"] as? [String] ?? [])+(value["warnings"] as? [String] ?? [])}catch{if !Task.isCancelled{self.error=error.localizedDescription}};if !Task.isCancelled{loadingItems=false}}}
    private func startImport(){
        guard !busy,!selected.isEmpty else{return}
        busy=true;error=nil
        let id=sourceID,collections=selected.sorted()
        Task {
            defer {busy=false}
            do {
                var args:[String:Any]=["sourceId":id,"collectionIds":collections,"includeChildren":includeChildren]
                let isZotero=zotero
                let grant=isZotero ? storeGrant : attachmentsFolder
                if StoreConfiguration.enabled,let grant,let root=m.dataRoot {
                    let plan=try await m.call("librarySourceAttachmentPlan",args)
                    let planned=plan.objects("items")
                    func attachments(linked:Bool) -> [StoreZoteroAccess.Attachment] {
                        planned.compactMap { row in
                            guard (row.string("scope") == "linked") == linked,
                                  let parts=row["parts"] as? [String] else{return nil}
                            return StoreZoteroAccess.Attachment(ref:row.string("ref"),parts:parts)
                        }
                    }
                    let primary=attachments(linked:false),linked=attachments(linked:true),secondary=attachmentsFolder
                    let staged=try await Task.detached(priority:.userInitiated){
                        let stored=try StoreZoteroAccess.stageAttachments(primary,from:grant,root:root,zotero:isZotero)
                        guard let secondary,!linked.isEmpty else{return stored}
                        return stored + (try StoreZoteroAccess.stageAttachments(linked,from:secondary,root:root,zotero:false))
                    }.value
                    args["stagedAttachments"]=staged.map{["ref":$0.ref,"path":$0.path]}
                }
                var target=projectID.isEmpty ? createdProject : projectID
                if target.isEmpty {
                    let name=collectionName.trimmingCharacters(in:.whitespacesAndNewlines)
                    guard !name.isEmpty else {return}
                    let value=try await m.call("literatureProjectCreate",["name":name])
                    target=value.object("project").string("id")
                    guard !target.isEmpty else {throw WorkflowInputError("未收到新集合编号，请刷新文献库。")}
                    createdProject=target
                }
                args["projectId"]=target
                let value=try await m.call("librarySourceImport",args)
                onImported(value);_ = try? await m.call("librarySourceClose",["sourceId":id]);preview=[:];dismiss()
            }catch{self.error=error.localizedDescription}
        }
    }
}
