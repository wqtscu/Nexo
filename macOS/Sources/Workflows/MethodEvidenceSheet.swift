import AppKit
import CoreFoundation
import CryptoKit
import PDFKit
import SwiftUI

struct MethodEvidenceInput: Identifiable { let id:String }

private struct MethodEvidencePDF: NSViewRepresentable {
    let document: PDFDocument
    let page: Int
    func makeNSView(context:Context)->PDFView {
        let view=PDFView()
        view.autoScales=true; view.document=document
        if let target=document.page(at:page-1) {view.go(to:target)}
        return view
    }
    func updateNSView(_ view:PDFView,context:Context) {}
}

struct MethodEvidenceSheet: View {
    @EnvironmentObject private var model: WorkspaceModel
    @Environment(\.dismiss) private var dismiss
    let sessionID:String
    let messageID:String
    let port:String
    @State private var evidence:[String:Any]=[:]
    @State private var document:PDFDocument?
    @State private var image:NSImage?
    @State private var text=""
    @State private var citedText=""
    @State private var citedTable: MethodEvidenceTable?
    @State private var parameters: [String:Any]=[:]
    @State private var citedOnly=true
    @State private var issue=""
    @State private var verified=false
    private var page:Int {max(1,evidence.int("page"))}

    var body:some View {
        VStack(alignment:.leading,spacing:10) {
            HStack {
                Text(evidence.string("name",L("输入依据"))).font(.headline).lineLimit(1)
                if document != nil {
                    Text(String(format:L("第 %ld 页"),page)).font(.callout).foregroundStyle(.secondary)
                }
                Spacer()
                Button(L("完成")) {dismiss()}
            }
            if let document {MethodEvidencePDF(document:document,page:page)}
            else if let image {Image(nsImage:image).resizable().scaledToFit()}
            else if !evidence.objects("fields").isEmpty && !parameters.isEmpty {
                ScrollView {
                    VStack(alignment:.leading,spacing:14) {
                        Grid(alignment:.leading,horizontalSpacing:20,verticalSpacing:9) {
                            ForEach(Array(evidence.objects("fields").enumerated()),id:\.offset) { _,field in
                                GridRow {
                                    Text(L(field.string("label"))).foregroundStyle(.secondary)
                                    Text(verbatim:parameterValue(field)).monospacedDigit()
                                }
                            }
                        }.textSelection(.enabled)
                        DisclosureGroup(L("参数原文")) { rawText(text) }.font(.callout)
                    }.frame(maxWidth:.infinity,alignment:.leading).padding(.vertical,3)
                }
            } else if !text.isEmpty {
                if !citedText.isEmpty {
                    Picker(L("显示内容"),selection:$citedOnly) {
                        Text(L("参与计算的行")).tag(true)
                        Text(L("原始文本")).tag(false)
                    }.pickerStyle(.segmented).labelsHidden().fixedSize()
                }
                if citedOnly, let citedTable {
                    citedTable
                    if evidence.int("totalRows") > (evidence["rows"] as? [Int] ?? []).count {
                        Text(L("仅显示前 100 个引用行号。")).font(.caption).foregroundStyle(.secondary)
                    }
                } else {
                    ScrollView([.horizontal,.vertical]) {
                        rawText(citedOnly && !citedText.isEmpty ? citedText : text)
                    }
                }
            } else if evidence.string("kind")=="select" && !verified {
                Button(L("选择原件核对")) {chooseFile()}.buttonStyle(StudioButton())
            } else if verified {Text(L("原件指纹已核对"))}
            else if issue.isEmpty {ProgressView()}
            Spacer(minLength:0)
            if !issue.isEmpty {Text(issue).font(.callout).foregroundStyle(.orange)}
            if !evidence.string("sha256").isEmpty {
                DisclosureGroup(L("核对详情")) {
                    Text(verbatim:"SHA-256  " + evidence.string("sha256")).font(.caption.monospaced())
                        .textSelection(.enabled).frame(maxWidth:.infinity,alignment:.leading)
                }.font(.caption).foregroundStyle(.secondary)
            }
        }.padding(18).frame(minWidth:580,minHeight:470).task {
            do {
                evidence=try await model.call("marketInputEvidence",["id":sessionID,"messageId":messageID,"port":port])
                if evidence.string("kind")=="parameters" {
                    text=evidence.string("text")
                    parameters=(try? JSONSerialization.jsonObject(with:Data(text.utf8))) as? [String:Any] ?? [:]
                    verified=true
                }
                if evidence.string("kind")=="file",let bytes=Data(base64Encoded:evidence.string("base64")) {try display(bytes)}
            } catch {issue=error.localizedDescription}
        }
    }

    private func rawText(_ content:String)->some View {
        Text(verbatim:content).font(.system(.body,design:.monospaced))
            .textSelection(.enabled).padding(6)
    }

    private func parameterValue(_ field:[String:Any])->String {
        let raw=parameters[field.string("key")]
        if let number=raw as? NSNumber {
            if CFGetTypeID(number)==CFBooleanGetTypeID() {return number.boolValue ? L("是") : L("否")}
            return [number.stringValue,field.string("unit")].filter{!$0.isEmpty}.joined(separator:" ")
        }
        return raw as? String ?? "—"
    }

    private func chooseFile() {
        let picker=NSOpenPanel()
        guard picker.runModal() == .OK,let url=picker.url else {return}
        let access=url.startAccessingSecurityScopedResource()
        defer {if access {url.stopAccessingSecurityScopedResource()}}
        do {
            let bytes=try url.resourceValues(forKeys:[.fileSizeKey]).fileSize ?? 0
            guard bytes<=20*1024*1024 else {throw failure(L("所选文件超出工作流输入大小限制"))}
            try display(Data(contentsOf:url,options:.mappedIfSafe))
        } catch {issue=error.localizedDescription}
    }

    private func failure(_ message:String)->NSError {
        NSError(domain:"NexoEvidence",code:1,userInfo:[NSLocalizedDescriptionKey:message])
    }

    private func display(_ data:Data) throws {
        let digest=SHA256.hash(data:data).map{String(format:"%02x",$0)}.joined()
        guard digest==evidence.string("sha256") else {throw failure(L("所选文件与本次运行的原件指纹不符"))}
        if data.starts(with:Data("%PDF-".utf8)) {
            guard let pdf=PDFDocument(data:data),page<=pdf.pageCount else {throw failure(L("无法打开指定的 PDF 原页"))}
            document=pdf
        } else if let string=String(data:data,encoding:.utf8),!string.contains("\0") {
            let cited=Set(evidence["rows"] as? [Int] ?? [])
            let lastCited=cited.max() ?? 0
            var first:[String]=[], selected:[String]=[], row=0, remaining=100000, clipped=false
            var citedLines:[(Int,String)]=[]
            string.enumerateLines { line,stop in
                row += 1
                if row<=500 && remaining>0 {
                    let prefix=line.prefix(remaining)
                    first.append("\(row)   " + prefix)
                    remaining -= prefix.count + 1
                    if prefix.endIndex != line.endIndex {clipped=true}
                } else {clipped=true}
                if !cited.isEmpty && (row==1 || cited.contains(row)) {
                    selected.append("\(row)   " + line.prefix(2000) + (line.count>2000 ? "…" : ""))
                    citedLines.append((row,line))
                }
                if clipped && row >= lastCited {stop=true}
            }
            text=first.joined(separator:"\n")
            if clipped {text += "\n" + L("仅显示原件开头，指纹按完整文件核对。")}
            citedText=selected.joined(separator:"\n")
            if evidence.int("totalRows")>cited.count {citedText += "\n" + L("仅显示前 100 个引用行号。")}
            // Show physical row numbers only for unquoted rectangular files. Other
            // dialects, including multiline records, retain the verbatim preview.
            if !string.utf8.contains(34) {
                citedTable=MethodEvidenceTable(name:evidence.string("name"),lines:citedLines)
            }
        } else {image=NSImage(data:data)}
        verified=true; issue=""
    }
}

private struct MethodEvidenceTable:View {
    let columns:[String]
    let rows:[(number:Int,cells:[String])]

    init?(name:String,lines:[(Int,String)]) {
        let ext=URL(fileURLWithPath:name).pathExtension.lowercased()
        guard ["csv","tsv"].contains(ext), lines.count>1, lines.first?.0==1,
              lines.allSatisfy({$0.1.utf8.count<=4096}) else {return nil}
        let separator=ext=="tsv" ? "\t" : ","
        let split=lines.map { (number:$0.0,cells:$0.1.components(separatedBy:separator)) }
        let header=split[0].cells
        guard (2...24).contains(header.count), split.allSatisfy({ row in
            row.cells.count==header.count && row.cells.allSatisfy{$0.count<=160}
        }) else {return nil}
        columns=header
        rows=Array(split.dropFirst())
    }

    var body:some View {
        ScrollView([.horizontal,.vertical]) {
            Grid(alignment:.leading,horizontalSpacing:14,verticalSpacing:8) {
                GridRow {
                    Text(L("行号"))
                    ForEach(columns.indices,id:\.self) { Text(verbatim:columns[$0]) }
                }.font(.caption.weight(.medium)).foregroundStyle(.secondary)
                Divider().gridCellUnsizedAxes(.horizontal)
                ForEach(rows.indices,id:\.self) { index in
                    GridRow {
                        Text(String(rows[index].number)).foregroundStyle(.secondary)
                        ForEach(columns.indices,id:\.self) { Text(verbatim:rows[index].cells[$0]) }
                    }
                }
            }.font(.callout.monospacedDigit()).textSelection(.enabled).padding(5)
        }
    }
}
