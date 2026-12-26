import SwiftUI
import AppKit

struct DatasetArchiveKey: Hashable {
    let projectID: String
    let datasetID: String
    let revision: Int
    let sha256: String

    init?(projectID: String, metadata: [String: Any]) {
        let id = metadata.string("id")
        let revision = metadata.int("revision")
        let fingerprint = metadata.string("sha256")
        guard !projectID.isEmpty, !id.isEmpty, revision > 0, fingerprint.count == 64,
              fingerprint.allSatisfy({ "0123456789abcdef".contains($0) }) else { return nil }
        self.projectID = projectID
        self.datasetID = id
        self.revision = revision
        self.sha256 = fingerprint
    }

    func arguments(offset: Int) -> [String: Any] {
        ["project_id": projectID, "dataset_id": datasetID, "revision": revision, "sha256": sha256,
         "offset": offset, "limit": DatasetPreviewPage.size]
    }
}

struct DatasetPreviewPage {
    static let size = 20
    let offset: Int
    let totalRows: Int
    let nextOffset: Int?
    let fields: [String]
    let rows: [[String: Any]]
    let headerMode:String
    let units:[String:String]
    let columns:[[String:Any]]

    var visibleRows: Range<Int> { offset..<(offset + rows.count) }

    init?(archive: DatasetArchiveKey, offset: Int, result: [String: Any]) {
        guard result.string("dataset_id") == archive.datasetID, result.int("revision") == archive.revision,
              result.string("sha256") == archive.sha256, let start = result["offset"] as? Int, start == offset,
              let total = result["rows"] as? Int, offset >= 0, offset <= total,
              let rows = result["preview"] as? [[String: Any]], rows.count == min(Self.size, total - offset),
              let fields = result["fields"] as? [String] else { return nil }
        let next = result["nextOffset"] as? Int
        guard next == (rows.count < total - offset ? offset + rows.count : nil) else { return nil }
        self.offset = offset
        self.totalRows = total
        self.nextOffset = next
        self.fields = fields
        self.rows = rows
        self.headerMode=result.string("headerMode")
        self.units=result["units"] as? [String:String] ?? [:]
        self.columns=result.objects("columns")
    }
}

@MainActor final class DatasetPreviewModel: ObservableObject {
    enum Phase {
        case reading, ready, failed(String)
    }

    struct State {
        let archive: DatasetArchiveKey
        let offset: Int
        let page: DatasetPreviewPage?
        let phase: Phase
    }

    @Published private(set) var state: State?
    private var generation = UUID()

    func state(for archive: DatasetArchiveKey) -> State? {
        state?.archive == archive ? state : nil
    }

    func read(_ archive: DatasetArchiveKey, offset: Int = 0,
              fetch: ([String: Any]) async throws -> [String: Any]) async {
        guard !Task.isCancelled else { return }
        let request = UUID()
        generation = request
        let previous = state(for: archive)?.page
        state = State(archive: archive, offset: offset, page: previous, phase: .reading)
        do {
            let result = try await fetch(archive.arguments(offset: offset))
            guard generation == request, !Task.isCancelled else { return }
            guard let page = DatasetPreviewPage(archive: archive, offset: offset, result: result) else {
                state = State(archive: archive, offset: offset, page: previous, phase: .failed(L("数据页与请求的归档版本不一致。")))
                return
            }
            state = State(archive: archive, offset: offset, page: page, phase: .ready)
        } catch {
            guard generation == request, !Task.isCancelled else { return }
            state = State(archive: archive, offset: offset, page: previous, phase: .failed(error.localizedDescription))
        }
    }
}

struct HeaderReparse: View {
    @EnvironmentObject var m:WorkspaceModel
    let archive:DatasetArchiveKey
    let mode:String
    let completed:(String)->Void
    @State private var pending=false
    @State private var issue=""
    private func reparse(_ choice:String) {
        guard !pending else {return}
        pending=true
        issue=""
        Task {
            defer {pending=false}
            var args=archive.arguments(offset:0)
            args["header_mode"]=choice
            do {
                let result=try await m.call("notebookDatabaseReparse",args,timeout:120)
                completed(result.object("dataset").string("id"))
            } catch {issue=error.localizedDescription}
        }
    }
    var body:some View {
        if !mode.isEmpty {
            VStack(alignment:.leading,spacing:4){
                HStack {
                    Label(mode=="none" ? "首行计入数据" : mode=="labels" ? "首行作为列名" : "旧解析 · 首行用作列名，请核对",systemImage:mode=="legacy" ? "exclamationmark.triangle":"tablecells")
                    Spacer()
                    if mode=="legacy" {
                        Menu("核对并另存解析") {
                            Button("另按无表头解析") { reparse("none") }
                            Button("确认首行为列名") { reparse("labels") }
                        }.fixedSize().disabled(pending)
                    } else {
                        Button(mode=="none" ? "另按有表头解析" : "另按无表头解析") {
                            reparse(mode=="none" ? "labels":"none")
                        }.disabled(pending)
                    }
                }
                if !issue.isEmpty {Text(issue).foregroundStyle(.orange)}
            }.font(.callout)
        }
    }
}

struct DatasetPreviewView: View {
    let state: DatasetPreviewModel.State?
    let navigate: (Int) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            if let state, case .failed(let message) = state.phase {
                HStack(spacing: 10) {
                    Text(message).font(.caption).foregroundStyle(.orange).textSelection(.enabled)
                    Button(L("重试")) { navigate(state.offset) }
                }
            } else if state?.page == nil {
                ProgressView(L("正在读取数据预览…")).controlSize(.small)
            }
            if let page = state?.page {
                if page.rows.isEmpty {
                    Text(L("这个版本没有数据行")).font(.caption).foregroundStyle(Ink.muted)
                } else {
                    pageControls(page)
                    ArchivedDatasetTable(page: page)
                        .id(page.offset)
                }
            }
        }.frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }

    private func pageControls(_ page: DatasetPreviewPage) -> some View {
        let reading: Bool
        if case .reading? = state?.phase { reading = true } else { reading = false }
        return HStack(spacing: 12) {
            Text(String(format: L("第 %@–%@ 行 · 共 %@ 行"), String(page.offset + 1),
                        String(page.visibleRows.upperBound), String(page.totalRows)))
                .font(.caption).monospacedDigit().foregroundStyle(Ink.muted)
            Spacer(minLength: 6)
            if reading { ProgressView().controlSize(.small).accessibilityLabel(L("正在读取数据预览…")) }
            if page.totalRows > DatasetPreviewPage.size {
                SmallButton(icon: "chevron.left", title: "上一页") { navigate(max(0, page.offset - DatasetPreviewPage.size)) }
                    .disabled(reading || page.offset == 0).accessibilityIdentifier("dataset.preview.previous")
                SmallButton(icon: "chevron.right", title: "下一页") { if let next = page.nextOffset { navigate(next) } }
                    .disabled(reading || page.nextOffset == nil).accessibilityIdentifier("dataset.preview.next")
            }
        }
    }
}

private struct ArchivedDatasetTable: View {
    let page: DatasetPreviewPage
    @State private var copied=""
    private func cell(_ value:Any?) -> String {
        guard let value,!(value is NSNull) else{return ""}
        return String(describing:value)
    }
    private func copy(_ value:String, label:String){
        NSPasteboard.general.clearContents()
        if NSPasteboard.general.setString(value,forType:.string){copied="已复制 · "+label}
    }
    private func rowNumber(_ text:String)->some View {
        Text(text).monospacedDigit().foregroundStyle(Ink.muted).frame(width:60,alignment:.trailing).padding(.trailing,12)
    }
    var body:some View {
        let fields=page.fields
        let widths=fields.map { key in
            let values=[key,page.units[key] ?? ""] + page.rows.map {cell($0[key])}
            let measured=values.map {($0 as NSString).size(withAttributes:[.font:NSFont.monospacedSystemFont(ofSize:13,weight:.medium)]).width}.max() ?? 0
            return min(440,max(116,ceil(measured)+28))
        }
        return VStack(alignment:.leading,spacing:8){
            HStack(spacing:12){
                Text(copied.isEmpty ? "单击数值复制原值" : copied).font(.caption).foregroundStyle(Ink.muted)
                Spacer()
                Button("复制此页"){
                    let rows=page.rows.map{row in fields.map{cell(row[$0])}.joined(separator:"\t")}
                    copy(([fields.joined(separator:"\t")]+rows).joined(separator:"\n"),label:"当前页")
                }.buttonStyle(StudioButton())
            }
            ScrollView(.horizontal) {
                VStack(alignment:.leading,spacing:0) {
                    HStack(spacing:0){
                        rowNumber("行号")
                        ForEach(fields.indices,id:\.self){i in
                            let field=fields[i]
                            let unit=page.units[field] ?? ""
                            let column=page.columns.first{$0.string("name")==field}
                            VStack(alignment:.leading,spacing:4){
                                Text(verbatim:field).font(.system(size:13,weight:.semibold)).lineLimit(1).help(field)
                                HStack(spacing:8){
                                    Text(unit.isEmpty ? "单位未标":unit)
                                    if let column, column.int("missing")>0{Text("缺失 \(column.int("missing"))")}
                                }.font(.caption).foregroundStyle(Ink.muted)
                            }.padding(8).frame(width:widths[i],alignment:.leading)
                        }
                    }.background(Ink.selected)
                    Divider()
                    ScrollView(.vertical){
                        LazyVStack(alignment:.leading,spacing:0){
                            ForEach(page.rows.indices,id:\.self){r in
                                let number=String(page.offset+r+1)
                                HStack(spacing:0){
                                    rowNumber(number)
                                    ForEach(fields.indices,id:\.self){i in
                                        let value=cell(page.rows[r][fields[i]])
                                        let label="第 "+number+" 行 · "+fields[i]
                                        Button{copy(value,label:label)}label:{
                                            Text(verbatim:value.isEmpty ? "—":value)
                                                .font(.system(size:13,design:.monospaced)).lineLimit(1)
                                                .padding(.horizontal,8).frame(width:widths[i],height:36,alignment:.leading)
                                                .contentShape(Rectangle())
                                        }.buttonStyle(.plain).help("复制原值 · "+value)
                                            .accessibilityLabel(label).accessibilityValue(value.isEmpty ? "空值":value)
                                            .accessibilityHint("复制原值")
                                    }
                                }.background(r.isMultiple(of:2) ? Ink.sidebar:Color.clear)
                            }
                        }
                    }
                }.frame(width:72+widths.reduce(0,+),alignment:.leading)
            }
        }
    }
}
