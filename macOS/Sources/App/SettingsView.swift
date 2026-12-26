import SwiftUI
import AppKit

struct SettingsView:View {
    @EnvironmentObject var m:WorkspaceModel
    @AppStorage(SidebarSizing.preferenceKey) private var preferredSidebarWidth=SidebarSizing.defaultWidth
    @State private var trashSelection:Set<String>=[]
    @State private var section="模型与连接"
    @State private var confirmRemoveKey=false
    @State private var confirmCloud=false
    @State private var showPrivacyNotice=false
    @State private var materialBack: WorkspacePageBack?
    let handoffTask:CodexHandoffTask?
    let sections=["模型与连接","语言与外观","Agent 权限","工作区工具","个人素材库","存储与数据","关于"]

    var body:some View {
        VStack(spacing:0){
            HStack{
                if section == "个人素材库", let materialBack {
                    SmallButton(icon:"arrow.left",title:"返回个人素材库",action:materialBack.perform)
                }
                NexoTitle(handoffTask == nil ? L("设置") : "交给 Codex")
                Spacer()
                SmallButton(icon:"xmark",title:handoffTask == nil ? "关闭设置" : "关闭 Codex 交接"){m.showingSettings=false}
            }.padding(.leading,84).padding(.trailing,14).frame(height:46).background(WindowDragArea())
            Divider()
            if let handoffTask {
                NexoMCPSettings(handoffTask:handoffTask).frame(maxWidth:.infinity,alignment:.leading).padding(22)
            } else {
                settingsSections
            }
        }
        .frame(maxWidth:.infinity,maxHeight:.infinity,alignment:.topLeading)
        .onAppear{section=m.settingsEntry;if handoffTask == nil {m.credentialProvider=m.settings.object("commercial").string("channel") == "managed" ? "managed" : m.providerID;m.settingsNotice=""}}
        .onChange(of:m.settingsEntry){_,value in section=value}
        .onChange(of:section){_,_ in confirmCloud=false;showPrivacyNotice=false;materialBack=nil}
        .onChange(of:m.connectionMode){_,_ in confirmCloud=false;showPrivacyNotice=false}
        .background(Ink.surface).font(.system(size:13)).foregroundStyle(Ink.text)
    }

    @ViewBuilder private var settingsSections:some View {
        if !m.runningChats.isEmpty {Text("任务进行中。可浏览设置，完成或停止任务后再修改。").font(.caption).foregroundStyle(Ink.muted).padding(10)}
        if m.settingsWorking {ProgressView("正在保存或读取…").controlSize(.small).padding(10)}
        if let issue=m.error {HStack(alignment:.top){Image(systemName:"exclamationmark.circle");Text(issue).textSelection(.enabled).frame(maxWidth:.infinity,alignment:.leading);SmallButton(icon:"xmark",title:"关闭提示"){m.error=nil}}.font(.caption).padding(12).background(Color.orange.opacity(0.09))}
        else if !m.settingsNotice.isEmpty {Label(L(m.settingsNotice),systemImage:"checkmark.circle").font(.caption).foregroundStyle(Ink.muted).padding(10).frame(maxWidth:.infinity,alignment:.leading)}
        GeometryReader {geometry in
            HStack(spacing:0) {
                if geometry.size.width >= 790 {
                    settingsSidebar.frame(width:SidebarSizing.width(preferredSidebarWidth,in:geometry.size.width))
                    SidebarResizeHandle(width:$preferredSidebarWidth,availableWidth:geometry.size.width)
                        .frame(width:SidebarSizing.dividerWidth)
                }
                VStack(alignment:.leading,spacing:0) {
                    if geometry.size.width < 790 {
                        Picker(L("设置"),selection:$section) {
                            ForEach(sections,id:\.self) { Text(L($0)).tag($0) }
                        }.labelsHidden().fixedSize().padding(.horizontal,24).padding(.top,16)
                    }
                    settingsPane
                }
            }
        }
    }

    @ViewBuilder private var settingsPane: some View {
        if section == "个人素材库" {
            NavigationStack { LiteratureWritingLibrary() }
                .onPreferenceChange(WorkspacePageBackKey.self) { materialBack=$0 }
        } else {
            ScrollView {
                VStack(alignment:.leading,spacing:16) {
                    Text(L(section)).font(.title2.weight(.semibold)).padding(.bottom,4)
                    if section=="工作区工具" {NexoMCPSettings(handoffTask:nil);Divider()}
                    content.disabled(section != "关于" && (m.busy || m.settingsWorking || !m.runningChats.isEmpty))
                }.frame(maxWidth:680,alignment:.leading)
                    .padding(24).frame(maxWidth:.infinity,alignment:.center)
            }
        }
    }

    private var settingsSidebar:some View {
        ScrollView {
            VStack(alignment:.leading,spacing:3) {
                ForEach(sections,id:\.self) { item in
                    Button {section=item} label: {
                        Text(L(item)).font(.subheadline).lineLimit(2)
                            .workspaceSidebarRow(selected:section == item)
                    }.buttonStyle(.plain)
                        .accessibilityIdentifier(item == "个人素材库" ? "literature.writing.library" : "settings.section."+item)
                        .accessibilityAddTraits(section == item ? .isSelected : [])
                }
            }.padding(.horizontal,7).padding(.top,7)
        }.frame(maxHeight:.infinity,alignment:.top).background(Ink.sidebar)
    }

    @ViewBuilder private var content:some View {
        if section=="模型与连接" {
            networkPolicy
            Picker(L("模型连接方式"),selection:$m.credentialProvider){
                let service=m.settings.object("commercial")
                if service["managedAvailable"] as? Bool == true || service.string("channel") == "managed" {
                    Text(L("Nexo 平台 API")).tag("managed")
                }
                ForEach(m.providers){p in Text(p.id == "chatgpt" ? p.title : String(format:L("%@ · 自有 Key"),p.title)).tag(p.id)}
            }
                .onChange(of:m.credentialProvider){_,_ in m.apiKey="";m.rememberKey=false;m.settingsNotice="";m.error=nil}
                .accessibilityIdentifier("settings.model-connection")
            if m.credentialProvider == "managed" {
                ManagedConnectionSettings()
            } else if m.credentialProvider == "chatgpt" {
                ChatGPTConnectionSettings()
            } else {
                Button(L("使用 ChatGPT 登录"), systemImage: "person.crop.circle") { m.credentialProvider = "chatgpt" }
                    .buttonStyle(.link).accessibilityIdentifier("settings.chatgpt-entry")
                if let modelID=m.modelChoices.first(where:{$0.raw.string("provider")==m.credentialProvider})?.id,
                   m.settings.object("commercial").string("channel")=="managed" || m.providerID != m.credentialProvider {
                    Button(L("使用此 API 渠道")){
                        m.perform{
                            _ = try await m.call("commercialSetChannel",["channel":"byok","model":modelID])
                            m.settings=try await m.call("settingsGet")
                            m.model=m.settings.string("model")
                            m.reasoningEffort=m.settings.string("reasoningEffort","none")
                        }
                    }.disabled(!m.credentialHasKey || m.settingsWorking)
                }
                apiKeySettings
            }
        }else if section=="语言与外观" {
            appearanceSettings
        }else {
            workspaceSettings
        }
    }

    private var cloudRecipient: String {
        let provider=m.providerID=="chatgpt" ? "OpenAI" : m.providers.first{$0.id==m.providerID}.map{L($0.title)} ?? m.model
        return m.settings.object("commercial").string("channel")=="managed" ? String(format:L("Nexo 网关 → %@"),provider) : provider
    }

    private var networkPolicy: some View {
        VStack(alignment:.leading,spacing:10) {
            Picker(L("联网策略"),selection:Binding(get:{m.connectionMode},set:{mode in
                showPrivacyNotice=false
                confirmCloud=StoreConfiguration.enabled && mode=="cloud" && m.connectionMode != "cloud"
                if !confirmCloud && mode != m.connectionMode {m.setNetworkMode(mode)}
            })) {
                Text(L("严格离线")).tag("offline")
                Text(L("仅文献联网")).tag("literature")
                Text(L("云端模型与文献联网")).tag("cloud")
            }.accessibilityIdentifier("settings.networkPolicy")
            if confirmCloud {
                Text(L("允许向第三方模型发送内容？")).font(.headline)
                Text(L("云端任务可发送指令、聊天上下文和相关的实验记录、数据片段、图片或论文原文。打开或恢复对照阅读时，允许联网的论文会自动发送本页待译正文。"))
                Text(String(format:L("当前接收方：%@。切换模型后，请求会发送给新选择的服务商。"),cloudRecipient))
                Text(L("在这里切回严格离线或仅文献联网，即可停止后续模型请求。"))
                HStack {
                    Button(L("同意并启用")){confirmCloud=false;showPrivacyNotice=false;m.setNetworkMode("cloud",cloudConsent:true)}
                        .accessibilityIdentifier("settings.allowCloud")
                    Button(L("取消")){confirmCloud=false;showPrivacyNotice=false}
                        .accessibilityIdentifier("settings.cancelCloud")
                }
                privacyInformation
            } else if m.connectionMode=="literature" {
                Text(L("仅文献联网会向文献来源发送 DOI 或检索词，用于查询题录和获取开放全文。")).font(.caption).foregroundStyle(Ink.muted)
            }
        }
    }

    @ViewBuilder private var privacyInformation: some View {
        if let policy=StoreConfiguration.privacyPolicyURL {
            Link(L("隐私政策"),destination:policy)
        } else if !StoreConfiguration.noticeSections.isEmpty {
            DisclosureGroup(L("隐私说明"),isExpanded:$showPrivacyNotice) {
                VStack(alignment:.leading,spacing:10) {
                    ForEach(StoreConfiguration.noticeSections,id:\.self){lines in
                        VStack(alignment:.leading,spacing:3) {
                            ForEach(lines,id:\.self){line in
                                Text(L(line)).font(line == lines.first && lines.count>1 ? .headline : .body)
                            }
                        }
                    }
                }.textSelection(.enabled).fixedSize(horizontal:false,vertical:true).padding(.top,8)
            }.accessibilityIdentifier("settings.privacy")
        }
    }

    @ViewBuilder private var apiKeySettings: some View {
            if m.credentialProvider=="qwen"{HStack{Picker(L("服务地域"),selection:$m.qwenRegion){Text(L("中国内地")).tag("cn");Text(L("国际站")).tag("intl")};Button(L("保存地域")){m.saveProviderRegion()}.disabled(m.qwenRegion==m.settings.string("qwenRegion","cn"))}}
            SecureField(L(m.credentialHasKey ? "已配置，留空保持当前密钥":"输入 API Key"),text:$m.apiKey).textFieldStyle(.roundedBorder)
            switch m.credentialSource {
            case "temporary":Text(L("临时密钥已生效，退出后失效。")).font(.caption).foregroundStyle(Ink.accent)
            case "file":Text(L("已保存 · 本机密钥文件")).font(.caption).foregroundStyle(Ink.accent)
            case "keychain":Text(L("已保存 · 系统钥匙串")).font(.caption).foregroundStyle(Ink.accent)
            default:
                if let issue=m.credentialKeychainIssue {
                    HStack{Text(issue).font(.caption);Button(L("重新连接钥匙串")){m.reconnectKeychain()}.disabled(m.settingsWorking)}
                }else{Text(L("当前服务商尚未配置密钥。")).font(.caption).foregroundStyle(Ink.muted)}
            }
            HStack{Button(L("保存到系统钥匙串")){m.rememberKey=true;m.saveSettings()}.buttonStyle(StudioButton(primary:true)).disabled(m.apiKey.isEmpty);Button(L("测试已保存连接")){m.testKey()}.buttonStyle(StudioButton()).disabled(!m.credentialHasKey || m.offline)}
            Text(L("留空不会替换密钥。测试连接会产生一次少量模型用量。")).font(.caption).foregroundStyle(Ink.muted)
            Text(L("密钥由 macOS 钥匙串保管。保存成功后，会移除该服务商在本机密钥文件中的明文副本。")).font(.caption).foregroundStyle(Ink.muted)
            DisclosureGroup(L("高级：临时密钥与本机文件")){
                VStack(alignment:.leading,spacing:10){
                    Button(L("应用到本次运行")){m.rememberKey=false;m.saveSettings()}.buttonStyle(StudioButton()).disabled(m.apiKey.isEmpty)
                    Text(L("临时密钥退出后失效。下面的兼容文件为明文，不包含在图表导出和源码包中。")).font(.caption).foregroundStyle(Ink.muted)
                    HStack{Text(L("模型密钥文件")).fontWeight(.medium);Spacer();Button(L("打开文件")){m.openKeyFile()};Button(L("重新读取")){m.reloadKeyFile()}}
                    Text(m.settings.object("keyFile").string("path")).font(.caption).lineLimit(1).truncationMode(.middle).textSelection(.enabled)
                    if !m.settings.object("keyFile").string("error").isEmpty{Text(m.settings.object("keyFile").string("error")).font(.caption).foregroundStyle(.red)}
                    Button(L("保存为明文文件")){m.saveKeyFile()}.buttonStyle(StudioButton()).disabled(m.apiKey.isEmpty)
                    if !m.credentialHasKey && m.credentialKeychainIssue == nil {
                        Button(L("读取已保存的钥匙串密钥")){m.reconnectKeychain()}.disabled(m.settingsWorking)
                    }
                }.padding(.top,8)
            }
            Button(L("移除当前服务商密钥"),role:.destructive){confirmRemoveKey=true}.buttonStyle(StudioButton()).disabled(!m.credentialHasKey && m.credentialKeychainIssue == nil)
                .confirmationDialog(L("移除当前服务商密钥？"),isPresented:$confirmRemoveKey){Button(L("移除密钥"),role:.destructive){m.clearProviderKey()};Button(L("取消"),role:.cancel){}}message:{Text(L("将从本机文件、系统安全存储和本次运行中移除。之后需要重新添加才能使用该服务商。"))}
    }

    @ViewBuilder private var appearanceSettings: some View {
            Picker(L("界面语言"),selection:Binding(get:{m.language},set:{m.setLanguage($0)})){ForEach(LocaleText.languages,id:\.0){code,title in Text(title).tag(code)}}
            Text(L("即时切换界面；图中的文字和原始数据保持原样。")).font(.caption).foregroundStyle(Ink.muted)
            Picker(L("主题"),selection:$m.appearance){Text(L("浅色")).tag("light");Text(L("深色")).tag("dark");Text(L("跟随系统")).tag("system")}.pickerStyle(.segmented)
            Toggle(L("减少动态效果"),isOn:Binding(get:{m.settings.object("preferences")["reduceMotion"] as? Bool ?? false},set:{value in m.perform{m.settings=try await m.call("preferencesSave",["patch":["reduceMotion":value]])}})).toggleStyle(.checkbox)
            Button(L("保存外观")){m.saveAppearance()}.buttonStyle(StudioButton())
    }

    @ViewBuilder private var workspaceSettings: some View {
        if section=="Agent 权限" {
            Text("当前聊天始终使用 Agent。选择它可以自动执行哪些操作。").foregroundStyle(Ink.muted)
            Picker("执行权限",selection:Binding(get:{m.agentPermission},set:{m.setAgentPermission($0)})){ForEach(m.permissionProfiles.map{Entry(raw:$0)}){p in Text(p.title).tag(p.id)}}.disabled(m.busy || m.navigating)
            if let profile=m.permissionProfiles.first(where:{$0.string("id")==m.agentPermission}) {Text(profile.string("detail")).font(.caption).foregroundStyle(Ink.muted)}
            Text(L("Agent 会按需将数据片段和图片发送给所选云端模型。")).font(.caption).foregroundStyle(Ink.muted)
            Text(L("原始文件只读；绘图脚本无法联网或安装软件。每次最多 24 步，可随时停止。")).font(.caption).foregroundStyle(Ink.muted)
            Button(L("授权数据文件夹…")){m.grantAgentFolder()}.buttonStyle(StudioButton())
            ForEach(m.workspace.objects("agentFolders").map{Entry(raw:$0)}){entry in HStack{Image(systemName:"folder");Text(entry.raw.string("name"));Spacer();Button(L("撤销")){m.revokeAgentFolder(entry.id)}}}
            if m.workspace.objects("agentFolders").isEmpty{Text(L("尚未授权外部文件夹")).font(.caption).foregroundStyle(Ink.muted)}
        }else if section=="工作区工具" {
            Menu("导入数据") {
                Button("选择文件…"){m.importFiles()}
                Button("选择文件夹…"){m.importFiles(folder:true)}
            }
            Button("风格参考库…"){m.openChatTool(\.showingReferenceStyle)}.buttonStyle(StudioButton())
            Button("绘图记忆与 Skills…"){m.openChatTool(\.showingSkills)}.buttonStyle(StudioButton())
            Button("图形与模板库…"){m.openChatTool(\.showingGallery)}.buttonStyle(StudioButton())
            Button("组图"){m.showingSettings=false;m.showSection(.chat);m.focusMode="chart";m.openAssembly()}.buttonStyle(StudioButton())
            if !m.artifact.isEmpty{Button("导出所有图…"){m.export(all:true)}.buttonStyle(StudioButton())}
        }else if section=="存储与数据" {
            Text(m.settings.string("chatStoragePath")).font(.caption).textSelection(.enabled)
            Button(L("打开文件夹")){NSWorkspace.shared.open(URL(fileURLWithPath:m.settings.string("chatStoragePath")))}
            Text("聊天、数据和文献保存在本机。备份时请先退出应用，再复制完整数据文件夹。").font(.caption).foregroundStyle(Ink.muted)
            Text(L("清空聊天保留图表与数据；每张图保留最近 3 个版本。")).font(.caption).foregroundStyle(Ink.muted)
            if !m.trashedWorkspaces.isEmpty {
                Divider();HStack{Text(L("回收站")).fontWeight(.medium);Spacer();Button(L("全选")){trashSelection=Set(m.trashedWorkspaces.map(\.id))};Button(L("清空回收站"),role:.destructive){m.purgeTrash(m.trashedWorkspaces.map(\.id));trashSelection=[]}}
                ForEach(m.trashedWorkspaces){entry in HStack{Toggle(entry.title,isOn:Binding(get:{trashSelection.contains(entry.id)},set:{if $0{trashSelection.insert(entry.id)}else{trashSelection.remove(entry.id)}})).toggleStyle(.checkbox);Spacer();Button(L("恢复")){m.restoreWorkspace(entry);trashSelection.remove(entry.id)}}}
                Button(L("删除所选")+" (\(trashSelection.count))",role:.destructive){m.purgeTrash(Array(trashSelection));trashSelection=[]}.disabled(trashSelection.isEmpty)
            }else{Text(L("回收站为空")).foregroundStyle(Ink.muted)}
        }else {
            Text("Nexo（内索）").font(.custom("Arial",size:20))
            if let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String {
                let build = Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String
                Text(verbatim: "macOS · " + version + (build.map { " (" + $0 + ")" } ?? ""))
                    .foregroundStyle(Ink.muted)
            }
            if StoreConfiguration.enabled {
                privacyInformation
            }
            if let support=StoreConfiguration.supportURL {Link(L("联系支持"),destination:support)}
            Button(L("第三方许可")) {
                if !NSWorkspace.shared.open(m.root.appendingPathComponent("docs/THIRD_PARTY_NOTICES.txt")) {
                    m.error="未能打开第三方许可文件。"
                }
            }
        }
    }
}

private struct NexoMCPSettings: View {
    @EnvironmentObject private var m: WorkspaceModel
    let handoffTask:CodexHandoffTask?
    @State private var scopes: [Entry]?
    @State private var selection = ""
    @State private var working = false
    @State private var feedback = ""
    @State private var failed = false

    private var connection: [String:Any] {m.mcpConnection}
    private var connectorBusy: Bool {working || m.mcpDisconnecting}
    private func scopeKey(_ scope:Entry) -> String {scope.kind+":"+scope.id}
    private var selected: Entry? {
        if let handoffTask {return scopes?.first{handoffTask.matchesScope(kind:$0.kind,id:$0.id)}}
        return scopes?.first{scopeKey($0)==selection}
    }
    private var canCopyTask:Bool {
        let scope=connection.object("scope")
        let id=scope.string("id"),kind=scope.string("kind")
        let current=scopes?.first{$0.id==id && $0.kind==kind}
        let collectionIDs=current?.raw["collectionIds"] as? [String] ?? []
        return handoffTask?.matchesScope(kind:kind,id:id,collectionIDs:collectionIDs) == true
    }

    var body: some View {
        VStack(alignment:.leading,spacing:9) {
            if let handoffTask {
                Label(handoffTask.displayTitle,systemImage:handoffTask.icon)
                    .fontWeight(.medium).lineLimit(2)
            } else {Text("Codex 接入").font(.headline)}
            if connection.isEmpty {
                Text(handoffTask == nil ? L("可授权一个项目或文献集合。客户端可按自身设置联网处理获得的资料。")
                     : handoffTask?.scopeKind == "collection" ? L("客户端可查阅此文献集合，并按自身设置联网处理资料。")
                     : L("客户端可查阅此项目和关联文献，并按自身设置联网处理资料。"))
                    .font(.caption).foregroundStyle(Ink.muted)
                if let scopes {
                    if handoffTask != nil {
                        if let selected {
                            Text((selected.kind=="collection" ? L("授权文献集合"):L("授权数据库"))+" · "+selected.raw.string("name"))
                                .font(.caption).foregroundStyle(Ink.muted)
                            enableButton
                        } else {Text(L("该资料所属范围当前无法授权。")).font(.caption).foregroundStyle(Ink.muted)}
                    } else if scopes.isEmpty {
                        Text(L("请先创建数据库或文献集合。")).font(.caption).foregroundStyle(Ink.muted)
                    } else {
                        Picker("授权范围",selection:$selection) {
                            Text("选择授权范围").tag("")
                            ForEach(scopes.indices,id:\.self){index in
                                let scope=scopes[index]
                                Text((L(scope.kind=="project" ? "数据库":"文献集合")+" · ")+scope.raw.string("name")).tag(scopeKey(scope))
                            }
                        }.labelsHidden().frame(maxWidth:360,alignment:.leading).accessibilityLabel("Codex 授权范围")
                        enableButton
                    }
                } else if feedback.isEmpty {
                    ProgressView("正在读取授权范围…").controlSize(.small)
                }
            } else {
                let status=m.mcpDisconnecting ? L("正在断开…") : "本机接口已启用"
                Label(connection.object("scope").string("name")+" · "+status,systemImage:"link").font(.caption)
                if let handoffTask, !m.mcpDisconnecting, !canCopyTask || feedback.isEmpty {
                    if canCopyTask {
                        Text("在 Codex 加载连接配置后，将任务粘贴到聊天。").font(.caption).foregroundStyle(Ink.muted)
                    } else if handoffTask.scopeKind == "collection" && scopes == nil && feedback.isEmpty {
                        ProgressView("正在读取授权范围…").controlSize(.small)
                    } else {
                        Text(handoffTask.scopeKind == "collection" ? L("请先断开当前连接，再授权此文献集合。")
                             : "请先断开当前连接，再授权这份资料所在的项目。").font(.caption).foregroundStyle(Ink.muted)
                    }
                }
                HStack(spacing:12) {
                    if canCopyTask {
                        Button("复制任务",action:copyHandoffTask).buttonStyle(StudioButton(primary:true)).disabled(connectorBusy)
                    }
                    Button("复制配置",action:copyConfiguration).buttonStyle(StudioButton()).disabled(connectorBusy)
                    Button("断开",action:stop).buttonStyle(StudioButton()).disabled(connectorBusy)
                }
            }
            if !feedback.isEmpty {Text(feedback).font(.caption).foregroundStyle(failed ? .orange : Ink.muted)}
        }
        .task {
            do {scopes=try await m.call("nexoMcpScopes").objects("items").map{Entry(raw:$0)}}
            catch {feedback=error.localizedDescription;failed=true}
        }
    }

    private var enableButton:some View {
        Button("启用并复制配置",action:start).buttonStyle(StudioButton()).disabled(selected==nil || connectorBusy)
    }

    private func start() {
        guard let selected,!connectorBusy else{return}
        update {
            m.mcpConnection=try await m.call("nexoMcpStart",["kind":selected.kind,"id":selected.id])
            copyConfiguration()
        }
    }

    private func copyConfiguration() {
        let url=connection.string("url"), token=connection.string("token")
        guard !m.mcpDisconnecting,!url.isEmpty,!token.isEmpty else{return}
        let configuration="""
        [mcp_servers.nexo]
        url = "\(url)"
        http_headers = { Authorization = "Bearer \(token)" }
        default_tools_approval_mode = "prompt"
        """
        copy(configuration,notice:"已复制连接配置。请粘贴到 Codex 的 MCP 配置，再开启新会话。")
    }

    private func copyHandoffTask() {
        guard let handoffTask,canCopyTask,!m.mcpDisconnecting else{return}
        do {copy(try handoffTask.prompt(),notice:"已复制任务，可粘贴到 Codex 聊天。")}
        catch {feedback=error.localizedDescription;failed=true}
    }

    private func copy(_ text:String,notice:String) {
        NSPasteboard.general.clearContents()
        let copied=NSPasteboard.general.setString(text,forType:.string)
        failed = !copied
        feedback=copied ? notice : "剪贴板不可用，请重试。"
    }

    private func stop() {
        guard !connectorBusy else{return}
        m.mcpDisconnecting=true
        update {
            defer {m.mcpDisconnecting=false}
            _ = try await m.call("nexoMcpStop")
            m.mcpConnection=[:]
            feedback="已断开。"
        }
    }

    private func update(_ action:@escaping () async throws -> Void) {
        working=true;feedback="";failed=false
        Task {
            defer {working=false}
            do {try await action()}
            catch {feedback=error.localizedDescription;failed=true}
        }
    }
}
