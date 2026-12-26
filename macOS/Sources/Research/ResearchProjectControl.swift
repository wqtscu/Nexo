import SwiftUI

// Project associations are configured inside the notebook, never as a Home filter.
struct ResearchProjectEditor:View {
    @EnvironmentObject var m:WorkspaceModel
    @Environment(\.dismiss) private var dismiss
    let projectID:String
    @State private var name=""
    @State private var revision=0
    @State private var folders:[Entry]=[]
    @State private var literature:[Entry]=[]
    @State private var selectedFolders:Set<String>=[]
    @State private var selectedLiterature:Set<String>=[]
    @State private var working=false
    @State private var issue=""
    @State private var createdProjectID=""
    var body:some View {
        VStack(alignment:.leading,spacing:20){
            Text(L(projectID.isEmpty ? "新建数据库…":"数据库资料")).font(.system(size:22,weight:.semibold))
            TextField(L("数据库名称"),text:$name).textFieldStyle(.roundedBorder)
            Text("把实验记录、数据文件夹与文献集合放在同一项研究中。原文件保留在原位置。").font(.system(size:12)).foregroundStyle(Ink.muted)
            ScrollView {VStack(alignment:.leading,spacing:16){
                selection("数据文件夹",items:folders,selected:$selectedFolders,empty:"还没有数据文件夹，可稍后在聊天侧栏添加。")
                Divider()
                selection("文献集合",items:literature,selected:$selectedLiterature,empty:"还没有文献集合，可稍后在文献库导入。")
            }}.frame(minHeight:140,maxHeight:310)
            if !issue.isEmpty {Text(issue).font(.caption).foregroundStyle(.orange).textSelection(.enabled)}
            HStack{Button("取消"){dismiss()}.keyboardShortcut(.cancelAction);Spacer();if working{ProgressView().controlSize(.small)};Button("保存"){save()}.buttonStyle(StudioButton(primary:true)).disabled(working || name.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty)}
        }.padding(26).frame(maxWidth:490,alignment:.leading).task{await load()}
    }
    private func selection(_ title:String,items:[Entry],selected:Binding<Set<String>>,empty:String)->some View {
        VStack(alignment:.leading,spacing:10){Text(title).font(.system(size:12,weight:.semibold));if items.isEmpty {Text(empty).font(.caption).foregroundStyle(Ink.muted)}
            ForEach(items){item in Toggle(item.raw.string("name",item.title),isOn:Binding(get:{selected.wrappedValue.contains(item.id)},set:{if $0{selected.wrappedValue.insert(item.id)}else{selected.wrappedValue.remove(item.id)}})).toggleStyle(.checkbox)}
        }
    }
    private func load() async {
        working=true;defer{working=false}
        do{let data=try await m.call("researchProjects");folders=data.objects("folders").map{Entry(raw:$0)};literature=data.objects("literatureProjects").map{Entry(raw:$0)}
            if let p=data.objects("projects").first(where:{$0.string("id")==projectID}){name=p.string("name");revision=p.int("revision");selectedFolders=Set(p["folderProjectIds"] as? [String] ?? []);selectedLiterature=Set(p["literatureProjectIds"] as? [String] ?? [])}
        }catch{issue=error.localizedDescription}
    }
    private func save(){working=true;issue="";Task{defer{working=false};do{
        var id=projectID.isEmpty ? createdProjectID:projectID,version=revision
        if id.isEmpty {let p=try await m.call("notebookProjectCreate",["name":name]);id=p.string("id");version=p.int("revision");createdProjectID=id;revision=version}
        _ = try await m.call("researchProjectConfigure",["project_id":id,"expected_revision":version,"name":name,"folderProjectIds":Array(selectedFolders).sorted(),"literatureProjectIds":Array(selectedLiterature).sorted()])
        try await m.refreshResearchProjects();m.notebook.openProject(id);dismiss()
    }catch{issue=error.localizedDescription}}}
}

struct ResearchResourcesView:View {
    @EnvironmentObject var m:WorkspaceModel
    @Environment(\.dismiss) private var dismiss
    let projectID:String
    @State private var resources:[Entry]=[]
    @State private var kind="data"
    @State private var query=""
    @State private var working=false
    @State private var issue=""
    @State private var linkedResource:Entry?
    @State private var selectedResult:ResearchResultRequest?
    private var matching:[Entry]{resources.filter{$0.kind==kind && (query.isEmpty || $0.title.localizedCaseInsensitiveContains(query))}.sorted{$0.raw.string("createdAt") > $1.raw.string("createdAt")}}
    var body:some View {
        VStack(alignment:.leading,spacing:16){
            HStack{Text(L("数据与结果")).font(.system(size:22,weight:.semibold));Spacer();Button("完成"){dismiss()}.keyboardShortcut(.cancelAction)}
            Text("资料独立保存在数据库中，删除聊天不会移除它们。").font(.caption).foregroundStyle(Ink.muted)
            HStack{Picker("资料类型",selection:$kind){Text("原始数据").tag("data");Text("图表版本").tag("figure");Text("分析记录").tag("result")}.pickerStyle(.segmented).frame(width:320);Spacer();TextField("搜索资料",text:$query).textFieldStyle(.roundedBorder).frame(width:220)}
            if matching.isEmpty {
                VStack(spacing:12){Image(systemName:kind=="data" ? "tablecells":"chart.xyaxis.line").font(.system(size:28,weight:.light));Text(query.isEmpty ? "还没有\(kind=="data" ? "数据":kind=="result" ? "分析记录":"图表结果")":"没有匹配的资料");Text("在此数据库关联的聊天中导入数据或绘图后，会自动保存在这里。").font(.caption).foregroundStyle(Ink.muted)}.frame(maxWidth:.infinity,maxHeight:.infinity)
            }else{
                ScrollView{LazyVStack(spacing:8){ForEach(matching){r in HStack(spacing:12){
                    Image(systemName:r.kind=="data" ? "tablecells":r.kind=="result" ? "text.bubble":"chart.xyaxis.line").foregroundStyle(Ink.muted).frame(width:24)
                    VStack(alignment:.leading,spacing:4){Text(r.title).font(.system(size:13,weight:.medium)).lineLimit(2);if r.kind=="figure"{Text("v\(max(1,r.raw.int("version"))) · 可追溯版本").font(.caption).foregroundStyle(Ink.muted)}}
                    Spacer();Button{linkedResource=r}label:{Image(systemName:"link")}.buttonStyle(.plain).help("查看关联实验");Button("打开"){open(r)}.buttonStyle(StudioButton()).disabled(working)
                }.padding(14).background(Ink.sidebar,in:RoundedRectangle(cornerRadius:8))}}}
            }
            if !issue.isEmpty {Text(issue).font(.caption).foregroundStyle(.orange).textSelection(.enabled)}
            if working{ProgressView().controlSize(.small)}
        }.padding(24).frame(maxWidth:650,maxHeight:.infinity,alignment:.topLeading).task{working=true;defer{working=false};do{resources=(try await m.call("researchResources",["project_id":projectID])).objects("resources").map{Entry(raw:$0)}}catch{issue=error.localizedDescription}}
            .workspacePage(item:$linkedResource){r in ResearchBacklinksView(projectID:projectID,kind:r.kind,targetID:r.id,opened:{linkedResource=nil;dismiss()}).environmentObject(m)}
            .workspacePage(item:$selectedResult){r in ResearchResultSheet(request:r,opened:{dismiss()}).environmentObject(m)}
    }
    private func open(_ r:Entry){if r.kind=="result"{selectedResult=ResearchResultRequest(id:r.id,projectID:projectID);return};working=true;issue="";Task{defer{working=false};do{
        m.apply(try await m.call("researchOpenResource",["project_id":projectID,"resourceId":r.id]));try await m.refreshReferences();m.showSection(.chat);m.setFocusMode(r.kind=="figure" ? "chart":"chat");dismiss()
    }catch{issue=error.localizedDescription}}}
}
