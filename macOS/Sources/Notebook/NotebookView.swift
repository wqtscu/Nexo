import AppKit
import SwiftUI
import UniformTypeIdentifiers

private struct DraftDatasetRequest:Identifiable {
    let id=UUID()
    let projectID:String
    let reference:[String:Any]
}

// Benchling Notebook academic workflow: project navigation, document tabs, a
// persistent editing toolbar, reusable protocols and revisioned entries.
struct NotebookView: View {
  @EnvironmentObject var m: WorkspaceModel
  @ObservedObject var n: NotebookModel
  @StateObject private var picker = NativeFilePicker()
  @StateObject private var editor = NotebookEditorController()
  @State private var tab = "notes"
  @State private var runReceipt: String?
  @State private var showingBatteryKit = false
  @State private var projectName = ""
  @State private var naming = false
  @State private var configuringProject = false
  @State private var showingProjectResources = false
  @State private var folderName = ""
  @State private var namingFolder = false
  @State private var choosingQuickProject = false
  @State private var creating = false
  @State private var newName = ""
  @State private var newProject = ""
  @State private var addingDatabase = false
  @State private var newKind = "entry"
  @State private var newTemplate = NotebookEntryTemplate.blank
  @State private var expandedResources = false
  @State private var draftDataset:DraftDatasetRequest?
  @State private var showLinks = false
  @State private var insertingReferences = false
  @State private var proposalResult:ResearchResultRequest?
  @State private var comparison:ConditionComparisonRequest?
  @State private var showHistory = false
  @State private var sourcePreview: LiteratureEvidenceSource?
  @State private var history: [[String: Any]] = []
  @State private var selectedVersion = 0
  @State private var editorHeight: CGFloat = 380
  @State private var showingTable = false
  @State private var rows = 4
  @State private var columns = 3
  private var editing: Bool { !n.selectedID.isEmpty }
  private var defaultTab: String { n.payload.string("entryType","entry") == "protocol" || reviewingCodexDraft ? "notes" : "capture" }
  private var projectNameLabel: String { n.projects.first{$0.id == n.projectID}?.raw.object("payload").string("name") ?? "实验记录" }
  private var links: [[String: Any]] { n.payload.objects("researchLinks") }
  private var draftEvidence: [[String: Any]] { n.payload.objects("draftEvidence") }
  private var reviewingCodexDraft:Bool { n.payload.string("draftSource")=="codex" && n.reviewState=="draft" }
  @State private var showingTrash=false
  private var linkedFolders:[Entry] {
    n.records.filter { $0.kind=="data_folder" && (($0.raw.object("payload")["record_ids"] as? [String]) ?? []).contains(n.selectedID) }
  }
  private var databaseLinks: [Entry] {n.records.filter{$0.kind=="record_file" && $0.raw.string("state","confirmed")=="confirmed" && $0.raw.object("payload").string("record_id")==n.selectedID}}
  private var attachments: [String] { n.payload["attachment_ids"] as? [String] ?? [] }
  private var protocols: [Entry] { n.records.filter{$0.raw.object("payload").string("entryType") == "protocol" && $0.raw.object("payload").string("status") != "archived"} }
  private var folders: [String] { Array(Set((n.projects.first{$0.id == n.projectID}?.raw.object("payload")["notebookFolders"] as? [String] ?? []) + n.records.map{$0.raw.object("payload").string("folder")}.filter{!$0.isEmpty})).sorted() }
  var body: some View { NavigationStack { workspaceContent } }
  private var workspaceContent: some View {
    VStack(spacing:0) {
      if !n.issue.isEmpty {
        HStack {Image(systemName:"exclamationmark.circle");Text(n.issue).textSelection(.enabled);Spacer();if n.dirty {Button("重试保存"){n.run{try await n.save()}}}}
          .font(.system(size:12)).foregroundStyle(.orange).padding(12).background(Color.orange.opacity(0.06))
      }
      ResearchBrowser(sidebar:{dismiss in navigation(dismiss:dismiss)},
                      detail:{split,width in workspace(showTitle:!split,compactToolbar:width<620)})
    }.font(.system(size:13)).foregroundStyle(Ink.text)
      .workspacePage(isPresented:$showingTrash){NotebookTrashView(n:n)}
      .task {
        if let position=m.notebookNavigationRequest, position.projectID==n.projectID, position.recordID==n.selectedID {
          tab=position.tab;runReceipt=position.runReceipt
        } else {tab=defaultTab;runReceipt=nil}
        m.notebookNavigationRequest=nil
        editor.openReference = {id in
          if let link=links.first(where:{$0.string("resourceId",$0.string("id"))==id}){openLink(link)}else{n.issue="此资料卡的关联已移除，请在关联资料中重新添加。"}
        }
        n.call = { [weak m = m] method,args in guard let m else{throw CancellationError()}; return try await m.call(method,args) }
        n.run{if n.projects.isEmpty {try await n.load()};if m.startNotebookCapture {m.startNotebookCapture=false;createQuickEntry()};if n.batteryCatalog.isEmpty {n.batteryCatalog=try await n.rpc("notebookBatteryCatalog")};if n.domainCatalog.isEmpty {n.domainCatalog=try await n.rpc("notebookDomainCatalog")}}
      }
      .onChange(of:m.currentChatRunning){old,current in if old && !current && !n.dirty{n.run{try await n.load();if let record=n.records.first(where:{$0.id==n.selectedID}){n.accept(record.raw)}}}}
      .onChange(of:n.selectedID){_,id in
        tab=defaultTab;runReceipt=nil
        editorHeight=380;expandedResources=false
        m.researchRecordOpened(projectID:n.projectID,recordID:id)
      }
      .workspacePage(isPresented:$showingBatteryKit){BatteryResearchKit(n:n,insert:editing ? insertResearchCard:nil)}
      .workspacePage(isPresented:$configuringProject){ResearchProjectEditor(projectID:n.projectID).environmentObject(m)}
      .workspacePage(isPresented:$showingProjectResources){ResearchResourcesView(projectID:n.projectID).environmentObject(m)}
      .workspacePage(isPresented:$naming){nameSheet(title:"新建数据库…",name:$projectName){n.createProject(projectName);naming=false}}
      .workspacePage(isPresented:$namingFolder){nameSheet(title:"新建文件夹",name:$folderName){n.run{try await n.save();_ = try await n.rpc("notebookFolderCreate",["project_id":n.projectID,"name":folderName]);try await n.load();n.folder=folderName;n.selectedID=""};namingFolder=false}}
      .workspacePage(isPresented:$creating){createSheet}
      .workspacePage(isPresented:$choosingQuickProject) {
        VStack(alignment:.leading,spacing:12) {
          HStack {
            Text(L("选择数据库")).font(.headline)
            Spacer()
            Button(L("取消")) {choosingQuickProject=false}
          }
          ScrollView {
            LazyVStack(alignment:.leading,spacing:4) {
              ForEach(n.projects) { project in
                Button {
                  choosingQuickProject=false
                  createQuickEntry(newTemplate, in:project.id)
                } label: {
                  Label(project.raw.object("payload").string("name"),systemImage:"folder")
                    .frame(maxWidth:.infinity,alignment:.leading).padding(8)
                }.buttonStyle(.plain)
              }
            }
          }
        }.padding(22).frame(maxWidth:420,maxHeight:.infinity,alignment:.topLeading)
      }
      .workspacePage(isPresented:$showLinks,onDismiss:{insertingReferences=false}){
        NotebookLinkPicker(researchProjectID:n.projectID,existingLinks:links){chosen in
          let insert = insertingReferences
          showLinks=false;insertingReferences=false
          n.run {
            n.edit("researchLinks",NotebookWorkflow.mergeLinks(links,chosen))
            try await n.save()
            if insert {
              // Only insert cards after the host has assigned and persisted
              // stable resource/evidence IDs; raw picker items are not links.
              let verified=links.filter{link in chosen.contains{NotebookWorkflow.sameReference(link,$0)}}
              insertIntoDocument{for link in verified{editor.insertReference(id:link.string("resourceId",link.string("id")),title:link.string("title","关联资料"))}}
            }
          }
        }.environmentObject(m)
      }
      .workspacePage(item:$proposalResult){r in ResearchResultSheet(request:r).environmentObject(m)}
      .workspacePage(item:$comparison){ConditionComparisonView(request:$0).environmentObject(m)}
      .workspacePage(item:$draftDataset){r in DraftDatasetSourceSheet(projectID:r.projectID,reference:r.reference).environmentObject(m)}
      .workspacePage(isPresented:$showHistory){historySheet}
      .workspacePage(item:$sourcePreview){LiteratureEvidenceReader(source:$0.resolved)}
  }
  private var searchField:some View {
    HStack(spacing:8) {
      Image(systemName:"magnifyingglass").foregroundStyle(Ink.muted)
      TextField(L("搜索当前数据库"),text:$n.query).textFieldStyle(.plain).font(.system(size:12))
      if !n.query.isEmpty {SmallButton(icon:"xmark.circle.fill",title:"清除搜索"){n.query=""}}
    }.padding(.horizontal,10).frame(height:32).background(Ink.composer,in:RoundedRectangle(cornerRadius:10,style:.continuous))
  }
  private func chooseScope(_ kind:String) {
    n.run {try await n.save();n.scope=kind;n.selectedID=""}
  }
  private func chooseFolder(_ folder:String) {
    n.run {try await n.save();n.folder=folder;n.selectedID=""}
  }
  private func navigation(dismiss:@escaping ()->Void) -> some View {
    VStack(alignment:.leading,spacing:0) {
      NexoTitle(L("实验记录")).padding(.horizontal,16).frame(height:48)
      searchField.padding(.horizontal,12)
      ScrollView {
        LazyVStack(alignment:.leading,spacing:2) {
          ForEach(["entry","protocol"],id:\.self){kind in
            navRow(L(kind=="entry" ? "实验记录":"实验方案"),icon:kind=="entry" ? "doc.text":"list.clipboard",selected:n.scope==kind) {
              dismiss();chooseScope(kind)
            }
          }
          Text(L("数据库")).font(.system(size:12,weight:.semibold)).foregroundStyle(Ink.muted)
            .padding(.horizontal,10).padding(.top,16).padding(.bottom,6)
          ForEach(n.projects){p in
            let active=p.id==n.projectID
            navRow(p.raw.object("payload").string("name"),icon:active ? "folder.open":"folder",selected:active && n.folder.isEmpty) {
              dismiss()
              if active {chooseFolder("")} else {n.openProject(p.id)}
            }
            if active {
              ForEach(folders,id:\.self) {folder in
                navRow(folder,icon:"folder",selected:n.folder==folder){dismiss();chooseFolder(folder)}.padding(.leading,16)
              }
            }
          }
          if editing {
            HStack {
              Text(L(n.scope=="entry" ? "最近记录":"方案列表")).fontWeight(.semibold)
              Spacer()
              Text(String(n.entries.count)).monospacedDigit()
            }.font(.system(size:12)).foregroundStyle(Ink.muted).padding(.horizontal,10).padding(.top,16).padding(.bottom,6)
            ForEach(n.entries){record in
              navRow(record.raw.object("payload").string("name"),icon:n.scope=="protocol" ? "list.clipboard":"doc.text",selected:record.id==n.selectedID){
                dismiss();n.open(record)
              }
            }
            if n.entries.isEmpty && !n.query.isEmpty {Text(L("没有匹配的记录")).font(.caption).foregroundStyle(Ink.muted).padding(10)}
          }
        }.padding(.horizontal,8).padding(.vertical,12)
      }
    }.background(Ink.sidebar)
  }
  private func navRow(_ title:String,icon:String,selected:Bool,action:@escaping()->Void)->some View {
    Button(action:action) {
      HStack(spacing:9) {
        Image(systemName:icon).foregroundStyle(selected ? Ink.accent:Ink.muted).frame(width:17)
        Text(title).lineLimit(1).font(.system(size:13,weight:selected ? .medium:.regular))
      }.padding(.horizontal,10).frame(maxWidth:.infinity,minHeight:34,alignment:.leading)
        .background(selected ? Ink.selected:Color.clear,in:RoundedRectangle(cornerRadius:9,style:.continuous))
        .contentShape(Rectangle())
    }.buttonStyle(.plain).help(title).accessibilityAddTraits(selected ? .isSelected:[])
  }
  private func projectMenu(standalone:Bool) -> some View {
    Menu {
      if standalone {
        ForEach(n.projects){p in Button(p.raw.object("payload").string("name")){n.openProject(p.id)}}
        if !folders.isEmpty {
          Divider()
          Button(L("全部")){chooseFolder("")}
          ForEach(folders,id:\.self){folder in Button(folder){chooseFolder(folder)}}
        }
        Divider()
      }
      Button(L("新建数据库…")){projectName="";naming=true}
      if !n.projectID.isEmpty {
        Button(L("新建文件夹")){folderName="";namingFolder=true}
        Divider()
        Button(L("打开数据库")){m.openResearchProject(n.projectID,database:true)}
        Button(L("关联本地文件夹与文献集合…")){configuringProject=true}
        Button(L("数据与结果")){showingProjectResources=true}
        Button(L("电池工具")){showingBatteryKit=true}.help(L("电池研究卡片与本地分析工具"))
        Button(L("回收站")){showingTrash=true}
      }
    } label: {
      Label(n.projectID.isEmpty ? L("新建数据库…"):projectNameLabel,systemImage:"folder").lineLimit(1)
    }.menuStyle(.borderlessButton).frame(maxWidth:210,alignment:.leading).disabled(n.busy)
  }
  private func workspace(showTitle:Bool,compactToolbar:Bool=false) -> some View {
    VStack(spacing:0){
      HStack(spacing:compactToolbar ? 7 : 10){
        if showTitle && editing {
          SmallButton(icon:"chevron.left",title:"返回实验记录列表") {
            n.run{try await n.save();n.selectedID=""}
          }.disabled(n.busy).accessibilityIdentifier("notebook.backToList")
        }
        if !n.projectID.isEmpty {projectMenu(standalone:showTitle)}
        else if showTitle {NexoTitle(L("实验记录"))}
        if !n.folder.isEmpty && !compactToolbar {
          Image(systemName:"chevron.right").font(.system(size:9)).foregroundStyle(Ink.muted)
          Text(n.folder).lineLimit(1)
        }
        Spacer(minLength:4)
        if editing {
          Text(n.busy ? (n.activity.isEmpty ? L("正在处理…"):n.activity) : L(n.dirty ? "尚未保存" : "已保存"))
            .font(.system(size:11)).lineLimit(1).foregroundStyle(n.dirty ? .orange : Ink.muted)
          if !compactToolbar {SmallButton(icon:"clock.arrow.circlepath",title:"版本历史"){loadHistory()}}
          Menu{
            if compactToolbar {
              Button(L("版本历史"),action:loadHistory).disabled(n.busy)
              Divider()
            }
            Button(L("交给 Codex…"),action:handOffToCodex).disabled(n.busy).accessibilityIdentifier("notebook.codexHandoff")
            if n.payload.string("entryType","entry") != "protocol" {
              Button("加入条件对照…",action:openRecordComparison).disabled(n.busy)
              Divider()
            }
            Button("删除记录",role:.destructive){n.deleteRecord(n.selectedID)}
            Divider()
            Button("复制记录"){duplicate(kind:n.payload.string("entryType","entry"))}
            Button("另存为实验方案"){duplicate(kind:"protocol")}
            Divider()
            Button("导出富文本文档…"){tab="notes";editor.exportRTF(title:n.payload.string("name"),detail:n.payload.string("experimentDate")){n.issue=$0}}
            Button("打印 / 导出 PDF…"){tab="notes";editor.printDocument(title:n.payload.string("name"))}
            Divider()
            Button(n.payload.string("status")=="archived" ? "恢复记录" : "归档记录"){n.edit("status",n.payload.string("status")=="archived" ? "planned" : "archived")}
          }label:{Image(systemName:"ellipsis").frame(width:22,height:24)}
            .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize()
            .accessibilityLabel(L("记录操作")).accessibilityIdentifier("notebook.record.actions")
        }
        if !n.projectID.isEmpty {
          HStack(spacing:4) {
            Button {
              if n.scope=="protocol" {startCreate("protocol")} else {quickCreate()}
            } label: {
              Label(L("新建"),systemImage:"plus")
            }.buttonStyle(StudioButton(primary:true))
              .accessibilityLabel(L(n.scope=="protocol" ? "新建实验方案…" : "新建实验记录…"))
            Menu {
              if n.scope=="protocol" { Button(L("空白记录")){quickCreate()} }
              ForEach(NotebookEntryTemplate.allCases.filter{$0 != .blank}){template in
                Button(template.title){quickCreate(template)}
              }
              Divider()
              Button(L("命名 / 选择数据库…")){startCreate("entry")}
              if n.scope != "protocol" { Button(L("新建实验方案…")){startCreate("protocol")} }
            } label: {
              Label(L("从模板新建…"),systemImage:"chevron.down").labelStyle(.iconOnly).frame(width:22,height:30)
            }.menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize().help(L("从模板新建…"))
          }.fixedSize().disabled(n.busy)
        }
      }.padding(.horizontal,compactToolbar ? 14 : 20).frame(height:48)
      Divider()
      if editing {
        HStack(spacing:16) {
          if n.payload.string("entryType","entry") != "protocol" {tabButton("记录",key:"capture")}
          if n.payload.string("entryType","entry") == "protocol" || reviewingCodexDraft {tabButton("正文",key:"notes")}
          tabButton("关联资料",key:"related")
          Menu {
            if n.payload.string("entryType","entry") != "protocol" && !reviewingCodexDraft {Button(L("正文")){tab="notes"}}
            Button(L("实验条件")){tab="structured"}
            Button(L("实验方案")){tab="protocols"}
            Button(L("信息")){tab="info"}
          } label: {
            Text(L(["notes":"正文","structured":"实验条件","protocols":"实验方案","info":"信息"][tab] ?? "更多操作"))
          }.menuStyle(.borderlessButton).fixedSize()
          Spacer(minLength:0)
          Button(action:analyzeRecord) {Label(L("在聊天中分析"),systemImage:"bubble.left.and.bubble.right")}
            .buttonStyle(.plain).foregroundStyle(Ink.accent).disabled(n.busy)
        }.padding(.horizontal,20).frame(height:43)
        Divider()
        if tab=="capture" { NotebookCaptureView(n:n,addFiles:{attach(capture:true)},openNotes:{tab="notes"}).id(n.selectedID) }
        else if tab=="structured" {
          ScrollView {VStack(alignment:.leading,spacing:20) {
            if !n.payload.object("userCard").isEmpty{UserCardView(n:n).id(n.selectedID)}else{StructuredExperimentView(n:n,showNotes:{tab="notes"},addAttachment:{attach()}).id(n.selectedID)}
            recordResources
            ResearchRecordResultsView(projectID:n.projectID,recordID:n.selectedID,revision:n.revision).environmentObject(m)
            if !attachments.isEmpty {attachmentRows}
          }.padding(24).frame(maxWidth:1000).frame(maxWidth:.infinity,alignment:.topLeading)}
        }
        else if tab=="notes" {document}
        else if tab=="protocols" {protocolPage}
        else if tab=="related" {relatedPage}
        else {metadataPage}
      } else {recordList(standalone:showTitle)}
    }.background(Ink.canvas)
  }
  private func tabButton(_ name:String,key:String)->some View{
    Button{tab=key}label:{Text(L(name)).font(.system(size:12,weight:tab==key ? .semibold : .regular)).foregroundStyle(tab==key ? Ink.accent : Ink.muted).frame(height:43).overlay(alignment:.bottom){if tab==key{Rectangle().fill(Ink.accent).frame(height:2)}}}.buttonStyle(.plain).accessibilityAddTraits(tab == key ? .isSelected:[])
  }
  private func recordList(standalone:Bool) -> some View{
    VStack(alignment:.leading,spacing:0){
      if !n.projectID.isEmpty {
        HStack(spacing:12) {
          if standalone {
            Picker(L("实验记录"),selection:Binding(get:{n.scope},set:chooseScope)) {
              Text(L("实验记录")).tag("entry")
              Text(L("实验方案")).tag("protocol")
            }.pickerStyle(.segmented).labelsHidden().fixedSize()
            searchField
          } else {
            Text(L(n.scope=="protocol" ? "实验方案":"实验记录")).font(.system(size:17,weight:.semibold))
            Spacer()
          }
          Menu {
            ForEach(["全部","draft","planned","running","complete","failed","archived"],id:\.self){status in
              Button(status=="全部" ? L("全部状态"):L(statusName(status))){n.filter=status}
            }
          } label:{
            Label(n.filter=="全部" ? L("全部状态"):L(statusName(n.filter)),systemImage:"line.3.horizontal.decrease")
          }.menuStyle(.borderlessButton).fixedSize()
        }.padding(.horizontal,20).frame(height:52)
      }
      if n.projectID.isEmpty {
        VStack(spacing: 12) {
          if n.projects.isEmpty && n.scope=="entry" {
            Button(L("记录观察")) {quickCreate()}.buttonStyle(StudioButton(primary:true)).disabled(n.busy)
            Button(L("新建数据库…")){projectName="";naming=true}.buttonStyle(.link).disabled(n.busy)
          } else if n.projects.isEmpty {
            Button(L("新建数据库…")) { projectName = ""; naming = true }.buttonStyle(StudioButton(primary: true))
          } else {
            if standalone {
              Menu(L("选择数据库")) {
                ForEach(n.projects) { p in Button(p.raw.object("payload").string("name")) { n.openProject(p.id) } }
              }.fixedSize()
            } else { Text(L("从左侧选择数据库")).foregroundStyle(Ink.muted) }
            Button(L("新建数据库…")){projectName="";naming=true}.buttonStyle(.link)
          }
        }.frame(maxWidth: .infinity, maxHeight: .infinity)
      }else{
        ScrollView{LazyVStack(spacing:0){ForEach(n.entries){record in
          let payload=record.raw.object("payload")
          let status=NotebookModel.displayedStatus(payload.string("status","planned"),state:record.raw.string("state"))
          Button {n.open(record)} label: {
            HStack(spacing:12) {
              Image(systemName:n.scope=="protocol" ? "list.clipboard" : "doc.text").foregroundStyle(Ink.accent)
              VStack(alignment:.leading,spacing:5) {
                Text(payload.string("name")).fontWeight(.medium).lineLimit(1)
                let excerpt = NotebookWorkflow.observationExcerpt(payload)
                if !excerpt.isEmpty {Text(excerpt).font(.caption).foregroundStyle(Ink.muted).lineLimit(1)}
              }.frame(maxWidth:.infinity,alignment:.leading)
              statusPill(status)
            }.padding(.horizontal,28).frame(height:60).contentShape(Rectangle())
          }.buttonStyle(.plain).contextMenu{Button("删除记录",role:.destructive){n.deleteRecord(record.id)}}
          Divider().padding(.leading,28)
        };if n.entries.isEmpty{Text(n.query.isEmpty ? (n.filter=="draft" ? L("当前范围没有待审核草稿"):L(n.scope=="protocol" ? "暂无实验方案":"暂无实验记录")) : "没有匹配的记录").foregroundStyle(Ink.muted).padding(40)}}}
      }
    }.frame(maxWidth:.infinity,maxHeight:.infinity)
  }
  private var document: some View {
    VStack(spacing:0){
      formattingToolbar
      Divider()
      ScrollView{
        VStack(alignment:.leading,spacing:18){
          HStack(spacing:12) {
            TextField("未命名实验",text:field("name")).textFieldStyle(.plain)
              .font(.system(size:26,weight:.semibold)).accessibilityLabel("实验标题")
            documentStatus
          }
          Rectangle().fill(Ink.accent.opacity(0.45)).frame(height:1)
          HStack{Image(systemName:"calendar");Text(n.payload.string("experimentDate").trimmingCharacters(in:.whitespacesAndNewlines).isEmpty ? "实验日期未记录" : n.payload.string("experimentDate"));Spacer();if n.payload.string("entryType")=="protocol"{Label("可复用方案",systemImage:"list.clipboard")}}.font(.system(size:11,weight:.medium)).foregroundStyle(Ink.muted)
          if !n.payload.object("proposalSource").isEmpty {
            HStack(spacing:10) {
              Label(L(n.reviewState=="draft" ? "AI 建议草稿 · 尚未执行" : "由分析建议建立的实验计划"),systemImage:"sparkles").font(.caption)
              Spacer(minLength:4)
              Button(L("来源分析")){proposalResult=ResearchResultRequest(id:n.payload.object("proposalSource").string("resourceId"),projectID:n.projectID)}
              if n.reviewState=="draft"{Button(L("确认为计划"),action:confirmDraft).buttonStyle(StudioButton()).disabled(n.busy)}
            }
          }
          ZStack(alignment:.topLeading){
            if n.payload.string("notes").isEmpty && n.payload.string("notesRTF").isEmpty {
              Text(L("写下实验步骤、条件或观察结果…")).font(.system(size:15)).foregroundStyle(Ink.muted).padding(.top,12).allowsHitTesting(false)
            }
            NotebookRichEditor(identity:n.selectedID,text:n.payload.string("notes"),rtf:n.payload.string("notesRTF"),controller:editor,height:$editorHeight){text,rtf in n.edit("notesRTF",rtf);n.edit("notes",text)}.frame(height:editorHeight)
          }
          recordResources
          ResearchRecordResultsView(projectID:n.projectID,recordID:n.selectedID,revision:n.revision).environmentObject(m)
          if !attachments.isEmpty{Divider();Text(L("附件")).font(.system(size:12,weight:.semibold)).foregroundStyle(Ink.muted);attachmentRows}
        }.padding(.horizontal,36).padding(.top,32).padding(.bottom,60).frame(maxWidth:1000).frame(maxWidth:.infinity,alignment:.top)
      }
    }
  }
  @ViewBuilder private var documentStatus: some View {
    let status=NotebookModel.displayedStatus(n.payload.string("status","planned"),state:n.reviewState)
    if reviewingCodexDraft && n.payload.object("proposalSource").isEmpty {
      statusPill(status).fixedSize()
      if !draftEvidence.isEmpty { Button(L("查看依据")) { tab="related" }.buttonStyle(.link) }
      Button("确认为计划",action:confirmDraft).buttonStyle(StudioButton()).disabled(n.busy).fixedSize()
    } else {
      Menu {
        ForEach(["planned","running","complete","failed","archived"],id:\.self){state in
          Button(statusName(state)){n.edit("status",state)}
            .disabled(n.reviewState=="draft" && !["planned","archived"].contains(state))
        }
      } label: {statusPill(status)}.menuStyle(.borderlessButton).fixedSize()
    }
  }
  private var recordResources: some View {
    let count = links.count + databaseLinks.count + linkedFolders.count + draftEvidence.count
    return VStack(alignment:.leading,spacing:10) {
      if count > 0 {
        DisclosureGroup(isExpanded:$expandedResources) {
          VStack(alignment:.leading,spacing:8) {
            databaseResourceLinks
            ForEach(Array(links.enumerated()),id:\.offset){_,link in
              HStack(spacing:9){
                Button{openLink(link)}label:{Label(link.string("title","关联资料"),systemImage:resourceIcon(link.string("kind"))).lineLimit(1).frame(maxWidth:.infinity,alignment:.leading)}.buttonStyle(.plain)
                if link.string("kind")=="literature"{Text(String(format:L("第 %ld 页"),max(1,link.int("page")))).font(.caption).foregroundStyle(Ink.muted)}
                SmallButton(icon:"text.badge.plus",title:"将此资料卡插入正文"){insertIntoDocument{editor.insertReference(id:link.string("resourceId",link.string("id")),title:link.string("title","关联资料"))}}.disabled(link.string("resourceId",link.string("id")).isEmpty)
              }
            }
            draftEvidenceRows
          }.padding(.top,4)
        } label: {
          Text(L("本次记录的资料")+" · \(count)").font(.callout.weight(.medium))
        }
      }
      resourceActions
    }.frame(maxWidth:.infinity,alignment:.leading)
  }
  @ViewBuilder private var databaseResourceLinks: some View {
    ForEach(linkedFolders) { folder in
      let payload=folder.raw.object("payload")
      let members=payload.object("members")
      DisclosureGroup {
        ForEach(members.keys.sorted(),id:\.self) {path in
          let datasetID=members.object(path).string("id")
          if n.records.contains(where:{$0.id==datasetID && $0.kind=="dataset"}) {
            Button(path) {
              let origin=NotebookBrowsingPosition(projectID:n.projectID,recordID:n.selectedID,tab:tab,runReceipt:runReceipt)
              n.run {try await m.openResearchDataset(projectID:origin.projectID,datasetID:datasetID,from:origin)}
            }.buttonStyle(.link).disabled(n.busy)
          }
        }
      } label:{Label(payload.string("name","数据文件夹"),systemImage:"folder")}
    }
    ForEach(databaseLinks) {association in
      let datasetID=association.raw.object("payload").string("dataset_id")
      let dataset=n.records.first{$0.id==datasetID}?.raw.object("payload") ?? [:]
      let asset=n.records.first{$0.id==dataset.string("asset_id")}?.raw.object("payload") ?? [:]
      Button {
        let origin=NotebookBrowsingPosition(projectID:n.projectID,recordID:n.selectedID,tab:tab,runReceipt:runReceipt)
        n.run {try await m.openResearchDataset(projectID:origin.projectID,datasetID:datasetID,from:origin)}
      } label:{
        Label(asset.string("filename",dataset.string("name","已关联数据集")),systemImage:"externaldrive.badge.checkmark")
          .lineLimit(2).frame(maxWidth:.infinity,alignment:.leading)
      }.buttonStyle(.plain).foregroundStyle(Ink.accent).help("打开数据库中关联的原始数据").disabled(n.busy)
    }
  }
  @ViewBuilder private var draftEvidenceRows: some View {
    if !draftEvidence.isEmpty {
      VStack(alignment:.leading,spacing:8) {
        Text("Codex 提交时的依据").font(.system(size:12,weight:.semibold))
        ResearchEvidenceRecords(evidence:["projectId":n.projectID,
            "records":draftEvidence.filter{$0.string("kind")=="record"}],draftID:n.selectedID)
        ForEach(Array(draftEvidence.filter{$0.string("kind") != "record"}.enumerated()),id:\.offset){_,source in
          let paper=source.string("kind")=="literature"
          let version=paper ? "第 \(source.int("page")) 页" : "v\(source.int("revision"))"
          Button {
            if paper {openLink(source)}
            else {draftDataset=DraftDatasetRequest(projectID:n.projectID,reference:source)}
          } label: {
            Label(source.string("title","归档来源")+" · "+version,systemImage:paper ? "books.vertical" : "tablecells")
                .font(.system(size:11)).multilineTextAlignment(.leading)
          }.buttonStyle(.plain).foregroundStyle(Ink.accent).disabled(n.busy)
        }
      }
    }
  }
  private var resourceActions: some View {
    HStack(spacing:12){
      Button{insertingReferences=false;showLinks=true}label:{Label(L("关联资料"),systemImage:"link")}
      Button{attach()}label:{Label(L("添加附件"),systemImage:"paperclip")}
      Menu{Button("日期分节"){insertIntoDocument{editor.insertDay()}};Button("表格…"){tab="notes";showingTable=true};Button("研究卡片…"){showingBatteryKit=true};Divider();Button("查看实验方案"){tab="protocols"};ForEach(protocols.filter{$0.id != n.selectedID}){p in Button("插入："+p.raw.object("payload").string("name")){applyProtocol(p)}}}label:{Label(L("方案 / 记录"),systemImage:"list.clipboard")}.menuStyle(.borderlessButton).fixedSize()
    }.buttonStyle(.plain).font(.system(size:11)).foregroundStyle(Ink.accent).disabled(n.busy)
  }
  private func resourceIcon(_ kind:String)->String{["literature":"books.vertical","data":"tablecells","figure":"chart.xyaxis.line","chat":"text.bubble"][kind] ?? "doc"}
  private func openRecordComparison(){
    let id=n.selectedID, project=n.projectID
    n.run {
      try await n.save()
      guard id==n.selectedID,project==n.projectID else{return}
      comparison=ConditionComparisonRequest(projectID:project,source:["kind":"record","recordId":id,
        "recordRevision":n.revision,"title":n.payload.string("name")])
    }
  }
  private var formattingToolbar: some View{
    ViewThatFits(in:.horizontal){toolbarFull;HStack{insertMenu;paragraphMenu;SmallButton(icon:"bold",title:"粗体"){editor.format("bold")};SmallButton(icon:"checklist",title:"待办 / 切换完成"){editor.format("check")};Spacer()}.padding(.horizontal,14).frame(height:38)}.background(Ink.sidebar.opacity(0.45))
  }
  private var toolbarFull: some View{
    HStack(spacing:2){SmallButton(icon:"arrow.uturn.backward",title:"撤销"){editor.editor?.undoManager?.undo()};SmallButton(icon:"arrow.uturn.forward",title:"重做"){editor.editor?.undoManager?.redo()};Divider().frame(height:16).padding(.horizontal,5);insertMenu;paragraphMenu;Divider().frame(height:16).padding(.horizontal,5)
      ForEach([("bold","粗体"),("italic","斜体"),("underline","下划线"),("strikethrough","删除线"),("textformat.superscript","上标"),("textformat.subscript","下标")],id:\.0){icon,title in SmallButton(icon:icon,title:title){editor.format(["strikethrough":"strike","textformat.superscript":"superscript","textformat.subscript":"subscript"][icon] ?? icon)}}
      Divider().frame(height:16).padding(.horizontal,5);SmallButton(icon:"list.bullet",title:"项目列表"){editor.format("bullet")};SmallButton(icon:"list.number",title:"编号步骤"){editor.format("number")};SmallButton(icon:"checklist",title:"待办 / 切换完成"){editor.format("check")};Spacer(minLength:0)
    }.padding(.horizontal,14).frame(height:38)
  }
  private var paragraphMenu:some View{Menu{Button("正文"){editor.format("body")};Button("标题 1"){editor.format("heading1")};Button("标题 2"){editor.format("heading2")}}label:{Text("正文").font(.system(size:11)).frame(width:42)}.menuStyle(.borderlessButton).fixedSize()}
  private var insertMenu:some View{
    Menu{
      Button("研究卡片…"){showingBatteryKit=true}
      Button("日期分节"){editor.insertDay()}
      Button("表格…"){showingTable=true}
      Button("待办步骤"){editor.format("check")}
      Divider();Button("附件…"){attach()};Button("资料卡片…"){insertingReferences=true;showLinks=true};Button("关联数据或文献…"){insertingReferences=false;showLinks=true};Button("实验方案…"){tab="protocols"}
    }label:{Text("插入").font(.system(size:11)).frame(width:42)}.menuStyle(.borderlessButton).fixedSize().workspacePage(isPresented:$showingTable){VStack(alignment:.leading,spacing:16){Text("插入表格").font(.headline);Stepper("\(rows) 行",value:$rows,in:2...30);Stepper("\(columns) 列",value:$columns,in:2...10);Button("插入"){editor.insertTable(rows:rows,columns:columns);showingTable=false}.buttonStyle(StudioButton(primary:true))}.padding(20).frame(width:210)}
  }
  private var protocolPage:some View{
    ScrollView{VStack(alignment:.leading,spacing:20){
      HStack{Text(L("实验方案")).font(.system(size:22,weight:.semibold));Spacer();Button("新建方案"){startCreate("protocol")}.buttonStyle(StudioButton())}
      Text("把常用材料和操作保存为方案。插入到记录后独立编辑，原方案保持不变。").foregroundStyle(Ink.muted)
      let used=n.payload.objects("protocolLinks")
      if !used.isEmpty{Text("本条记录使用的方案").font(.headline);ForEach(Array(used.enumerated()),id:\.offset){_,p in Label(p.string("name")+" · v\(p.int("revision"))",systemImage:"checkmark.circle").foregroundStyle(Ink.muted)}}
      ForEach(protocols.filter{$0.id != n.selectedID}){p in HStack{VStack(alignment:.leading,spacing:5){Text(p.raw.object("payload").string("name")).fontWeight(.medium);Text(p.raw.object("payload").string("notes")).lineLimit(2).foregroundStyle(Ink.muted).font(.caption)};Spacer();Button("查看"){n.open(p)};Button("插入记录"){applyProtocol(p)}.buttonStyle(StudioButton())}.padding(16).background(Ink.sidebar,in:RoundedRectangle(cornerRadius:8))}
      if protocols.filter({$0.id != n.selectedID}).isEmpty{Text("还没有可用方案。先新建一份，写入可重复使用的步骤。").foregroundStyle(Ink.muted).padding(.vertical,30)}
    }.padding(32).frame(maxWidth:900,alignment:.leading).frame(maxWidth:.infinity,alignment:.topLeading)}
  }
  private var relatedPage:some View{
    ScrollViewReader { proxy in
      ScrollView{VStack(alignment:.leading,spacing:22){
        HStack(spacing:10) {
          Text(n.payload.string("name","未命名实验")).font(.system(size:22,weight:.semibold))
            .lineLimit(2).frame(maxWidth:.infinity,alignment:.leading)
          Button(L("添加关联")){showLinks=true}.buttonStyle(StudioButton()).fixedSize()
          Button(L("添加附件")){attach()}.buttonStyle(StudioButton()).fixedSize()
        }
        if links.isEmpty && databaseLinks.isEmpty && linkedFolders.isEmpty && attachments.isEmpty && draftEvidence.isEmpty && (n.payload["agentResultIds"] as? [String] ?? []).isEmpty && runReceipt == nil{Text(L("将本次实验的数据、图表和参考文献放在一起。")).foregroundStyle(Ink.muted)}
        if !databaseLinks.isEmpty || !linkedFolders.isEmpty {
          VStack(alignment:.leading,spacing:10) {
            Text(L("原始数据")).font(.headline)
            databaseResourceLinks
          }
        }
        draftEvidenceRows
        ForEach(Array(links.enumerated()),id:\.offset){index,link in linkedCard(link,index:index)}
        if !attachments.isEmpty{Text(L("附件")).font(.headline);attachmentRows}
        ResearchRecordResultsView(projectID:n.projectID,recordID:n.selectedID,revision:n.revision,targetReceipt:runReceipt) { anchor in
          proxy.scrollTo(anchor,anchor:.center)
        }.environmentObject(m)
      }.padding(32).frame(maxWidth:900,alignment:.leading).frame(maxWidth:.infinity,alignment:.topLeading)}
    }
  }
  private var attachmentRows:some View{
    VStack(alignment:.leading,spacing:10){ForEach(attachments,id:\.self){id in HStack{
      Button{n.run{let r=try await n.rpc("labOpenRecordAsset",["project_id":n.projectID,"id":id]);NSWorkspace.shared.open(URL(fileURLWithPath:r.string("path")))}}label:{Label(n.records.first{$0.id==id}?.raw.object("payload").string("filename") ?? "附件",systemImage:"doc").lineLimit(2)}.buttonStyle(.plain).foregroundStyle(Ink.accent)
      Spacer();SmallButton(icon:"xmark",title:"从记录移除附件"){n.edit("attachment_ids",attachments.filter{$0 != id})}
    }.padding(12).background(Ink.sidebar,in:RoundedRectangle(cornerRadius:6))}}
  }
  private var metadataPage:some View{
    ScrollView{VStack(alignment:.leading,spacing:24){Text("记录信息").font(.system(size:22,weight:.semibold));LabeledContent(L("数据库"),value:projectNameLabel);HStack{Text("文件夹");Spacer();Picker("",selection:field("folder")){Text(L("数据库根目录")).tag("");ForEach(folders,id:\.self){Text($0).tag($0)}}.frame(width:220)};HStack{Text("实验日期");Spacer();TextField("YYYY-MM-DD",text:field("experimentDate")).textFieldStyle(.roundedBorder).frame(width:160)};LabeledContent("类型",value:n.payload.string("entryType")=="protocol" ? "实验方案" : "实验记录");LabeledContent("当前版本",value:"v\(n.revision)");Divider();Button("查看版本历史"){loadHistory()};Text("修改会自动保存。恢复旧版会新增一个版本，原有版本仍然保留。").font(.caption).foregroundStyle(Ink.muted)}.padding(32).frame(maxWidth:700,alignment:.leading).frame(maxWidth:.infinity,alignment:.topLeading)}
  }
  private func linkedCard(_ link:[String:Any],index:Int)->some View {
    HStack(alignment:.top,spacing:12){
      Image(systemName:resourceIcon(link.string("kind"))).foregroundStyle(Ink.accent)
      VStack(alignment:.leading,spacing:8){
        Button{openLink(link)}label:{Text(link.string("title","关联资料")).fontWeight(.medium).multilineTextAlignment(.leading).frame(maxWidth:.infinity,alignment:.leading)}.buttonStyle(.plain)
        if link.string("kind")=="literature" {
          Text(L(ResearchEvidencePurpose.title(link.string("purpose")))+" · "+String(format:L("第 %@ 页"),String(max(1,link.int("page"))))).font(.caption).foregroundStyle(Ink.muted)
          if !link.string("excerpt").isEmpty{Text(link.string("excerpt")).font(.system(size:12)).lineLimit(5).textSelection(.enabled)}
          if !link.string("note").isEmpty{Text(link.string("note")).font(.caption).foregroundStyle(Ink.muted).textSelection(.enabled)}
        }
      }
      SmallButton(icon:"xmark",title:"移除关联"){var a=links;a.remove(at:index);n.edit("researchLinks",a)}
    }.padding(16).background(Ink.sidebar,in:RoundedRectangle(cornerRadius:8))
  }
  private var createSheet:some View{
    VStack(alignment: .leading, spacing: 16) {
      Text(L(newKind == "protocol" ? "新建实验方案" : "新建记录")).font(.title3.weight(.semibold))
      TextField(L("名称"), text: $newName).textFieldStyle(.roundedBorder).onSubmit { createRecord() }
      if addingDatabase {
        HStack {
          TextField(L("新数据库名称"), text: $projectName).textFieldStyle(.roundedBorder)
          Button(L("创建并选择")) {
            n.createProject(projectName.trimmingCharacters(in: .whitespacesAndNewlines)) { id in
              newProject = id
              addingDatabase = false
            }
          }.disabled(projectName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
          if !n.projects.isEmpty { Button(L("取消")) { addingDatabase = false } }
        }
      } else {
        HStack {
          Picker(L("数据库"), selection: $newProject) {
            Text(L("选择数据库")).tag("")
            ForEach(n.projects) { p in Text(p.raw.object("payload").string("name")).tag(p.id) }
          }
          Button(L("新建数据库…")) { projectName = ""; addingDatabase = true }
        }
      }
      if newKind != "protocol" {
        Picker(L("起始内容"), selection: $newTemplate) {
          ForEach(NotebookEntryTemplate.allCases) { Text(L($0.title)).tag($0) }
        }
      }
      if !n.issue.isEmpty { Text(n.issue).font(.caption).foregroundStyle(.orange) }
      HStack {
        Button(L("取消")) { creating = false }
        Spacer()
        Button(L("创建")) { createRecord() }.buttonStyle(StudioButton(primary: true))
          .disabled(addingDatabase || newProject.isEmpty || newName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
      }
    }.disabled(n.busy).padding(28).frame(maxWidth: 490, alignment: .leading)
  }
  private func nameSheet(title:String,name:Binding<String>,action:@escaping()->Void)->some View{VStack(alignment:.leading,spacing:20){Text(L(title)).font(.title3);TextField("名称",text:name).textFieldStyle(.roundedBorder).onSubmit{if !name.wrappedValue.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty{action()}};HStack{Spacer();Button("取消"){naming=false;namingFolder=false};Button("创建",action:action).buttonStyle(StudioButton(primary:true)).disabled(name.wrappedValue.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty)}}.padding(28).frame(maxWidth:400,alignment:.leading)}
  private var historySheet:some View{
    VStack(spacing:0){HStack{Text("版本历史").font(.system(size:20,weight:.semibold));Spacer();Button("完成"){showHistory=false}}.padding(22);Divider();HSplitView{
      ScrollView{VStack(spacing:4){ForEach(history.indices,id:\.self){i in let r=history[i];Button{selectedVersion=r.int("revision")}label:{VStack(alignment:.leading,spacing:6){Text("版本 \(r.int("revision"))").fontWeight(.medium);Text(String(r.string("updated_at").prefix(19)).replacingOccurrences(of:"T",with:" ")).font(.caption).foregroundStyle(Ink.muted)}.padding(12).frame(maxWidth:.infinity,alignment:.leading).background(selectedVersion==r.int("revision") ? Ink.soft : .clear,in:RoundedRectangle(cornerRadius:6))}.buttonStyle(.plain)}}.padding(10)}.frame(width:190)
      if let version=history.first(where:{$0.int("revision")==selectedVersion}){VStack(alignment:.leading,spacing:16){Text(version.object("payload").string("name")).font(.title3);historyMaterials(version.object("payload"));HStack{Text("恢复会保留全部历史").font(.caption).foregroundStyle(Ink.muted);Spacer();Button("复制此版本"){duplicate(kind:version.object("payload").string("entryType","entry"),version:selectedVersion);showHistory=false};Button("恢复此版本"){restore(selectedVersion);showHistory=false}.buttonStyle(StudioButton(primary:true)).disabled(selectedVersion==n.revision)}}.padding(22)}
    }}.frame(maxWidth:800,maxHeight:.infinity,alignment:.topLeading)
  }
  private func historyMaterials(_ payload:[String:Any])->some View {
    let captured=payload.string("captureText")
    let notes=payload.string("notes")
    let summary=payload.object("captureAnalysis").string("summary")
    let images=payload["captureImageIds"] as? [String] ?? []
    return ScrollView {
      VStack(alignment:.leading,spacing:12) {
        if !captured.isEmpty {
          Text(L("实验原始记录")).font(.headline)
          Text(captured).textSelection(.enabled)
        }
        if !notes.isEmpty {
          if !captured.isEmpty {Text(L("正文")).font(.headline)}
          Text(notes).textSelection(.enabled)
        }
        if !images.isEmpty {
          Text(L("图片")).font(.headline)
          ForEach(images,id:\.self) { id in
            let asset=n.records.first{$0.id==id && $0.kind=="asset"}
            Button {
              let project=n.projectID
              n.run {
                let result=try await n.rpc("labOpenRecordAsset",["project_id":project,"id":id])
                NSWorkspace.shared.open(URL(fileURLWithPath:result.string("path")))
              }
            } label: {
              Label(asset?.raw.object("payload").string("filename") ?? id,systemImage:"photo").lineLimit(2)
            }.buttonStyle(.plain).disabled(asset==nil)
          }
        }
        if !summary.isEmpty {
          Divider()
          Text(L("AI 摘要")).font(.headline)
          Text(summary).textSelection(.enabled)
        }
      }.frame(maxWidth:.infinity,alignment:.leading)
    }
  }
  private func statusName(_ s:String)->String{["draft":"待审核","planned":"计划中","running":"进行中","complete":"已完成","failed":"未达预期","archived":"已归档"][s] ?? s}
  private func statusPill(_ s:String)->some View{let color=s=="running" ? Ink.accent : s=="complete" ? Color.green : Ink.muted;return HStack(spacing:5){Circle().fill(color).frame(width:5,height:5);Text(statusName(s))}.font(.system(size:11)).foregroundStyle(color).padding(.horizontal,8).padding(.vertical,5).background(color.opacity(0.09),in:Capsule())}
  private func field(_ key:String)->Binding<String>{Binding(get:{n.payload.string(key)},set:{n.edit(key,$0)})}
  private func startCreate(_ kind: String) {
    newKind = kind
    newName = ""; newTemplate = .blank; newProject = n.projectID
    addingDatabase = n.projects.isEmpty
    projectName = ""; n.issue = ""; creating = true
  }

  private func createRecord() {
    let name = newName.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !addingDatabase, !n.busy, !newProject.isEmpty, !name.isEmpty else { return }
    let project = newProject, kind = newKind, notes = newTemplate.notes
    let folder = project == n.projectID ? n.folder : ""
    n.run {
      if project != n.projectID { try await n.switchProject(project) } else { try await n.save() }
      let row = try await n.rpc("notebookSave", ["project_id": project, "payload": [
        "name": name, "entryType": kind, "folder": folder, "status": "planned", "experimentDate": "",
        "notes": notes, "researchLinks": [], "structuredExperiment": StructuredExperimentDraft.empty()
      ]])
      n.scope = kind; n.folder = folder; n.accept(row)
      creating = false
      try await n.load()
    }
  }
  private func quickCreate(_ template:NotebookEntryTemplate = .blank){
    guard !n.busy else{return}
    createQuickEntry(template)
  }
  private func createQuickEntry(_ template:NotebookEntryTemplate = .blank, in requestedProject:String?=nil) {
    n.run {
      try await n.save()
      if let requestedProject {
        if requestedProject != n.projectID {try await n.switchProject(requestedProject)}
      } else if n.projectID.isEmpty {
        if n.projects.count > 1 {
          newTemplate=template
          choosingQuickProject=true
          return
        }
        let project:String
        if let only=n.projects.first {project=only.id}
        else {project=try await n.rpc("notebookProjectCreate",["name":L("实验记录")]).string("id")}
        guard !project.isEmpty else {throw WorkflowInputError(L("请刷新数据库列表后重试"))}
        try await n.switchProject(project)
      }
      let project=n.projectID,folder=n.folder
      let name=NotebookWorkflow.draftTitle(kind:"entry",date:NotebookModel.today,existing:n.records.map{$0.raw.object("payload").string("name")})
      let r=try await n.rpc("notebookSave",["project_id":project,"payload":["name":name,"entryType":"entry","folder":folder,"status":"planned","experimentDate":"","notes":template.notes,"researchLinks":[],"structuredExperiment":StructuredExperimentDraft.empty()]])
      n.scope="entry";n.query="";n.filter="全部";n.accept(r);try await n.load()
    }
  }
  private func loadHistory(){n.run{try await n.save();history=(try await n.rpc("notebookHistory",["project_id":n.projectID,"id":n.selectedID])).objects("revisions").reversed();selectedVersion=n.revision;showHistory=true}}
  private func duplicate(kind:String,version:Int?=nil){n.run{try await n.save();var args:[String:Any]=["project_id":n.projectID,"id":n.selectedID,"entryType":kind];if let version{args["revision"]=version};let r=try await n.rpc("notebookDuplicate",args);n.scope=kind;n.accept(r);try await n.load()}}
  private func restore(_ version:Int){n.run{try await n.save();let r=try await n.rpc("notebookRestore",["project_id":n.projectID,"id":n.selectedID,"revision":version,"expected_revision":n.revision]);n.accept(r);try await n.load()}}
  private func insertIntoDocument(_ insertion:@escaping()->Void){
    if tab=="notes",editor.editor != nil{insertion()}
    else{editor.pendingInsertion=insertion;tab="notes"}
  }
  private func insertResearchCard(_ text:String,_ source:[String:Any]) {
    insertIntoDocument {
      editor.insert(text)
      var cards=n.payload.objects("researchCards");cards.append(source);n.edit("researchCards",Array(cards.suffix(100)))
    }
  }
  private func applyProtocol(_ p:Entry){
    // The source version is kept with the entry; later edits never alter the protocol.
    let source=p.raw.object("payload")
    insertIntoDocument {editor.insert("\n"+source.string("name")+"\n");editor.insert(source.string("notes"),rtf:source.string("notesRTF"));var refs=n.payload.objects("protocolLinks");refs.append(["id":p.id,"revision":p.raw.int("revision"),"name":source.string("name")]);n.edit("protocolLinks",refs)}
  }
  private func analyzeRecord() {
    let project=n.projectID, record=n.selectedID
    n.run {
      try await n.save()
      guard n.projectID == project, n.selectedID == record else {return}
      let session=try await n.rpc("notebookOpenChat",["project_id":project,"id":record])
      if m.showingNotebook, n.projectID == project, n.selectedID == record {m.acceptPreparedProjectChat(session)}
    }
  }
  private func handOffToCodex() {
    let projectID=n.projectID, recordID=n.selectedID
    guard !projectID.isEmpty, !recordID.isEmpty else{return}
    n.run {
      try await n.save()
      guard n.projectID==projectID, n.selectedID==recordID, n.revision>0 else{return}
      m.codexHandoffTask=CodexHandoffTask(projectID:projectID,recordID:recordID,revision:n.revision,
                                        title:n.payload.string("name","实验记录"))
      m.showingSettings=true
    }
  }
  private func confirmDraft() {
    n.run {
      try await n.save()
      let result=try await n.rpc("notebookConfirmDraft",["project_id":n.projectID,"id":n.selectedID,"expected_revision":n.revision])
      n.accept(result)
      try await n.load()
    }
  }
  private func openLink(_ link: [String: Any]) {
    n.run {
      try await n.save()
      if link.string("kind") == "literature" {
        let source = try await ResearchEvidenceDraft.sourcePreview(link, in:n)
        sourcePreview = LiteratureEvidenceSource(resolved:source)
      } else {
        if !link.string("resourceId").isEmpty {
          m.apply(try await n.rpc("researchOpenResource",["project_id":n.projectID,"resourceId":link.string("resourceId")]))
          m.showSection(.chat)
          try await m.refreshReferences()
          if link.string("kind")=="figure" {m.setFocusMode("chart")}
          else {m.selectedReferences=m.references.filter{$0.id==link.string("id")}}
          return
        }
        m.apply(try await n.rpc("sessionGet", ["id": link.string("chatId")]))
        m.showSection(.chat)
        if link.string("kind") == "figure" {
          m.openMessageResult(
            Entry(raw: ["figureId": link.string("id"), "artifactId": link.string("artifactId")]))
        } else if link.string("kind") == "data" {
          try await m.refreshReferences()
          m.selectedReferences = m.references.filter { $0.id == link.string("id") }
        }
      }
    }
  }
  private func attach(capture:Bool=false) {
    let project=n.projectID,record=n.selectedID
    picker.choose(configure: {
      $0.canChooseFiles = true
      $0.allowsMultipleSelection = true
      $0.canChooseDirectories = false
      $0.title = L("添加附件")
    }) { urls in
      guard !urls.isEmpty else { return }
      n.run {
        guard n.projectID==project && n.selectedID==record else{throw NSError(domain:"Notebook",code:1,userInfo:[NSLocalizedDescriptionKey:"当前记录已切换，请在目标记录中重新添加文件。"])}
        try await n.attachFiles(urls, capture: capture)
      }
    }
  }

}

private struct NotebookLinkPicker: View {
  @EnvironmentObject var m: WorkspaceModel
  @Environment(\.dismiss) private var dismiss
  let researchProjectID:String
  let existingLinks:[[String:Any]]
  var choose: ([[String: Any]]) -> Void
  @State private var kind = "project"
  @State private var project = ""
  @State private var items: [[String: Any]] = []
  @State private var projects: [[String: Any]] = []
  @State private var selection = NotebookLinkSelection()
  @State private var loading = false
  @State private var issue = ""
  @State private var query = ""
  @State private var generation = UUID()
  private var matching:[[String:Any]]{items.filter{query.isEmpty || $0.string("title").localizedCaseInsensitiveContains(query)}}
  private func alreadyLinked(_ item:[String:Any])->Bool{existingLinks.contains{NotebookWorkflow.sameReference($0,item)}}
  private var totalCount:Int{NotebookWorkflow.mergeLinks(existingLinks,selection.items).count}
  var body: some View {
    VStack(alignment: .leading, spacing: 16) {
      HStack{Text("关联研究资料").font(.title3);Spacer();Button("取消"){dismiss()}}
      Picker("来源",selection:$kind){Text(L("数据库资料")).tag("project");Text("聊天中的资料").tag("chat");Text("文献").tag("literature")}.pickerStyle(.segmented)
        .onChange(of:kind){_,_ in project="";query="";items=[];issue="";load()}
      if kind != "project" {Picker("来源",selection:$project){Text("选择来源").tag("");if kind=="chat"{ForEach(m.workspaces){w in Text(w.title).tag(w.id)}}else{ForEach(projects.map{Entry(raw:$0)}){p in Text(p.raw.string("name")).tag(p.id)}}}.onChange(of:project){_,_ in query="";load()}}
      HStack{TextField("筛选标题",text:$query).textFieldStyle(.roundedBorder);Button("全选当前结果"){for item in matching where !alreadyLinked(item){selection.set(item,selected:true)}}.disabled(matching.isEmpty)}
      if loading{ProgressView()}
      if !issue.isEmpty{Text(issue).font(.caption).foregroundStyle(.orange)}
      ScrollView{LazyVStack(alignment:.leading,spacing:6){
        ForEach(Array(matching.enumerated()),id:\.offset){_,item in
          Toggle(isOn:Binding(get:{alreadyLinked(item) || selection.contains(item)},set:{selection.set(item,selected:$0)})){
            HStack{Image(systemName:item.string("kind")=="literature" ? "doc.text":item.string("kind")=="figure" ? "chart.xyaxis.line":"tablecells");Text(item.string("title")).multilineTextAlignment(.leading);Spacer();if alreadyLinked(item){Text("已关联").font(.caption).foregroundStyle(Ink.muted)}else if item.int("version")>0{Text("v\(item.int("version"))").font(.caption).foregroundStyle(Ink.muted)}}
          }.toggleStyle(.checkbox).disabled(alreadyLinked(item)).padding(10).frame(maxWidth:.infinity,alignment:.leading).background(selection.contains(item) ? Ink.selected:Color.clear,in:RoundedRectangle(cornerRadius:6))
        }
        if !loading && matching.isEmpty{Text(kind=="project" ? L("数据库暂无数据"):"选择来源后，可一次关联多项资料。").font(.caption).foregroundStyle(Ink.muted).padding(.vertical,20)}
      }}
      if !selection.items.isEmpty {
        VStack(alignment:.leading,spacing:6){
          HStack{Text("待添加 \(selection.items.count) 项 · 切换来源不会清空").font(.caption).foregroundStyle(Ink.muted);Spacer();Button("清空选择"){selection.clear()}.font(.caption)}
          ScrollView(.horizontal){HStack{ForEach(Array(selection.items.enumerated()),id:\.offset){_,item in Button{selection.set(item,selected:false)}label:{HStack(spacing:5){Text(item.string("title","资料")).lineLimit(1);Image(systemName:"xmark")}.font(.caption).padding(7).background(Ink.sidebar,in:RoundedRectangle(cornerRadius:5))}.buttonStyle(.plain).help("从本次选择移除，不影响已保存关联")}}}
        }
      }
      Text(totalCount>100 ? "每条记录最多关联 100 项，请减少选择。":"只建立你选择的来源关系，不自动认定样品归属或因果关系。").font(.caption).foregroundStyle(totalCount>100 ? .orange:Ink.muted)
      HStack{Text("记录已有 \(existingLinks.count) 项").font(.caption).foregroundStyle(Ink.muted);Spacer();Button("添加 \(selection.items.count) 项关联"){choose(selection.items)}.buttonStyle(StudioButton(primary:true)).disabled(selection.items.isEmpty || totalCount>100)}
    }.padding(24).frame(maxWidth:580,maxHeight:.infinity,alignment:.topLeading).task{
      // Project data must still load if the optional literature catalog fails.
      load()
      do{let all=(try await m.call("literatureProjects")).objects("projects");projects=all}catch{issue=error.localizedDescription}
    }
  }
  private func load(){
    let type=kind,id=kind=="project" ? researchProjectID:project,token=UUID()
    generation=token;items=[];issue=""
    guard !id.isEmpty else{loading=false;return};loading=true
    Task{defer{if generation==token{loading=false}};do{
      let values:[[String:Any]]
      if type=="project"{
        values=(try await m.call("researchResources",["project_id":id])).objects("resources").filter{["data","figure"].contains($0.string("kind"))}.map{r in var link=r;let source=r.object("source");link["resourceId"]=r.string("id");link["id"]=source.string("id");link["chatId"]=source.string("chatId");if !source.string("artifactId").isEmpty{link["artifactId"]=source.string("artifactId")};return link}
      }else if type=="chat"{
        let r=try await m.call("referenceIndex",["id":id])
        let refs=(r["value"] as? [[String:Any]] ?? []).filter{["data","figure"].contains($0.string("kind"))}
        // Freeze the displayed figure version before selecting it; the backend
        // must not silently follow a newer plot generated while the picker is open.
        let figures=refs.contains{$0.string("kind")=="figure"} ? (try await m.call("sessionGet",["id":id])).objects("figures"):[]
        values=[["kind":"chat","chatId":id,"title":m.workspaces.first{$0.id==id}?.title ?? "聊天"]]+refs.map{item in
          var link=item;link["chatId"]=id
          if item.string("kind")=="figure",let f=figures.first(where:{$0.string("id")==item.string("id")}){link["artifactId"]=f.string("selectedVersionId")}
          return link
        }
      }else{
        values=(try await m.call("literatureDocuments",["projectId":id,"limit":200])).objects("items").map{["kind":"literature","projectId":id,"documentId":$0.string("id"),"title":$0.string("title")]}
      }
      if generation==token && !Task.isCancelled{items=values}
    }catch is CancellationError{}catch{if generation==token{issue=error.localizedDescription}}}
  }
}
