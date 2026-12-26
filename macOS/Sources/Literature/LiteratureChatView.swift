import SwiftUI
import AppKit

struct LiteratureProjectControl:View {
    @EnvironmentObject var m:WorkspaceModel
    let projects:[Entry]
    private var selected:String {m.workspace.string("literatureProjectId")}
    var body:some View {
        Menu(L("文献集合"),systemImage:"books.vertical") {
            choice(L("不关联文献"),"")
            ForEach(projects) { p in choice(p.raw.string("name"),p.id) }
            Divider()
            Button(L("打开文献库")) { m.showSection(.literature) }
        }.disabled(m.interactionBusy)
    }
    private func choice(_ title:String,_ id:String)->some View {
        Button {
            let chat=m.selectedID
            guard !m.navigating, !m.interactionBusy else {return}
            m.perform {
                let session=try await m.call("literatureBind",["id":chat,"projectId":id])
                if m.selectedID==chat {m.apply(session)}
            }
        } label: { if selected==id {Label(title,systemImage:"checkmark")} else {Text(title)} }
    }
}
struct LiteratureCitationSelection: Identifiable {
    let id: String
    let chatID: String
    let researchProjectID: String
    let experimentRecordID: String

    @MainActor init(id: String, model: WorkspaceModel) {
        self.id = id
        chatID = model.selectedID
        let project = model.researchProjectForChat(model.workspace)
        researchProjectID = project
        let context = model.workspace.object("experimentContext")
        experimentRecordID = context.string("projectId") == project ? context.string("recordId") : ""
    }
}
struct LiteratureCitationSheet:View {
    @EnvironmentObject var m:WorkspaceModel
    @Environment(\.dismiss) private var dismiss
    let selection:LiteratureCitationSelection
    @State private var source:[String:Any]=[:]
    @State private var evidenceRequest:ResearchEvidenceRequest?
    @State private var issue=""
    @State private var loading=true
    private var pageTitle:String {
        let page=source.int("page"),label=source.string("pageLabel")
        return label.isEmpty || label==String(page) ? "PDF 第 \(page) 页":"PDF 第 \(page) 页 · 页标 \(label)"
    }
    var body:some View {
        VStack(alignment:.leading,spacing:14){
            HStack(alignment:.top){VStack(alignment:.leading,spacing:5){Text(source.object("citation").string("title","文献引用")).font(.system(size:17,weight:.semibold)).lineLimit(2);if !source.isEmpty{Text(pageTitle).font(.system(size:11)).foregroundStyle(Ink.muted)}};Spacer();Button("完成"){dismiss()}}
            if !loading && issue.isEmpty{LiteratureEvidenceContext(metadata:source.object("citation"),fallback:source.object("chunk")).id(selection.id)}
            if !source.object("citation").isEmpty {
                Button {
                    var link = source.object("citation")
                    link["kind"] = "literature"
                    evidenceRequest = ResearchEvidenceRequest(link:link,chatProjectID:selection.researchProjectID,
                                                              chatRecordID:selection.experimentRecordID)
                } label: {
                    Label(L("关联到实验记录"),systemImage:"link")
                }.buttonStyle(.plain).font(.system(size:12)).frame(maxWidth:.infinity,alignment:.leading)
            }
            if loading{ProgressView("正在定位原文…").frame(maxWidth:.infinity,maxHeight:.infinity)}
            else if !issue.isEmpty{Text(issue).foregroundStyle(.red).textSelection(.enabled).frame(maxWidth:.infinity,maxHeight:.infinity)}
            else{
                if !source.string("path").isEmpty {
                    let citation=source.object("citation")
                    LiteraturePDFPreview(path:source.string("path"),page:source.int("page"),quote:citation.string("highlightQuote",citation.string("excerpt"))).clipShape(RoundedRectangle(cornerRadius:8))
                }
                else{Text("此条目没有可用的原 PDF。").foregroundStyle(Ink.muted).frame(maxWidth:.infinity,maxHeight:.infinity)}
            }
        }.padding(20).frame(maxWidth:.infinity,maxHeight:.infinity,alignment:.topLeading).background(Ink.surface).foregroundStyle(Ink.text)
        .task(id:selection.id){loading=true;defer{loading=false};do{source=try await m.call("literatureCitation",["id":selection.chatID,"citationId":selection.id])}catch{issue=error.localizedDescription}}
        .workspacePage(item:$evidenceRequest){request in ResearchEvidenceSheet(n:m.notebook,request:request).environmentObject(m)}
    }
}

// Inline markers still open the original page directly.
struct LiteratureCitationList:View {
    let citations:[Entry]
    let open:(Entry)->Void
    @State private var expanded = false
    var body:some View {
        DisclosureGroup(isExpanded:$expanded) {
            citationRows
        } label: {
            Label(String(format:L("引用文献 · %ld"),citations.count),systemImage:"books.vertical")
                .font(.system(size:11)).foregroundStyle(Ink.muted)
        }.accessibilityIdentifier("chat.citations")
    }

    var citationRows:some View {
        VStack(alignment:.leading,spacing:0){
            ForEach(Array(citations.enumerated()),id:\.element.id){index,citation in
                if index>0{Divider().overlay(Ink.line.opacity(0.4)).padding(.vertical,7)}
                Button{open(citation)}label:{
                    HStack(alignment:.top,spacing:9){
                        Text(String(index+1))
                            .font(.system(size:10,weight:.semibold).monospacedDigit())
                            .frame(minWidth:22,minHeight:22).background(Ink.selected,in:RoundedRectangle(cornerRadius:5))
                        Text(citation.title).font(.system(size:11)).multilineTextAlignment(.leading)
                            .fixedSize(horizontal:false,vertical:true).frame(maxWidth:.infinity,alignment:.leading)
                        Text("p.\(citation.raw.int("page"))").font(.system(size:10).monospacedDigit())
                            .foregroundStyle(Ink.muted).fixedSize().padding(.top,2)
                    }.foregroundStyle(Ink.accent).contentShape(Rectangle())
                }.buttonStyle(.plain).accessibilityLabel("引用 \(index+1)，\(citation.title)，PDF 第 \(citation.raw.int("page")) 页")
            }
        }.padding(12).frame(maxWidth:.infinity,alignment:.leading)
            .background(Ink.surface.opacity(0.8),in:RoundedRectangle(cornerRadius:12))
            .overlay(RoundedRectangle(cornerRadius:12).stroke(Ink.line.opacity(0.6),lineWidth:0.5))
    }
}
