import SwiftUI

struct NotebookTrashView:View {
    @ObservedObject var n:NotebookModel
    @Environment(\.dismiss) private var dismiss
    @State private var items:[[String:Any]]=[]
    @State private var issue=""
    var body:some View {
        VStack(alignment:.leading,spacing:14){
            HStack{Text(L("回收站")).font(.title3);Spacer();Button(L("完成")){dismiss()}}
            if !issue.isEmpty{Text(issue).foregroundStyle(.orange)}
            List(items.map{Entry(raw:$0)}){item in HStack{Text(item.raw.object("payload").string("name",item.raw.object("payload").string("title",L("实验数据"))));Spacer();Button(L("恢复")){Task{do{_ = try await n.rpc("notebookRestoreDeleted",["project_id":n.projectID,"id":item.id]);try await n.load();await load()}catch{issue=error.localizedDescription}}}}}
            Text(L("删除不会改动原始文件，恢复后可继续使用。")).font(.caption).foregroundStyle(Ink.muted)
        }.padding(20).frame(maxWidth:520,maxHeight:.infinity,alignment:.topLeading).task{await load()}
    }
    private func load()async{do{items=try await n.rpc("notebookTrash",["project_id":n.projectID]).objects("items")}catch{issue=error.localizedDescription}}
}

extension NotebookModel {
    func deleteRecord(_ id:String){run{
        guard let item=self.records.first(where:{$0.id==id})else{return}
        try await self.moveRecordToTrash(id,revision:item.raw.int("revision"))
    }}
    func moveRecordToTrash(_ id:String,revision expected:Int) async throws {
        try await save()
        _ = try await rpc("notebookDelete",["project_id":projectID,"id":id,"expected_revision":selectedID==id ? revision : expected])
        if selectedID==id{selectedID="";payload=[:];dirty=false}
        try await load();notice="已移入回收站"
    }
}
