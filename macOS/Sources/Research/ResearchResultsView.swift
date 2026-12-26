import SwiftUI

struct ResearchResultRequest:Identifiable {
    let id:String
    let projectID:String
    var origin:ResearchLocation?=nil
}
struct ResearchRecordVersionRequest:Identifiable {let id=UUID();let projectID:String;let record:[String:Any]}

struct ResearchEvidenceRecords:View {
    @EnvironmentObject var m:WorkspaceModel
    let evidence:[String:Any]
    var opened:(()->Void)?=nil
    var draftID:String?=nil
    var openVersion:((ResearchRecordVersionRequest)->Void)?=nil
    @State private var selected:ResearchRecordVersionRequest?
    var body:some View {
        if openVersion != nil { records }
        else {
            records.workspacePage(item:$selected) { request in
                ResearchRecordVersionSheet(projectID:request.projectID,record:request.record,opened:opened,draftID:draftID).environmentObject(m)
            }
        }
    }
    private var records: some View {
        VStack(alignment:.leading,spacing:8){
            ForEach(Array(evidence.objects("records").enumerated()),id:\.offset){_,record in
                let r=Entry(raw:record)
                let pending=draftID != nil && record.string("reviewState")=="draft" ? " · 待审核" : ""
                Button{let request=ResearchRecordVersionRequest(projectID:evidence.string("projectId"),record:r.raw);if let openVersion{openVersion(request)}else{selected=request}}label:{Label(r.title+" · v\(r.raw.int("revision"))"+pending,systemImage:"doc.text.magnifyingglass").font(.system(size:11)).multilineTextAlignment(.leading)}.buttonStyle(.plain).foregroundStyle(Ink.accent)
            }
            ForEach(Array(evidence.objects("folderLinks").enumerated()),id:\.offset){_,folder in
                Label(folder.string("name")+" / "+folder.string("relative")+" · 文件夹 v\(folder.int("revision"))",systemImage:"folder")
                    .font(.caption).foregroundStyle(Ink.muted).textSelection(.enabled)
            }
         }
    }
}

struct ResearchRecordVersionSheet:View {
    @EnvironmentObject var m:WorkspaceModel
    @Environment(\.dismiss) private var dismiss
    let projectID:String
    let record:[String:Any]
    var opened:(()->Void)?=nil
    var draftID:String?=nil
    @State private var source:[String:Any]=[:]
    @State private var issue=""
    var body:some View {
        VStack(alignment:.leading,spacing:16){
            HStack{Text(record.string("title","实验依据")+" · v\(record.int("revision"))").font(.headline).lineLimit(2);Spacer();Button(L("完成")){dismiss()}}
            Text(draftID == nil ? "分析当时读取的实验记录版本" : "Codex 引用的实验记录版本").font(.caption).foregroundStyle(Ink.muted)
            if !issue.isEmpty{Text(issue).foregroundStyle(.orange)}
            else if source.isEmpty{ProgressView().frame(maxWidth:.infinity,maxHeight:.infinity)}
            else{ScrollView{Text(source.string("notes").isEmpty ? "这份记录没有正文。":source.string("notes")).font(.system(size:13)).textSelection(.enabled).frame(maxWidth:.infinity,alignment:.leading)}}
            HStack{Text(source.string("experimentDate")).font(.caption).foregroundStyle(Ink.muted);Spacer();Button(L("打开当前记录")){Task{do{try await m.openResearchRecord(projectID:projectID,recordID:record.string("id"));dismiss();opened?()}catch{issue=error.localizedDescription}}}}
        }.padding(24).frame(maxWidth:620,maxHeight:.infinity,alignment:.topLeading).task{
            var args:[String:Any]=["project_id":projectID,"record_id":record.string("id"),"revision":record.int("revision"),"sha256":record.string("sha256")]
            if let draftID {args["draft_id"]=draftID}
            do {source=try await m.call("researchRecordVersion",args)}
            catch {issue=error.localizedDescription}
        }
    }
}

struct ResearchResultSheet:View {
    @EnvironmentObject var m:WorkspaceModel
    @Environment(\.dismiss) private var dismiss
    let request:ResearchResultRequest
    var opened:(()->Void)?=nil
    @State private var result:[String:Any]=[:]
    @State private var issue=""
    @State private var working=false
    @State private var notice=""
    @State private var sourcePreview:LiteratureEvidenceSource?
    @State private var selectedProposal:Entry?
    var body:some View {
        VStack(alignment:.leading,spacing:16){
            let title=result.string("title",L("分析记录"))
            let agentResult = !result.object("source").string("agentReceipt").isEmpty
            HStack{Text(agentResult ? L(title):title).font(.system(size:20,weight:.semibold)).lineLimit(2);Spacer();Button(L("完成")){dismiss()}}
            if !result.isEmpty {
                Text(L(result.object("source").string("agentReceipt").isEmpty ? "AI 分析记录 · 尚未人工审核" : "Agent 运行结果 · 已关联实验记录")).font(.caption).foregroundStyle(Ink.muted)
            }
            if !issue.isEmpty{Text(issue).foregroundStyle(.orange).textSelection(.enabled)}
            if result.isEmpty && issue.isEmpty{ProgressView().frame(maxWidth:.infinity,maxHeight:.infinity)}
            else{let analysis=result.object("analysis");ScrollView{VStack(alignment:.leading,spacing:18){
                if !analysis.object("workflowRun").isEmpty {
                    let run=analysis.object("workflowRun")
                    MarketArchivedEvidence(run:run)
                    archiveActions(run)
                }
                if !analysis.string("text").isEmpty {MarkdownReply(text:analysis.string("text"))
                    .environment(\.openURL,OpenURLAction{url in if url.scheme=="research-assistant"{if let c=analysis.objects("citations").first(where:{$0.string("id")==url.lastPathComponent}){openCitation(c)};return .handled};return .systemAction})
                }
                if !analysis.string("question").isEmpty {
                    DisclosureGroup(L("原始提问")) {
                        Text(verbatim:analysis.string("question")).textSelection(.enabled)
                            .frame(maxWidth:.infinity,alignment:.leading)
                    }.font(.callout)
                }
                ForEach(analysis.objects("proposals").map{Entry(raw:$0)}){p in
                    VStack(alignment:.leading,spacing:10){
                        HStack{Label(L("下一实验建议"),systemImage:"sparkles").font(.caption).foregroundStyle(Ink.muted);Spacer();Button(L("查看并采纳")){selectedProposal=p}.buttonStyle(StudioButton())}
                        Text(p.title).font(.system(size:14,weight:.semibold));Text(p.raw.string("objective")).font(.system(size:12)).textSelection(.enabled)
                    }.padding(16).background(Ink.sidebar,in:RoundedRectangle(cornerRadius:10))
                }
                let evidence = analysis.object("researchEvidence")
                if !evidence.objects("records").isEmpty || !evidence.objects("folderLinks").isEmpty {
                    Divider();Text(L("本次使用的实验记录")).font(.system(size:12,weight:.semibold))
                    ResearchEvidenceRecords(evidence:evidence,opened:{dismiss();opened?()}).environmentObject(m)
                }
                if !analysis.objects("citations").isEmpty {Text(L("文献依据")).font(.system(size:12,weight:.semibold));ForEach(analysis.objects("citations").map{Entry(raw:$0)}){c in Button{openCitation(c.raw)}label:{Label(c.title+" · 第 \(c.raw.int("page")) 页",systemImage:"doc.text")}.buttonStyle(.plain).foregroundStyle(Ink.accent)}}
            }.frame(maxWidth:.infinity,alignment:.leading)}}
        }.padding(26).frame(maxWidth:690,maxHeight:.infinity,alignment:.topLeading).task{do{result=try await m.call("researchReadResult",["project_id":request.projectID,"resourceId":request.id])}catch{issue=error.localizedDescription}}
            .workspacePage(item:$sourcePreview){LiteratureEvidenceReader(source:$0.resolved)}
            .workspacePage(item:$selectedProposal){p in ResearchProposalSheet(projectID:request.projectID,resourceID:request.id,proposal:p.raw,opened:{dismiss();opened?()}).environmentObject(m)}
    }
    private func archiveActions(_ run:[String:Any])->some View {
        VStack(alignment:.leading,spacing:8){
            HStack(spacing:14){
                if result["sourceAvailable"] as? Bool == true {
                    Button {openSource(run)} label:{Label(L("查看来源消息"),systemImage:"bubble.left")}
                        .buttonStyle(StudioButton()).accessibilityIdentifier("notebook.result.source")
                } else {
                    Text(L("来源消息已不可用")).foregroundStyle(Ink.muted).font(.caption)
                }
                Menu {
                    let files=run.object("outputFiles")
                    ForEach(files.keys.sorted(),id:\.self){port in
                        let name=files.object(port).string("name")
                        Button(name){export(name:name,port:port)}
                    }
                    Button(L("完整结果（JSON）")){export(name:"agent-result.json",port:nil)}
                } label:{Label(L("导出"),systemImage:"arrow.down.to.line")}
                    .fixedSize().accessibilityIdentifier("notebook.result.export")
            }.disabled(working)
            if !notice.isEmpty {Text(notice).font(.caption).foregroundStyle(Ink.muted)}
        }
    }

    private func openSource(_ run:[String:Any]){
        working=true;issue="";notice=""
        Task{
            defer {working=false}
            do{
                var origin=request.origin
                if origin==nil, m.section == .research {origin = .project(request.projectID)}
                try await m.openArchivedRunSource(projectID:request.projectID,resourceID:request.id,
                                                  receipt:run.string("receipt"),from:origin)
                dismiss();opened?()
            }catch{issue=error.localizedDescription}
        }
    }

    private func export(name:String,port:String?){
        let panel=NSSavePanel()
        panel.nameFieldStringValue=name
        guard panel.runModal() == .OK,let file=panel.url else{return}
        working=true;issue="";notice=""
        Task{
            defer {working=false}
            do{
                var args=["project_id":request.projectID,"resourceId":request.id]
                if let port {args["port"]=port}
                let data=try await m.call("marketReadArchivedExport",args)
                try await MarketResultFile.write(data,to:file)
                notice=String(format:L("已保存 %@"),file.lastPathComponent)
            }catch{issue=error.localizedDescription}
        }
    }

    private func openCitation(_ citation:[String:Any]){
        Task {do {
            let source=try await ResearchEvidenceDraft.sourcePreview(citation,in:m.notebook)
            sourcePreview=LiteratureEvidenceSource(resolved:source)
        } catch {issue=error.localizedDescription}}
    }
}

private struct ResearchProposalSheet:View {
    @EnvironmentObject var m:WorkspaceModel
    @Environment(\.dismiss) private var dismiss
    let projectID:String
    let resourceID:String
    let proposal:[String:Any]
    let opened:()->Void
    @State private var title=""
    @State private var notes=""
    @State private var issue=""
    @State private var working=false
    var body:some View {
        VStack(alignment:.leading,spacing:16){
            HStack{Text(L("规划下一次实验")).font(.system(size:21,weight:.semibold));Spacer();Button(L("取消")){dismiss()}.disabled(working)}
            Text(L("可先修改方案。采纳后保存为待审核草稿，保留本次分析依据，尚未执行。")).font(.caption).foregroundStyle(Ink.muted)
            TextField("实验名称",text:$title).textFieldStyle(.roundedBorder)
            TextEditor(text:$notes).font(.system(size:13)).scrollContentBackground(.hidden).padding(10).background(Ink.sidebar,in:RoundedRectangle(cornerRadius:8))
            if !issue.isEmpty{Text(issue).font(.caption).foregroundStyle(.orange)}
            HStack{Spacer();if working{ProgressView().controlSize(.small)};Button(L("采纳为实验草稿")){adopt()}.buttonStyle(StudioButton(primary:true)).disabled(working || title.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty || notes.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty)}
        }.padding(24).frame(maxWidth:640,maxHeight:.infinity,alignment:.topLeading).onAppear{title=proposal.string("title");notes=proposal.string("notes")}
    }
    private func adopt(){working=true;issue="";Task{defer{working=false};do{
        try await m.notebook.save()
        let r=try await m.call("notebookAdoptProposal",["project_id":projectID,"resourceId":resourceID,"proposalId":proposal.string("id"),"name":title,"notes":notes])
        try await m.openResearchRecord(projectID:projectID,recordID:r.string("id"));dismiss();opened()
    }catch{issue=error.localizedDescription}}}
}

struct ResearchRecordResultsView:View {
    @EnvironmentObject var m:WorkspaceModel
    let projectID:String
    let recordID:String
    let revision:Int
    var targetReceipt:String? = nil
    var reveal:((String)->Void)? = nil
    @StateObject private var results=ResearchRecordResultsModel()
    @State private var selected:ResearchResultRequest?
    var body:some View {
        let targetID=results.resourceID(forReceipt:targetReceipt,projectID:projectID,recordID:recordID)
        let missing=targetReceipt != nil && results.loaded && targetID == nil
        let anchor=missing ? "notebook.unavailableRun" : targetID
        VStack(alignment:.leading,spacing:12){
            if !results.resources.isEmpty {Text(L("相关分析与图表")).font(.headline)}
            ForEach(results.resources) { resource in
                resultRow(resource, highlighted:resource.id==targetID)
                    .id(resource.id)
            }
            if missing {
                Label(L("未能在这条实验记录中定位到这次运行。"),systemImage:"exclamationmark.circle")
                    .font(.callout).foregroundStyle(.orange).id("notebook.unavailableRun")
            }
            if !results.issue.isEmpty{Text(results.issue).font(.caption).foregroundStyle(.orange)}
        }.task(id:projectID+":"+recordID+":"+String(revision)){
            await results.load(projectID:projectID,recordID:recordID){try await m.call("researchRecordResults",["project_id":projectID,"record_id":recordID])}
        }
            .task(id:anchor){
                guard let anchor else{return}
                await Task.yield()
                if !Task.isCancelled {reveal?(anchor)}
            }
            .workspacePage(item:$selected){r in ResearchResultSheet(request:r).environmentObject(m)}
    }
    private func resultRow(_ r:Entry, highlighted:Bool)->some View {
        let receipt=r.raw.object("source").string("agentReceipt")
        let written=r.raw.int("recordRevision")
        let subtitle=receipt.isEmpty
            ? String(format:L("依据实验记录 v%d"),written)+(written != revision ? " · "+L("条件已有更新"):"")
            : String(format:L("Agent 结果 · 写入于 v%d"),written)
        return Button{open(r)} label:{
            HStack(spacing:12){
                Image(systemName:highlighted ? "scope" : r.kind=="result" ? "text.bubble":"chart.xyaxis.line")
                    .foregroundStyle(highlighted ? Ink.accent : Ink.text)
                VStack(alignment:.leading,spacing:5){
                    Text(receipt.isEmpty ? r.title:L(r.title)).lineLimit(2)
                    Text(subtitle+(highlighted ? " · "+String(receipt.prefix(8)):""))
                        .font(.caption).foregroundStyle(Ink.muted)
                }
                Spacer();Image(systemName:"arrow.up.right")
            }
            .padding(14)
            .background(highlighted ? Ink.accent.opacity(0.12) : Ink.sidebar,in:RoundedRectangle(cornerRadius:8))
            .overlay {if highlighted {RoundedRectangle(cornerRadius:8).strokeBorder(Ink.accent,lineWidth:1.5)}}
        }.buttonStyle(.plain)
            .accessibilityIdentifier("notebook.result."+r.id)
            .accessibilityAddTraits(highlighted ? .isSelected : [])
    }

    private func open(_ r:Entry){if r.kind=="result"{
            let receipt=r.raw.object("source").string("agentReceipt")
            let origin=NotebookBrowsingPosition(projectID:projectID,recordID:recordID,tab:"related",runReceipt:receipt.isEmpty ? nil : receipt)
            selected=ResearchResultRequest(id:r.id,projectID:projectID,origin:.notebook(origin))
            return
        };Task{do{m.apply(try await m.call("researchOpenResource",["project_id":projectID,"resourceId":r.id]));try await m.refreshReferences();m.showSection(.chat);m.setFocusMode("chart")}catch{results.issue=error.localizedDescription}}}
}
