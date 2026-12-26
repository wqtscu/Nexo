import SwiftUI
import AppKit

// Actions always address the version in this reply, regardless of the active canvas.
struct ConversationFigureCard:View {
    @EnvironmentObject var m:WorkspaceModel
    let message:Entry
    let width:CGFloat
    let height:CGFloat
    var showsPreview=true
    @State private var copied=false
    @State private var copying=false
    var body:some View {
        if let result=m.messageResult(message){
            let source = showsPreview ? m.messagePreview(message):""
            let fitted=ConversationImage.fitted(source,width:width-24,height:height)
            let cardWidth=min(width,max(202,source.isEmpty ? width:fitted.width+24))
            VStack(alignment:.leading,spacing:8) {
                if !source.isEmpty {
                    ConversationImage(path:source,width:max(1,width-24),height:height)
                        .contentShape(Rectangle())
                        .onTapGesture(count:2){m.openMessageResult(message)}
                        .onTapGesture{m.revealMessageResult(message,open:"png")}
                        .help("单击打开大图，双击进入图表编辑")
                        .accessibilityLabel(result.title)
                        .accessibilityAction(named:Text("进一步编辑")){m.openMessageResult(message)}
                }
                let pages=message.raw.int("pdfPages")
                HStack(spacing:14){
                    Button("打开大图"){m.revealMessageResult(message,open:"png")}
                    Button(pages>0 ? "PDF · \(pages) 页" : "打开 PDF"){m.revealMessageResult(message,open:"pdf")}
                    Button("导出…"){m.exportMessageResult(message)}.disabled(m.interactionBusy || m.navigating)
                }.font(.caption).buttonStyle(.plain).foregroundStyle(Ink.accent)
                let footer=cardWidth<320 ? AnyLayout(VStackLayout(alignment:.leading,spacing:5)):AnyLayout(HStackLayout(spacing:6))
                footer {
                    Text(result.title).font(.system(size:12,weight:.medium)).foregroundStyle(Ink.text)
                        .lineLimit(2).truncationMode(.middle).help(result.title)
                    if cardWidth>=320 {Spacer(minLength:0)}
                    actions(labels:cardWidth >= 500).fixedSize()
                }
            }
            .padding(.horizontal,12).padding(.vertical,9)
            .frame(width:cardWidth,alignment:.leading)
            .background(Ink.surface,in:RoundedRectangle(cornerRadius:14,style:.continuous))
            .overlay(RoundedRectangle(cornerRadius:14,style:.continuous).strokeBorder(Ink.line,lineWidth:0.75))
            .contextMenu{
                Button("复制图片",systemImage:"doc.on.doc"){copy()}.disabled(copying)
                Button("在 Finder 中显示",systemImage:"folder"){m.revealMessageResult(message)}
                Button("导出…",systemImage:"square.and.arrow.up"){m.exportMessageResult(message)}.disabled(m.interactionBusy || m.navigating)
                Button("进一步编辑",systemImage:"slider.horizontal.3"){m.openMessageResult(message)}.disabled(m.busy || m.navigating)
            }
        }
    }
    @ViewBuilder private func actions(labels:Bool)->some View {
        HStack(spacing:8){
            Button{copy()}label:{actionLabel(copied ? L("已复制"):L("复制"),copied ? "checkmark":"doc.on.doc",false)}.disabled(copying).help("复制这张图的原尺寸图片")
            Button{m.revealMessageResult(message)}label:{actionLabel(L("定位"),"folder",true)}
                .help(L("在 Finder 中显示")).accessibilityIdentifier("chat.figure.reveal")
            Button{m.openMessageResult(message)}label:{actionLabel(L("编辑"),"slider.horizontal.3",labels)}.disabled(m.busy || m.navigating).help("进入图表编辑，也可以双击图片")
        }.buttonStyle(.plain).font(.system(size:12,weight:.medium)).foregroundStyle(Ink.muted)
    }
    @ViewBuilder private func actionLabel(_ title:String,_ icon:String,_ labels:Bool)->some View {
        HStack(spacing:5) {
            Image(systemName:icon)
            if labels {Text(title)}
        }.frame(minWidth:26,minHeight:26).contentShape(Rectangle()).accessibilityLabel(title)
    }
    private func copy(){
        guard !copying else{return};copying=true
        Task{copied=await m.copyMessageResult(message);copying=false}
    }
}

// A turn pins its final version of each figure. "All" uses today's canvas selections.
struct ConversationGallery:View {
    @EnvironmentObject var m:WorkspaceModel
    let message:Entry
    let width:CGFloat
    let compact:Bool
    let primary:Bool
    @State private var showAll=false

    private var available:[Entry] {
        m.figures.compactMap { f in
            let version=f.raw.string("selectedVersionId")
            guard !version.isEmpty else{return nil}
            return Entry(raw:["id":f.id,"figureId":f.id,"artifactId":version,"currentSelection":true])
        }
    }
    var body:some View {
        let turn=message.raw.objects("figureGroup").map{Entry(raw:$0)}.filter{m.messageResult($0) != nil}
        let all=available
        let items=showAll ? all : turn
        let cellWidth=max(140,min(width,items.count>1 ? min(480,width*0.86):650))
        VStack(alignment:.leading,spacing:10){
            if all.count>1 || turn.count>1 {
                HStack(spacing:10){
                    Button("本轮 \(turn.count) 张"){showAll=false}
                        .fontWeight(showAll ? .regular:.semibold)
                    Button("全部 \(all.count) 张"){showAll=true}
                        .fontWeight(showAll ? .semibold:.regular)
                    Spacer(minLength:0)
                    if !items.isEmpty {
                        Button{m.exportGallery(items)}label:{Label("批量导出",systemImage:"square.and.arrow.up")}
                            .disabled(m.interactionBusy || m.navigating || items.count>30)
                    }
                }.font(.system(size:12)).buttonStyle(.plain).foregroundStyle(Ink.text)

            }
            if items.isEmpty {
                Text("本轮图表版本已不可用").font(.caption).foregroundStyle(Ink.muted)
            } else {
                ScrollView(.horizontal,showsIndicators:items.count>1){
                    HStack(alignment:.top,spacing:12){
                    ForEach(items){ item in
                        let source=primary ? m.messagePreview(item):""
                        let size=ConversationImage.fitted(source,width:cellWidth-24,height:compact ? 140:260)
                        let itemWidth=min(cellWidth,max(202,source.isEmpty ? cellWidth:size.width+24))
                        VStack(alignment:.leading,spacing:5) {
                            ConversationFigureCard(message:item,width:itemWidth,height:compact ? 140:260,showsPreview:primary)
                            if !item.raw.string("sourceLabel").isEmpty {
                                DisclosureGroup {
                                    Text(verbatim:item.raw.string("sourceTrace",item.raw.string("sourceLabel"))).textSelection(.enabled)
                                } label: {
                                    Text(verbatim:item.raw.string("sourceLabel")).lineLimit(1).truncationMode(.middle)
                                }.font(.caption).foregroundStyle(Ink.muted)
                            }
                        }.frame(width:itemWidth,alignment:.leading)
                    }
                    }.padding(.bottom,items.count>1 ? 6:0)
                }.frame(maxWidth:width,alignment:.leading)
            }
        }.accessibilityIdentifier("chat.figure.gallery")
    }
}

extension WorkspaceModel {
    func exportGallery(_ items:[Entry]){
        guard !interactionBusy,!navigating else{return}
        let selections=items.map{ item -> [String:String] in
            var value=["figureId":item.raw.string("figureId"),"artifactId":item.raw.string("artifactId")]
            if item.raw["currentSelection"] as? Bool != true {value["messageId"]=item.raw.string("messageId",item.id)}
            return value
        }
        let id=selectedID
        busy=true;error=nil
        Task {
            defer{busy=false}
            do {
                let result=try await call("exportSelected",["id":id,"format":"png","includeProject":false,"selections":selections])
                recordFigureExport(result)
            }catch{self.error=error.localizedDescription}
        }
    }
    func revealMessageResult(_ message:Entry,open:String?=nil){
        guard let target=messageResult(message) else{return}
        var args:[String:Any]=["id":selectedID,"figureId":target.figureID]
        if let id=target.artifactID {args["artifactId"]=id}
        Task {
            do {
                let snapshot=try await call("figureSnapshot",args,timeout:15)
                let path=snapshot.object("artifact").string("png")
                let url=path.hasPrefix("file:") ? URL(string:path):URL(fileURLWithPath:path)
                guard !path.isEmpty,let url,url.isFileURL,FileManager.default.fileExists(atPath:url.path) else {throw CocoaError(.fileNoSuchFile)}
                if let open {
                    let targetURL=url.deletingPathExtension().appendingPathExtension(open)
                    guard FileManager.default.fileExists(atPath:targetURL.path),NSWorkspace.shared.open(targetURL) else{throw CocoaError(.fileReadUnknown)}
                } else {NSWorkspace.shared.activateFileViewerSelecting([url])}
            }catch{self.error="找不到该版本的图片，请重新生成或查看已导出的副本。"}
        }
    }
    func copyMessageResult(_ message:Entry) async -> Bool {
        guard let target=messageResult(message) else{return false}
        var args:[String:Any]=["id":selectedID,"figureId":target.figureID]
        if let id=target.artifactID{args["artifactId"]=id}
        do{
            let snapshot=try await call("figureSnapshot",args,timeout:15)
            let path=snapshot.object("artifact").string("png")
            let url=path.hasPrefix("file:") ? URL(string:path):URL(fileURLWithPath:path)
            guard let url,let image=NSImage(contentsOf:url),let data=try? Data(contentsOf:url) else{throw CocoaError(.fileReadCorruptFile)}
            let item=NSPasteboardItem();item.setData(data,forType:.png)
            if let tiff=image.tiffRepresentation{item.setData(tiff,forType:.tiff)}
            NSPasteboard.general.clearContents()
            guard NSPasteboard.general.writeObjects([item]) else{throw CocoaError(.fileWriteUnknown)}
            return true
        }catch{self.error="复制图片失败："+error.localizedDescription;return false}
    }
    func exportMessageResult(_ message:Entry){
        guard !interactionBusy,!navigating,let target=messageResult(message),let figure=figures.first(where:{$0.id==target.figureID}) else{return}
        if message.raw["currentSelection"] as? Bool == true || !message.raw.string("messageId").isEmpty {
            exportGallery([message]);return
        }
        let id=selectedID,artifactID=target.artifactID ?? figure.raw.string("selectedVersionId")
        busy=true;error=nil
        Task{
            defer{busy=false}
            do{
                let result=try await call("exportSelected",["id":id,"messageId":message.id,"format":"png","includeProject":false,"selections":[["figureId":target.figureID,"artifactId":artifactID]]])
                recordFigureExport(result)
            }catch{self.error=error.localizedDescription}
        }
    }
}
