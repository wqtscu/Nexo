import SwiftUI

struct LiteratureMetadataEditor:View {
    @EnvironmentObject var m:WorkspaceModel
    @Environment(\.dismiss) private var dismiss
    let projectID:String
    let document:[String:Any]
    var saved:()->Void
    @State private var title=""
    @State private var authors=""
    @State private var journal=""
    @State private var volume=""
    @State private var journalIssue=""
    @State private var pages=""
    @State private var articleNumber=""
    @State private var year=""
    @State private var affiliations=""
    @State private var folders=""
    @State private var factor=""
    @State private var metricYear=""
    @State private var metricSource=""
    @State private var metricOpen=false
    @State private var issue=""
    @State private var busy=false
    var body:some View {
        VStack(alignment:.leading,spacing:14){Text("编辑文献信息").font(.title2)
            field("论文名称",$title);field("期刊",$journal);field("作者（分号分隔）",$authors);field("年份",$year);field("所属单位（分号分隔）",$affiliations);field("文件夹（分号分隔，可用 / 嵌套）",$folders)
            HStack {field(L("卷"),$volume);field(L("期"),$journalIssue);field(L("页码"),$pages);field(L("文章编号"),$articleNumber)}
            DisclosureGroup("期刊影响因子",isExpanded:$metricOpen) {
                HStack {field("JIF",$factor);field("指标年份",$metricYear)}
                field("JCR 或期刊页面",$metricSource)
            }
            if !issue.isEmpty{Text(issue).foregroundStyle(.orange).font(.caption)}
            HStack{Button("取消"){dismiss()};Spacer();Button("保存"){save()}.buttonStyle(StudioButton(primary:true)).disabled(busy || title.trimmingCharacters(in:.whitespaces).isEmpty)}
        }.padding(24).frame(maxWidth:640,alignment:.topLeading).task{title=document.string("title");journal=document.string("journal");authors=(document["authors"] as? [String] ?? []).joined(separator:"; ");affiliations=(document["affiliations"] as? [String] ?? []).joined(separator:"; ");folders=(document["folders"] as? [String] ?? []).joined(separator:"; ");year=StructuredExperimentDraft.text(document["year"])
            let metric=document.object("impactFactor")
            volume=document.string("volume");journalIssue=document.string("issue")
            pages=document.string("pages");articleNumber=document.string("articleNumber")
            factor=StructuredExperimentDraft.text(metric["value"])
            metricYear=StructuredExperimentDraft.text(metric["edition"])
            metricSource=metric.string("source")
        }
    }
    private func field(_ label:String,_ text:Binding<String>)->some View{VStack(alignment:.leading,spacing:4){Text(label).font(.caption).foregroundStyle(Ink.muted);TextField(label,text:text).textFieldStyle(.roundedBorder)}}
    private func parts(_ value:String)->[String]{value.components(separatedBy:CharacterSet(charactersIn:";；\n")).map{$0.trimmingCharacters(in:.whitespaces)}.filter{!$0.isEmpty}}
    private func save(){
        guard year.isEmpty || Int(year) != nil else{issue="请填写有效年份，或留空";return}
        let metric=document.object("impactFactor")
        let changed=metricOpen && (factor != StructuredExperimentDraft.text(metric["value"]) ||
            metricYear != StructuredExperimentDraft.text(metric["edition"]) || metricSource != metric.string("source"))
        let value=Double(factor), edition=Int(metricYear), attribution=metricSource.trimmingCharacters(in:.whitespacesAndNewlines)
        if changed {
            guard let value, value.isFinite, (0...10000).contains(value), let edition, (1997...2100).contains(edition),
                  !journal.trimmingCharacters(in:.whitespaces).isEmpty, (1...300).contains(attribution.count) else {
                issue="请填写期刊、影响因子、指标年份和出处"
                return
            }
        }
        busy=true
        Task {
            defer{busy=false}
            do {
                let scope:[String:Any]=["projectId":projectID,"documentId":document.string("id")]
                let metadata:[String:Any]=["title":title,"authors":parts(authors),"journal":journal,
                    "volume":volume,"issue":journalIssue,"pages":pages,"articleNumber":articleNumber,
                    "year":Int(year) as Any? ?? NSNull(),"affiliations":parts(affiliations),"folders":parts(folders)]
                _ = try await m.call("literatureUpdateMetadata",scope.merging(["metadata":metadata]){$1})
                if changed,let value,let edition {
                    _ = try await m.call("literatureJournalImpactFactor",scope.merging(["value":value,"edition":edition,"source":attribution]){$1})
                }
                saved();dismiss()
            } catch { issue=error.localizedDescription }
        }
    }

}
struct CollectionOutline:View {
    let collections:[[String:Any]]
    let search:String
    @Binding var selected:Set<String>
    var includeChildren:Bool
    var changed:()->Void
    @State private var expanded:Set<String>=[]
    private struct Row:Identifiable {
        let id:String, item:[String:Any], depth:Int, parent:String
        let hasChildren:Bool
    }
    private var query:String {search.trimmingCharacters(in:.whitespacesAndNewlines)}
    private func visible() -> [Row] {
        let ids=Set(collections.map{$0.string("id")})
        let children=Dictionary(grouping:collections, by:{$0.string("parentId")})
        let roots=collections.filter{!ids.contains($0.string("parentId"))}
        let filter=query
        var result:[Row]=[], visited=Set<String>()
        func append(_ item:[String:Any],path:[String]) {
            let id=item.string("id"), name=item.string("name")
            guard visited.insert(id).inserted else{return}
            let nested=children[id] ?? []
            if filter.isEmpty || name.localizedStandardContains(filter) {
                result.append(Row(id:id,item:item,depth:filter.isEmpty ? path.count : 0,
                                  parent:path.joined(separator:" › "),hasChildren:!nested.isEmpty))
            }
            if !filter.isEmpty || expanded.contains(id) {
                for child in nested {append(child,path:path+[name])}
            }
        }
        for item in roots {append(item,path:[])}
        return result
    }
    var body:some View{
        let rows=visible()
        LazyVStack(alignment:.leading,spacing:2){
            if rows.isEmpty && !query.isEmpty {Text("没有匹配的集合").font(.caption).foregroundStyle(Ink.muted)}
            ForEach(rows){row in
                let id=row.id, name=row.item.string("name")
                HStack(spacing:4){
                    if query.isEmpty {
                        if row.hasChildren {
                            Button{if expanded.remove(id)==nil{expanded.insert(id)}}label:{Image(systemName:expanded.contains(id) ? "chevron.down":"chevron.right").font(.system(size:9)).frame(width:16)}
                                .buttonStyle(.plain).accessibilityLabel((expanded.contains(id) ? "收起 " : "展开 ")+name)
                        } else {Color.clear.frame(width:16,height:1).accessibilityHidden(true)}
                    }
                    Toggle(isOn:Binding(get:{selected.contains(id)},set:{value in if value{selected.insert(id)}else{selected.remove(id)};changed()})){
                        VStack(alignment:.leading,spacing:2){
                            Label(name,systemImage:"folder").font(.system(size:12)).lineLimit(2)
                            if !query.isEmpty && !row.parent.isEmpty {Text(row.parent).font(.caption2).foregroundStyle(Ink.muted).lineLimit(1)}
                        }
                    }.toggleStyle(.checkbox).accessibilityLabel(name).help(row.parent.isEmpty ? name : row.parent+" › "+name)
                    Spacer(minLength:0);Text("\(row.item.int(includeChildren ? "recursiveItemCount":"itemCount"))").font(.caption).foregroundStyle(Ink.muted)
                }.padding(.vertical,5).padding(.leading,CGFloat(min(row.depth,6))*14)
        }}
    }
}
