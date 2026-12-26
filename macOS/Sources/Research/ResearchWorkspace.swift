import SwiftUI
import AppKit

struct ResearchLocationKey: PreferenceKey {
    static let defaultValue: ResearchLocation? = nil
    static func reduce(value: inout ResearchLocation?, nextValue: () -> ResearchLocation?) {
        if let next = nextValue() { value = next }
    }
}

// One chat shell for standalone work and local folder projects.
struct WorkspaceView:View {
    @EnvironmentObject var m:WorkspaceModel
    var connectsToCore=true
    @State private var ready=false
    @State private var showNavigation=false
    @State private var drawerVisible=false
    @State private var showSearch=false
    @State private var literatureProjectID=""
    @State private var showingArchivedLiterature=false
    @AppStorage(SidebarSizing.preferenceKey) private var preferredSidebarWidth=SidebarSizing.defaultWidth
    @State private var pageBack:WorkspacePageBack?
    @State private var researchLocation:ResearchLocation?
    private func railWidth(_ width:CGFloat)->CGFloat{
        let rail=SidebarSizing.width(preferredSidebarWidth,in:width)
        return m.expandedSearch ? max(rail,min(512,width * 0.48)):rail
    }
    var body:some View {
        GeometryReader {proxy in
            let width=proxy.size.width
            let compact=width < 790
            let available=m.startupIssue == nil && (ready || !connectsToCore)
            let split=available && !compact && m.sidebarVisible
            let drawer=available && compact && drawerVisible
            let rail=compact ? min(width*0.72,m.expandedSearch ? 410:286) : railWidth(width)
            VStack(spacing:0){
                titleBar(width:width,compact:compact,expanded:split || drawer,rail:rail)
                    .frame(height:46).background(WindowDragArea()).background(Ink.canvas)
                HStack(spacing:0) {
                    if split {
                        navigation.frame(width:rail)
                        SidebarResizeHandle(width:$preferredSidebarWidth,availableWidth:width)
                            .frame(width:SidebarSizing.dividerWidth)
                            .background(alignment:.leading){Ink.sidebar.frame(width:SidebarSizing.dividerWidth/2)}
                    }
                    Group {
                        if connectsToCore,let issue=m.startupIssue {startupRecovery(issue)}
                        else if (ready && !m.starting) || !connectsToCore {
                            switch m.section {
                            case .chat:
                                PlotWorkspaceView(connectsToCore:false)
                            case .research: ResearchProjectHub(n:m.notebook)
                            case .notebook: NotebookView(n:m.notebook)
                            case .database: ResearchDatabaseView(n:m.notebook)
                            case .literature: LiteratureLibraryView(projectID:$literatureProjectID,showArchived:$showingArchivedLiterature,projectNavigationPresented:$showNavigation,connectsToCore:connectsToCore)
                            case .market: AgentMarketView()
                            }
                        }
                        else {ProgressView(m.startupActivity).frame(maxWidth:.infinity,maxHeight:.infinity).background(Ink.canvas)}
                    }
                    .frame(maxWidth:.infinity,maxHeight:.infinity,alignment:.topLeading)
                    .background(Ink.canvas)
                    .disabled(m.changingResearchLocation)
                    .environment(\.workspaceSize,CGSize(width:max(1,width-(split ? rail+SidebarSizing.dividerWidth:0)),height:proxy.size.height))
                }
                .allowsHitTesting(!drawer).accessibilityHidden(drawer)
                .overlay(alignment:.leading) {
                    if drawer {
                        Color.black.opacity(0.12).onTapGesture{drawerVisible=false}.accessibilityHidden(true)
                        navigation.frame(width:rail).onExitCommand{drawerVisible=false}
                    }
                }
            }
            .allowsHitTesting(!m.showingSettings)
            .accessibilityHidden(m.showingSettings)
            .overlay {
                if m.showingSettings { SettingsView(handoffTask:m.codexHandoffTask) }
            }
            .onChange(of:compact){_,_ in drawerVisible=false}
            .onChange(of:m.selectedID){_,_ in drawerVisible=false}
            .onChange(of:m.showingSettings){_,_ in drawerVisible=false}
            .background(Ink.canvas).ignoresSafeArea(.container,edges:.top)
            .onChange(of:width>=840){_,wide in if wide {showNavigation=false} }
            .onChange(of:m.section){_,_ in showNavigation=false;drawerVisible=false}
                .environment(\.workspaceSize,proxy.size)
        }
        .preferredColorScheme(m.appearance=="system" ? nil:m.appearance=="dark" ? .dark:.light)
        .task{if connectsToCore{await m.start()};ready=true}
        .onChange(of:m.showingSettings){_,open in if !open {m.dismissSettings()}}
        .onChange(of:m.showingLiterature){_,_ in showNavigation=false}
        .onPreferenceChange(WorkspacePageBackKey.self){pageBack=$0}
        .onPreferenceChange(ResearchLocationKey.self){researchLocation=$0}
    }
    private var navigation:some View {
        ChatSidebar(onOpenChat:{drawerVisible=false},showSearch:$showSearch)
            .accessibilityElement(children:.contain).accessibilityIdentifier("workspace.navigation")
    }
    private func titleBar(width:CGFloat,compact:Bool,expanded:Bool,rail:CGFloat)->some View {
        let isChat=m.section == .chat && !m.showingSettings
        let sidebar=rail+(compact ? 0:SidebarSizing.dividerWidth/2)
        let canReturn=pageBack != nil || m.researchReturn != nil || !m.backStack.isEmpty
        return HStack(spacing:0){
            HStack(spacing:3){
                if expanded {
                    PlotMark().frame(width:20,height:20).accessibilityHidden(true)
                    Text(verbatim:"Nexo").font(.system(size:15,weight:.semibold)).tracking(-0.3)
                    Spacer(minLength:2)
                }
                SmallButton(icon:"sidebar.left",title:"显示或隐藏侧栏"){
                    if compact { drawerVisible.toggle() } else { m.sidebarVisible.toggle() }
                }
                    .keyboardShortcut("s",modifiers:[.command,.control])
                    .accessibilityIdentifier("workspace.sidebar.toggle")
                SmallButton(icon:"magnifyingglass",title:"搜索聊天"){
                    if compact { drawerVisible=true } else { m.sidebarVisible=true }
                    showSearch=true
                }.keyboardShortcut("f",modifiers:[.shift,.command]).accessibilityIdentifier("chat.search")
                if isChat && !expanded && !showNavigation {
                    SmallButton(icon:"square.and.pencil",title:"新聊天"){m.newWorkspace()}
                        .disabled(m.busy).allowsHitTesting(!m.navigating)
                }
            }.padding(.leading,78).padding(.trailing,expanded ? 8:3)
                .frame(width:expanded ? sidebar:nil)
                .frame(maxHeight:.infinity)
                .background(expanded ? Ink.sidebar:.clear)
                .overlay(alignment:.trailing){if expanded {Rectangle().fill(Ink.line).frame(width:0.5)}}
            HStack(spacing:4){
                if canReturn {backButton}
                if [.research,.notebook,.database].contains(m.section),!m.showingSettings,(width-(expanded ? sidebar : 0)<760 || (m.sidebarVisible && m.section == .database)) {
                    SmallButton(icon:"list.bullet",title:"项目目录"){
                        NotificationCenter.default.post(name:Notification.Name("NexoToggleResearchSidebar"),object:nil)
                    }
                }
                if !m.forwardStack.isEmpty && pageBack == nil {
                    SmallButton(icon:"chevron.forward",title:"前进"){m.travel(back:false)}
                        .disabled(m.busy || m.changingResearchLocation)
                }
                if !expanded && !(isChat && showNavigation) {
                    Menu {
                        WorkspaceDestinations(menu:true)
                    } label:{
                        Image(systemName:"square.grid.2x2").font(.system(size:14)).frame(width:30,height:30)
                    }.menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize()
                     .accessibilityLabel(L("前往")).help(L("前往"))
                }
                if m.section == .market && !m.showingSettings {
                    Text(verbatim:"Tools").font(.system(size:14,weight:.semibold)).padding(.leading,5)
                }
                if isChat && m.startingChat {
                    Text("新聊天").font(.headline)
                } else if isChat && m.focusMode=="chat" && pageBack == nil {
                    if width-(expanded ? sidebar : 0)>=580 {chatProjectLabel}
                    let title=m.workspace.string("title")
                    if !title.isEmpty && m.workspaces.first(where:{$0.id==m.selectedID})?.hasPlaceholderChatTitle != true
                        && (m.isDots || !m.messages.isEmpty || !m.workspace.object("marketAgent").isEmpty) {
                        Text(title).font(.system(size:13,weight:.medium)).lineLimit(1)
                            .truncationMode(.middle).help(title).padding(.leading,5)
                            .frame(maxWidth:450,alignment:.leading)
                    }
                }
                Spacer(minLength:0)
                if isChat && !m.startingChat && m.isDots && m.focusMode=="chat" {
                    Button {m.showDotManager.toggle()} label:{
                        Label(m.dotUnread>0 ? "跟进 · \(m.dotUnread)":"跟进",systemImage:"sidebar.right")
                            .font(.system(size:12,weight:.medium))
                    }.buttonStyle(.borderless).accessibilityIdentifier("assistant.dots.manage")
                }
                if m.codexDraftReceipt != nil {codexDraftAction}
                if !expanded {NexoAccountButton(expanded:false)}
            }.padding(.leading,expanded ? 12:3).padding(.trailing,12)
        }.foregroundStyle(Ink.text)
    }
    private var backButton:some View {
        let origin=m.researchReturn
        return SmallButton(icon:"chevron.backward",title:pageBack != nil ? "返回上一级":origin?.returnTitle ?? "后退") {
            if m.showingSettings {m.showingSettings=false}
            else if let pageBack {pageBack.perform()}
            else if origin != nil {m.returnToResearchLocation()}
            else {m.travel(back:true)}
        }.disabled(!m.showingSettings && pageBack == nil && (m.changingResearchLocation || (origin==nil && (m.backStack.isEmpty || m.busy))))
    }
    private var codexDraftAction:some View {
        let issue=m.codexDraftReviewIssue
        return Button {m.reviewCodexDraft(from:researchLocation)} label: {
            Label(L(issue==nil ? "审核 Codex 草稿":"重试打开草稿"),
                  systemImage:issue==nil ? "tray.and.arrow.down":"exclamationmark.circle")
        }.buttonStyle(.link).font(.caption).fixedSize()
            .disabled(m.changingResearchLocation)
            .help(issue ?? L("打开 Codex 已保存的草稿"))
            .accessibilityHint(issue ?? L("打开 Codex 已保存的草稿"))
            .accessibilityIdentifier("codex.openReview")
            .contextMenu {Button(L("稍后审核"),action:m.dismissCodexDraftReceipt)}
    }
    @ViewBuilder private var chatProjectLabel: some View {
        let id=m.researchProjectForChat(m.workspace)
        if let project=m.researchProjects.first(where:{$0.id==id}) {
            let name=project.raw.string("name",project.title)
            let scope=String(format:L("所属数据库 %@"),name)
            Label(name,systemImage:"folder")
                .font(.caption).foregroundStyle(Ink.muted).lineLimit(1).frame(maxWidth:160)
                .help(scope).accessibilityLabel(scope).accessibilityIdentifier("chat.researchProject")
        }
    }
    private func startupRecovery(_ issue:String)->some View {
        VStack(spacing:18){
            Image(systemName:"folder.badge.questionmark").font(.system(size:32,weight:.light)).foregroundStyle(Ink.muted)
            Text("暂时无法打开工作区").font(.system(size:20,weight:.semibold))
            Text(issue).font(.system(size:13)).foregroundStyle(Ink.muted).multilineTextAlignment(.center).textSelection(.enabled).frame(maxWidth:430)
            HStack(spacing:12){
                if issue.contains("权限") || issue.contains("访问") || issue.contains("Permission") {Button("打开隐私设置"){if let url=URL(string:"x-apple.systempreferences:com.apple.preference.security?Privacy_FilesAndFolders"){NSWorkspace.shared.open(url)}}.buttonStyle(StudioButton())}
                Button("重新连接"){Task{await m.retryStartup()}}.buttonStyle(StudioButton(primary:true))
            }
            Text("已有聊天与原始文件会保留。").font(.caption).foregroundStyle(Ink.muted)
        }.padding(24).frame(maxWidth:.infinity,maxHeight:.infinity).background(Ink.canvas,in:RoundedRectangle(cornerRadius:18))
    }
}

// Keep the same navigation actions in the sidebar and its compact menu.
struct WorkspaceDestinations:View {
    @EnvironmentObject private var m:WorkspaceModel
    var menu=false
    var didSelect:(()->Void)?=nil
    var body:some View {
        Group {
            if menu {
                link("聊天","bubble.left",.chat)
                Button("Dots",systemImage:"ellipsis.bubble"){m.openDots()}.disabled(m.busy || m.navigating)
            }
            link("文献库","books.vertical",.literature)
            link("数据库","cylinder",.research).accessibilityIdentifier("research.navigation.projects")
            link("Tools","wrench.and.screwdriver",.market).accessibilityIdentifier("workspace.tools")
        }.disabled(m.changingResearchLocation || (menu && m.navigating)).allowsHitTesting(!m.navigating)
    }
    @ViewBuilder private func link(_ title:String,_ symbol:String,_ section:WorkspaceSection)->some View {
        let selected = !m.showingSettings && (m.section==section || (section == .research && (m.showingNotebook || m.showingDatabase)))
        if menu {
            Button(L(title),systemImage:symbol){open(section)}
        } else {
            Button { open(section) } label:{
                HStack(spacing:11) {
                    Image(systemName:symbol).font(.system(size:14)).frame(width:19)
                    Text(L(title)).lineLimit(1).font(.system(size:13,weight:selected ? .medium:.regular))
                    Spacer(minLength:0)
                }.padding(.horizontal,11).frame(height:34).contentShape(Rectangle())
            }.buttonStyle(NexoNavigationStyle(active:selected))
             .accessibilityLabel(L(title)).accessibilityAddTraits(selected ? .isSelected:[])
        }
    }
    private func open(_ section:WorkspaceSection) {
        m.leaveDetailPage()
        didSelect?()
        if section == .market {m.openTools()}
        else if section == .research {m.openProjectHub()}
        else {m.showSection(section);if section == .chat {m.setFocusMode("chat")}}
    }
}

struct NexoAccountButton:View {
    @EnvironmentObject var m:WorkspaceModel
    @State private var accountMenu=false
    let expanded:Bool
    var willOpenSettings:(()->Void)?=nil
    var body:some View {
        Button {accountMenu.toggle()} label:{
            HStack(spacing:9) {
                accountAvatar(size:expanded ? 27:25)
                if expanded {
                    Text(L("账户与设置")).font(.system(size:13,weight:.medium)).lineLimit(1)
                    Spacer(minLength:2)
                    Image(systemName:"gearshape").font(.system(size:14)).foregroundStyle(Ink.muted)
                }
            }.padding(.horizontal,expanded ? 9:3).frame(height:expanded ? 43:31).contentShape(Rectangle())
        }.buttonStyle(NexoNavigationStyle(active:accountMenu))
            .help(L("账户与设置")).accessibilityLabel(L("账户与设置"))
            .accessibilityValue(accountMenu ? L("已展开") : L("已收起"))
            .accessibilityIdentifier("account.menu")
            .popover(isPresented:$accountMenu,arrowEdge:expanded ? .top:.bottom){accountPanel}
    }
    private var accountName:String {
        let account=m.settings.object("chatGPT")
        let active=account.objects("accounts").first { $0.string("id")==account.string("activeID") && $0["connected"] as? Bool == true }
        let email=active?.string("email") ?? ""
        return email.isEmpty ? NSFullUserName() : email
    }
    private func accountAvatar(size:CGFloat)->some View {
        let words=accountName.split(whereSeparator:{ $0.isWhitespace || $0 == "." || $0 == "@" })
        let initials=words.prefix(2).compactMap(\.first).map { String($0).uppercased() }.joined()
        return ZStack {
            Circle().fill(Ink.accent.opacity(0.19))
            Text(initials.isEmpty ? "N" : initials).font(.system(size:size*0.34,weight:.semibold))
                .foregroundStyle(Ink.accent)
        }.frame(width:size,height:size).accessibilityHidden(true)
    }
    private var accountPanel:some View {
        VStack(alignment:.leading,spacing:5) {
            HStack(spacing:11) {
                accountAvatar(size:37)
                VStack(alignment:.leading,spacing:3) {
                    Text(accountName).font(.callout.weight(.semibold)).lineLimit(1).truncationMode(.middle)
                    Text(m.providerID=="chatgpt" ? L("ChatGPT 套餐") : m.modelTitle)
                        .font(.caption).foregroundStyle(Ink.muted).lineLimit(1)
                }
                Spacer(minLength:0)
            }.padding(.horizontal,7).padding(.top,5).padding(.bottom,7)
            Divider()
            AccountMenuRow(title:L("设置"),icon:"gearshape",shortcut:"⌘,") { openAccount("模型与连接") }
            AccountMenuRow(title:L("语言与外观"),icon:"circle.lefthalf.filled") { openAccount("语言与外观") }
            AccountMenuRow(title:L("关于 Nexo"),icon:"info.circle") { openAccount("关于") }
        }.padding(10).frame(width:264)
            .onExitCommand { accountMenu=false }
            .accessibilityElement(children:.contain).accessibilityIdentifier("account.options")
    }
    private func openAccount(_ section:String) {
        accountMenu=false;willOpenSettings?();m.settingsEntry=section;m.showingSettings=true
    }
}
private struct AccountMenuRow:View {
    let title:String
    let icon:String
    var shortcut:String?=nil
    let action:()->Void
    @State private var hovered=false
    var body:some View {
        Button(action:action) {
            HStack(spacing:10) {
                Image(systemName:icon).frame(width:21).foregroundStyle(Ink.muted)
                Text(title)
                Spacer(minLength:10)
                if let shortcut { Text(shortcut).font(.caption.monospaced()).foregroundStyle(Ink.muted) }
            }.font(.callout).padding(.horizontal,8).frame(height:31)
                .background(hovered ? Ink.selected : .clear,in:RoundedRectangle(cornerRadius:8)).contentShape(Rectangle())
        }.buttonStyle(.plain).onHover { hovered=$0 }
    }
}
struct WindowDragArea:NSViewRepresentable {
    final class DragView:NSView {override var mouseDownCanMoveWindow:Bool{true}}
    func makeNSView(context:Context)->NSView{DragView()}
    func updateNSView(_ nsView:NSView,context:Context){}
}
