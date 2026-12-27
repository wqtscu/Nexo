import SwiftUI

struct FirstCapture: View {
    let create: () -> Void
    @State private var example = false

    var body: some View {
        VStack(spacing: 0) {
            SignalDrawing().frame(height: 96)
            VStack(alignment: .leading, spacing: 9) {
                Text("先记下这一刻").font(.title.bold()).foregroundStyle(Color.ink)
                    .accessibilityAddTraits(.isHeader)
                Text("一句话就能保存。回到电脑前，再对照数据，看看判断是否站得住。")
                    .font(.subheadline).lineSpacing(3).foregroundStyle(Color.ink.opacity(0.8))
                Button(action: create) {
                    Label("新建记录", systemImage: "square.and.pencil")
                }
                .buttonStyle(FieldAction()).padding(.top, 8)
                .accessibilityIdentifier("field.create")
                Button { example = true } label: {
                    Label("查看交接示例", systemImage: "book.pages")
                        .font(.subheadline.weight(.medium))
                        .frame(maxWidth: .infinity, minHeight: 44)
                        .contentShape(Rectangle())
                }
                .accessibilityIdentifier("field.example")
            }
            .padding(.horizontal, 20).padding(.bottom, 10)
        }
        .background(LinearGradient(colors: [.lagoon.opacity(0.13), .lagoon.opacity(0.045)],
                                   startPoint: .topTrailing, endPoint: .bottomLeading))
        .clipShape(RoundedRectangle(cornerRadius: 26, style: .continuous))
        .sheet(isPresented: $example) { FieldGuide() }
    }
}

struct QuickStart: View {
    let compact: Bool
    let choose: (CaptureTemplate) -> Void
    let importText: () -> Void
    @Environment(\.dynamicTypeSize) private var size

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            let layout = size.isAccessibilitySize
                ? AnyLayout(VStackLayout(alignment: .leading))
                : AnyLayout(HStackLayout())
            layout {
                Text("快速开始").font(compact ? .headline : .title3.bold())
                    .foregroundStyle(Color.ink).accessibilityAddTraits(.isHeader)
                if !size.isAccessibilitySize { Spacer() }
                Button(action: importText) {
                    Label("导入文字", systemImage: "text.badge.plus")
                        .font(.subheadline.weight(.medium)).frame(minHeight: 44)
                }
                .accessibilityIdentifier("field.import")
            }
            if compact && size <= .large {
                HStack(spacing: 0) {
                    ForEach(CaptureTemplate.allCases, id: \.self) { template in
                        Button { choose(template) } label: {
                            VStack(spacing: 8) {
                                Image(systemName: template.symbol).font(.title3).foregroundStyle(Color.lagoon)
                                Text(template.rawValue).font(.caption.weight(.medium)).foregroundStyle(Color.ink)
                            }
                            .frame(maxWidth: .infinity, minHeight: 68)
                            .contentShape(Rectangle())
                        }
                    }
                }
                .background(Color.lagoon.opacity(0.065), in: RoundedRectangle(cornerRadius: 18))
            } else {
                ForEach(CaptureTemplate.allCases, id: \.self) { template in
                    if template != .experiment { Divider().padding(.leading, 56) }
                    Button { choose(template) } label: {
                        HStack(spacing: 14) {
                            Image(systemName: template.symbol).font(.title3)
                                .foregroundStyle(Color.lagoon).frame(minWidth: 42, minHeight: 42)
                                .background(Color.lagoon.opacity(0.09), in: Circle())
                            VStack(alignment: .leading, spacing: 3) {
                                Text(template.rawValue).font(.headline).foregroundStyle(Color.ink)
                                Text(template.summary).font(.subheadline).foregroundStyle(.secondary)
                            }
                            Spacer()
                            Image(systemName: "chevron.right").font(.caption.bold()).foregroundStyle(.tertiary)
                        }
                        .padding(.vertical, 10).contentShape(Rectangle())
                    }
                    .accessibilityLabel(template.rawValue)
                }
            }
        }
        .buttonStyle(.plain).foregroundStyle(Color.lagoon)
    }
}

struct TextImport: View {
    @Environment(\.dismiss) private var dismiss
    @EnvironmentObject private var notebook: Notebook
    @State private var text = ""
    @State private var issue: String?
    @State private var discard = false
    let prepare: (RecordDraft) -> Void

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 20) {
                    Text("粘贴获准使用的现场笔记、组会或报告转写稿。请先去掉不宜保留的姓名与未公开内容。")
                    TextField("在这里粘贴或输入文字", text: $text, axis: .vertical)
                        .lineLimit(5...12).autocorrectionDisabled()
                        .padding(16).background(Color.lagoon.opacity(0.07), in: RoundedRectangle(cornerRadius: 16))
                        .accessibilityIdentifier("import.text")
                    PasteButton(payloadType: String.self) { parts in
                        text += (text.isEmpty ? "" : "\n") + parts.joined(separator: "\n")
                    }
                    .buttonBorderShape(.capsule)
                    Text("普通文字会完整放入「观察」，首行用作标题。桌面建议将匹配原记录。核对并保存后才会写入本机。")
                        .font(.footnote).lineSpacing(3).foregroundStyle(.secondary)
                }
                .frame(maxWidth: 620, alignment: .leading).padding(22).frame(maxWidth: .infinity)
            }
            .scrollDismissesKeyboard(.interactively)
            .background(Color.paper.ignoresSafeArea())
            .safeAreaInset(edge: .bottom) {
                Button("核对草稿") {
                    do {
                        prepare(try notebook.draftForPaste(text))
                        dismiss()
                    } catch { issue = error.localizedDescription }
                }
                .buttonStyle(FieldAction()).accessibilityIdentifier("import.prepare")
                .disabled(text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                .frame(maxWidth: 620).padding(.horizontal, 22).padding(.vertical, 10)
                .frame(maxWidth: .infinity).background(.bar)
            }
            .navigationTitle("导入文字").navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("取消") {
                        if text.isEmpty { dismiss() } else { discard = true }
                    }
                    .confirmationDialog("放弃导入的文字？", isPresented: $discard, titleVisibility: .visible) {
                        Button("放弃导入", role: .destructive) { dismiss() }
                        Button("继续核对", role: .cancel) {}
                    }
                }
            }
            .reportIssue($issue)
        }
        .interactiveDismissDisabled(!text.isEmpty)
    }
}
