import AppKit
import SwiftUI
import UniformTypeIdentifiers

private let agentPackageType = UTType(filenameExtension: "nexoagent") ?? .data

struct MarketListing: Identifiable {
    let raw: [String: Any]
    let example: MarketExample?

    init(raw: [String: Any]) {
        self.raw = raw
        example = MarketExample(raw.object("example"))
    }
    var id: String { ref.string("digest") }
    var ref: [String: Any] { raw.object("ref") }
    func display(_ field: String) -> String { official ? L(raw.string(field)) : raw.string(field) }
    var title: String { display("title") }
    var listDescription: String {
        guard official else { return display("description") }
        switch raw.string("id") {
        case "nexo/cycling-comparison": return L("对照循环 CSV 与论文中的保持率和实验条件。")
        case "nexo/cycling-report": return L("从循环 CSV 计算容量保持率并导出报告。")
        case "nexo/neware-review": return L("检查 NDA / NDAX 的完整循环，定位被排除的记录。")
        case "nexo/region-measurement": return L("用像素标定值计算选区的实际面积。")
        default: return display("description")
        }
    }
    var fileFormats: String {
        let specs = raw.object("capability").object("inputs").values
        let formats = specs.compactMap { ($0 as? [String:Any])?["extensions"] as? [String] }
        let unique = Set(formats.flatMap { $0 }.map { $0.uppercased() })
        return unique.sorted().joined(separator: " · ")
    }
    var version: String { raw.string("version") }
    var installed: Bool { raw["installed"] as? Bool == true }
    var author: String { raw.string("id").components(separatedBy: "/").first ?? "" }
    var official: Bool { raw["official"] as? Bool == true }
    var discipline: String {
        let task = raw.object("capability").string("task")
        let category = raw.string("category")
        if category == "电化学" || task.hasPrefix("battery/") || task.hasPrefix("electrochemistry/") { return "电化学" }
        if category == "图像分析" || task.hasPrefix("microscopy/") { return "电镜与成像" }
        if task.hasPrefix("literature/") || task.hasPrefix("rag/") || category == "文献" { return "文献与检索" }
        return category.isEmpty ? "通用科研" : category
    }
    var icon: String {
        switch discipline {
        case "电化学": return "waveform.path.ecg"
        case "电镜与成像": return "viewfinder"
        case "文献与检索": return "books.vertical"
        default: return "shippingbox"
        }
    }
}

struct MarketSelection: Identifiable {
    let listing: MarketListing
    var file: URL? = nil
    var id: String { listing.id }
}

struct AgentMarketView: View {
    @EnvironmentObject private var model: WorkspaceModel
    @State private var listings: [MarketListing] = []
    @State private var instruction = ""
    @State private var hoveredAgent: String?
    @State private var openingAgent: String?
    @FocusState private var searchFocused: Bool
    @State private var onlyInstalled = true
    @State private var discipline = ""
    @State private var loading = true
    @State private var pendingSearch: (id: UUID, prompt: String)?
    @State private var searchError: (prompt: String, message: String)?
    @State private var issue: String?
    @State private var selection: MarketSelection?
    @State private var showingCreate = false
    @State private var editingAgent = false
    @State private var editingRef: [String: Any]?
    @State private var editingFile: URL?
    @State private var editingDraftID: String?
    @State private var marketBack = UUID()
    @State private var turns: [DiscoveryTurn] = []

    private struct DiscoveryTurn {
        let prompt: String
        let reply: String
        let matches: [[String: Any]]
        let local: Bool
    }

    private var catalogItems: [MarketListing] {
        if !onlyInstalled { return listings.filter { $0.raw["hasCatalogVersion"] as? Bool != true } }
        let ordered = listings.filter(\.installed).sorted {
            $0.version.localizedStandardCompare($1.version) == .orderedDescending
        }
        var seen = Set<String>()
        return ordered.filter { seen.insert($0.raw.string("id")).inserted }
            .sorted { $0.title.localizedStandardCompare($1.title) == .orderedAscending }
    }

    private var disciplines: [String] { Set(catalogItems.map(\.discipline)).sorted() }

    private var query: String { instruction.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var submittedSearch: DiscoveryTurn? {
        guard !onlyInstalled, let result = turns.last, result.prompt == query else { return nil }
        return result
    }
    private var visibleIssue: String? {
        issue ?? searchError.flatMap { $0.prompt == query ? $0.message : nil }
    }

    private var visible: [MarketListing] {
        let candidates = catalogItems.filter { discipline.isEmpty || $0.discipline == discipline }
        if let result = submittedSearch {
            return result.matches.compactMap { match in
                candidates.first { $0.id == match.object("item").object("ref").string("digest") }
            }
        }
        if !query.isEmpty {
            return candidates.filter{item in
                let capability=item.raw.object("capability")
                let fields=[item.title,item.listDescription,item.display("description"),item.raw.string("id"),item.fileFormats,L(item.discipline),
                    String(describing:capability.object("inputs")),String(describing:capability.object("outputs"))]
                return fields.contains{ $0.localizedStandardContains(query) }
            }
        }
        return candidates
    }

    var body: some View {
        VStack(spacing:0) {
            if editingAgent {
                WorkflowAuthorView(editingRef: editingRef, editingFile: editingFile, initialDraftID:editingDraftID, onPublished:{await refresh()})
            } else if showingCreate {
                MarketAgentBuilder { onlyInstalled = true; showingCreate = false; await refresh() }
            } else if let selected = selection {
                MarketAgentDetail(selection: selected, onBack: { selection = nil }, onChange: { await refresh() }, edit: {
                    editingRef = selected.listing.ref; editingFile = selected.file; editingAgent = true
                })

            } else {
                catalog
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .foregroundStyle(Ink.text).background(Ink.canvas)
        .preference(key:WorkspacePageBackKey.self,value:WorkspacePageBack(id:marketBack,perform:returnToExtensions))
        .onExitCommand {
            if selection == nil && !editingAgent && !showingCreate && searchFocused {
                if instruction.isEmpty { searchFocused = false } else { clearSearch() }
            } else { returnToExtensions() }
        }
        .task { await refresh() }
        .onAppear { openRequestedDraft() }
        .onChange(of:model.methodDraftToEdit) { _,_ in openRequestedDraft() }
    }

    private func openRequestedDraft() {
        guard let id = model.methodDraftToEdit else { return }
        editingRef=nil; editingFile=nil; editingDraftID=id; editingAgent=true
        model.methodDraftToEdit=nil
    }

    private func returnToExtensions() {
        if editingAgent {
            let fromChat=editingDraftID != nil
            editingAgent=false; editingRef=nil; editingFile=nil; editingDraftID=nil
            if fromChat {model.showSection(.chat)}
        }
        else if showingCreate { showingCreate=false }
        else if selection != nil { selection=nil }
        else if !onlyInstalled { showDirectory(false) }
        else {model.showSection(.chat)}
    }

    private func showDirectory(_ visible: Bool) {
        guard onlyInstalled == visible else { return }
        onlyInstalled = !visible
        if !disciplines.contains(discipline) { discipline = "" }
        // Changing scope is local. Keep the query and never start a model request here.
        pendingSearch = nil; searchError = nil; issue = nil
        hoveredAgent = nil
    }

    private func clearSearch() {
        instruction = ""
        turns = []
        pendingSearch = nil
        searchError = nil
        issue = nil
    }

    private var catalog: some View {
        VStack(spacing: 0) {
            HStack(spacing: 22) {
                catalogTab(true)
                catalogTab(false)
                Spacer(minLength: 0)
                if !StoreConfiguration.enabled {
                    Button(L("新建工具"),systemImage:"plus",action:startAuthoring)
                        .buttonStyle(.plain).disabled(model.interactionBusy).accessibilityIdentifier("market.new")
                    addMenu
                }
            }
            .padding(.top, 14)
            .overlay(alignment: .bottom) { Divider() }
            HStack(spacing: 12) {
                discoveryComposer
                if !disciplines.isEmpty {
                    Menu {
                        Picker(L("全部方向"), selection: $discipline) {
                            Text(L("全部方向")).tag("")
                            ForEach(disciplines, id: \.self) { Text(L($0)).tag($0) }
                        }.pickerStyle(.inline)
                    } label: {
                        Label(L(discipline.isEmpty ? "全部方向" : discipline), systemImage: "line.3.horizontal.decrease")
                            .font(.callout).lineLimit(1).frame(maxWidth: 132)
                            .foregroundStyle(discipline.isEmpty ? Ink.muted : Ink.accent)
                    }
                    .menuStyle(.borderlessButton).fixedSize()
                    .accessibilityIdentifier("market.discipline")
                }
            }.padding(.vertical, 16)
            ScrollView {
                VStack(alignment: .leading, spacing: 10) {
                    if let visibleIssue {
                        Label(visibleIssue, systemImage: "exclamationmark.circle").font(.callout).textSelection(.enabled)
                    }
                    if let reply = submittedSearch?.reply, !reply.isEmpty {
                        MarkdownReply(text: reply).padding(.bottom, 6)
                    }
                    if loading {
                        ProgressView().controlSize(.small).frame(maxWidth: .infinity)
                    } else if visible.isEmpty && pendingSearch == nil {
                        let matchesOtherFields = !discipline.isEmpty && submittedSearch?.matches.isEmpty == false
                        if visibleIssue == nil && (matchesOtherFields || submittedSearch?.reply.isEmpty != false) {
                            emptyCatalog
                        }
                    } else {
                        LazyVStack(spacing: 0) {
                            ForEach(visible) { item in tile(item) }
                        }
                    }
                }.frame(maxWidth: .infinity, alignment: .topLeading)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        }
        .padding(.horizontal, 24).frame(maxWidth: 912, maxHeight: .infinity, alignment: .topLeading)
        .frame(maxWidth: .infinity)
        .foregroundStyle(Ink.text)
        .disabled(openingAgent != nil)
        .accessibilityIdentifier("agent.market")
    }

    private func catalogTab(_ installed: Bool) -> some View {
        let selected = onlyInstalled == installed
        return Button { showDirectory(!installed) } label: {
            Text(L(installed ? "已安装" : "工具市场"))
                .font(.system(size: 16, weight: .semibold))
                .lineLimit(1).foregroundStyle(selected ? Ink.text : Ink.muted)
                .frame(height: 46).contentShape(Rectangle())
                .overlay(alignment: .bottom) {
                    if selected { Capsule().fill(Ink.accent).frame(height: 2) }
                }
        }.buttonStyle(.plain)
            .accessibilityAddTraits(selected ? .isSelected : [])
            .help(L(installed ? "已安装" : "浏览市场"))
            .accessibilityIdentifier(installed ? "market.installed" : "market.browse")
    }

    private func startAuthoring() {
        Task {
            do {
                if !model.workspace.object("marketAgent").isEmpty {try await model.openMarketAgent([:])}
                model.composeTool("帮我创建一个工具，")
            } catch {issue=error.localizedDescription}
        }
    }
    private var addMenu: some View {
        Menu {
            Button(L("导入 Agent 分享包…"), systemImage: "square.and.arrow.down", action: choosePackage)
            Button(L("转换已有流程…"), systemImage: "point.3.connected.trianglepath.dotted") { showingCreate = true }
        } label: {
            Label(L("添加"), systemImage: "plus").font(.callout.weight(.medium))
                .padding(.horizontal, 12).frame(height: 30)
                .background(Ink.composer, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
        }
        .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize()
        .accessibilityIdentifier("market.add")
    }

    private var emptyCatalog: some View {
        let unconfigured = onlyInstalled && catalogItems.isEmpty
        return VStack(spacing: 12) {
            Image(systemName: unconfigured ? "square.stack.3d.up" : "magnifyingglass")
                .font(.system(size: 26, weight: .light)).foregroundStyle(Ink.muted).accessibilityHidden(true)
            Text(L(unconfigured ? "还没有已安装的工具" : "没有符合条件的工具")).font(.headline)
            if !discipline.isEmpty {
                Button(L("全部方向")) { discipline = "" }.buttonStyle(.link)
            } else if onlyInstalled {
                Button(L("浏览市场")) { showDirectory(true) }.buttonStyle(.link)
            } else if !instruction.isEmpty {
                Button(L("清除搜索"), action: clearSearch).buttonStyle(.link)
            }
        }.frame(maxWidth: .infinity).padding(.vertical, 52)
    }

    private var discoveryComposer: some View {
        HStack(spacing: 8) {
            Image(systemName:"magnifyingglass").foregroundStyle(Ink.muted).accessibilityHidden(true)
            TextField(L("搜索工具或文件格式"), text:$instruction)
                .textFieldStyle(.plain).focused($searchFocused)
                .accessibilityIdentifier("market.ask")
                .onSubmit { if !onlyInstalled { discover() } }
                .onChange(of: query) { _, value in
                    if pendingSearch?.prompt != value { pendingSearch = nil }
                    if value.isEmpty { turns = []; searchError = nil }
                }
            if pendingSearch != nil { ProgressView().controlSize(.mini) }
            if !instruction.isEmpty {
                if pendingSearch?.prompt != query && model.modelReady && !onlyInstalled {
                    SmallButton(icon:"sparkles",title:"使用 AI 查找工具"){ discover() }
                }
                SmallButton(icon:"xmark.circle",title:"清除搜索",action:clearSearch)
            }
        }.padding(.leading, 12).padding(.trailing, 4).frame(height: 36)
            .background(Ink.composer, in:RoundedRectangle(cornerRadius: 11, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 11, style: .continuous)
                .strokeBorder(searchFocused ? Ink.accent.opacity(0.55) : Color.clear))
    }

    private func discover() {
        let prompt = query
        guard !prompt.isEmpty, pendingSearch?.prompt != prompt else { return }
        let localOnly = !model.modelReady
        let id = UUID()
        pendingSearch = (id, prompt)
        searchError = nil
        issue = nil
        Task {
            defer { if pendingSearch?.id == id { pendingSearch = nil } }
            do {
                var request: [String: Any] = ["instruction": prompt, "localOnly": localOnly]
                if !localOnly {
                    request["previous"] = turns.filter { !$0.local }.suffix(2).map { $0.prompt + "\n" + $0.reply }.joined(separator: "\n")
                }
                let result = try await model.call("marketDiscover", request, timeout: 100)
                guard pendingSearch?.id == id else { return }
                let local = result.string("mode") == "local"
                if local { turns.removeAll() }
                turns.append(DiscoveryTurn(prompt: prompt, reply: result.string("reply"), matches: result.objects("matches"), local: local))
            } catch {
                if pendingSearch?.id == id {
                    searchError = (prompt, error.localizedDescription)
                }
            }
        }
    }

    private func listingInfo(_ item:MarketListing, identity:String)->some View {
        let symbol:String = item.installed ? "checkmark.circle":"arrow.down.circle"
        return VStack(alignment:.leading,spacing:4) {
            Text(verbatim:item.title).font(.system(size:14,weight:.semibold)).lineLimit(2)
            Label { Text(verbatim:identity) } icon: { Image(systemName:symbol) }
                .font(.caption).foregroundStyle(Ink.muted).lineLimit(2)
            Text(verbatim:item.listDescription).font(.callout).foregroundStyle(Ink.muted).lineLimit(2)
        }.frame(maxWidth:.infinity,alignment:.leading)
    }
    private func tile(_ item: MarketListing) -> some View {
        let formats = item.fileFormats
        let origin:String = item.official ? "Nexo 官方" : (item.author=="local" ? "本机创建" : item.author)
        let state:String = item.installed ? "已安装":"未安装"
        let identity:String = [origin,"v"+item.version,state].joined(separator:" · ")
        let voiceTitle:String = item.title+" · "+identity
        return HStack(spacing: 8) {
            Button { selection = MarketSelection(listing: item) } label: {
                HStack(spacing: 14) {
                    Image(systemName: item.icon).font(.system(size: 17, weight: .medium))
                        .foregroundStyle(Ink.text).frame(width: 38, height: 38)
                        .background(Ink.composer, in: RoundedRectangle(cornerRadius: 11, style: .continuous))
                        .accessibilityHidden(true)
                    listingInfo(item,identity:identity)
                    if !item.installed {
                        Image(systemName: "chevron.right").font(.caption.weight(.semibold)).foregroundStyle(Ink.muted)
                            .accessibilityHidden(true)
                    }
                }.padding(.vertical, 12).frame(maxWidth:.infinity,alignment:.leading).contentShape(Rectangle())
            }
            .buttonStyle(.plain).focusable().accessibilityLabel(Text(verbatim:voiceTitle))
            .accessibilityIdentifier("market.agent." + item.raw.string("id"))
            .accessibilityHint(L("查看详情"))
            .help([item.title, formats].filter { !$0.isEmpty }.joined(separator: " · "))
            if item.installed {
                Button { useInstalled(item) } label: {
                    Group {
                        if openingAgent == item.id {
                            ProgressView().controlSize(.small)
                        } else {
                            Label(L("使用"), systemImage: "arrow.up.right")
                                .font(.callout.weight(.medium)).foregroundStyle(Ink.accent)
                        }
                    }
                    .padding(.horizontal, 10).frame(height: 32)
                    .background(hoveredAgent == item.id ? Ink.soft : Color.clear,
                                in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                    .contentShape(Rectangle())
                }.buttonStyle(.plain).focusable().help(L("在聊天中使用"))
                    .accessibilityLabel(item.title + " · " + L("在聊天中使用"))
                    .accessibilityIdentifier("market.open." + item.raw.string("id"))
            }
        }.padding(.horizontal, 10)
            .background(hoveredAgent == item.id ? Ink.sidebar : Color.clear,
                        in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            .onHover { inside in
                if inside { hoveredAgent = item.id }
                else if hoveredAgent == item.id { hoveredAgent = nil }
            }
    }

    private func useInstalled(_ item: MarketListing) {
        guard item.installed, openingAgent == nil else { return }
        openingAgent = item.id
        issue = nil
        Task {
            defer { openingAgent = nil }
            do { try await model.openMarketAgent(item.ref) }
            catch { issue = error.localizedDescription }
        }
    }

    private func refresh() async {
        defer { loading = false }
        do {
            listings = try await model.call("marketList").objects("items").map { MarketListing(raw: $0) }
            issue = nil
        } catch {
            issue = error.localizedDescription
        }
    }

    private func choosePackage() {
        let picker = NSOpenPanel()
        picker.title = L("选择 Agent 分享包")
        picker.allowedContentTypes = [agentPackageType]
        guard picker.runModal() == .OK, let file = picker.url else { return }
        Task {
            do {
                issue = nil
                let info = try await model.call("marketInspectFile", ["path": file.path])
                selection = MarketSelection(listing: MarketListing(raw: info.object("item")), file: file)
            } catch {
                issue = error.localizedDescription
            }
        }
    }
}

struct MarketAgentDetail: View {
    @EnvironmentObject private var model: WorkspaceModel
    let selection: MarketSelection
    let onBack: () -> Void
    let onChange: () async -> Void
    let edit: () -> Void
    @State private var installedNow = false
    @State private var busy = false
    @State private var startingApplication = false
    @State private var status: String?
    @State private var appURL: URL?
    @State private var appPassword = ""
    @State private var appDigest = ""
    @State private var active = false
    @State private var configuringModel = false

    private var item: MarketListing { selection.listing }
    private var installed: Bool { item.installed || installedNow }
    private var hasModelPorts: Bool {
        item.raw.object("capability").object("inputs").values.contains { raw in
            guard let spec = raw as? [String: Any] else { return false }
            return ["model/choice","model/weights"].contains(spec.string("semantic"))
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            if appURL == nil {
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 12) {
                        heading.frame(minWidth: 276)
                        actions
                    }
                    VStack(alignment: .leading, spacing: 12) {
                        heading
                        actions
                    }
                }
            } else {
                HStack {
                    heading
                    SmallButton(icon: "xmark", title: "关闭配套应用", action: closeApplication)
                }
            }
            if startingApplication {
                HStack(spacing: 8) {
                    ProgressView().controlSize(.small)
                    Text(L("正在启动本机应用…")).font(.caption).foregroundStyle(Ink.muted)
                }
            }
            if let status { Text(status).font(.callout).foregroundStyle(Ink.muted).textSelection(.enabled) }
            if let appURL {
                WorkflowGradioWebView(url: appURL, password: appPassword)
                    .id(appURL).frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                ScrollView {
                    VStack(alignment: .leading, spacing: 18) {
                        if let file = selection.file { packageOrigin(file) }
                        Text(item.listDescription).font(.body).lineSpacing(3)
                            .fixedSize(horizontal: false, vertical: true)
                        MarketListingPreview(item: item, compact: true)
                        let diagram = item.raw.object("diagram")
                        if !diagram.isEmpty {
                            Divider()
                            DisclosureGroup(L("展开底层结构")) {
                                WorkflowGraphEditor(document: diagram, editable: false, save: { _ in }, localizesNodeTitles: item.official)
                                    .frame(minHeight: 230).padding(.top, 8)
                                if item.display("description") != item.listDescription {
                                    Text(item.display("description")).font(.callout)
                                        .frame(maxWidth: .infinity, alignment: .leading)
                                }
                            }.accessibilityIdentifier("market.diagram")
                        }
                    }.frame(maxWidth: .infinity, alignment: .leading).textSelection(.enabled)
                }.frame(maxHeight: .infinity)
            }
        }
        .padding(24)
        .frame(maxWidth: appURL == nil ? 912 : .infinity, maxHeight: .infinity, alignment: .topLeading)
        .frame(maxWidth: .infinity)
        .foregroundStyle(Ink.text)
        .onAppear { active = true }
        .onDisappear { active = false; closeApplication() }
    }

    private var heading: some View {
        HStack(spacing: 12) {
            Image(systemName: item.icon).font(.system(size: 20, weight: .medium))
                .frame(width: 46, height: 46).background(Ink.composer, in: RoundedRectangle(cornerRadius: 13, style: .continuous))
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 5) {
                Text(item.title).font(.title2.weight(.semibold)).lineLimit(2)
                    .accessibilityAddTraits(.isHeader).help(item.title)
                Text([L(item.discipline), "v" + item.version, item.fileFormats].filter { !$0.isEmpty }.joined(separator: "  ·  "))
                    .font(.caption).foregroundStyle(Ink.muted).lineLimit(2)
            }
        }.frame(maxWidth: .infinity, alignment: .leading)
    }

    private func packageOrigin(_ file: URL) -> some View {
        VStack(alignment: .leading, spacing: 5) {
            Label(file.lastPathComponent, systemImage: "shippingbox").font(.callout.weight(.medium)).lineLimit(2)
            Text(item.raw["matchesBundledAgent"] as? Bool == true ? L("与 Nexo 内置版本一致")
                 : String(format: L("包内署名 %@（身份未经验证）"), item.author))
            Text(L("此分享包包含将以本机隔离环境运行的工作流代码。")).foregroundStyle(Ink.muted)
        }.font(.callout).padding(12).frame(maxWidth: .infinity, alignment: .leading)
            .background(Ink.composer, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
    }

    private var actions: some View {
        HStack(spacing: 8) {
        if !StoreConfiguration.enabled {
            Menu {
                if installed {
                    Button(L("在聊天中修改"),systemImage:"pencil") {
                        model.composeTool("修改工具「"+item.raw.string("title")+"」 v"+item.version+"，")
                    }.disabled(model.interactionBusy).accessibilityIdentifier("market.edit")
                }
                Button(L("展开底层结构"),systemImage:"point.3.connected.trianglepath.dotted",action:edit)
                    .accessibilityIdentifier("market.structure")
                if installed {
                    if hasModelPorts {
                        Button(L("配置模型"),systemImage:"slider.horizontal.3") { configuringModel = true }
                    }
                    if item.raw.object("capability").string("interface")=="gradio", appURL == nil {
                        Button(L("在应用内运行"),systemImage:"macwindow",action:openApplication)
                            .accessibilityIdentifier("market.application")
                    }
                    Button(L("导出分享包…"),systemImage:"square.and.arrow.up",action:export)
                }
            } label: { Image(systemName:"ellipsis").frame(width:30,height:30).contentShape(Rectangle()).accessibilityLabel(L("更多操作")) }
            .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize().disabled(busy)
            .help(L("更多操作"))
            .popover(isPresented:$configuringModel) {
                MarketModelSettings(ref:item.ref) {
                    closeApplication()
                    configuringModel = false
                }.environmentObject(model)
            }
        }
        if installed || item.official {
            Button(L(installed ? "在聊天中使用" : "安装并试用")) {
                perform {
                    if !installed {try await install()}
                    try await model.openMarketAgent(item.ref)
                    onBack()
                }
            }.buttonStyle(StudioButton(primary:true)).disabled(busy).accessibilityIdentifier("market.use")
        } else {
            Button(L("安装")) {
                perform {try await install()}
            }.buttonStyle(StudioButton(primary: true)).disabled(busy)
            .accessibilityIdentifier("market.install")
        }
        }
    }

    private func openApplication() {
        startingApplication = true
        perform {
            defer { startingApplication = false }
            let value = try await model.call("marketLaunchApp", ["workflow":item.raw.object("workflow")], timeout: 30)
            guard let url=URL(string:value.string("url")), url.scheme=="http", url.host=="127.0.0.1",
                  url.port != nil else {
                throw WorkflowInputError("无法打开本机应用，请重试。")
            }
            let digest = value.string("digest")
            guard active else {
                _ = try? await model.call("marketStopApp", ["digest": digest])
                return
            }
            appDigest = digest; appPassword = value.string("password"); appURL = url
        }
    }

    private func closeApplication() {
        let digest = appDigest
        appURL = nil; appPassword = ""; appDigest = ""
        if !digest.isEmpty { Task { _ = try? await model.call("marketStopApp", ["digest": digest]) } }
    }

    private func install() async throws {
        var args:[String:Any]=["ref":item.ref]
        if let file=selection.file {args["path"]=file.path}
        _=try await model.call("marketInstall",args)
        installedNow=true
        await onChange()
    }

    private func export() {
        let picker = NSSavePanel()
        picker.nameFieldStringValue = item.raw.string("id").replacingOccurrences(of: "/", with: "-") + "-" + item.version + ".nexoagent"
        picker.allowedContentTypes = [agentPackageType]
        guard picker.runModal() == .OK, let file = picker.url else { return }
        perform {
            _ = try await model.call("marketExport", ["ref": item.ref, "path": file.path])
            status = String(format: L("已保存 %@"), file.lastPathComponent)
        }
    }

    private func perform(_ action: @escaping @MainActor () async throws -> Void) {
        busy = true
        status = nil
        Task {
            defer { busy = false }
            do { try await action() }
            catch { status = error.localizedDescription }
        }
    }
}

private struct MarketAgentBuilder: View {
    @EnvironmentObject private var model: WorkspaceModel
    let onCreate: () async -> Void
    @State private var workflows: [Entry] = []
    @State private var selected = ""
    @State private var identifier = ""
    @State private var title = ""
    @State private var category = ""
    @State private var description = ""
    @State private var version = "1.0.0"
    @State private var loading = true
    @State private var saving = false
    @State private var issue: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(L("转换已有流程")).font(.title2.weight(.semibold))
            if loading { ProgressView() }
            else if workflows.isEmpty {
                Text(L("还没有可转换的本机流程。")).foregroundStyle(Ink.muted)
            } else {
                Form {
                    Picker(L("已发布工作流"), selection: $selected) {
                        ForEach(workflows, id: \.raw.workflowDigest) { workflow in
                            Text(workflow.title + " v" + workflow.raw.string("version")).tag(workflow.raw.workflowDigest)
                        }
                    }
                    TextField(L("标识（作者/名称）"), text: $identifier, prompt: Text("lab/my-agent"))
                    TextField(L("名称"), text: $title)
                    TextField(L("版本"), text: $version)
                    TextField(L("分类"), text: $category)
                    TextField(L("用途说明"), text: $description, axis: .vertical).lineLimit(3...5)
                }.formStyle(.grouped).scrollContentBackground(.hidden)
            }
            if let issue { Text(issue).font(.caption).foregroundStyle(Ink.muted).textSelection(.enabled) }
            HStack {
                Spacer()
                Button(L("保存到工具")) { create() }.buttonStyle(StudioButton(primary: true))
                    .disabled(saving || selected.isEmpty || [identifier, title, version, category, description].contains { $0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty })
            }
        }.padding(24).frame(maxWidth: 700, maxHeight: .infinity, alignment: .topLeading).frame(maxWidth: .infinity).foregroundStyle(Ink.text)
        .task {
            defer { loading = false }
            do {
                workflows = try await model.call("marketWorkflows").objects("items").map { Entry(raw: $0) }
                selected = workflows.first?.raw.workflowDigest ?? ""
            } catch {
                issue = error.localizedDescription
            }
        }
    }

    private func create() {
        guard let workflow = workflows.first(where: { $0.raw.workflowDigest == selected }) else { return }
        saving = true
        Task {
            defer { saving = false }
            do {
                let ref = workflow.raw.filter { ["id", "version", "digest"].contains($0.key) }
                _ = try await model.call("marketCreate", ["agent": [
                    "format": "nexo.agent/1", "id": identifier, "title": title, "version": version,
                    "description": description, "category": category, "workflow": ref,
                ]])
                await onCreate()
            } catch {
                issue = error.localizedDescription
            }
        }
    }
}

