import SwiftUI

@MainActor struct LiteratureReferenceList: View {
    @EnvironmentObject private var model:WorkspaceModel
    let project:String
    let document:String
    let archived:Bool
    let open:(String,Int,String)->Void
    let trackJob:(String)->Void
    @State private var result:[String:Any]=[:]
    @State private var issue=""
    @State private var busy=false
    @State private var queued:Set<String>=[]
    var body:some View {
        VStack(alignment:.leading) {
            HStack {
                Text("参考文献").font(.headline)
                Spacer()
                if busy {ProgressView().controlSize(.small)}
                Button("查询 Crossref"){Task{await reload(true)}}.disabled(busy || archived || !model.literatureOnline || result.string("doi").isEmpty)
            }.padding(.horizontal,14)
            if !issue.isEmpty {Text(issue).foregroundStyle(.orange).font(.caption).padding(.horizontal,14)}
            ScrollView {
                LazyVStack(alignment:.leading,spacing:12) {
                    ForEach(result.objects("references").map{Entry(raw:$0.merging(["id":$0.string("doi")]){_,id in id})}) { ref in
                        VStack(alignment:.leading,spacing:4) {
                            Text(ref.title).fontWeight(.medium).textSelection(.enabled)
                            HStack {
                                if let url=URL(string:ref.raw.string("url")) {Link("DOI",destination:url)}
                                let page=ref.raw.int("page")
                                if page>0 {Button("PDF p.\(page)"){open(document,page,result.string("indexRevision"))}}
                                let held=ref.raw.string("documentId")
                                if !held.isEmpty {Button("阅读"){open(held,1,"")}}
                                else if !archived {Button(queued.contains(ref.id) ? "已加入导入队列":"收藏"){Task{await save(ref.id)}}.disabled(queued.contains(ref.id) || busy)}
                            }.buttonStyle(.link).font(.caption)
                        }
                    }
                    if !busy && result.objects("references").isEmpty {Text("未找到带 DOI 的参考文献").foregroundStyle(.secondary)}
                }.padding(14)
            }
        }.padding(.top,10).task {await reload(false)}
    }
    private func reload(_ online:Bool) async {
        busy=true; defer{busy=false}
        do{result=try await model.call("literatureReferenceTrail",["projectId":project,"documentId":document,"queryPublic":online],timeout:30);issue=result.string("issue")}
        catch{issue=error.localizedDescription}
    }
    private func save(_ doi:String) async {
        guard queued.insert(doi).inserted else{return}
        do {
            let value=try await model.call("literatureSaveReference",["projectId":project,"documentId":document,"doi":doi],timeout:28)
            if !value.string("jobId").isEmpty {trackJob(value.string("jobId"))} else {await reload(false)}
        } catch {queued.remove(doi);issue=error.localizedDescription}
    }
}
