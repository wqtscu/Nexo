import SwiftUI
import Vision
import CryptoKit
import ImageIO

struct NotebookCaptureView: View {
    @EnvironmentObject private var m: WorkspaceModel
    @ObservedObject var n: NotebookModel
    let addFiles: () -> Void
    let openNotes: () -> Void
    var compact = false
    var showsExistingNotes = false
    @StateObject private var notesEditor = NotebookEditorController()
    @State private var notesHeight: CGFloat = 190
    @State private var imagePaths: [String:String] = [:]
    @State private var dropping = false
    private var otherAttachments: [String] {
        let images=Set(imageIDs)
        return (n.payload["attachment_ids"] as? [String] ?? []).filter { !images.contains($0) }
    }
    private var imageIDs: [String] { n.payload["captureImageIds"] as? [String] ?? [] }
    private var datasets:[Entry] {
        let ids=Set(n.records.filter {
            $0.kind=="record_file" && $0.raw.string("state","confirmed")=="confirmed" && $0.raw.object("payload").string("record_id")==n.selectedID
        }.map { $0.raw.object("payload").string("dataset_id") })
        return n.records.filter { $0.kind=="dataset" && ids.contains($0.id) }
    }
    private var result: [String:Any] { n.payload.object("captureAnalysis") }
    private var rawText: String { n.payload.string("captureText") }
    private func name(_ id: String) -> String {
        n.records.first { $0.id == id }?.raw.object("payload").string("filename") ?? L("附件")
    }
    private func openAttachment(_ id: String) {
        let project = n.projectID
        n.run {
            let asset = try await n.rpc("labOpenRecordAsset", ["project_id":project, "id":id])
            NSWorkspace.shared.open(URL(fileURLWithPath:asset.string("path")))
        }
    }
    private var stale: Bool {
        let hash = SHA256.hash(data: Data(rawText.utf8)).map { String(format:"%02x",$0) }.joined()
        return hash != result.string("textHash") || imageIDs != (result["imageIds"] as? [String] ?? [])
    }
    var body: some View {
        ScrollView {
            VStack(alignment:.leading,spacing:16) {
                if !compact {
                    TextField(L("实验记录"),text:Binding(get:{n.payload.string("name")},set:{n.edit("name",$0)}))
                        .font(.title2.weight(.semibold)).textFieldStyle(.plain)
                }
                if showsExistingNotes {
                    if !rawText.isEmpty {Text(L("实验正文")).font(.caption).foregroundStyle(Ink.muted)}
                    NotebookRichEditor(identity:n.selectedID,text:n.payload.string("notes"),
                        rtf:n.payload.string("notesRTF"),controller:notesEditor,height:$notesHeight) {text,rtf in
                        n.edit("notesRTF",rtf)
                        n.edit("notes",text)
                    }.frame(height:max(156,notesHeight))
                        .accessibilityIdentifier("notebook.existing-notes")
                } else if !n.payload.string("notes").isEmpty {
                    Button(action:openNotes) {Label(L("查看原有正文"),systemImage:"doc.text")}
                        .buttonStyle(.plain).foregroundStyle(Ink.accent)
                }
                if !result.isEmpty { captureResult }
                ZStack(alignment:.topLeading) {
                        if rawText.isEmpty {
                            Text(L("写下实验步骤、条件或观察结果…")).foregroundStyle(Ink.muted).padding(.horizontal,10).padding(.top,8)
                        }
                        TextEditor(text:Binding(get:{rawText},set:{n.edit("captureText",$0)}))
                            .font(.body).scrollContentBackground(.hidden).padding(5)
                            .accessibilityLabel(L("实验原始记录")).accessibilityIdentifier("notebook.capture.text")
                }.frame(minHeight:110).background(Ink.sidebar.opacity(0.55),in:RoundedRectangle(cornerRadius:10))
                if !datasets.isEmpty {
                    DisclosureGroup(L("原始数据") + " · " + String(datasets.count)) {
                        ForEach(datasets) { dataset in
                            let asset=dataset.raw.object("payload").string("asset_id")
                            Button {
                                let project=n.projectID
                                let origin=compact ? nil : NotebookBrowsingPosition(projectID:project,recordID:n.selectedID,tab:"capture")
                                n.run {
                                    try await n.save()
                                    try await m.openResearchDataset(projectID:project,datasetID:dataset.id,from:origin,fromProjectHub:compact)
                                }
                            } label: {Label(name(asset),systemImage:"tablecells")}
                                .buttonStyle(.link).frame(maxWidth:.infinity,alignment:.leading)
                        }
                    }.accessibilityIdentifier("notebook.capture.datasets")
                }
                if !otherAttachments.isEmpty {
                    DisclosureGroup(L("附件") + " · " + String(otherAttachments.count)) {
                        ForEach(otherAttachments,id:\.self) { id in
                            Button {openAttachment(id)} label: {Label(name(id),systemImage:"paperclip")}
                                .buttonStyle(.plain).frame(maxWidth:.infinity,alignment:.leading)
                        }
                    }
                }
                if !imageIDs.isEmpty {
                    ForEach(imageIDs,id:\.self) { id in
                        HStack {
                            Button {openAttachment(id)} label: {
                                if let path = imagePaths[id] {
                                    HStack(spacing: 9) {
                                        LocalImage(path: path, maxPixels: 128).frame(width: 52, height: 40)
                                            .background(Ink.sidebar, in: RoundedRectangle(cornerRadius: 5))
                                            .clipShape(RoundedRectangle(cornerRadius: 5))
                                        Text(name(id)).lineLimit(2)
                                    }
                                } else {Label(name(id),systemImage:"photo").lineLimit(2)}
                            }.buttonStyle(.plain)
                            Spacer()
                            Button {n.edit("captureImageIds",imageIDs.filter{$0 != id})} label:{Image(systemName:"xmark.circle")}
                                .buttonStyle(.plain).help(L("从本次整理中移除"))
                        }
                    }
                }
                ViewThatFits(in:.horizontal) {
                    HStack { attachmentButton; Spacer(minLength:12); submitButton }
                    VStack(alignment:.leading,spacing:8) { attachmentButton; submitButton }
                }
            }.padding(24).frame(maxWidth:780).frame(maxWidth:.infinity,alignment:.topLeading)
        }
        .overlay {RoundedRectangle(cornerRadius:10).strokeBorder(dropping ? Ink.accent : .clear,lineWidth:2).allowsHitTesting(false)}
        .dropDestination(for: URL.self) { urls, _ in
            guard !n.busy, !urls.isEmpty, urls.allSatisfy(\.isFileURL) else {return false}
            let project=n.projectID, record=n.selectedID
            n.run {
                guard n.projectID == project, n.selectedID == record else {return}
                let scoped=urls.filter { $0.startAccessingSecurityScopedResource() }
                defer {scoped.forEach { $0.stopAccessingSecurityScopedResource() }}
                try await n.attachFiles(urls,capture:true)
            }
            return true
        } isTargeted: { dropping=$0 }
        .disabled(n.busy)
            .task(id: imageIDs) {
                guard compact else {return}
                let ids = imageIDs
                var paths = imagePaths.filter { ids.contains($0.key) }
                for id in ids where paths[id] == nil {
                    guard !Task.isCancelled else { return }
                    let asset = try? await n.rpc("labOpenRecordAsset", ["project_id":n.projectID,"id":id])
                    paths[id] = asset?.string("path")
                }
                if !Task.isCancelled {imagePaths = paths}
            }
    }
    private var captureResult: some View {
        let quantities = result.objects("quantities")
        return VStack(alignment:.leading,spacing:10) {
            HStack {
                Text(L("AI 摘要")).font(.headline)
                if stale { Text(L("原始材料已修改")).font(.caption).foregroundStyle(.orange) }
            }
            Text(result.string("summary")).textSelection(.enabled).lineSpacing(4)
            if !quantities.isEmpty {
                DisclosureGroup(L("关键量") + " · " + String(quantities.count)) {
                  ForEach(Array(quantities.enumerated()),id:\.offset) { _,q in
                    let source = q.string("source")
                    let isImage = !source.isEmpty && source != "text"
                    let value = [q.string("value"),q.string("unit")].filter{!$0.isEmpty}.joined(separator:" ")
                    let label = HStack(alignment:.firstTextBaseline) {
                        Text(q.string("label"))
                        Spacer(minLength:8)
                        Text(value).fontWeight(.semibold).monospacedDigit().textSelection(.enabled)
                    }
                    if isImage || !q.string("quote").isEmpty {
                        DisclosureGroup {
                            VStack(alignment:.leading,spacing:4) {
                                if isImage {
                                    Button {openAttachment(source)} label:{Label(name(source),systemImage:"photo")}.buttonStyle(.link)
                                }
                                if !q.string("quote").isEmpty { Text(q.string("quote")).textSelection(.enabled) }
                            }.font(.caption).foregroundStyle(Ink.muted).frame(maxWidth:.infinity,alignment:.leading)
                        } label: { label }
                    } else { label }
                  }
                  if result["usedOCR"] as? Bool == true {Text(L("图中文字由本机识别")).font(.caption).foregroundStyle(Ink.muted)}
                }
            }
            Divider()
        }
    }
    private var attachmentButton: some View {
        Button(action:addFiles){Label(L("添加附件"),systemImage:"paperclip")}.buttonStyle(StudioButton())
    }
    private var submitButton: some View {
        Button(action:summarize) {Label(L("AI 整理"),systemImage:"sparkles")}.buttonStyle(StudioButton(primary:true))
            .disabled(rawText.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty && imageIDs.isEmpty)
            .accessibilityIdentifier("notebook.capture.summarize")
    }
    private func summarize() {
        let project=n.projectID, id=n.selectedID, images=imageIDs
        n.run {
            try await n.save()
            guard n.projectID==project, n.selectedID==id else{return}
            let rev=n.revision
            var recognized=[String:String]()
            if !m.offline, m.modelChoices.first(where:{$0.id==m.model})?.raw["vision"] as? Bool != true {
                for image in images {
                    let file=try await n.rpc("labOpenRecordAsset",["project_id":project,"id":image])
                    let url=URL(fileURLWithPath:file.string("path"))
                    recognized[image]=try await Task.detached {try Self.readText(url)}.value
                }
            }
            n.activity=L("AI 正在整理…")
            defer { n.activity="" }
            let updated=try await m.call("notebookSummarizeCapture",["project_id":project,"id":id,"expected_revision":rev,"ocr":recognized],timeout:180)
            guard n.projectID==project, n.selectedID==id else{return}
            if n.dirty {n.revision=updated.int("revision");n.payload["captureAnalysis"]=updated.object("payload")["captureAnalysis"];try await n.save()}
            else {n.accept(updated)}
            try await n.load()
        }
    }
    private nonisolated static func readText(_ url: URL) throws -> String {
        let request=VNRecognizeTextRequest()
        request.recognitionLevel = .accurate
        request.recognitionLanguages = ["zh-Hans","en-US"]
        request.usesLanguageCorrection = false
        guard let source=CGImageSourceCreateWithURL(url as CFURL,nil),
              let thumb=CGImageSourceCreateThumbnailAtIndex(source,0,[
                kCGImageSourceCreateThumbnailFromImageAlways:true,
                kCGImageSourceCreateThumbnailWithTransform:true,
                kCGImageSourceThumbnailMaxPixelSize:3000] as CFDictionary)
        else {throw CocoaError(.fileReadCorruptFile)}
        try VNImageRequestHandler(cgImage:thumb).perform([request])
        return request.results?.compactMap{$0.topCandidates(1).first?.string}.joined(separator:"\n") ?? ""
    }
}
