import SwiftUI

struct LiteratureGraphSelection: Equatable {
    var mode = "all"
    var focus = ""
    var neighbor = ""
}

@MainActor struct LiteratureOverviewView: View {
    @EnvironmentObject private var m: WorkspaceModel
    let projectID: String
    @Binding var selection: LiteratureGraphSelection
    let open: (String, Int, String) -> Void

    @State private var report: [String: Any] = [:]
    @State private var issue = ""
    @State private var loading = true
    private var connectsToCore = true

    init(projectID:String, selection:Binding<LiteratureGraphSelection>, open:@escaping (String,Int,String)->Void) {
        self.projectID=projectID;self._selection=selection;self.open=open
    }

    private var papers: [Entry] { report.objects("nodes").map { Entry(raw:$0) } }
    private var edges: [[String:Any]] {
        ["direct","shared","content"].flatMap { kind in
            report.objects(kind).map { $0.merging(["kind":kind]) { _,v in v } }
        }
    }

    var body: some View {
        let nodes = papers, links = edges
        let selected = nodes.first { $0.id == selection.focus }
        let byID = Dictionary(uniqueKeysWithValues:nodes.map { ($0.id,$0) })
        VStack(alignment:.leading, spacing:0) {
            if loading {
                ProgressView().frame(maxWidth:.infinity,maxHeight:.infinity)
            } else if !issue.isEmpty {
                VStack { Text(issue); Button("重试") { Task { await load() } } }
                    .frame(maxWidth:.infinity,maxHeight:.infinity)
            } else if nodes.isEmpty {
                ContentUnavailableView("集合中还没有论文",systemImage:"books.vertical")
                    .frame(maxWidth:.infinity,maxHeight:.infinity)
            } else {
                HStack(spacing:8) {
                    Text("\(nodes.count) 篇").font(.caption.monospacedDigit()).foregroundStyle(Ink.muted)
                    Spacer()
                    Menu {
                        let bridges=nodes.filter{$0.raw.int("crossLinks")>0}.sorted{$0.raw.int("crossLinks")>$1.raw.int("crossLinks")}
                        if !bridges.isEmpty {
                            Section("跨组连接"){ForEach(bridges.prefix(8)) {paper in Button(paper.title){selection.focus=paper.id;selection.neighbor=""}}}
                        }
                        Section("全部论文"){ForEach(nodes){paper in Button(paper.title){selection.focus=paper.id;selection.neighbor=""}}}
                    } label:{Label("定位论文",systemImage:"scope")}.menuStyle(.borderlessButton).fixedSize()
                }.padding(.horizontal,16).padding(.vertical,10)
                PaperCollectionMap(nodes:nodes,edges:links,selected:selection.focus,clusters:report.objects("clusters"), onSelect: { id in
                    selection.focus = selection.focus == id ? "" : id
                    selection.neighbor = ""
                }, onLink: { from,to in
                    selection.neighbor = selection.focus==to ? from : to
                    if selection.focus != to {selection.focus=from}
                }).padding(.horizontal,12)
                if let selected {
                    inspector(selected, links:links, byID:byID)
                } else {
                    HStack(spacing:18) {
                        key("引用",.accentColor,[])
                        key("共同参考",.teal,[5,3])
                        key("词项相似",.secondary,[1,4])
                        if nodes.contains(where:{$0.raw.int("crossLinks")>0}) {Label("跨组连接",systemImage:"circle.circle").font(.caption).foregroundStyle(Ink.muted)}
                    }.padding(12)
                }
            }
        }.foregroundStyle(Ink.text).background(Ink.canvas,in:RoundedRectangle(cornerRadius:14))
        .task(id:[projectID,String(m.literatureRevision)]) { if connectsToCore { await load() } }
    }

    private func key(_ title:String, _ color:Color, _ dash:[CGFloat]) -> some View {
        HStack(spacing:5) {
            Path { p in p.move(to:.init(x:0,y:4));p.addLine(to:.init(x:21,y:4)) }
                .stroke(color,style:StrokeStyle(lineWidth:1.6,lineCap:.round,dash:dash)).frame(width:21,height:8)
            Text(title)
        }.foregroundStyle(Ink.muted).font(.caption)
    }

    private func inspector(_ paper:Entry, links:[[String:Any]], byID:[String:Entry]) -> some View {
        let local = links.filter { $0.string("from")==paper.id || $0.string("to")==paper.id }
        func other(_ link:[String:Any]) -> String { link.string("from")==paper.id ? link.string("to") : link.string("from") }
        let others = Set(local.map(other)).compactMap { byID[$0] }.sorted { $0.title < $1.title }
        let peer = others.first { $0.id == selection.neighbor } ?? others.first
        let evidence = local.filter { other($0) == peer?.id }
        return VStack(alignment:.leading,spacing:7) {
            HStack {
                Text(paper.title).font(.headline).lineLimit(2)
                Spacer()
                Button("阅读") { open(paper.id,1,paper.raw.string("indexRevision")) }
                Button { selection.focus="";selection.neighbor="" } label: { Image(systemName:"xmark") }.buttonStyle(.plain).accessibilityLabel("收起论文详情")
            }
            if let peer {
                HStack {
                    Menu {
                        ForEach(others) { entry in Button(entry.title) { selection.neighbor=entry.id } }
                    } label: { Label(peer.title,systemImage:"point.3.connected.trianglepath.dotted").lineLimit(1) }
                    .menuStyle(.borderlessButton).frame(maxWidth:340,alignment:.leading)
                    Button {selection.focus=peer.id;selection.neighbor=paper.id} label:{Image(systemName:"arrow.turn.down.right")}.buttonStyle(.plain).accessibilityLabel("沿关系查看这篇论文")
                    Spacer()
                    Menu("关联依据") {
                        ForEach(Array(evidence.enumerated()),id:\.offset) { _,edge in
                            if edge.string("kind")=="content" {
                                Text("共有词项 · "+((edge["terms"] as? [String]) ?? []).joined(separator:"、"))
                            } else {
                                let kind=edge.string("kind")
                                Text(kind == "shared" ? "\(edge.int("count")) 条共同参考" : (edge.string("from")==paper.id ? "所选论文引用关联论文" : "关联论文引用所选论文"))
                                ForEach(Array(edge.objects("references").enumerated()),id:\.offset) { _,ref in
                                    ForEach(["from","to"],id:\.self) { side in
                                        let page=ref.int(side+"Page"), id=edge.string(side)
                                        if page>0 {
                                            let source=ref.string("label").isEmpty ? ref.string("doi") : ref.string("label")
                                            let number=ref.string(side+"Number")
                                            let location="p.\(page)" + (number.isEmpty ? "" : " [\(number)]")
                                            Button("\(id==paper.id ? "所选论文" : "关联论文") \(location) · \(source)") { open(id,page,ref.string(side+"Revision")) }
                                        }
                                    }
                                }
                                if let relationship=CodexHandoffTask.Relationship(rawValue:kind),
                                   let task=CodexHandoffTask(collectionID:projectID,
                                      first:.init(id:paper.id,indexRevision:paper.raw.string("indexRevision"),title:paper.title),
                                      second:.init(id:peer.id,indexRevision:peer.raw.string("indexRevision"),title:peer.title),relationship:relationship) {
                                    Button("交给 Codex…"){m.codexHandoffTask=task;m.showingSettings=true}
                                }
                            }
                        }
                    }.fixedSize()
                }
            } else { Text("集合内尚无可核对的关联").font(.caption).foregroundStyle(Ink.muted) }
        }.padding(10).background(Ink.surface,in:RoundedRectangle(cornerRadius:12)).overlay(RoundedRectangle(cornerRadius:12).strokeBorder(Ink.line)).padding(12)
    }

    private func load() async {
        loading=true; issue=""
        do {
            let result=try await m.call("literatureCollectionMap",["projectId":projectID],timeout:90)
            guard !Task.isCancelled else{return}
            report=result
            if !papers.contains(where:{$0.id==selection.focus}) {selection.focus="";selection.neighbor=""}
        } catch { if Task.isCancelled{return}; issue=error.localizedDescription }
        loading=false
    }

    #if VOLT_NATIVE_TESTS
    static func fixture(_ report:[String:Any], selected:String="") -> Self {
        var view=Self(projectID:"",selection:.constant(.init(focus:selected)),open:{_,_,_ in})
        view.connectsToCore=false
        view._report=State(initialValue:report)
        view._loading=State(initialValue:false)
        return view
    }
    #endif
}
