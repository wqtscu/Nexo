import SwiftUI

struct LiteratureOrganizeView:View {
    @EnvironmentObject var m:WorkspaceModel
    @Environment(\.dismiss) private var dismiss
    let projectID:String
    let documents:[[String:Any]]
    let initialID:String
    var saved:()->Void
    @State private var selected:Set<String>=[]
    @State private var topics=""
    @State private var groups:[[String:Any]]=[]
    @State private var checked:Set<String>=[]
    @State private var busy=false
    @State private var issue=""
    var body:some View {
        VStack(alignment:.leading,spacing:14){
            HStack{Text("按文献内容整理").font(.title2);Spacer();Button("完成"){dismiss()}.disabled(busy)}
            Text("选择文献，再填写要分到的主题。每行一个文件夹，可写成 电化学/阻抗。建议附有原文依据，确认后更新分类。").font(.caption).foregroundStyle(Ink.muted)
            HStack(alignment:.top){ScrollView{LazyVStack(alignment:.leading,spacing:8){Button("全选当前列表"){selected=Set(documents.map{$0.string("id")});groups=[]};ForEach(documents.map{Entry(raw:$0)}){doc in Toggle(doc.title,isOn:Binding(get:{selected.contains(doc.id)},set:{if $0{selected.insert(doc.id)}else{selected.remove(doc.id)};groups=[]})).toggleStyle(.checkbox).font(.system(size:12))}}}.frame(minWidth:140,idealWidth:220,maxWidth:260)
                VStack(alignment:.leading){TextEditor(text:$topics).frame(height:100).border(Ink.line).onChange(of:topics){_,_ in groups=[]};Button("检索原文并建议分类"){classify()}.buttonStyle(StudioButton()).disabled(busy || selected.isEmpty || topics.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty)
                    ScrollView{VStack(alignment:.leading,spacing:12){ForEach(groups.indices,id:\.self){index in let group=groups[index];Text(group.string("topic")).font(.headline);ForEach(group.objects("hits").indices,id:\.self){i in let hit=group.objects("hits")[i],key=group.string("topic")+"|"+hit.string("documentId");Toggle(isOn:Binding(get:{checked.contains(key)},set:{if $0{checked.insert(key)}else{checked.remove(key)}})){VStack(alignment:.leading,spacing:5){Text(hit.string("title"));Text("第 \(hit.int("page")) 页 · "+hit.string("excerpt")).font(.caption).foregroundStyle(Ink.muted).lineLimit(5)}}.toggleStyle(.checkbox)};if group.objects("hits").isEmpty{Text("所选文献中未检索到依据，暂不分类").font(.caption).foregroundStyle(Ink.muted)}}}}
                }
            }.disabled(busy)
            if !issue.isEmpty{Text(issue).font(.caption).foregroundStyle(.orange)}
            HStack{if busy{ProgressView().controlSize(.small)};Spacer();Button("应用已勾选的分类"){apply()}.buttonStyle(StudioButton(primary:true)).disabled(busy || checked.isEmpty || groups.isEmpty)}
        }.padding(22).frame(maxWidth:.infinity,maxHeight:.infinity,alignment:.topLeading).task{if !initialID.isEmpty{selected=[initialID]}}
    }
    private func classify(){
        let names=topics.components(separatedBy:.newlines).map{$0.trimmingCharacters(in:.whitespaces)}.filter{!$0.isEmpty}
        guard !names.isEmpty,names.count<=6 else{issue="每次填写 1–6 个主题";return};busy=true;issue=""
        Task{defer{busy=false};do{let result=try await m.call("literatureClassify",["projectId":projectID,"documentIds":Array(selected),"topics":names.map{["name":$0,"queries":[$0.components(separatedBy:"/").last ?? $0]]}]);groups=result.objects("groups");checked=Set(groups.flatMap{g in g.objects("hits").map{g.string("topic")+"|"+$0.string("documentId")}})}catch{issue=error.localizedDescription}}
    }
    private func apply(){
        var assignments:[String:[String]]=[:]
        for group in groups{for hit in group.objects("hits"){let id=hit.string("documentId"),folder=group.string("topic");if checked.contains(folder+"|"+id){assignments[id,default:[]].append(folder)}}}
        busy=true;issue=""
        Task{defer{busy=false};do{for (id,folders) in assignments{_ = try await m.call("literatureUpdateMetadata",["projectId":projectID,"documentId":id,"metadata":["folders":folders]])};saved();dismiss()}catch{issue="已完成的分类已保留："+error.localizedDescription}}
    }
}
