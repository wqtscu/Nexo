import SwiftUI
import AppKit

extension Entry {
    var hasPlaceholderChatTitle:Bool {
        raw.string("titleSource") == "placeholder" || (raw.string("titleSource").isEmpty && raw["draft"] as? Bool == true)
    }
    var chatDisplayTitle:String { hasPlaceholderChatTitle ? L("新聊天") : title }
}

struct ChatSidebar:View {
    @EnvironmentObject var m:WorkspaceModel
    var onOpenChat:(()->Void)?=nil
    @Binding var showSearch:Bool
    @State private var chatHits:[Entry]=[]
    @State private var hitQuery=""
    @State private var searchFailure=""
    @State private var searchToken=UUID()
    private func searchChats() async {
        let q=m.search,token=UUID()
        searchToken=token;hitQuery="";chatHits=[];searchFailure=""
        guard !q.isEmpty else{return}
        do {
            try await Task.sleep(nanoseconds:160_000_000)
            let result=try await m.call("chatSearch",["query":q],timeout:7)
            guard !Task.isCancelled,q==m.search,searchToken==token else{return}
            chatHits=result.objects("items").map{Entry(raw:$0)}
            hitQuery=q
        } catch {if !Task.isCancelled,searchToken==token {searchFailure=error.localizedDescription;hitQuery=q}}
    }
    private func excerpt(_ source:String)->AttributedString {
        var value=AttributedString(source)
        if let range=value.range(of:m.search,options:[.caseInsensitive,.diacriticInsensitive]){
            value[range].inlinePresentationIntent = .stronglyEmphasized
            value[range].underlineStyle = .single
        }
        return value
    }
    @ViewBuilder private func searchResult(_ chat:Entry)->some View {
        if let hit=chatHits.first(where:{$0.id==chat.id}) {
            let date=Date(timeIntervalSince1970:hit.raw.double("at")/1000)
            VStack(alignment:.leading,spacing:3) {
                chatRow(chat)
                Text(hit.raw.string("kind")+" · "+date.formatted(date:.numeric,time:.standard)).font(.caption).foregroundStyle(Ink.muted)
                Text(excerpt(hit.raw.string("snippet"))).lineLimit(m.expandedSearch ? 6:2).font(.callout)
                if !hit.raw.string("abstract").isEmpty && hit.raw.string("abstract") != hit.raw.string("snippet") {
                    Text(hit.raw.string("abstract")).font(.caption).foregroundStyle(Ink.muted).lineLimit(1)
                }
            }.padding(.horizontal,6).padding(.bottom,9).contentShape(Rectangle()).onTapGesture {openChat(chat)}
        }
    }
    @FocusState private var searchFocused:Bool
    @State private var pinnedExpanded=true
    @State private var projectsExpanded=true
    @State private var showAllProjects=false
    @State private var namingProject=false
    @State private var projectName=""
    @FocusState private var projectNameFocused:Bool
    @State private var showAll=false
    @State private var hoveredChat:String?
    @State private var expandedLists:Set<String>=[]
    private var matching:[Entry] {
        if !m.search.isEmpty {
            guard hitQuery==m.search else{return []}
            let chats=Dictionary(m.visibleWorkspaces.map{($0.id,$0)},uniquingKeysWith:{first,_ in first})
            return chatHits.compactMap{chats[$0.id]}
        }
        return m.visibleWorkspaces.filter { chat in
            if chat.raw["dotThread"] as? Bool == true {return false}
            if chat.id==m.selectedID,chat.hasPlaceholderChatTitle,m.workspace.object("marketAgent").isEmpty,
               m.messages.isEmpty,m.datasets.isEmpty,m.figures.isEmpty,m.selectedReferences.isEmpty,!m.currentChatRunning,
               chat.raw["pinned"] as? Bool != true,m.researchProjectForChat(chat.raw).isEmpty {return false}
            return true
        }.sorted{$0.raw.double("updatedAt",$0.raw.double("createdAt")) > $1.raw.double("updatedAt",$1.raw.double("createdAt"))}
    }
    var body:some View {
        VStack(alignment:.leading,spacing:0){
            Group {
                if showSearch {
                    HStack(spacing:8) {
                        Image(systemName:"magnifyingglass").foregroundStyle(Ink.muted).frame(width:19)
                        TextField(L("搜索聊天"),text:$m.search).textFieldStyle(.plain).focused($searchFocused)
                            .onAppear{searchFocused=true}
                            .onExitCommand{finishSearch()}
                            .onSubmit{if let first=matching.first,!m.busy,!m.navigating {openChat(first)}}
                        SmallButton(icon:m.expandedSearch ? "arrow.down.right.and.arrow.up.left":"arrow.up.left.and.arrow.down.right",title:m.expandedSearch ? "收起搜索结果":"展开搜索结果"){m.expandedSearch.toggle()}
                        SmallButton(icon:"xmark",title:"关闭搜索",action:finishSearch)
                    }.padding(.leading,11).padding(.trailing,3).frame(height:34)
                     .background(Ink.surface,in:RoundedRectangle(cornerRadius:9))
                     .overlay(RoundedRectangle(cornerRadius:9).strokeBorder(Ink.line))
                } else {
                    VStack(spacing:1) {
                        Button {
                            onOpenChat?()
                            m.setFocusMode("chat")
                            m.newWorkspace()
                        } label:{
                            HStack(spacing:11){
                                Image(systemName:"square.and.pencil").font(.system(size:15)).frame(width:19)
                                Text(L("新聊天")).font(.system(size:13,weight:.medium))
                                Spacer()
                            }.padding(.horizontal,11).frame(height:35).contentShape(Rectangle())
                        }.buttonStyle(NexoNavigationStyle()).disabled(m.busy).allowsHitTesting(!m.navigating)
                         .help(L("新聊天")+"  ⌘N").accessibilityIdentifier("chat.new")
                        Button {onOpenChat?();m.openDots()} label:{
                            HStack(spacing:11) {
                                DotsAvatar(size:19)
                                Text("Dots").font(.system(size:13))
                                Spacer()
                                if m.dotUnread>0 {
                                    Text(String(m.dotUnread)).font(.caption.bold()).foregroundStyle(Ink.accent)
                                        .padding(.horizontal,7).padding(.vertical,3).background(Ink.accent.opacity(0.12),in:Capsule())
                                }
                            }.padding(.horizontal,11).frame(height:34).contentShape(Rectangle())
                        }.buttonStyle(NexoNavigationStyle(active:m.isDots && m.section == .chat && !m.showingSettings)).disabled(m.busy).allowsHitTesting(!m.navigating)
                         .accessibilityLabel("Dots").accessibilityValue(m.dotUnread>0 ? String(m.dotUnread):"")
                         .accessibilityIdentifier("assistant.dots")
                        WorkspaceDestinations(didSelect:onOpenChat)
                    }
                }
            }.padding(.leading,10).padding(.trailing,5).padding(.top,4).padding(.bottom,12)
            ScrollView {
                VStack(alignment:.leading,spacing:2){
                    if !m.search.isEmpty {
                        if hitQuery != m.search {ProgressView("搜索中…")}
                        else if !searchFailure.isEmpty {
                            Text(searchFailure).font(.caption).foregroundStyle(.orange)
                            Button("重试搜索"){Task{await searchChats()}}.buttonStyle(.plain).foregroundStyle(Ink.accent)
                        }
                        else if matching.isEmpty {
                            VStack(alignment:.leading,spacing:10) {
                                Text(L("没有找到匹配的聊天")).font(.system(size:13,weight:.medium))
                                Button(L("清除搜索")){m.search="";searchFocused=true}
                                    .buttonStyle(.plain).foregroundStyle(Ink.accent)
                            }.padding(11)
                        } else {
                            Text(String(format:L("搜索结果 · %d"),matching.count))
                                .font(.caption).foregroundStyle(Ink.muted).padding(.horizontal,11).padding(.bottom,8)
                            ForEach(matching){searchResult($0)}
                        }
                    } else {
                        let visible=matching
                        let pinnedFolders=m.folderProjects.filter{$0.raw["pinned"] as? Bool == true}
                        let pinnedChats=visible.filter{$0.raw["pinned"] as? Bool == true}
                        let projectIDs=Set(m.folderProjects.map(\.id))
                        let recentChats=visible.filter {
                            $0.raw["pinned"] as? Bool != true && !projectIDs.contains(m.researchProjectForChat($0.raw))
                        }
                        if !pinnedFolders.isEmpty || !pinnedChats.isEmpty {
                            Button{pinnedExpanded.toggle()}label:{HStack(spacing:7){Text(L("置顶聊天"));Image(systemName:pinnedExpanded ? "chevron.down":"chevron.right").font(.system(size:9));Spacer()}.font(.system(size:12,weight:.medium)).foregroundStyle(Ink.muted).frame(height:30).padding(.horizontal,11)}.buttonStyle(.plain)
                            if pinnedExpanded {
                                ForEach(pinnedFolders){projectRow($0).id("pinned-folder:"+$0.id)}
                                ForEach(pinnedChats){chatRow($0)}
                            }
                        }
                        let folders=m.folderProjects.filter{$0.raw["pinned"] as? Bool != true}
                        projectsHeader(hasFolders:!folders.isEmpty)
                        if namingProject { projectNameField }
                        if projectsExpanded {
                            let active=m.researchProjectForChat(m.workspace)
                            let preview=folders.prefix(4)
                            let current=folders.dropFirst(preview.count).first{$0.id==active}
                            let shown=Array(preview)+(current.map{[$0]} ?? [])
                            ForEach(showAllProjects ? folders : shown){projectRow($0).id("folder:"+$0.id)}
                            if folders.count>shown.count {
                                Button {showAllProjects.toggle()} label:{
                                    HStack(spacing:8) {
                                        Image(systemName:showAllProjects ? "chevron.up":"ellipsis").frame(width:19)
                                        Text(showAllProjects ? L("收起"):L("全部")+" (\(folders.count))")
                                        Spacer()
                                    }.padding(.horizontal,11).frame(height:28).font(.caption)
                                        .foregroundStyle(Ink.muted).contentShape(Rectangle())
                                }.buttonStyle(NexoNavigationStyle()).accessibilityIdentifier("chat.project.all")
                            }
                        }
                        if !recentChats.isEmpty {
                            Text(L("最近聊天")).font(.system(size:12,weight:.medium)).foregroundStyle(Ink.muted).padding(.horizontal,11).padding(.top,16).padding(.bottom,6)
                            ForEach(Array(recentChats.prefix(showAll ? recentChats.count:30))){chatRow($0)}
                            if !showAll && recentChats.count>30 {Button(L("显示更多聊天")){showAll=true}.buttonStyle(.plain).foregroundStyle(Ink.muted).padding(.horizontal,18).padding(.vertical,10)}
                        }
                    }
                }.padding(.leading,10).padding(.trailing,5).padding(.top,3).padding(.bottom,16)
            }.scrollIndicators(.hidden)
            NexoAccountButton(expanded:true,willOpenSettings:onOpenChat)
                .padding(.leading,10).padding(.trailing,5).padding(.vertical,7)
        }.background(Ink.sidebar)
        .task(id:m.search){await searchChats()}
        .onAppear{expandCurrentProject();if !m.search.isEmpty {showSearch=true}}
        .onChange(of:m.researchProjectForChat(m.workspace)){_,_ in expandCurrentProject()}
        .task {
            while !Task.isCancelled {
                if !m.selectedID.isEmpty {await m.refreshDots()}
                try? await Task.sleep(for:.seconds(30))
            }
        }
    }
    private func finishSearch(){m.expandedSearch=false;m.search="";showSearch=false;searchFocused=false}
    private func openChat(_ chat:Entry){
        if showSearch {finishSearch()}
        onOpenChat?()
        m.leaveDetailPage()
        m.showDotManager=false
        m.setFocusMode("chat")
        m.select(chat)
    }
    private func projectsHeader(hasFolders:Bool)->some View {
        HStack {
            if hasFolders {
                Button {projectsExpanded.toggle()} label: {
                    HStack(spacing:6){
                        Text(L("项目文件夹"))
                        Image(systemName:projectsExpanded ? "chevron.down":"chevron.right").font(.system(size:9,weight:.medium))
                        Spacer()
                    }.frame(height:26).contentShape(Rectangle())
                }.buttonStyle(.plain).accessibilityValue(L(projectsExpanded ? "已展开":"已收起"))
            }
            ProjectAddMenu(labeled:!hasFolders,create:{guard !m.navigating else{return};projectName="";namingProject=true;projectsExpanded=true}, choose:{if !m.navigating {m.openProject()}},
                           archived:m.archivedFolderProjects,restore:{if !m.navigating {m.changeProjectVisibility($0,action:"restore")}})
                .disabled(m.busy).allowsHitTesting(!m.navigating).accessibilityIdentifier("chat.add-project")
        }.font(.system(size:12,weight:.medium)).foregroundStyle(Ink.muted)
            .padding(.leading,11).padding(.trailing,5).padding(.top,4).padding(.bottom,1)
    }
    private var projectNameField:some View {
        TextField(L("项目名称"),text:$projectName).textFieldStyle(.roundedBorder)
            .focused($projectNameFocused).onAppear {projectNameFocused=true}
            .onExitCommand {namingProject=false}
            .onSubmit {
                let name=projectName.trimmingCharacters(in:.whitespacesAndNewlines)
                guard !name.isEmpty else{return}
                namingProject=false
                onOpenChat?()
                m.createChatProject(name)
            }.padding(.horizontal,12)
    }
    private func expandCurrentProject(){let id=m.researchProjectForChat(m.workspace);if !id.isEmpty{m.expandedFolderProjects.insert(id)}}
    private func toggleProject(_ p:Entry){if m.expandedFolderProjects.contains(p.id){m.expandedFolderProjects.remove(p.id)}else{m.expandedFolderProjects.insert(p.id)}}
    private func projectRow(_ p:Entry)->some View {
        let expanded=m.expandedFolderProjects.contains(p.id)
        let selected=m.researchProjectForChat(m.workspace)==p.id && m.section == .chat && !m.showingSettings
        let showingAll=expandedLists.contains(p.id)
        return VStack(spacing:1){
            FolderSidebarRow(project:p,expanded:expanded,selected:selected,toggle:{toggleProject(p)},newChat:{
                onOpenChat?();m.expandedFolderProjects.insert(p.id);m.newWorkspace(projectId:p.id)
            })
            if expanded {
                let chats=matching.filter{$0.raw["pinned"] as? Bool != true && m.researchProjectForChat($0.raw)==p.id}
                let latest=Array(chats.prefix(5))
                let active=selected ? chats.dropFirst(latest.count).first(where:{$0.id==m.selectedID}) : nil
                let preview=latest+(active.map{[$0]} ?? [])
                ForEach(showingAll ? chats : preview){chatRow($0,indented:true)}
                if chats.count>preview.count {
                    Button {
                        if showingAll {expandedLists.remove(p.id)} else {expandedLists.insert(p.id)}
                    } label: {
                        Text(L(showingAll ? "收起" : "显示更多聊天")).font(.caption).foregroundStyle(Ink.muted)
                            .padding(.leading,40).frame(maxWidth:.infinity,alignment:.leading)
                            .frame(height:30).contentShape(Rectangle())
                    }.buttonStyle(.plain).accessibilityIdentifier("chat.project.more."+p.id)
                }
            }
        }.frame(maxWidth:.infinity,alignment:.leading)
    }
    private func chatRow(_ chat:Entry,indented:Bool=false)->some View {
        let running=m.runningChats.contains(chat.id)
        let selected = m.section == .chat && !m.showingSettings && m.selectedID==chat.id
        let showMenu = selected || hoveredChat==chat.id
        return SidebarRow(title:chat.chatDisplayTitle,selected:selected,projectChat:indented,trailingInset:(running || showMenu) ? 21:0){openChat(chat)}
            .padding(.leading,indented ? 22:0)
            .overlay(alignment:.trailing){
                if running && hoveredChat != chat.id {
                    ProgressView().controlSize(.mini).padding(.trailing,10)
                        .allowsHitTesting(false).accessibilityLabel(L("任务进行中"))
                } else if showMenu {
                    Menu {chatActions(chat)} label:{
                        Image(systemName:"ellipsis").foregroundStyle(Ink.muted).frame(width:24,height:28)
                    }.menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize().padding(.trailing,5)
                    .accessibilityLabel(L("聊天操作")).help(L("聊天操作"))
                }
            }
            .onHover {over in if over {hoveredChat=chat.id}else if hoveredChat==chat.id {hoveredChat=nil}}
            .help(chat.chatDisplayTitle).disabled(m.busy).allowsHitTesting(!m.navigating).contextMenu{chatActions(chat)}
    }
    @ViewBuilder private func chatActions(_ chat:Entry)->some View {
            Button(L(chat.raw["pinned"] as? Bool == true ? "取消置顶":"置顶")){m.pin(chat)}
            Button(L("重命名")){m.rename(chat,figure:false)}
            Menu(L("移至项目")){
                Button(L("移出项目")){m.moveChat(chat,projectId:"")}
                ForEach(m.folderProjects){p in Button(p.title){m.moveChat(chat,projectId:p.id)}}
            }
            let researchID=m.researchProjectForChat(chat.raw)
            if !researchID.isEmpty {
                Button(L("打开实验记录")){m.openResearchProject(researchID,database:false)}
                Button(L("打开关联数据库")){m.openResearchProject(researchID,database:true)}
            }
            Divider();Button(L("移入回收站"),role:.destructive){m.delete(chat,figure:false)}
    }
}

struct ProjectAddMenu:View {
    var labeled=false
    var create:()->Void
    var choose:()->Void
    var archived:[Entry]=[]
    var restore:(Entry)->Void={_ in}
    var body:some View {
        Menu {
            Button(L("新建项目"),action:create)
            Button(L("添加本地文件夹"),action:choose)
            if !archived.isEmpty {
                Divider()
                Menu(L("恢复归档项目")) {
                    ForEach(archived) {entry in Button(entry.title){restore(entry)}}
                }
            }
        } label: {
            if labeled {
                Label(L("添加项目"),systemImage:"folder.badge.plus")
                    .font(.system(size:13)).frame(height:30)
            } else {
                Image(systemName:"plus").font(.system(size:13,weight:.medium)).frame(width:24,height:24)
            }
        }.menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize()
            .accessibilityLabel(L("添加项目")).help(L("添加项目"))
    }
}

private struct FolderSidebarRow:View {
    @EnvironmentObject var m:WorkspaceModel
    let project:Entry
    let expanded:Bool
    let selected:Bool
    let toggle:()->Void
    let newChat:()->Void
    @State private var hovered=false

    var body:some View {
        ZStack(alignment:.trailing) {
            Button(action:toggle) {
                HStack(spacing:8) {
                    Image(systemName:expanded ? "folder.fill":"folder")
                        .font(.system(size:14)).frame(width:19).accessibilityHidden(true)
                        .foregroundStyle(selected ? Ink.accent : Ink.muted)
                    Text(project.title).font(.system(size:13,weight:selected ? .medium : .regular)).lineLimit(1)
                }.padding(.leading,11).padding(.trailing,hovered ? 58:8)
                    .frame(maxWidth:.infinity,alignment:.leading)
                    .frame(height:32).contentShape(Rectangle())
            }.buttonStyle(.plain).help(project.title)
                .accessibilityLabel(String(format:L(expanded ? "收起项目 %@" : "展开项目 %@"),project.title))
                .accessibilityValue(L(expanded ? "已展开":"已收起"))
                .accessibilityIdentifier("chat.project.toggle."+project.id)
                .contextMenu{menuActions}
            HStack(spacing:2) {
                Menu { menuActions } label: {
                    Image(systemName:"ellipsis").font(.system(size:12,weight:.medium)).foregroundStyle(Ink.muted)
                        .frame(width:24,height:28).contentShape(Rectangle())
                }.menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize()
                    .help(L("项目操作")).accessibilityLabel(L("项目操作"))
                    .accessibilityIdentifier("chat.project.actions."+project.id)
                SmallButton(icon:"square.and.pencil",title:"在此项目中新建聊天",action:newChat)
                    .disabled(m.busy || m.navigating).accessibilityIdentifier("chat.project.new-chat."+project.id)
            }.opacity(hovered ? 1 : 0).allowsHitTesting(hovered).accessibilityHidden(!hovered)
        }.padding(.trailing,3)
            .background(hovered ? Ink.selected.opacity(0.60) : Color.clear,
                        in:RoundedRectangle(cornerRadius:9,style:.continuous))
            .contentShape(Rectangle()).onHover {hovered=$0}
    }
    @ViewBuilder private var menuActions:some View {
        Button(L("新聊天"),action:newChat)
        Button(L(project.raw["pinned"] as? Bool == true ? "取消置顶":"置顶项目")){m.pinFolder(project)}
        Button(L("重命名项目")){m.renameFolder(project)}
        Button(L("打开关联数据库")){m.openResearchProject(project.id,database:true)}
        Button(L("归档项目")){m.changeProjectVisibility(project,action:"archive")}
        Button(L("删除项目"),role:.destructive){m.changeProjectVisibility(project,action:"delete")}
        let folders=project.raw.objects("folders").map{Entry(raw:$0)}
        if folders.isEmpty {
            Button(L("关联本地文件夹…")){m.openProject(projectID:project.id)}
        } else {
            Divider()
            ForEach(folders) { folder in
                Menu(folder.raw.string("name")) {
                    Button(L("在 Finder 中显示")){m.revealFolder(folder)}
                    Button(L("重新授权项目文件夹…")){m.openProject(projectID:folder.id)}
                    Button(L("移除本地文件夹")){m.removeFolder(folder.id)}
                }
            }
        }
    }
}

struct SidebarRow:View {
    var title:String
    var icon:String?=nil
    var selected=false
    var projectChat=false
    var trailingInset:CGFloat=0
    var action:()->Void
    @State private var hovered=false

    private var background:Color {
        if selected { return Ink.selected }
        return hovered ? Ink.selected.opacity(0.5) : .clear
    }

    var body:some View {
        Button(action:action) {
            HStack(spacing:10) {
                if let icon { Image(systemName:icon).font(.system(size:16,weight:.regular)).frame(width:20) }
                Text(title).lineLimit(1).truncationMode(.tail)
                Spacer(minLength:0)
            }
            .font(.system(size:13,weight:selected ? .medium:.regular))
            .foregroundStyle(Ink.text)
            .padding(.trailing,trailingInset).padding(.horizontal,12)
            .frame(height:projectChat ? 30:32).frame(maxWidth:.infinity).contentShape(Rectangle())
            .background(background,in:RoundedRectangle(cornerRadius:9,style:.continuous))
        }
        .buttonStyle(.plain).onHover { hovered=$0 }
        .accessibilityAddTraits(selected ? [.isSelected] : [])
    }
}
