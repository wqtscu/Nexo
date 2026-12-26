import AppKit
import SwiftUI
import UniformTypeIdentifiers
import QuickLook

struct ChatImageStrip:View {
    let images:[Entry]
    var remove:((Entry)->Void)?=nil
    @State private var selection:URL?

    var body:some View {
        ViewThatFits(in:.horizontal) {
            thumbnails.fixedSize(horizontal:true,vertical:false)
            ScrollView(.horizontal,showsIndicators:false){thumbnails}
                .defaultScrollAnchor(remove == nil ? .trailing : .leading)
        }.frame(height:92)
            .quickLookPreview($selection,in:images.compactMap(previewURL))
    }
    private var thumbnails:some View {
        HStack(spacing:8){
            ForEach(images){item in
                let name=item.raw.string("name",item.title)
                let url=previewURL(item)
                Button {selection=url} label:{
                    LocalImage(path:item.raw.string("thumbnail"),maxPixels:600).frame(width:112,height:90)
                        .background(.white,in:RoundedRectangle(cornerRadius:10))
                        .clipShape(RoundedRectangle(cornerRadius:10))
                        .overlay(RoundedRectangle(cornerRadius:10).stroke(Ink.line))
                        .contentShape(RoundedRectangle(cornerRadius:10))
                }.buttonStyle(.plain).disabled(url==nil).help(name).accessibilityLabel("预览图片 "+name)
                    .overlay(alignment:.topTrailing){
                        if let remove {
                            Button{remove(item)}label:{
                                Image(systemName:"xmark.circle.fill").symbolRenderingMode(.palette)
                                    .foregroundStyle(.white,.black.opacity(0.65)).font(.system(size:18))
                            }.buttonStyle(.plain).accessibilityLabel("移除图片 "+name).padding(3)
                        }
                    }
            }
        }
    }
    private func previewURL(_ item:Entry)->URL? {
        let path=item.raw.string("thumbnail")
        guard path.hasPrefix("/"),["png","jpg","jpeg"].contains(URL(fileURLWithPath:path).pathExtension.lowercased()),
              FileManager.default.isReadableFile(atPath:path) else{return nil}
        return URL(fileURLWithPath:path)
    }
}

extension WorkspaceModel {
    func chooseChatImages(){
        let panel=NSOpenPanel();panel.allowedContentTypes=[.png,.jpeg];panel.allowsMultipleSelection=true
        guard panel.runModal() == .OK else{return};attachChatItems(imageURLs:panel.urls)
    }
    func attachChatImage(path:String?=nil,data:Data?=nil){attachChatItems(imageURLs:path.map{[URL(fileURLWithPath:$0)]} ?? [],data:data.map{[$0]} ?? [])}
    func attachChatItems(imageURLs:[URL]=[],data:[Data]=[],files:[URL]=[]){
        guard !selectedID.isEmpty else{return}
        let count=imageURLs.count+data.count,chat=selectedID
        guard count>0 || !files.isEmpty else{return}
        guard files.isEmpty || !currentChatRunning else{error=L("任务结束后可添加数据文件");return}
        guard count<=8 else{error="每条消息最多 8 张图片，请减少选择后重试";return}
        guard data.allSatisfy({$0.count<=12*1024*1024}) else{error="请选择 12 MB 以内的图片";return}
        let previous=imageImportTasks[chat]
        importingImages.insert(chat)
        let token=UUID();imageImportTokens[chat]=token
        let task=Task {
            await previous?.value
            defer{if imageImportTokens[chat]==token{importingImages.remove(chat);imageImportTasks.removeValue(forKey:chat)}}
            let existing=selectedID==chat ? selectedReferences : draftReferences[chat] ?? []
            guard existing.filter({$0.kind=="image"}).count+count<=8 else{error="每条消息最多 8 张图片";return}
            guard existing.count+count+files.count<=12 else{error="每条消息最多引用 12 项，请先移除用不到的引用";return}
            @MainActor func remember(_ entry:Entry) {
                if selectedID == chat {
                    if !selectedReferences.contains(where:{$0.id == entry.id}) {selectedReferences.append(entry)}
                } else if !(draftReferences[chat] ?? []).contains(where:{$0.id == entry.id}) {
                    draftReferences[chat, default:[]].append(entry)
                }
            }
            if !files.isEmpty {
                do {
                    let result = try await call("attachWorkflowChatFiles",["id":chat,"paths":files.map(\.path)])
                    for record in result.objects("references") { remember(Entry(raw:record)) }
                } catch {
                    if selectedID == chat {self.error=error.localizedDescription}
                }
            }
            let items:[(String?,Data?)]=imageURLs.map{($0.path,nil)}+data.map{(nil,$0)}
            for (path,bytes) in items {
                do{
                    let result:[String:Any]
                    if let path{result=try await call("importReferenceStyleImage",["id":chat,"path":path,"source":"聊天图片"])}
                    else if let bytes{
                        let encoded=await Task.detached {bytes.base64EncodedString()}.value
                        result=try await call("importChatImage",["id":chat,"base64":encoded])
                    }
                    else{continue}
                    let entry=Entry(raw:["id":result.string("referenceId"),"kind":"image","title":result.string("name"),"thumbnail":result.string("preview")])
                    remember(entry)
                }catch{
                    let name=path.map{URL(fileURLWithPath:$0).lastPathComponent} ?? "剪贴板图片"
                    self.error="未能添加「\(name)」。"+error.localizedDescription
                }
            }
            if selectedID==chat{try? await refreshReferences()}
        }
        imageImportTasks[chat]=task
    }
    static func dropAsImage(_ url:URL, toolInputs:[String:Any]) -> Bool {
        let ext=url.pathExtension.lowercased()
        guard ["png","jpg","jpeg"].contains(ext) else {return false}
        return !toolInputs.values.contains { value in
            guard let spec=value as? [String:Any],spec.string("type") == "file" else {return false}
            guard let extensions=spec["extensions"] as? [String] else {return true}
            return extensions.contains(ext)
        }
    }

    func droppedImageReferences(_ urls:[URL]) -> [URL] {
        // A text-only chat can measure the original files locally. Explicit
        // image picks, clipboard images and team vision routing stay separate.
        let agent = teamEnabled ? [:] : workspace.object("marketAgent")
        if !teamEnabled && agent.isEmpty && !currentChatRunning &&
            modelChoices.first(where: { $0.id == model })?.raw["vision"] as? Bool == false {
            return []
        }
        let ports = agent.object("inputs")
        return urls.filter { Self.dropAsImage($0,toolInputs:ports) }
    }

    func attachDroppedItems(urls:[URL], data:[Data]) {
        // Keep Finder folders visible and editable until the user submits the task.
        // A drop alone must not enumerate a directory or authorize future access.
        if !StoreConfiguration.enabled, !teamEnabled, workspace.object("marketAgent").isEmpty,
           urls.contains(where: { $0.isFileURL && ($0.hasDirectoryPath || (try? $0.resourceValues(forKeys:[.isDirectoryKey]).isDirectory) == true) }) {
            guard urls.count == 1, data.isEmpty, let url = urls.first, !currentChatRunning else {
                error="请在任务结束后单独添加一个数据文件夹。"
                return
            }
            let path = url.path
            let address = path.rangeOfCharacter(from: CharacterSet(charactersIn:"'\"“”‘’\r\n")) == nil ? "'"+path+"'" : url.absoluteString
            draft = address+" "+draft
            draftChanged()
            return
        }
        let images = droppedImageReferences(urls)
        let imageSet = Set(images)
        attachChatItems(imageURLs:images,data:data,files:urls.filter { !imageSet.contains($0) })
    }

    func dropChatItems(_ providers:[NSItemProvider])->Bool {
        let chat=selectedID
        guard !chat.isEmpty else{return false}
        let accepted=providers.filter{$0.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier)||$0.hasItemConformingToTypeIdentifier(UTType.image.identifier)}
        guard !accepted.isEmpty else{return false}
        Task {
            var urls:[URL]=[],images:[Data]=[]
            for provider in accepted {
                if provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier){
                    let url:URL?=await withCheckedContinuation{continuation in _ = provider.loadObject(ofClass:URL.self){url,_ in continuation.resume(returning:url)}}
                    if let url {urls.append(url)}
                }else{
                    let type=provider.registeredTypeIdentifiers.first{UTType($0)?.conforms(to:.image)==true} ?? UTType.png.identifier
                    let data:Data?=await withCheckedContinuation{continuation in provider.loadDataRepresentation(forTypeIdentifier:type){bytes,_ in continuation.resume(returning:bytes)}}
                    if let data,let image=NSImage(data:data),let tiff=image.tiffRepresentation,let bitmap=NSBitmapImageRep(data:tiff),let png=bitmap.representation(using:.png,properties:[:]){images.append(png)}
                }
            }
            guard selectedID==chat else{error="聊天已切换，请在目标聊天重新拖入图片";return}
            attachDroppedItems(urls:urls,data:images)
        }
        return true
    }
}
