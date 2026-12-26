import AppKit
import QuickLook
import SwiftUI
import UniformTypeIdentifiers

private extension Entry {
    var rawGraphRowID: String { raw.string("graphRowId", id) }
}

// All three research pages use the same width and compact sidebar policy.
// The main pane stays mounted when navigation opens, preserving editing state.
struct ResearchBrowser<Sidebar:View, Detail:View>:View {
    @EnvironmentObject private var model:WorkspaceModel
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @AppStorage("researchDirectoryWidth") private var preferredWidth = SidebarSizing.defaultWidth
    @State private var drawerVisible = false
    let sidebar: (@escaping () -> Void) -> Sidebar
    let detail: (Bool, CGFloat) -> Detail

    var body:some View {
        GeometryReader { geometry in
            let width = geometry.size.width
            let compact = width < 760 || (model.section == .database && model.sidebarVisible)
            let split = !compact
            let drawer = compact && drawerVisible
            let rail = SidebarSizing.width(preferredWidth, in:width)
            let paneWidth = split ? width - rail - SidebarSizing.dividerWidth : width
            ZStack(alignment:.leading) {
                HStack(spacing:0) {
                    if split {
                        sidebar({}).frame(width:rail)
                        SidebarResizeHandle(width:$preferredWidth,availableWidth:width)
                            .frame(width:SidebarSizing.dividerWidth)
                    }
                    detail(split,paneWidth)
                        .frame(maxWidth:.infinity,maxHeight:.infinity,alignment:.topLeading)
                }
                .allowsHitTesting(!drawer).accessibilityHidden(drawer)
                if drawer {
                    Color.black.opacity(0.16).contentShape(Rectangle()).onTapGesture { drawerVisible=false }
                        .accessibilityHidden(true)
                    VStack(spacing:0) {
                        sidebar({drawerVisible=false})
                        Button { drawerVisible=false } label: {
                            Label(L("收起侧栏"),systemImage:"sidebar.left").font(.callout)
                                .frame(maxWidth:.infinity,alignment:.leading).padding(16).contentShape(Rectangle())
                        }.buttonStyle(.plain).foregroundStyle(Ink.muted)
                    }
                    .frame(width:min(284,width*0.8)).frame(maxHeight:.infinity)
                    .background(Ink.sidebar).onExitCommand{drawerVisible=false}
                    .transition(reduceMotion ? .identity:.move(edge:.leading))
                }
            }
            .frame(maxWidth:.infinity,maxHeight:.infinity,alignment:.leading)
            .background(Ink.sidebar)
            .animation(reduceMotion ? nil:.easeOut(duration:0.16),value:drawer)
            .onChange(of:compact){_,_ in drawerVisible=false}
            .onReceive(NotificationCenter.default.publisher(for:Notification.Name("NexoToggleResearchSidebar"))) { _ in
                if compact {drawerVisible.toggle()}
            }
        }
    }
}

struct ResearchProjectHub: View {
    @EnvironmentObject private var model: WorkspaceModel
    @ObservedObject var n: NotebookModel
    @StateObject private var picker = NativeFilePicker()
    @State private var datasets: [Entry] = []
    @State private var folders:[Entry]=[]
    @State private var expandedFolders=Set<String>()
    @State private var sourceListings:[String:[String:Any]]=[:]
    @State private var loadingSources=Set<String>()
    @State private var selectedEdge:GraphLink?
    private struct GraphLink:Hashable {var record:String;var target:String}
    @State private var loadedProject = ""
    @State private var reconnectSource = ""
    @State private var databaseIssue = ""
    @State private var databaseRequest = UUID()
    @State private var selected = ""
    @State private var linkStart = ""
    @State private var dragLocation: CGPoint?
    @State private var suggestions: [[String: Any]] = []
    @State private var openForEditing=false
    @State private var editingRecord: Entry?
    @State private var previewingDataset: Entry?
    @State private var reviewImport: DatabaseImportRequest?
    @State private var pendingAnalysis: DatabaseAnalysisRequest?
    @State private var showingTrash = false
    @State private var sourcePreview: URL?
    @State private var stagedPreview: URL?
    @State private var previewRequest = UUID()
    @State private var recordAnchor: String?
    @State private var recordName = ""
    @FocusState private var recordNameFocused: Bool
    @State private var newName = ""
    @FocusState private var nameFocused: Bool
    @State private var naming = false
    @State private var loadingProjects = true
    @State private var busy = false
    @State private var issue = ""
    @State private var notice = ""

    private var project: String { n.projectID }
    private var records: [Entry] {
        let entries = n.records.filter { item in
            let fields = item.raw.object("payload")
            return ["experiment", "operation", "test"].contains(item.kind) && fields.string("status") != "archived"
        }
        let ids = Set(entries.map(\.id))
        let children = Dictionary(grouping: entries.reversed()) { item in
            item.raw.object("payload").string("databaseAfterRecordId")
        }
        var ordered: [Entry] = []
        var visited = Set<String>()
        func append(_ entry: Entry) {
            var pending = [entry]
            while let next = pending.popLast() {
                guard visited.insert(next.id).inserted else {continue}
                ordered.append(next)
                pending.append(contentsOf: (children[next.id] ?? []).reversed())
            }
        }
        for entry in entries where !ids.contains(entry.raw.object("payload").string("databaseAfterRecordId")) {
            append(entry)
        }
        for entry in entries where !visited.contains(entry.id) { append(entry) }
        return ordered
    }
    private var currentDatasets: [Entry] { loadedProject == project ? datasets : [] }
    private var projectFolders:[Entry] {
        let sources=model.folderProjects.first(where:{$0.id==project})?.raw.objects("folders") ?? []
        let sourcesByFolder=Dictionary(sources.map{($0.string("dataFolderId"),$0)},uniquingKeysWith:{first,_ in first})
        let archived=Set(folders.map(\.id))
        return folders.map { entry in
            var folder=entry
            folder.raw["sourceFolderId"]=sourcesByFolder[entry.id]?.string("id")
            return folder
        } + sources.filter{!archived.contains($0.string("dataFolderId"))}.map {
            Entry(raw:["id":$0.string("dataFolderId"),"title":$0.string("name"),"kind":"data_folder","sourceFolderId":$0.string("id")])
        }
    }
    private var graphTargets:[Entry] {
        guard loadedProject==project else {return []}
        let members=Set(folders.flatMap{$0.raw.objects("members").map{$0.string("id")}})
        let byID=Dictionary(uniqueKeysWithValues:currentDatasets.map{($0.id,$0)})
        var rows:[Entry]=[]
        for folder in projectFolders {
            rows.append(folder)
            if expandedFolders.contains(folder.id) {
                let imported=folder.raw.objects("members")
                var children:[Entry]=[]
                for member in imported {
                    let id=member.string("id")
                    if var data=byID[id] {
                        let relative=member.string("relative",data.title)
                        data.raw["relative"]=relative
                        data.raw["graphRowId"]=folder.id+"/member/"+relative
                        children.append(data)
                    }
                }
                let relativePaths=Set(imported.map{$0.string("relative")})
                let source=folder.raw.string("sourceFolderId")
                if let listing=sourceListings[source] {
                    for file in listing.objects("files") where !relativePaths.contains(file.string("path")) {
                        let relative=file.string("path")
                        children.append(Entry(raw:["id":folder.id+"/source/"+relative,"title":relative,"kind":"source_file",
                                               "sourceFolderId":source,"relative":relative]))
                    }
                    rows += folderRows(children, under: folder)
                    if let offset=listing["nextOffset"] as? Int {
                        rows.append(Entry(raw:["id":folder.id+"/more","title":L("加载更多"),"kind":"source_more",
                                               "sourceFolderId":source,"offset":offset,"folderDepth":1,"parentRow":folder.id]))
                    }
                } else {
                    rows += folderRows(children, under: folder)
                }
            }
        }
        return rows + currentDatasets.filter{!members.contains($0.id)}
    }

    private func folderRows(_ files: [Entry], under folder: Entry) -> [Entry] {
        let root = folder.id
        var children: [String: [Entry]] = [:]
        for var file in files {
            let path = file.raw.string("relative").split(separator: "/").map(String.init)
            guard let name = path.last else { continue }
            var parent = root
            for (depth, directory) in path.dropLast().enumerated() {
                let id = parent + "/directory/" + directory
                if children[id] == nil {
                    children[id] = []
                    children[parent, default: []].append(Entry(raw:[
                        "id":id,"kind":"nested_folder","title":directory,"parentRow":parent,"folderDepth":depth+1
                    ]))
                }
                parent = id
            }
            file.raw["title"] = name
            file.raw["folderPath"] = ([folder.title] + path.dropLast()).joined(separator: " / ")
            file.raw["parentRow"] = parent
            file.raw["folderDepth"] = path.count
            children[parent, default: []].append(file)
        }
        func visible(_ parent: String) -> [Entry] {
            (children[parent] ?? []).sorted {
                let a = $0.kind == "nested_folder", b = $1.kind == "nested_folder"
                return a == b ? $0.title.localizedStandardCompare($1.title) == .orderedAscending : a
            }.flatMap { child in
                expandedFolders.contains(child.id) ? [child] + visible(child.id) : [child]
            }
        }
        return visible(root)
    }
    private var title: String {
        n.projects.first { $0.id == project }?.raw.object("payload").string("name") ?? L("数据库")
    }
    private var chosenRecord: Entry? { records.first { $0.id == selected } }
    private var busyNow: Bool { busy || n.busy }
    private var origin: ResearchLocation? { project.isEmpty ? nil : .project(project) }


    var body: some View {
        NavigationStack { workspaceContent }
            .background(Ink.sidebar)
            .foregroundStyle(Ink.text).accessibilityIdentifier("research.project-hub")
            .preference(key: ResearchLocationKey.self, value: origin)
            .task {
                defer { loadingProjects = false }
                do { try await n.load();try await model.refreshResearchProjects() } catch { issue = error.localizedDescription }
            }
            .task(id: project) {
                previewRequest=UUID();sourcePreview=nil
                recordAnchor=nil;expandedFolders=[];selectedEdge=nil;sourceListings=[:];loadingSources=[];reconnectSource="";loadedProject="";databaseIssue=""
                selected = ""; linkStart = ""; dragLocation = nil; suggestions = []; issue = ""; notice = ""
                await reload()
            }
    }

    private var workspaceContent: some View {
        ResearchBrowser(sidebar:{ dismiss in sidebar(dismiss:dismiss) },
                        detail:{ split,_ in databaseCanvas(split:split) })
        .dropDestination(for:URL.self) { urls, _ in
            let target=project
            guard !busyNow,!target.isEmpty,!urls.isEmpty,urls.allSatisfy(\.isFileURL) else {return false}
            perform {try await importFiles(urls,project:target)}
            return true
        }
        .overlay {
            if let request=reviewImport {
                DatabaseImportReview(n:n,request:request,cancelInline:{reviewImport=nil}) { target,completed,summary in
                    reviewImport=nil
                    perform {
                        try await n.load()
                        if target==project {
                            await reload()
                            if let last=completed.last {selected=datasets.first(where:{$0.id==last.datasetID})?.rawGraphRowID ?? ""}
                            notice=summary
                        }
                    }
                }.id(request.id).frame(maxWidth:.infinity,maxHeight:.infinity).background(Ink.surface)
            }
        }
        .onChange(of:project) { _,_ in reviewImport=nil }
        .quickLookPreview($sourcePreview)
        .onChange(of: sourcePreview) { _, url in
            if url == nil { discardPreview(stagedPreview); stagedPreview = nil }
        }
        .onDisappear {
            picker.cancel();previewRequest=UUID();sourcePreview=nil
            discardPreview(stagedPreview);stagedPreview=nil
        }
        .sheet(item: $editingRecord, onDismiss: refreshRecords) { item in
            ResearchRecordEditor(record:item,editing:openForEditing,caller:n.call) { session in
                editingRecord=nil
                model.acceptPreparedProjectChat(session)
            }
        }
        .sheet(item: $previewingDataset) { item in
            DraftDatasetSourceSheet(projectID: project, reference: item.raw, reparsed:{ id in
                let target=project
                previewingDataset=nil
                perform {
                    await reload()
                    guard target==project, let row=datasets.first(where:{$0.id==id}) else {return}
                    selected=row.rawGraphRowID
                    notice="已打开独立解析。原数据、历史关联和聊天保留。"
                    previewingDataset=row
                }
            }) {
                previewingDataset = nil
                analyze(item, data: true)
            }
                .frame(width: 660, height: 520)
        }
        .workspacePage(item: $pendingAnalysis) { request in
            DatabaseContextReview(n: n, request: request) { session in
                pendingAnalysis = nil
                model.acceptPreparedProjectChat(session)
            }
        }
        .workspacePage(isPresented:$showingTrash) {NotebookTrashView(n:n)}
        .onChange(of:showingTrash) {_,visible in if !visible {Task{await reload()}}}
        .onExitCommand {
            if recordAnchor != nil && !busyNow { cancelRecordName() }
        }
    }

    private func refreshRecords() {
        Task {
            do {
                try await n.load()
                if let item=n.records.first(where:{$0.id==n.selectedID}), !n.dirty, !n.busy {n.accept(item.raw)}
            } catch {issue=error.localizedDescription}
        }
    }

    private func databaseCanvas(split:Bool) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            if !project.isEmpty { header }
            if naming {
                HStack {
                    TextField(L("新数据库名称"),text:$newName).textFieldStyle(.roundedBorder)
                        .focused($nameFocused).onAppear { nameFocused = true }.onSubmit { createProject() }
                    Button(L("取消")){naming=false}
                    Button(L("创建")){createProject()}.disabled(newName.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty)
                }.padding(12).disabled(busyNow)
            }
            if naming || !project.isEmpty { Divider() }
            if !issue.isEmpty || !n.issue.isEmpty {
                Label(issue.isEmpty ? n.issue : issue, systemImage: "exclamationmark.circle")
                    .font(.caption).foregroundStyle(.orange).textSelection(.enabled).padding(12)
            }
            if !reconnectSource.isEmpty {
                HStack {
                    Button("重新连接文件夹…") { reconnectFolder(reconnectSource) }
                        .accessibilityIdentifier("research.folder.reconnect")
                    Button("重试") { loadSource(reconnectSource,offset:0) }
                    Text("选择原文件夹当前所在的位置，保留聊天和记录。").font(.caption)
                }.padding(8)
            }
            if !notice.isEmpty {
                Text(notice).font(.caption).foregroundStyle(Ink.muted).padding(.horizontal, 14).padding(.top, 8)
            }
            if project.isEmpty {
                VStack(spacing: 12) {
                    if loadingProjects { ProgressView().controlSize(.small) }
                    else if issue.isEmpty && n.issue.isEmpty && !naming && n.projects.isEmpty {
                        Image(systemName:"cylinder").font(.system(size:27,weight:.light)).foregroundStyle(Ink.muted)
                        Text(L("开始整理研究数据")).font(.title3.weight(.semibold))
                        HStack(spacing:12) {
                            Button(L("新建数据库…")) { requestProjectName() }.buttonStyle(StudioButton(primary:true))
                            Button(L("添加本地文件夹")) { chooseProjectFolder() }.buttonStyle(StudioButton())
                        }.disabled(busyNow)
                        if !model.archivedFolderProjects.isEmpty {
                            Menu(L("恢复归档项目")) {
                                ForEach(model.archivedFolderProjects){row in
                                    Button(row.title){model.changeProjectVisibility(row,action:"restore")}
                                }
                            }.fixedSize().disabled(busyNow)
                        }
                    } else if !naming && split {
                        Text(L("从左侧选择数据库")).foregroundStyle(Ink.muted)
                    } else if !naming {
                        Menu(L("选择数据库")) {
                            ForEach(n.projects){entry in
                                Button(entry.raw.object("payload").string("name")){n.openProject(entry.id)}
                            }
                        }.fixedSize().disabled(busyNow)
                    }
                }.frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                if !records.isEmpty || !graphTargets.isEmpty || recordAnchor != nil {columnsHeader}
                if !suggestions.isEmpty { suggestionActions }
                if !databaseIssue.isEmpty {
                    VStack { Text(databaseIssue).textSelection(.enabled);Button("重新加载"){Task{await reload()}} }
                        .frame(maxWidth:.infinity,maxHeight:.infinity)
                } else if loadedProject != project || loadingProjects {
                    ProgressView("正在读取项目和文件夹…").frame(maxWidth:.infinity,maxHeight:.infinity)
                } else if records.isEmpty && graphTargets.isEmpty && recordAnchor == nil {
                    HStack(spacing:12) {
                        Button { quickRecord() } label: {Label(L("记录观察"),systemImage:"square.and.pencil")}
                            .buttonStyle(StudioButton(primary:true)).accessibilityIdentifier("research.new-record")
                        Button { chooseFiles() } label: {Label(L("导入数据"),systemImage:"tray.and.arrow.down")}
                            .buttonStyle(StudioButton()).accessibilityIdentifier("research.import-data")
                    }.disabled(busyNow).frame(maxWidth:.infinity,maxHeight:.infinity)
                } else {
                    GeometryReader { geometry in
                        ScrollViewReader { reader in
                            ScrollView { graph(width: max(300, geometry.size.width)) }
                                .onChange(of: recordAnchor) { _, anchor in
                                    if anchor != nil {reader.scrollTo("new-record", anchor: .center)}
                                }
                        }
                    }.frame(maxHeight: .infinity)
                    selectionActions
                }
            }
        }.frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading).background(Ink.canvas)
    }

    private func sidebar(dismiss:@escaping () -> Void) -> some View {
        VStack(alignment:.leading,spacing:0) {
            HStack {
                NexoTitle(L("数据库"))
                Spacer(minLength:3)
                if !n.projects.isEmpty {
                    ProjectAddMenu(create:{dismiss(); requestProjectName()},choose:{dismiss(); chooseProjectFolder()},
                                   archived:model.archivedFolderProjects,
                                   restore:{entry in dismiss(); model.changeProjectVisibility(entry,action:"restore")})
                        .disabled(busyNow).accessibilityIdentifier("research.add-project")
                }
            }.padding(.horizontal,16).frame(height:48)
            ScrollView {
                LazyVStack(alignment:.leading,spacing:2) {
                    ForEach(n.projects) { entry in
                        let name=entry.raw.object("payload").string("name",L("数据库"))
                        let active=entry.id==project
                        Button {
                            dismiss()
                            n.openProject(entry.id)
                        } label: {
                            HStack(spacing:9) {
                                Image(systemName:active ? "folder.open":"folder")
                                    .foregroundStyle(active ? Ink.accent:Ink.muted).frame(width:17)
                                Text(name).lineLimit(1)
                            }.font(.system(size:13,weight:active ? .medium:.regular))
                                .padding(.horizontal,10).frame(maxWidth:.infinity,minHeight:34,alignment:.leading)
                                .background(active ? Ink.selected:Color.clear,in:RoundedRectangle(cornerRadius:9,style:.continuous))
                                .contentShape(Rectangle())
                        }.buttonStyle(.plain).disabled(busyNow).help(name)
                        .accessibilityAddTraits(active ? .isSelected:[])
                        .accessibilityIdentifier("research.project."+entry.id)
                        .contextMenu {
                            Button(L("在聊天中打开")){model.showSection(.chat);model.openFolderChat(entry.id)}
                            if let row=model.folderProjects.first(where:{$0.id==entry.id}) {
                                Button(L("重命名项目")){model.renameFolder(row)}
                                if row.raw.objects("folders").isEmpty {
                                    Button(L("关联本地文件夹…")){model.openProject(projectID:entry.id)}
                                }
                                Divider()
                                Button(L("归档项目")){model.changeProjectVisibility(row,action:"archive")}
                                Button(L("删除项目"),role:.destructive){model.changeProjectVisibility(row,action:"delete")}
                            }
                        }
                    }
                }.padding(.horizontal,8)
            }
        }.background(Ink.sidebar)
    }

    private func chooseProjectFolder() {
        perform {
            if let id=try await model.addProjectFolderToDatabase() {
                naming=false
                try await n.switchProject(id)
            }
        }
    }

    private var header:some View {
        let hasMaterial = !records.isEmpty || !graphTargets.isEmpty || recordAnchor != nil
        return HStack(spacing:8) {
            Text(title).font(.system(size:16,weight:.semibold)).lineLimit(1).help(title)
            if busyNow { ProgressView().controlSize(.small) }
            Spacer(minLength:4)
            if hasMaterial {
                SmallButton(icon:"square.and.pencil",title:"新建实验记录…") {quickRecord()}
                    .disabled(recordAnchor != nil).accessibilityIdentifier("research.new-record")
                SmallButton(icon:"tray.and.arrow.down",title:"导入数据") {chooseFiles()}
                    .accessibilityIdentifier("research.import-data")
            }
            if records.contains(where:canLink), !currentDatasets.isEmpty {
                SmallButton(icon:"sparkles",title:"AI 建议连线",selected:!suggestions.isEmpty) {findLinks()}
                    .accessibilityIdentifier("research.suggest-links")
            }
            Button {model.openFolderChat(project)} label: {
                Label(L("项目对话"),systemImage:"bubble.left.and.bubble.right")
            }.buttonStyle(StudioButton(primary:hasMaterial))
            Menu {
                Button(L("打开实验记录")) {model.openResearchProject(project,database:false)}
                Button(L("打开数据库")) {model.openResearchProject(project,database:true)}
                Divider()
                Button(L("命名记录…")){requestRecordName()}.disabled(recordAnchor != nil)
                Button(L("回收站")){showingTrash=true}.accessibilityIdentifier("research.trash")
            } label: {
                Label(L("项目操作"),systemImage:"ellipsis").labelStyle(.iconOnly).frame(width:28,height:30)
            }.menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize().help(L("项目操作"))
        }.disabled(busyNow).padding(.horizontal,16).frame(height:52)
    }

    // A selected item exposes the primary action without requiring a context
    // menu or a double-click. Keeping this below the graph protects drag targets.
    @ViewBuilder private var selectionActions:some View {
        if !linkStart.isEmpty && dragLocation == nil {
            HStack {
                Label(L("连线到数据"),systemImage:"link").font(.callout).foregroundStyle(Ink.accent)
                Spacer(minLength:8)
                Button(L("取消连线")){linkStart=""}.buttonStyle(.plain)
            }.padding(.horizontal,18).frame(height:44).background(Ink.surface)
        } else if let edge=selectedEdge {
            HStack {
                Image(systemName:"link").foregroundStyle(Ink.accent)
                Text(records.first(where:{$0.id==edge.record})?.raw.object("payload").string("name") ?? L("实验记录"))
                    .lineLimit(1)
                Image(systemName:"arrow.right").foregroundStyle(Ink.muted)
                Text(graphTargets.first(where:{$0.rawGraphRowID==edge.target})?.title ?? L("数据")).lineLimit(1)
                Spacer(minLength:8)
                Button(L("解除关联")){unlink(edge)}.disabled(busyNow)
                SmallButton(icon:"xmark",title:"关闭"){selectedEdge=nil}
            }.padding(.horizontal,16).frame(height:44).background(Ink.surface)
        } else if !selected.isEmpty,let item=chosenRecord ?? graphTargets.first(where:{$0.rawGraphRowID==selected}),
                  !["data_folder","source_file","source_more","nested_folder"].contains(item.kind) {
            let data = chosenRecord == nil
            HStack(spacing:10) {
                Text(data ? item.title : item.raw.object("payload").string("name",L("实验记录")))
                    .lineLimit(1).truncationMode(.middle).font(.callout)
                Spacer(minLength:4)
                SmallButton(icon:"eye",title:data ? "预览数据":"查看实验记录"){open(item,data:data)}
                Button {analyze(item,data:data)} label: {
                    Label(L("在聊天中分析"),systemImage:"bubble.left.and.bubble.right")
                }.buttonStyle(.plain).foregroundStyle(Ink.accent).fixedSize()
                SmallButton(icon:"xmark",title:"关闭"){selected=""}
            }.disabled(busyNow).padding(.horizontal,16).frame(height:44).background(Ink.surface)
        }
    }

    private var suggestionActions: some View {
        HStack(spacing: 10) {
            DisclosureGroup("AI 建议 · \(suggestions.count) 条关联") {
                ScrollView {
                    ForEach(Array(suggestions.enumerated()), id: \.offset) { _, hint in
                        Text(hint.string("evidence")).frame(maxWidth: .infinity, alignment: .leading)
                    }
                }.frame(maxHeight: 100)
            }
            Spacer()
            SmallButton(icon: "xmark", title: "忽略建议") { suggestions = [] }
            SmallButton(icon: "checkmark", title: "保存建议") { applySuggestions() }
        }.font(.caption).padding(.horizontal, 16).disabled(busyNow)
    }

    private var columnsHeader: some View {
        HStack {
            Text(L("实验记录") + " · " + String(records.count))
            Spacer()
            Text(L("数据") + " · " + String(currentDatasets.count+projectFolders.filter{$0.raw.objects("members").isEmpty}.count))
        }.font(.subheadline.weight(.semibold)).foregroundStyle(Ink.muted).padding(.horizontal, 22).padding(.top, 12)
    }

    private func graph(width: CGFloat) -> some View {
        let cardWidth = max(116, min(300, width * 0.35))
        let firstX = 16 + cardWidth / 2, secondX = width - 16 - cardWidth / 2
        let rowHeight = 53.0
        func y(_ index: Int) -> CGFloat { 31 + CGFloat(index) * rowHeight }
        let entries = records
        let draftIndex = recordAnchor.map { anchor in
            (entries.firstIndex { $0.id == anchor } ?? (entries.count - 1)) + 1
        }
        let recordY = Dictionary(uniqueKeysWithValues: entries.enumerated().map { index, entry in
            (entry.id, y(index + (draftIndex.map { index >= $0 } == true ? 1 : 0)))
        })
        let targets=graphTargets
        let dataY = Dictionary(uniqueKeysWithValues: targets.enumerated().map { ($0.element.rawGraphRowID, y($0.offset)) })
        let linkX = firstX + cardWidth / 2, dataX = secondX - cardWidth / 2
        let dataLeft = Dictionary(uniqueKeysWithValues: targets.map {
            ($0.rawGraphRowID, dataX + min(CGFloat($0.raw.int("folderDepth")) * 16, cardWidth * 0.25))
        })

        let edges=targets.flatMap { target in target.raw.objects("linkedRecords").map { GraphLink(record:$0.string("id"),target:target.rawGraphRowID) } }
        return ZStack(alignment: .topLeading) {
            Canvas { context, _ in
                for dataset in targets {
                    let row = dataset.rawGraphRowID
                    guard let end = dataY[row], let left = dataLeft[row] else { continue }
                    let parent = dataset.raw.string("parentRow")
                    if let top = dataY[parent], let trunk = dataLeft[parent], trunk + 7 < left {
                        var branch = Path()
                        branch.move(to: CGPoint(x: trunk + 7, y: top + 21))
                        branch.addLine(to: CGPoint(x: trunk + 7, y: end))
                        branch.addLine(to: CGPoint(x: left, y: end))
                        context.stroke(branch, with: .color(Ink.line), lineWidth: 1)
                    }
                    for link in dataset.raw.objects("linkedRecords") {
                        let id = link.string("id")
                        guard let begin = recordY[id] else { continue }
                        let emphasis = selectedEdge == GraphLink(record:id,target:row) || selected == id || selected == row
                        context.stroke(edge(from: CGPoint(x: linkX, y: begin), to: CGPoint(x: left, y: end)),
                            with: .color(Ink.accent.opacity(emphasis ? 0.9 : 0.42)), lineWidth: emphasis ? 2 : 1.15)
                    }
                }
                for hint in suggestions {
                    guard let begin = recordY[hint.string("recordId")],
                          let dataset = targets.first(where: {$0.id == hint.string("datasetId")}),
                          let end = dataY[dataset.rawGraphRowID], let left = dataLeft[dataset.rawGraphRowID] else { continue }
                    context.stroke(edge(from: CGPoint(x: linkX, y: begin), to: CGPoint(x: left, y: end)),
                        with: .color(.orange.opacity(0.82)), style: StrokeStyle(lineWidth: 1.5, dash: [5, 4]))
                }
                if let end = dragLocation, let begin = recordY[linkStart] {
                    context.stroke(edge(from: CGPoint(x: linkX, y: begin), to: end), with: .color(Ink.accent), lineWidth: 1.7)
                }
            }.allowsHitTesting(false)

            ForEach(edges,id: \.self) { connection in
                if let start=recordY[connection.record],let end=dataY[connection.target],let left=dataLeft[connection.target] {
                    let path=edge(from:CGPoint(x:linkX,y:start),to:CGPoint(x:left,y:end))
                    path.stroke(Color.clear,lineWidth:12)
                        .contentShape(path.strokedPath(StrokeStyle(lineWidth:12)))
                        .onTapGesture {selectedEdge=connection;selected="";linkStart=""}
                        .accessibilityLabel("选择关联")
                        .contextMenu {Button("解除关联"){unlink(connection)}}
                }
            }
            ForEach(entries) { item in
                if let row = recordY[item.id] {
                    node(item, data: false).frame(width: cardWidth, height: 42).position(x: firstX, y: row)
                    if canLink(item) {
                        Circle().fill(Ink.accent).frame(width: 8, height: 8).padding(6).contentShape(Rectangle())
                        .help("拖到右侧数据，或点击后选择数据")
                        .onTapGesture { linkStart = linkStart == item.id ? "" : item.id }
                        .gesture(DragGesture(minimumDistance: 3, coordinateSpace: .named("research-project-graph"))
                            .onChanged { v in linkStart = item.id; dragLocation = v.location }
                            .onEnded { v in
                                dragLocation = nil
                                let target = targets.first { data in data.kind != "nested_folder" && data.kind != "source_more" &&
                                    v.location.x >= (dataLeft[data.rawGraphRowID] ?? dataX) - 12 &&
                                    abs((dataY[data.rawGraphRowID] ?? -.infinity) - v.location.y) < 23 }
                                if let target { link(item.id, to: target) }
                                else { linkStart = "" }
                            })
                            .position(x: linkX, y: row)
                    }
                }
            }
            if let draftIndex {
                newRecordField.frame(width: cardWidth, height: 42).position(x: firstX, y: y(draftIndex)).id("new-record")
            }
            ForEach(targets, id: \.rawGraphRowID) { item in
                if let row = dataY[item.rawGraphRowID], let left = dataLeft[item.rawGraphRowID] {
                    let inset = left - dataX
                    node(item, data: true).frame(width: cardWidth - inset, height: 42).position(x: secondX + inset / 2, y: row)
                }
            }
        }.frame(width: width, height: max(72, CGFloat(max(entries.count + (draftIndex == nil ? 0 : 1), targets.count)) * rowHeight + 12), alignment: .topLeading)
            .coordinateSpace(name: "research-project-graph")
    }

    private func node(_ item: Entry, data: Bool) -> some View {
        let name = data ? item.title : item.raw.object("payload").string("name", "实验记录")
        let linked = selected == item.rawGraphRowID || linkStart == item.id
        let folder = item.kind == "data_folder" || item.kind == "nested_folder"
        let sourceFile = item.kind == "source_file"
        let more = item.kind == "source_more"
        let source = item.raw.string("sourceFolderId")
        let expanded = expandedFolders.contains(item.id)
        let fileType = UTType(filenameExtension:(name as NSString).pathExtension)
        let icon = data ? (folder ? "folder" : more ? "ellipsis" : fileType?.conforms(to:.image)==true ? "photo" : !sourceFile || fileType?.conforms(to:.spreadsheet)==true || fileType?.conforms(to:.commaSeparatedText)==true ? "tablecells" : "doc") :
            (canLink(item) ? "note.text" : "list.bullet.clipboard")
        return HStack(spacing: 8) {
            if folder {
                Image(systemName: expanded ? "chevron.down" : "chevron.right").font(.caption2)
                    .foregroundStyle(Ink.muted)
            }
            Image(systemName: icon).imageScale(.medium).foregroundStyle(linked ? Ink.accent:Ink.muted)
            Text(name).lineLimit(1).truncationMode(data ? .middle : .tail)
            Spacer(minLength: 0)
            if loadingSources.contains(source) && (folder || more) {ProgressView().controlSize(.mini)}
            else if item.kind == "data_folder" && (source.isEmpty || sourceListings[source] != nil) {
                Text("\(max(item.raw.objects("members").count,sourceListings[source]?.int("total") ?? 0))")
                    .font(.caption).foregroundStyle(Ink.muted)
            }
        }.font(.subheadline).padding(9)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
            .background(linked ? Ink.soft : Ink.surface, in: RoundedRectangle(cornerRadius: 11,style:.continuous))
            .overlay(RoundedRectangle(cornerRadius: 11,style:.continuous).strokeBorder(linked ? Ink.accent : Ink.line,lineWidth:linked ? 1.25:0.7).allowsHitTesting(false))
            .contentShape(Rectangle())
            .gesture(TapGesture(count: 2).exclusively(before: TapGesture()).onEnded { result in
                switch result {
                case .first: open(item, data: data)
                case .second: select(item, data: data)
                }
            })
            .accessibilityElement(children: .ignore)
            .accessibilityAddTraits(.isButton)
            .accessibilityAddTraits(linked ? .isSelected : [])
            .accessibilityLabel(name)
            .accessibilityIdentifier((data ? (folder ? "research.folder-node." : "research.dataset.") : "research.record.") + item.rawGraphRowID)
            .accessibilityAction { open(item, data: data) }
            .help(folder || more ? name : (data ? L("双击预览数据") : L("双击查看实验记录")))
            .contextMenu {
                if folder {
                    Button(expanded ? "收起文件夹" : "展开文件夹") {toggleFolder(item)}
                    if !source.isEmpty {
                        Button(L("重新授权项目文件夹…")){reconnectFolder(source)}
                    }
                } else if sourceFile {
                    Button(L("预览数据")){previewSourceFile(item)}
                } else if more {
                    Button(L("加载更多")){loadSource(source,offset:item.raw.int("offset"))}
                } else {
                    Button(L(data ? "预览数据" : "编辑实验记录")) { open(item, data: data) }
                    analysisControl(item, data: data)
                }
                if data {
                    ForEach(item.raw.objects("linkedRecords").map{Entry(raw:$0)}) { link in
                        Button("解除与“" + link.raw.string("name","实验记录") + "”的关联") {unlink(GraphLink(record:link.id,target:item.rawGraphRowID))}
                    }
                } else if canLink(item) {
                    Button(L(linkStart == item.id ? "取消连线" : "连线到数据")) {linkStart = linkStart == item.id ? "" : item.id}
                }
                if !folder && !sourceFile && !more {
                    Divider()
                    Button(L("移入回收站"),role:.destructive){trashRow(item)}
                }
            }
    }

    private func trashRow(_ item:Entry) {
        perform {
            try await n.moveRecordToTrash(item.id,revision:item.raw.int("revision"))
            selected="";linkStart="";selectedEdge=nil;suggestions=[]
            notice=L("已移入回收站")
            await reload()
        }
    }

    private func select(_ item: Entry, data: Bool) {
        guard !busyNow else { return }
        if item.kind == "source_more" {
            loadSource(item.raw.string("sourceFolderId"),offset:item.raw.int("offset"))
            return
        }
        if data && item.kind != "nested_folder" && !linkStart.isEmpty { link(linkStart, to: item); return }
        selected = item.rawGraphRowID
        selectedEdge = nil
        if item.kind == "data_folder" || item.kind == "nested_folder" { toggleFolder(item) }
    }

    private func edge(from: CGPoint, to: CGPoint) -> Path {
        var path = Path(); path.move(to: from)
        let x = (from.x + to.x) / 2
        path.addCurve(to: to, control1: CGPoint(x: x, y: from.y), control2: CGPoint(x: x, y: to.y))
        return path
    }

    private func canLink(_ record: Entry) -> Bool { record.raw.object("payload").string("entryType","entry") != "protocol" }
    private func linkedDatasets(_ record: Entry) -> [Entry] {
        currentDatasets.filter { row in DatabaseContextPresentation.relatedRecords(for:row.raw).contains { $0.string("id") == record.id } }
    }
    @ViewBuilder private func analysisControl(_ item: Entry, data: Bool) -> some View {
        let choices = data ? DatabaseContextPresentation.relatedRecords(for:item.raw)
            .filter{$0.string("status") != "archived" && $0.string("entryType") != "protocol"}.map{Entry(raw:$0)}
            : linkedDatasets(item)
        Button(L("在聊天中分析")) {analyze(item,data:data)}.disabled(busyNow)
        if data || choices.count > 1 {
            Menu(L("选择分析背景…")) {
                if data {
                    Button(L("实验与文献")) {
                        pendingAnalysis=DatabaseAnalysisRequest(projectID:project,projectTitle:title,dataset:item.raw)
                    }
                }
                ForEach(choices) { row in
                    Button(data ? row.raw.string("name","实验记录") : row.title) {
                        if data {analyze(item,data:true,recordID:row.id)}
                        else {analyze(row,data:true,recordID:item.id)}
                    }
                }
                Button(data ? "仅此数据" : "仅实验记录") {analyze(item,data:data,recordOnly:true)}
            }.disabled(busyNow)
        }
    }
    private func requestProjectName() { newName = ""; naming = true }
    private func createProject() {
        let name = newName.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !name.isEmpty else { return }
        naming=false
        n.createProject(name)
    }

    private func quickRecord() {
        let name=NotebookWorkflow.draftTitle(kind:"entry",date:NotebookModel.today,existing:records.map { $0.raw.object("payload").string("name") })
        saveRecord(name:name, after:chosenRecord?.id ?? records.last?.id ?? "", openEditor:true)
    }
    private func requestRecordName() {
        recordName = ""
        recordAnchor = chosenRecord?.id ?? records.last?.id ?? ""
    }

    private func cancelRecordName() {
        recordNameFocused = false
        recordAnchor = nil
    }

    private var newRecordField: some View {
        HStack(spacing: 3) {
            TextField(L("实验记录名称"), text: $recordName).textFieldStyle(.plain)
                .focused($recordNameFocused)
                .accessibilityIdentifier("research.record-name")
                .onSubmit(createRecord)
                .task {
                    await Task.yield()
                    if !Task.isCancelled { recordNameFocused = true }
                }
            SmallButton(icon: "xmark", title: "取消", action: cancelRecordName)
            SmallButton(icon: "checkmark", title: "创建") {createRecord()}
                .disabled(recordName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
        }.padding(.horizontal, 10).frame(maxHeight: .infinity)
            .background(Ink.surface, in: RoundedRectangle(cornerRadius: 8))
            .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(Ink.accent).allowsHitTesting(false))
            .disabled(busyNow)
    }

    private func createRecord() {
        let name = recordName.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let anchor=recordAnchor, !name.isEmpty else {return}
        saveRecord(name:name, after:anchor, openEditor:false)
    }

    private func saveRecord(name:String, after anchor:String, openEditor:Bool) {
        let target = project
        perform {
            try await n.save()
            var payload: [String: Any] = ["name":name,"notes":"","status":"planned","entryType":"entry","researchLinks":[]]
            if !anchor.isEmpty {payload["databaseAfterRecordId"]=anchor}
            let row = try await n.rpc("notebookSave", ["project_id":target,"payload":payload])
            cancelRecordName()
            selected = row.string("id")
            try await n.load()
            if openEditor, project == target {openForEditing=true;editingRecord=Entry(raw:row)}
        }
    }

    private func chooseFiles() {
        let target = project
        picker.choose(configure: { panel in
            panel.title = L("导入研究数据")
            panel.canChooseFiles = true
            panel.canChooseDirectories = true
            panel.allowsMultipleSelection = true
        }) { urls in
            guard !urls.isEmpty, project == target else { return }
            perform { try await importFiles(urls, project: target) }
        }
    }

    private func importFiles(_ urls: [URL], project target: String) async throws {
        let request = try await DatabaseImportRequest.prepare(project: target, selection: urls,
                                                              storeRoot: StoreConfiguration.enabled ? model.dataRoot : nil)
        guard target==project else {return}
        if request.urls.contains(where:{["csv","tsv"].contains($0.pathExtension.lowercased())}) {
            reviewImport=request
            return
        }
        let files = request.urls.map { url -> [String: Any] in
            var file: [String: Any] = ["path":url.path,"record_ids":[String]()]
            file["folder"] = request.folders[url.standardizedFileURL.path]
            return file
        }
        var imported = 0, existing = 0
        var failures = request.skipped.map { $0.path + " · " + L($0.reason) }
        var importedDatasets = Set<String>()
        var streamFailure: Error?
        do {
            for offset in stride(from: 0, to: files.count, by: 200) {
                let batch = Array(files[offset..<min(offset + 200, files.count)])
                let response = try await model.call("notebookDatabaseImportBatch", ["project_id":target,"files":batch], timeout:180)
                for row in response.objects("results") {
                    let index = row.int("index")
                    guard batch.indices.contains(index) else { continue }
                    switch row.string("status") {
                    case "imported": imported += 1
                    case "reused": existing += 1
                    default:
                        let name = URL(fileURLWithPath: batch[index].string("path")).lastPathComponent
                        failures.append(name + " · " + L(row.string("error")))
                        continue
                    }
                    selected = row.string("dataset_id")
                    importedDatasets.insert(selected)
                }
            }
        } catch {streamFailure = error}
        await reload()
        for folder in folders where folder.raw.objects("members").contains(where: {importedDatasets.contains($0.string("id"))}) {
            expandedFolders.insert(folder.id)
        }
        if let row = graphTargets.first(where: { $0.id == selected }) { selected = row.rawGraphRowID }
        if let streamFailure {failures.append(L(streamFailure.localizedDescription))}
        if existing + imported + failures.count > 0 {
            notice = String(format:L("新增 %ld · 复用 %ld · 未完成 %ld"),imported,existing,failures.count)
        }
        if !failures.isEmpty {
            issue = failures.prefix(3).joined(separator: "\n")
        }
    }

    private func reload() async {
        let target = project
        guard !target.isEmpty else { return }
        let request=UUID(); databaseRequest=request; databaseIssue=""
        do {
            let rows = try await n.rpc("notebookDatabaseState", ["project_id":target])
            guard databaseRequest==request else{return}
            guard !Task.isCancelled, project == target else { return }
            folders=rows.objects("folders").map{Entry(raw:$0)}; datasets = rows.objects("datasets").map { Entry(raw: $0) }; loadedProject = target
        } catch { if project == target && !Task.isCancelled && databaseRequest==request { databaseIssue = error.localizedDescription } }
    }
    private func open(_ item: Entry, data: Bool) {
        guard !busyNow else { return }
        linkStart = ""
        selected = item.rawGraphRowID
        selectedEdge = nil
        if item.kind == "data_folder" || item.kind == "nested_folder" {expandFolder(item)}
        else if item.kind == "source_file" {previewSourceFile(item)}
        else if item.kind == "source_more" {loadSource(item.raw.string("sourceFolderId"),offset:item.raw.int("offset"))}
        else if data { previewingDataset = item }
        else {
            perform {
                try await n.save()
                openForEditing=false
                editingRecord = n.records.first(where: {$0.id == item.id}) ?? item
            }
        }
    }
    private func analyze(_ item: Entry, data: Bool, recordID: String? = nil, recordOnly: Bool = false) {
        let linked = data || recordOnly ? [] : linkedDatasets(item)
        if linked.count == 1, let dataset = linked.first {
            analyze(dataset, data: true, recordID: item.id)
            return
        }
        let target = project
        if data {
            let linked:Set<String> = recordOnly ? [] : recordID.map { [$0] } ?? DatabaseContextPresentation.analysisRecords(for:item.raw)
            let request=DatabaseAnalysisRequest(projectID:target,projectTitle:title,dataset:item.raw)
            if linked.count > 12 {pendingAnalysis=request;return}
            perform {
                try await n.save()
                let preview=try await request.preview(n,records:linked,analyses:[])
                guard project == target, model.section == .research else {return}
                let session=try await request.prepare(n,preview:preview)
                if project == target, model.section == .research {model.acceptPreparedProjectChat(session)}
            }
            return
        }
        perform {
            try await n.save()
            let session = try await n.rpc("notebookOpenChat", ["project_id":target,"id":item.id])
            if project == target, model.section == .research {model.acceptPreparedProjectChat(session)}
        }
    }
    private func link(_ record: String, to item: Entry) {
        linkStart = ""
        guard !record.isEmpty, records.contains(where: { $0.id == record }) else { return }
        if item.kind == "source_more" {return}
        if item.kind == "source_file" {archiveSourceFile(item,recordID:record);return}
        if item.kind == "data_folder",item.raw.int("revision") == 0 {
            issue=L("请先导入文件夹内的数据再关联实验记录")
            expandFolder(item)
            return
        }
        let target = project
        perform {
            try await n.save()
            try await saveLinks(project: target, to: item, adding: [record], fingerprint: item.raw.string("linksFingerprint"))
            await reload()
        }
    }
    private func saveLinks(project: String, to item: Entry, adding ids: [String], fingerprint: String) async throws {
        let existing = item.raw.objects("linkedRecords").map { $0.string("id") }
        if item.kind=="data_folder" {
            _=try await n.rpc("notebookDatabaseFolderLinks",["project_id":project,"folder_id":item.id,"expected_revision":item.raw.int("revision"),"record_ids":Array(Set(existing+ids)).sorted()])
            return
        }
        guard !fingerprint.isEmpty else { throw WorkflowInputError("请先刷新项目中的数据") }
        _ = try await n.rpc("notebookDatabaseSetLinks", ["project_id":project,"dataset_id":item.id,
            "record_ids":Array(Set(existing + ids)).sorted(),"expected_links_fingerprint":fingerprint])
    }
    private func toggleFolder(_ item:Entry) {
        if expandedFolders.remove(item.id)==nil {expandFolder(item)}
    }
    private func expandFolder(_ item:Entry) {
        expandedFolders.insert(item.id)
        let source=item.raw.string("sourceFolderId")
        if !source.isEmpty && sourceListings[source]==nil {loadSource(source,offset:0)}
    }
    private func reconnectFolder(_ source:String) {
        let target=project
        Task {
            do {
                let response=try await model.call("projectOpen",["projectId":source,"activate":false])
                guard response["canceled"] as? Bool != true else{return}
                try await model.refreshResearchProjects()
                guard project==target else{return}
                sourceListings.removeValue(forKey:source); issue=""; reconnectSource=""
                await reload()
                if project==target {loadSource(source,offset:0)}
            } catch {if project==target {issue=error.localizedDescription}}
        }
    }
    private func loadSource(_ source:String,offset:Int) {
        guard !source.isEmpty,loadingSources.insert(source).inserted else{return}
        let target=project
        Task {
            defer {if project==target {loadingSources.remove(source)}}
            do {
                var result=try await model.call("projectFolderFiles",["projectId":target,"folderId":source,"offset":offset])
                guard project==target, !Task.isCancelled else{return}
                if offset>0 {
                    result["files"]=(sourceListings[source]?.objects("files") ?? [])+result.objects("files")
                }
                if let warning=(result["warnings"] as? [String])?.first {
                    issue=warning
                    if result.objects("files").isEmpty {reconnectSource=source}
                } else if reconnectSource==source {issue="";reconnectSource=""}
                if (result["warnings"] as? [String])?.isEmpty != false || !result.objects("files").isEmpty {
                    sourceListings[source]=result
                }
            } catch {if project==target {issue=error.localizedDescription}}
        }
    }

    private func previewSourceFile(_ item: Entry) {
        guard !busyNow, sourcePreview == nil else { return }
        let target = project, request = UUID()
        previewRequest = request
        perform {
            let response = try await model.call("projectFolderFilePreview", [
                "projectId":target,"folderId":item.raw.string("sourceFolderId"),"relative":item.raw.string("relative")
            ])
            let path = response.string("path")
            guard path.hasPrefix("/") else { throw CocoaError(.fileReadNoSuchFile) }
            let url = URL(fileURLWithPath: path)
            let staged = response["staged"] as? Bool == true ? url : nil
            guard previewRequest == request, project == target, !Task.isCancelled else { discardPreview(staged); return }
            stagedPreview = staged
            sourcePreview = url
        }
    }

    private func discardPreview(_ url: URL?) {
        guard let url, let root = model.dataRoot else { return }
        let directory = url.deletingLastPathComponent()
        let cache = root.appendingPathComponent("cache/store-project-files", isDirectory: true)
        guard directory.deletingLastPathComponent().resolvingSymlinksInPath() == cache.resolvingSymlinksInPath(),
              UUID(uuidString: directory.lastPathComponent) != nil else { return }
        try? FileManager.default.removeItem(at: directory)
    }
    private func archiveSourceFile(_ item:Entry,recordID:String?=nil) {
        let target=project
        perform {
            try await n.save()
            let response=try await model.call("projectFolderFileImport",[
                "projectId":target,"folderId":item.raw.string("sourceFolderId"),
                "relative":item.raw.string("relative"),"recordIds":recordID.map{[$0]} ?? []
            ],timeout:180)
            await reload()
            let id=response.object("dataset").string("id")
            if let archived=graphTargets.first(where:{$0.id==id}) {
                selected=archived.rawGraphRowID
                if recordID==nil {previewingDataset=archived}
            }
        }
    }
    private func unlink(_ edge:GraphLink) {
        guard let target=graphTargets.first(where:{$0.rawGraphRowID==edge.target}) else {return}
        let ids=target.raw.objects("linkedRecords").map{$0.string("id")}.filter{$0 != edge.record}
        let scope=project
        perform {
            try await n.save()
            do {
                if target.kind=="data_folder" {
                    _=try await n.rpc("notebookDatabaseFolderLinks",["project_id":scope,"folder_id":target.id,"expected_revision":target.raw.int("revision"),"record_ids":ids])
                } else {
                    _=try await n.rpc("notebookDatabaseSetLinks",["project_id":scope,"dataset_id":target.id,"expected_links_fingerprint":target.raw.string("linksFingerprint"),"record_ids":ids])
                }
            } catch {await reload();throw error}
            selectedEdge=nil;await reload()
        }
    }
    private func findLinks() {
        let target = project
        perform {
            let response = try await model.call("notebookSuggestProjectLinks", ["project_id":target], timeout: 180)
            guard project == target else { return }
            suggestions = response.objects("suggestions")
            if suggestions.isEmpty { notice = "未找到有明确依据的新关联" }
        }
    }
    private func applySuggestions() {
        let target = project
        let groups = Dictionary(grouping: suggestions) { $0.string("datasetId") }
        perform {
            do {
                for (dataset, ideas) in groups {
                    guard let item = currentDatasets.first(where: { $0.id == dataset }), let first = ideas.first else { continue }
                    try await saveLinks(project: target, to: item, adding: ideas.map { $0.string("recordId") }, fingerprint: first.string("linksFingerprint"))
                    suggestions.removeAll { $0.string("datasetId") == dataset }
                }
                suggestions = []
                await reload()
            } catch {
                await reload()
                throw error
            }
        }
    }
    private func perform(_ action: @escaping @MainActor () async throws -> Void) {
        guard !busyNow else { return }
        busy = true; issue = ""; notice = ""
        Task { defer { busy = false }; do { try await action() } catch { issue = error.localizedDescription } }
    }
}

private struct ResearchRecordEditor: View {
    @Environment(\.dismiss) private var dismiss
    @StateObject private var editor: NotebookModel
    @StateObject private var picker = NativeFilePicker()
    private let showsExistingNotes: Bool
    private let openChat: ([String:Any])->Void

    @State private var editing:Bool
    init(record: Entry, editing:Bool, caller: ((String, [String: Any]) async throws -> [String: Any])?, openChat:@escaping ([String:Any])->Void) {
        self.openChat=openChat
        _editing=State(initialValue:editing)
        let model = NotebookModel()
        model.call = caller
        model.accept(record.raw)
        showsExistingNotes = !model.payload.string("notes").isEmpty || !model.payload.string("notesRTF").isEmpty
        _editor = StateObject(wrappedValue: model)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 9) {
                if editing {
                TextField(L("实验记录"),text:Binding(get:{editor.payload.string("name")},set:{editor.edit("name",$0)}))
                    .textFieldStyle(.plain).font(.headline)
                }else{
                    Text(editor.payload.string("name")).font(.headline).lineLimit(1)
                    Button("编辑"){editing=true}.disabled(editor.busy)
                }
                Spacer()
                if editor.busy { ProgressView().controlSize(.small) }
                Text(editor.saving ? L("正在保存…") : editor.dirty ? L("未保存") : !editing ? "只读" : editor.notice.isEmpty ? "未修改" : editor.notice)
                    .font(.caption).foregroundStyle(Ink.muted)
                Button {
                    editor.run {
                        try await editor.save()
                        let session=try await editor.rpc("notebookOpenChat",["project_id":editor.projectID,"id":editor.selectedID])
                        openChat(session)
                    }
                } label: {Image(systemName:"bubble.left.and.bubble.right")}
                    .accessibilityLabel(L("在聊天中分析")).help(L("在聊天中分析")).disabled(editor.busy)
                Button(L("完成"), action: close).disabled(editor.busy)
                    .accessibilityIdentifier("research.record-editor.close")
            }.padding(.horizontal, 20).frame(height: 52)
            Divider()
            if !editor.issue.isEmpty {
                Text(editor.issue).foregroundStyle(.orange).font(.caption)
                    .textSelection(.enabled).padding(14)
            }
            if editing {
                NotebookCaptureView(n:editor,addFiles:addFiles,openNotes:{},compact:true,
                                    showsExistingNotes:showsExistingNotes)
            }else{
                ScrollView {
                    VStack(alignment:.leading,spacing:12){
                        Text([editor.payload.string("experimentDate"),editor.payload.string("status"),"v"+String(editor.revision)].filter{!$0.isEmpty}.joined(separator:" · ")).font(.caption).foregroundStyle(Ink.muted)
                        ForEach(["notes","captureText"],id:\.self){ k in
                            if !editor.payload.string(k).isEmpty {Text(verbatim:editor.payload.string(k))}
                        }
                        if !editor.payload.objects("researchLinks").isEmpty {
                            ForEach(editor.payload.objects("researchLinks").indices,id:\.self){i in
                                Label(editor.payload.objects("researchLinks")[i].string("name"),systemImage:"link")
                            }
                        }
                        DisclosureGroup("查看全部记录字段") {
                            Text(verbatim:recordFields).font(.system(size:11,design:.monospaced))
                        }
                    }.textSelection(.enabled).frame(maxWidth:.infinity,alignment:.leading).padding(20)
                }
            }
        }.frame(width: 610, height: 480).background(Ink.canvas)
            .foregroundStyle(Ink.text).accessibilityIdentifier("research.record-editor")
            .interactiveDismissDisabled(editor.dirty || editor.busy)
            .onDisappear { picker.cancel() }
            .task { try? await editor.load() }
    }

    private var recordFields:String {
        let values=editor.payload.filter{!["notesRTF","notes","captureText"].contains($0.key)}
        guard let data=try? JSONSerialization.data(withJSONObject:values,options:[.sortedKeys,.prettyPrinted]) else{return ""}
        return String(decoding:data,as:UTF8.self)
    }
    private func close() {
        guard !editor.busy else {return}
        if !editor.dirty {dismiss();return}
        editor.run {
            try await editor.save()
            dismiss()
        }
    }

    private func addFiles() {
        picker.choose(configure: { panel in
            panel.title = L("添加附件")
            panel.canChooseDirectories = false
            panel.allowsMultipleSelection = true
        }) { urls in
            guard !urls.isEmpty else { return }
            editor.run { try await editor.attachFiles(urls, capture:true) }
        }
    }
}
