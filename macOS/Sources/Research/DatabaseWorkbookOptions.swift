import SwiftUI

struct DatabaseWorkbookOptions: View {
    @Binding var selection: DatabaseImportPlan.Workbook
    let preview: (String) async throws -> [String: Any]
    @State private var sheets: [[String: Any]] = []
    @State private var cells: [[Any]] = []
    @State private var displayedSheet = ""
    @State private var error = ""
    @State private var loading = true

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Picker(L("工作表"), selection: $selection.sheet) {
                Text(L("第一张工作表")).tag("")
                ForEach(sheets.map { $0.string("name") }, id: \.self) { name in
                    Text(name).tag(name)
                }
            }.accessibilityIdentifier("database.workbook.sheet")
            TextField(L("例如 A3:X63"), text: $selection.range)
                .textFieldStyle(.roundedBorder)
                .accessibilityLabel(L("Excel 数据范围"))
            Toggle(L("用列字母作列名"), isOn: $selection.columnLetters)
                .toggleStyle(.checkbox)
                .accessibilityIdentifier("database.workbook.columnLetters")
            Text(selection.columnLetters ? L("填写仅含数据的范围，起始行会作为第一行数据。") : L("范围可留空。若填写，首行须包含列名。"))
                .font(.caption).foregroundStyle(Ink.muted)
            if loading {
                ProgressView(L("读取工作表…")).controlSize(.small)
            } else if !error.isEmpty {
                Text(error).foregroundStyle(.orange).font(.caption)
            } else if let sheet = sheets.first(where: { $0.string("name") == displayedSheet }) {
                Text(String(format:L("%@ · %ld 行 × %ld 列"),displayedSheet,sheet.int("rows"),sheet.int("columns")))
                    .font(.caption).foregroundStyle(Ink.muted)
                ScrollView([.horizontal, .vertical]) {
                    Grid(alignment: .leading, horizontalSpacing: 8, verticalSpacing: 4) {
                        GridRow {
                            Text(L("行"))
                            ForEach(0..<min(6, sheet.int("columns")), id: \.self) { column in
                                Text(String(Array("ABCDEF")[column]))
                            }
                        }.fontWeight(.semibold)
                        ForEach(Array(cells.prefix(8).enumerated()), id: \.offset) { row, values in
                            GridRow {
                                Text(String(row + 1))
                                ForEach(Array(values.prefix(6).enumerated()), id: \.offset) { _, value in
                                    Text(value as? String ?? "").lineLimit(1)
                                }
                            }
                        }
                    }.font(.caption.monospaced()).padding(5)
                }.frame(height: 72)
            }
        }
        .font(.caption)
        .task(id: selection.sheet) {
            loading = true
            error = ""
            do {
                let result = try await preview(selection.sheet)
                guard !Task.isCancelled else { return }
                sheets = result.objects("sheets")
                cells = result["cells"] as? [[Any]] ?? []
                displayedSheet = result.string("sheet")
            } catch {
                guard !Task.isCancelled else { return }
                self.error = error.localizedDescription
            }
            loading = false
        }
        .onChange(of: selection.columnLetters) { _, enabled in
            if enabled && selection.sheet.isEmpty { selection.sheet = displayedSheet }
        }
        .onChange(of: selection.range) { _, value in
            if !value.isEmpty && selection.sheet.isEmpty { selection.sheet = displayedSheet }
        }
    }
}
