import SwiftUI

struct UserCardView:View {
    @ObservedObject var n:NotebookModel
    @State private var invalid:[String:String]=[:]
    private var card:[String:Any]{n.payload.object("userCard")}
    private var suggestions:[[String:Any]]{n.payload.objects("linkSuggestions").filter{$0.string("status")=="pending"}}
    var body:some View {
        VStack(alignment:.leading,spacing:16){
            Text("实验卡片").font(.title2)
            Text("按你的研究习惯填写；可以在下方对话中增删字段或描述实验过程。").font(.caption).foregroundStyle(Ink.muted)
            ForEach(card.objects("fields").indices,id:\.self){index in
                let field=card.objects("fields")[index],key=field.string("key")
                HStack(alignment:.top){Text(field.string("label")+(field.string("unit").isEmpty ? "":"（"+field.string("unit")+"）")).frame(width:180,alignment:.leading)
                    VStack(alignment:.leading){TextField("尚未记录",text:Binding(get:{invalid[key] ?? StructuredExperimentDraft.text(card.object("values")[key])},set:{input in set(key,input,number:field.string("type")=="number")})).textFieldStyle(.roundedBorder)
                        if invalid[key] != nil{Text("请输入有效数字，或留空").font(.caption).foregroundStyle(.orange)}
                        if !card.object("quotes").string(key).isEmpty{Text("原话："+card.object("quotes").string(key)).font(.caption).foregroundStyle(Ink.muted).textSelection(.enabled)}
                    }
                }
            }
            if !suggestions.isEmpty{
                Divider();Text("建议关联的数据 · 等待你确认").font(.headline)
                ForEach(suggestions.indices,id:\.self){index in
                    let item=suggestions[index],dataset=n.records.first{$0.id==item.string("datasetId")}
                    HStack{VStack(alignment:.leading){Text(dataset?.raw.object("payload").string("name",dataset?.raw.object("payload").string("filename") ?? "数据") ?? "数据已不可用");Text(item.string("reason")).font(.caption).foregroundStyle(Ink.muted)};Spacer();Button("忽略"){resolve(item,accept:false)};Button("确认关联"){resolve(item,accept:true)}.disabled(dataset==nil)}
                }
            }
        }
    }
    private func set(_ key:String,_ input:String,number:Bool){
        var next=card,values=card.object("values"),quotes=card.object("quotes")
        if input.trimmingCharacters(in:.whitespaces).isEmpty{values.removeValue(forKey:key)}
        else if number{guard let value=StructuredExperimentDraft.number(input)else{invalid[key]=input;return};values[key]=value}
        else{values[key]=input}
        invalid.removeValue(forKey:key);quotes.removeValue(forKey:key);next["values"]=values;next["quotes"]=quotes;n.edit("userCard",next)
    }
    private func resolve(_ item:[String:Any],accept:Bool){
        n.run{try await n.save();if accept{_ = try await n.rpc("notebookDatabaseLink",["project_id":n.projectID,"dataset_id":item.string("datasetId"),"record_id":n.selectedID])};var list=n.payload.objects("linkSuggestions");if let index=list.firstIndex(where:{$0.string("id")==item.string("id")}){list[index]["status"]=accept ? "confirmed":"dismissed"};n.edit("linkSuggestions",list);try await n.save();try await n.load()}
    }
}
