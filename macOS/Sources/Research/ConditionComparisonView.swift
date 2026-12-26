import SwiftUI
import Charts

struct ConditionComparisonRequest: Identifiable {
    let id = UUID()
    var projectID = ""
    var source: [String: Any] = [:]
}

private struct ComparisonEdit: Identifiable {
    let id = UUID()
    var row: [String: Any] = [:]
    var source: [String: Any]
}

private struct ComparisonReference: Identifiable {
    let id = UUID()
    let rowID: String
    let field: String
    let title: String
}

private func panelSize(_ workspace: CGSize, maxWidth: CGFloat, maxHeight: CGFloat) -> CGSize {
    CGSize(width:min(maxWidth,max(470,workspace.width-48)),height:min(maxHeight,max(390,workspace.height-70)))
}

struct ConditionComparisonView: View {
    @EnvironmentObject private var m: WorkspaceModel
    @Environment(\.dismiss) private var dismiss
    @Environment(\.workspaceSize) private var workspaceSize
    let request: ConditionComparisonRequest

    @State private var projects: [Entry] = []
    @State private var projectID = ""
    @State private var report: [String: Any] = [:]
    @State private var records: [Entry] = []
    @State private var editing: ComparisonEdit?
    @State private var evidence: ComparisonReference?
    @State private var removing: Entry?
    @State private var confirmRemoval = false
    @State private var filter = "all"
    @State private var anchor = ""
    @State private var chart = false
    @State private var loading = true
    @State private var loadingProjects = true
    @State private var issue = ""
    @State private var creating = false
    @State private var projectName = ""

    private var rows: [Entry] { report.objects("rows").map { Entry(raw: $0) } }
    private var fields: [Entry] { report.objects("fields").map { Entry(raw: $0) } }
    private var activeSource: [String: Any] {
        request.source.string("kind") == "literature" || projectID == request.projectID ? request.source : [:]
    }
    private var reference: Entry? { rows.first { $0.id == anchor } }
    private var group: [Entry] {
        guard let key = reference?.raw.string("conditionKey"), !key.isEmpty else { return [] }
        return rows.filter { $0.raw.string("conditionKey") == key }
    }
    private var displayed: [Entry] {
        switch filter {
        case "review": return rows.filter { $0.raw.string("status") != "checked" }
        case "group": return group
        default: return rows
        }
    }

    var body: some View {
        let size = panelSize(workspaceSize,maxWidth:1050,maxHeight:650)
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                NexoTitle("条件对照 · 电池循环")
                Spacer()
                Button("完成") { dismiss() }.keyboardShortcut(.cancelAction)
            }
            toolbar
            if !issue.isEmpty {
                HStack {
                    Label(issue, systemImage: "exclamationmark.circle").foregroundStyle(.orange).textSelection(.enabled)
                    Spacer()
                    Button("重新载入") { Task {
                        if projectID.isEmpty { await loadProjects() } else { await load(projectID) }
                    } }
                }.font(.caption)
            }
            Divider()
            content
            if let reference {
                HStack {
                    Label("参照 · "+reference.raw.object("values").string("sample"), systemImage: "scope")
                        .lineLimit(1).foregroundStyle(Ink.muted)
                    Button("清除参照") { anchor = ""; if filter == "group" { filter = "all" } }.buttonStyle(.link)
                    Spacer()
                    if group.count > 1 { Button("查看同组图") { chart = true }.buttonStyle(StudioButton()) }
                }.font(.caption)
            }
        }.padding(18).frame(maxWidth:size.width,maxHeight:.infinity,alignment:.topLeading)
            .background(Ink.surface)
            .task { await loadProjects() }
            .task(id: projectID) { await load(projectID) }
            .workspacePage(item: $editing) { item in
                ConditionObservationEditor(fields: fields, edit: item) { values, confirmed, source, overrides in
                    var args: [String: Any] = ["project_id": projectID, "expected_revision": report.int("revision"),
                        "values": values, "confirmed": confirmed, "source": source, "page_overrides": overrides]
                    if !item.row.isEmpty { args["id"] = item.row.string("id") }
                    report = try await m.call("researchComparisonSave", args, timeout: 60)
                    editing = nil
                    filter = "all"
                }.environmentObject(m)
            }
            .workspacePage(item: $evidence) { item in
                ConditionEvidenceView(projectID: projectID, reference: item).environmentObject(m)
            }
            .workspacePage(isPresented: $chart) { groupChart }
            .confirmationDialog("从对照表移除此行？", isPresented: $confirmRemoval, presenting: removing) { row in
                Button("移除观测", role: .destructive) { remove(row) }
            } message: { row in Text(row.raw.object("values").string("sample")) }
            .alert(L("新建数据库…"), isPresented: $creating) {
                TextField(L("数据库名称"), text: $projectName)
                Button("取消", role: .cancel) {}
                Button("创建") { createProject() }.disabled(projectName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            }
    }

    private var toolbar: some View {
        HStack(spacing: 10) {
            Picker(L("数据库"), selection: $projectID) {
                if projectID.isEmpty { Text(L("选择数据库")).tag("") }
                ForEach(projects) { entry in Text(entry.raw.string("name", entry.title)).tag(entry.id) }
            }.labelsHidden().frame(maxWidth:230,alignment:.leading).accessibilityLabel(L("数据库")).disabled(loadingProjects)
            Spacer(minLength: 0)
            if !projectID.isEmpty {
                Picker("筛选观测", selection: $filter) {
                    Text("全部").tag("all")
                    Text("待核对").tag("review")
                    if !group.isEmpty { Text("同条件").tag("group") }
                }.labelsHidden().fixedSize()
            }
            if !activeSource.isEmpty && !projectID.isEmpty { addObservation }
            actions
        }
    }

    private var addObservation: some View {
        Button(activeSource.string("kind") == "literature" ? "录入此页" : "添加观测") {
            editing = ComparisonEdit(source: activeSource)
        }.buttonStyle(StudioButton(primary: true)).disabled(loading || fields.isEmpty)
    }

    private var actions: some View {
        Menu {
            if !projectID.isEmpty {
                Menu("从实验记录录入") {
                    ForEach(records) { entry in
                        Button(entry.raw.object("payload").string("name", entry.title)) {
                            editing = ComparisonEdit(source: ["kind":"record", "recordId":entry.id,
                                 "recordRevision":entry.raw.int("revision"), "title":entry.raw.object("payload").string("name")])
                        }
                    }
                    if records.isEmpty { Text(L("暂无实验记录")) }
                }.disabled(loading || fields.isEmpty)
            }
            Button(L("新建数据库…")) { projectName = ""; creating = true }
        } label: {
            Image(systemName: "ellipsis.circle").frame(width: 26, height: 28)
        }.menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize().accessibilityLabel("对照表选项")
    }

    @ViewBuilder private var content: some View {
        if loading || loadingProjects {
            ProgressView("读取条件对照…").frame(maxWidth:.infinity,maxHeight:.infinity)
        } else if displayed.isEmpty {
            VStack(spacing: 10) {
                Image(systemName: "tablecells").font(.system(size: 29, weight: .light)).foregroundStyle(Ink.accent)
                Text(projectID.isEmpty ? L("选择数据库") : rows.isEmpty ? "还没有循环观测" : "当前筛选没有观测")
                    .font(.headline)
                if projectID.isEmpty && projects.isEmpty {
                    Button(L("新建数据库…")) { projectName = ""; creating = true }.buttonStyle(StudioButton(primary: true))
                } else if rows.isEmpty {
                    Text(activeSource.isEmpty ? "在文献 PDF 原页、实验记录或已关联的数据集里选择加入对照。":"核对来源后，录入同一组循环条件及对应保持率。")
                        .font(.caption).foregroundStyle(Ink.muted)
                } else {
                    Button("查看全部") { filter = "all" }.buttonStyle(.link)
                }
            }.frame(maxWidth:.infinity,maxHeight:.infinity)
        } else {
            Text("点击单元格查看出处 · 选定参照后标出条件差异").font(.caption).foregroundStyle(Ink.muted)
            ScrollView([.horizontal, .vertical]) {
                LazyVStack(alignment: .leading, spacing: 0, pinnedViews: [.sectionHeaders]) {
                    Section {
                        ForEach(Array(displayed.enumerated()), id: \.element.id) { index, row in
                            HStack(spacing: 0) {
                                if let sample=fields.first { cell(row,sample) }
                                rowActions(row)
                                ForEach(Array(fields.dropFirst())) { field in cell(row, field) }
                            }.padding(.horizontal, 10).padding(.vertical, 6)
                                .background(row.id == anchor ? Ink.soft.opacity(0.58) : (index.isMultiple(of:2) ? Ink.surface : Ink.sidebar))
                        }
                    } header: {
                        HStack(spacing: 0) {
                            if let sample=fields.first { columnHeader(sample) }
                            Text("审核与操作").font(.caption.weight(.semibold)).frame(width:126,alignment:.leading)
                            ForEach(Array(fields.dropFirst())) { field in columnHeader(field) }
                        }.padding(10).background(Ink.soft)
                    }
                }
            }.frame(maxWidth:.infinity,maxHeight:.infinity)
                .overlay(RoundedRectangle(cornerRadius:8).strokeBorder(Ink.line,lineWidth:0.5).allowsHitTesting(false))
        }
    }

    private func columnHeader(_ field: Entry) -> some View {
        Text(label(field)).font(.caption.weight(.semibold)).frame(width:width(field),alignment:.leading)
    }

    private func cell(_ row: Entry, _ field: Entry) -> some View {
        let value = row.raw.object("values").string(field.id)
        let normalized = row.raw.object("normalized").string(field.id)
        let ref = reference?.raw.object("normalized").string(field.id) ?? ""
        let differs = row.id != anchor && !ref.isEmpty && !normalized.isEmpty && normalized != ref
        let status = row.raw.object("cells").string(field.id)
        let title = status == "missing" ? "待补" : value
        let subtitle = field.id == "sample" ? sourceLabel(row.raw.object("source")) : ""
        let accessibility = [field.title,title,differs ? "与参照不同" : ""].filter { !$0.isEmpty }.joined(separator:"，")
        return Button { evidence = ComparisonReference(rowID: row.id, field: field.id, title: label(field)+" · "+title) } label: {
            cellLabel(title, subtitle: subtitle, color: status == "checked" ? Ink.text : Ink.muted)
        }
        .buttonStyle(.plain).frame(width:width(field))
        .background(differs ? Color.orange.opacity(0.14) : Color.clear)
        .help(differs ? "此条件与参照不同，点击核对出处" : "查看\(field.title)的出处")
        .accessibilityLabel(accessibility)
    }

    private func cellLabel(_ title: String, subtitle: String, color: Color) -> some View {
        VStack(alignment:.leading,spacing:3) {
            Text(title).lineLimit(2).foregroundStyle(color)
            if !subtitle.isEmpty { Text(subtitle).font(.caption2).foregroundStyle(Ink.muted).lineLimit(1) }
        }.frame(maxWidth:.infinity,alignment:.leading).padding(.trailing,8).frame(minHeight:32).contentShape(Rectangle())
    }

    private func sourceLabel(_ source: [String:Any]) -> String {
        [source["synthetic"] as? Bool == true ? "合成演示" : "",source.string("title")]
            .filter { !$0.isEmpty }.joined(separator:" · ")
    }

    private func rowActions(_ row: Entry) -> some View {
        let sample = row.raw.object("values").string("sample")
        return HStack(spacing: 3) {
            Text(["checked":"已核对","incomplete":"条件不全","draft":"待核对","source_review":"来源待确认"][row.raw.string("status")] ?? "待核对")
                .font(.caption).foregroundStyle(row.raw.string("status") == "checked" ? Ink.accent : Ink.muted)
            Spacer(minLength: 1)
            Button {
                anchor = row.id == anchor ? "" : row.id
                if filter == "group" { filter = "all" }
            } label: {
                Image(systemName:"scope").frame(width:24,height:25).foregroundStyle(row.id == anchor ? Ink.accent : Ink.muted)
            }.buttonStyle(.plain).help(row.id == anchor ? "清除参照" : "设为参照")
                .accessibilityLabel(row.id == anchor ? "清除 \(sample) 的参照" : "将 \(sample) 设为参照")
            Menu {
                Button("编辑观测…") { editing = ComparisonEdit(row: row.raw, source: row.raw.object("source")) }
                if !row.raw.string("conditionKey").isEmpty { Button("筛选同条件") { anchor = row.id; filter = "group" } }
                Divider()
                Button("移除观测…", role: .destructive) { removing = row; confirmRemoval = true }
            } label: { Image(systemName: "ellipsis").frame(width: 26, height: 25) }
                .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize().accessibilityLabel("\(sample) 的观测操作")
        }.padding(.trailing,8).frame(width:126,alignment:.leading)
    }

    private var groupChart: some View {
        let observations=group
        let ticks=observations.indices.map { Double($0+1) }
        let chartHeight=max(170,CGFloat(observations.count)*26+40)
        let size=panelSize(workspaceSize,maxWidth:680,maxHeight:min(450,chartHeight+110))
        return VStack(alignment:.leading,spacing:10) {
            HStack { Text("同组容量保持率").font(.headline); Spacer(); Button("完成") { chart=false }.keyboardShortcut(.cancelAction) }
            ScrollView {
                Chart(Array(observations.enumerated()),id:\.element.id) { index,row in
                    let values=row.raw.object("values")
                    let retention=values.string("retention")
                    PointMark(x:.value("容量保持率 (%)",Double(retention) ?? 0),
                              y:.value("观测",Double(observations.count-index)))
                        .symbolSize(64).foregroundStyle(row.id == anchor ? Ink.accent : Ink.muted)
                        .annotation(position:.leading) { Text(retention+"%").font(.caption.monospacedDigit()) }
                        .accessibilityLabel(values.string("sample")).accessibilityValue(retention+"%")
                }
                .chartYScale(domain:0.5...(Double(observations.count)+0.5))
                .chartYAxis {
                    AxisMarks(position:.leading,values:ticks) { value in
                        AxisGridLine()
                        if let coordinate=value.as(Double.self) {
                            let index=observations.count-Int(coordinate)
                            if observations.indices.contains(index) {
                                AxisValueLabel {
                                    Text(observations[index].raw.object("values").string("sample")).lineLimit(1).frame(maxWidth:115)
                                }
                            }
                        }
                    }
                }
                .chartXAxisLabel("容量保持率 (%)").frame(height:chartHeight)
            }
            Text("同组按已核对的循环条件匹配。每个点对应一条观测。").font(.caption).foregroundStyle(Ink.muted)
        }.padding(20).frame(maxWidth:size.width,maxHeight:.infinity,alignment:.topLeading).background(Ink.surface)
    }

    private func width(_ field: Entry) -> CGFloat { field.id == "sample" ? 160 : ["basis","reference","protocol"].contains(field.id) ? 125 : 92 }
    private func label(_ field: Entry) -> String {
        field.title + (field.raw.string("unit").isEmpty ? "" : " · "+field.raw.string("unit"))
    }

    private func loadProjects(preferred: String = "") async {
        loadingProjects = true; issue = ""
        defer { loadingProjects = false }
        do {
            projects = try await m.call("researchProjects").objects("projects").map { Entry(raw:$0) }
            let candidates = [preferred, request.projectID]
            projectID = candidates.first { id in projects.contains { $0.id == id } } ?? (projects.count == 1 ? projects[0].id : "")
            if projectID.isEmpty { loading = false }
        } catch { loading = false; issue = error.localizedDescription }
    }

    private func load(_ id: String) async {
        guard !id.isEmpty else { loading = false; return }
        loading = true; issue = ""; report = [:]; records = []; anchor = ""; filter = "all"
        do {
            let result = try await m.call("researchComparisonList", ["project_id": id])
            let state = try await m.call("notebookState", ["project_id": id])
            guard id == projectID, !Task.isCancelled else { return }
            report = result
            records = state.objects("records").filter { item in
                ["experiment","operation","test"].contains(item.string("kind")) && item.object("payload").string("entryType") != "protocol"
            }.map { Entry(raw:$0) }
            loading = false
        } catch {
            guard id == projectID, !Task.isCancelled else { return }
            loading = false; issue = error.localizedDescription
        }
    }

    private func remove(_ row: Entry) {
        let project = projectID, revision = report.int("revision")
        Task {
            do {
                let result = try await m.call("researchComparisonRemove", ["project_id": project, "expected_revision":revision, "id":row.id])
                guard project == projectID else { return }
                report = result
                if anchor == row.id { anchor = ""; filter = "all" }
            } catch { if project == projectID { issue = error.localizedDescription } }
        }
    }

    private func createProject() {
        let name = projectName.trimmingCharacters(in:.whitespacesAndNewlines)
        Task {
            do { let r=try await m.call("notebookProjectCreate",["name":name]);await loadProjects(preferred:r.string("id"));try? await m.refreshResearchProjects() }
            catch { issue = error.localizedDescription }
        }
    }
}

private struct ConditionObservationEditor: View {
    @EnvironmentObject private var m: WorkspaceModel
    @Environment(\.dismiss) private var dismiss
    @Environment(\.workspaceSize) private var workspaceSize
    let fields: [Entry]
    let edit: ComparisonEdit
    let commit: ([String:String], Bool, [String:Any], [String:Int]) async throws -> Void

    @State private var values: [String:String]
    @State private var pages: [String:String]
    @State private var checked: Bool
    @State private var working = false
    @State private var issue = ""
    @State private var recordID = ""
    @State private var locator = "cell"
    @State private var dataRow = ""
    @State private var column = ""
    @State private var reportID = ""
    @State private var paper: [String: Any] = [:]
    @State private var showingPaper = false

    init(fields: [Entry], edit: ComparisonEdit, commit: @escaping ([String:String],Bool,[String:Any],[String:Int]) async throws -> Void) {
        self.fields = fields; self.edit = edit; self.commit = commit
        _values = State(initialValue:edit.row["values"] as? [String:String] ?? [:])
        _pages = State(initialValue:(edit.row["pageOverrides"] as? [String:Int] ?? [:]).mapValues { String($0) })
        _checked = State(initialValue:edit.row["confirmed"] as? Bool ?? false)
        _recordID = State(initialValue: edit.source.objects("records").count == 1 ? edit.source.objects("records")[0].string("id") : "")
    }

    private var fromPaper: Bool { edit.source.string("kind") == "literature" }
    private var selectingData: Bool { edit.source.string("kind") == "dataset" && edit.row.isEmpty }
    private var selectedRecord: [String:Any] { edit.source.objects("records").first { $0.string("id") == recordID } ?? [:] }
    private let observations = ["sample","retention","referenceCycle","targetCycle"]
    private var validSource: Bool {
        !selectingData || (!recordID.isEmpty && (locator == "report" ? !reportID.isEmpty : (Int(dataRow) ?? 0) > 0 && !column.isEmpty))
    }

    var body: some View {
        let size=panelSize(workspaceSize,maxWidth:720,maxHeight:640)
        VStack(alignment:.leading,spacing:12) {
            HStack {
                Text(edit.row.isEmpty ? "添加循环观测":"编辑循环观测").font(.title3.weight(.semibold))
                Spacer()
                if fromPaper { Button("查看 PDF 原页") { readPaper() } }
            }
            if !edit.source.string("title").isEmpty {
                Text(edit.source.string("title")+(fromPaper ? " · PDF 第 \(edit.source.int("page")) 页":""))
                    .foregroundStyle(Ink.muted).font(.caption).lineLimit(2)
            }
            ScrollView {
                VStack(alignment:.leading,spacing:12) {
                    if selectingData { dataLocator; Divider() }
                    fieldGroup("观测结果", fields: observations.compactMap { id in fields.first { $0.id == id } })
                    Divider()
                    fieldGroup("测试条件", fields: fields.filter { !observations.contains($0.id) })
                    if fromPaper {
                        DisclosureGroup("为字段指定其他 PDF 页") {
                            VStack(alignment:.leading,spacing:8) {
                                ForEach(fields.filter { !values[$0.id,default:""].isEmpty }) { field in
                                    TextField(field.title+" · 默认第 \(edit.source.int("page")) 页",
                                              text:entry($pages,field.id)).textFieldStyle(.roundedBorder)
                                }
                            }.padding(.top,6)
                        }.font(.caption)
                    }
                    Divider()
                    Toggle("已核对所填值和对应条件",isOn:$checked).toggleStyle(.checkbox)
                }.padding(2)
            }.disabled(working)
            if !issue.isEmpty { Label(issue,systemImage:"exclamationmark.circle").foregroundStyle(.orange).font(.caption).textSelection(.enabled) }
            Divider()
            HStack {
                Button("取消") { dismiss() }.keyboardShortcut(.cancelAction).disabled(working)
                Spacer()
                if working { ProgressView().controlSize(.small) }
                Button("保存观测") { save() }.buttonStyle(StudioButton(primary:true))
                    .disabled(working || !validSource || values["sample",default:""].trimmingCharacters(in:.whitespacesAndNewlines).isEmpty)
            }
        }.padding(18).frame(maxWidth:size.width,maxHeight:.infinity,alignment:.topLeading).background(Ink.surface)
            .onChange(of:values) { _,_ in checked=false }
            .onChange(of:pages) { _,_ in checked=false }
            .onChange(of:recordID) { _,_ in checked=false }
            .onChange(of:locator) { _,_ in checked=false }
            .onChange(of:dataRow) { _,_ in checked=false }
            .onChange(of:column) { _,_ in checked=false }
            .onChange(of:reportID) { _,_ in checked=false }
            .workspacePage(isPresented:$showingPaper) {
                ComparisonPDFPanel(path:paper.string("path"),page:max(1,paper.int("page")),quote:edit.source.string("excerpt"),
                    title:"PDF 原页",document:edit.source.string("title"))
            }
    }

    private var dataLocator: some View {
        VStack(alignment:.leading,spacing:8) {
            Picker("关联实验",selection:$recordID) {
                Text("选择实验记录").tag("")
                ForEach(edit.source.objects("records").map{Entry(raw:$0)}) { record in
                    Text(record.raw.string("name","实验记录")+" · v\(record.raw.int("recordRevision"))").tag(record.id)
                }
            }
            Picker("数值出处",selection:$locator) {
                Text("原始数据单元格").tag("cell")
                if !edit.source.objects("analyses").isEmpty { Text("计算报告").tag("report") }
            }.pickerStyle(.segmented)
            if locator == "cell" {
                TextField("数据行号（导入后从 1 起）",text:$dataRow).textFieldStyle(.roundedBorder)
                Picker("数据列",selection:$column) {
                    Text("选择数据列").tag("")
                    ForEach(edit.source["fields"] as? [String] ?? [],id:\.self) { Text($0).tag($0) }
                }
                if let row = Int(dataRow), row > 0 {
                    let preview = edit.source.objects("preview")
                    if row <= preview.count, let value = preview[row-1][column], !(value is NSNull) {
                        Text("单元格预览 · \(String(describing:value))").font(.caption).foregroundStyle(Ink.accent)
                    }
                }
            } else {
                Picker("计算报告",selection:$reportID) {
                    Text("选择报告").tag("")
                    ForEach(edit.source.objects("analyses").map{Entry(raw:$0)}) { report in Text(report.raw.string("name",report.title)).tag(report.id) }
                }
            }
        }
    }

    private func entry(_ store: Binding<[String:String]>, _ key: String) -> Binding<String> {
        Binding(get:{store.wrappedValue[key,default:""]},set:{store.wrappedValue[key]=$0})
    }

    private func input(_ field: Entry) -> some View {
        VStack(alignment:.leading,spacing:5) {
            Text(field.title+(field.raw.string("unit").isEmpty ? "" : " · "+field.raw.string("unit"))).font(.caption.weight(.medium))
            if let options=field.raw["options"] as? [String] {
                Picker(field.title,selection:entry($values,field.id)) {
                    Text("选择").tag(""); ForEach(options,id:\.self) { Text($0).tag($0) }
                }.labelsHidden().accessibilityLabel(field.title)
            } else {
                TextField(field.raw.string("hint",""),text:entry($values,field.id)).textFieldStyle(.roundedBorder).accessibilityLabel(field.title)
            }
        }.frame(maxWidth:.infinity,alignment:.leading)
    }

    private func fieldGroup(_ title:String, fields:[Entry]) -> some View {
        VStack(alignment:.leading,spacing:9) {
            Text(title).font(.headline)
            LazyVGrid(columns:[GridItem(.adaptive(minimum:176),spacing:12,alignment:.topLeading)],alignment:.leading,spacing:12) {
                ForEach(fields) { field in input(field) }
            }
        }
    }

    private func readPaper() {
        let source=edit.source
        Task {
            do {
                paper=try await m.call("literatureSource",["projectId":source.string("projectId"),"documentId":source.string("documentId"),
                    "page":source.int("page"),"indexRevision":source.string("indexRevision"),"expectedSha256":source.string("sha256"),"includeArchived":true])
                guard !paper.string("path").isEmpty else { issue="此版本的 PDF 暂不可用";return }
                showingPaper=true
            } catch { issue=error.localizedDescription }
        }
    }

    private func save() {
        var source=edit.source
        var overrides:[String:Int]=[:]
        for (key,raw) in pages where !raw.isEmpty && !values[key,default:""].isEmpty {
            guard let number=Int(raw),number>0 else { issue="PDF 页码需为正整数";return }
            overrides[key]=number
        }
        if selectingData {
            source=["kind":"dataset","datasetId":source.string("datasetId"),"datasetRevision":source.int("datasetRevision"),
                    "recordId":recordID,"recordRevision":selectedRecord.int("recordRevision")]
            if locator=="cell",let row=Int(dataRow) { source["dataCell"]=["row":row,"field":column] }
            else { source["analysisId"]=reportID }
        }
        working=true; issue=""
        Task {
            defer { working=false }
            do { try await commit(values,checked,source,overrides) }
            catch { issue=error.localizedDescription }
        }
    }
}

private struct ComparisonPDFPanel: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.workspaceSize) private var workspaceSize
    let path: String
    let page: Int
    let quote: String
    let title: String
    let document: String
    var body: some View {
        let size=panelSize(workspaceSize,maxWidth:780,maxHeight:640)
        VStack(spacing:10) {
            HStack {
                VStack(alignment:.leading,spacing:4) {
                    Text(title).font(.headline)
                    Text("PDF 第 \(page) 页 · "+document).font(.caption).foregroundStyle(Ink.muted).lineLimit(2)
                }
                Spacer()
                Button("完成") { dismiss() }.keyboardShortcut(.cancelAction)
            }
            LiteraturePDFPreview(path:path,page:page,quote:quote)
        }.padding(16).frame(maxWidth:size.width,maxHeight:.infinity,alignment:.topLeading).background(Ink.surface)
    }
}

private struct ConditionEvidenceView: View {
    @EnvironmentObject private var m: WorkspaceModel
    @Environment(\.dismiss) private var dismiss
    @Environment(\.workspaceSize) private var workspaceSize
    let projectID: String
    let reference: ComparisonReference
    @State private var result: [String:Any] = [:]
    @State private var issue = ""

    var body: some View {
        let size=panelSize(workspaceSize,maxWidth:640,maxHeight:510)
        Group {
            if !result.string("path").isEmpty {
                ComparisonPDFPanel(path:result.string("path"),page:result.int("page"),quote:result.string("excerpt"),
                    title:reference.title,document:result.object("source").string("title"))
            } else {
                VStack(alignment:.leading,spacing:12) {
                    HStack { Text(reference.title).font(.headline); Spacer(); Button("完成") { dismiss() }.keyboardShortcut(.cancelAction) }
                    if !issue.isEmpty { Text(issue).foregroundStyle(.orange).textSelection(.enabled) }
                    else if result.isEmpty { ProgressView().frame(maxWidth:.infinity,maxHeight:.infinity) }
                    else { localEvidence(result.object("source")) }
                }.padding(18).frame(maxWidth:size.width,maxHeight:.infinity,alignment:.topLeading).background(Ink.surface)
            }
        }.task {
            do { result=try await m.call("researchComparisonEvidence",["project_id":projectID,"id":reference.rowID,"field":reference.field]) }
            catch { issue=error.localizedDescription }
        }
    }

    private func localEvidence(_ source: [String:Any]) -> some View {
        let record=source.object("record"), dataset=source.object("dataset")
        let cell=source.object("dataCell"), analysis=source.object("analysis")
        return ScrollView {
            VStack(alignment:.leading,spacing:12) {
                Text(record.string("title")+" · 实验记录 v\(record.int("revision"))").font(.headline)
                if source["synthetic"] as? Bool == true {
                    Label("合成演示 · 不进入同组图",systemImage:"flask").font(.caption).foregroundStyle(.orange)
                }
                if !dataset.isEmpty {
                    Text(dataset.string("title")+" · 数据版本 \(dataset.int("revision"))")
                    if !dataset.object("options").string("sheet").isEmpty {
                        Text([dataset.object("options").string("sheet"),dataset.object("options").string("cell_range")].filter{!$0.isEmpty}.joined(separator:" · ")).font(.caption)
                    }
                    Text(dataset.string("sha256")).font(.caption.monospaced()).foregroundStyle(Ink.muted)
                }
                if !cell.isEmpty {
                    LabeledContent("第 \(cell.int("row")) 数据行 · "+cell.string("field"),value:String(describing:cell["value"] ?? "—")+" "+cell.string("unit"))
                }
                if !analysis.isEmpty {
                    Text(analysis.string("name")+" · 计算报告 v\(analysis.int("revision"))")
                    Text(analysis.string("resultHash")).font(.caption.monospaced())
                    if let data=try? JSONSerialization.data(withJSONObject:analysis.object("parameters"),options:[.prettyPrinted,.sortedKeys]),
                       let parameters=String(data:data,encoding:.utf8) { Text(parameters).font(.caption.monospaced()) }
                }
                if !record.string("notes").isEmpty { Divider(); Text(record.string("notes")) }
            }.frame(maxWidth:.infinity,alignment:.leading).textSelection(.enabled)
        }
    }
}
