import SwiftUI
import AppKit

struct ChatCopyButton: View {
    let text: () -> String
    let title: String
    let showsTitle: Bool

    init(text: @autoclosure @escaping () -> String, title: String, showsTitle: Bool = false) {
        self.text = text
        self.title = title
        self.showsTitle = showsTitle
    }
    @State private var copied = false

    var body: some View {
        let label = copied ? L("已复制") : title
        Button {
            NSPasteboard.general.clearContents()
            copied = NSPasteboard.general.setString(text(), forType: .string)
        } label: {
            HStack(spacing: 5) {
                Image(systemName: copied ? "checkmark" : "doc.on.doc")
                if showsTitle { Text(label) }
            }
            .font(.system(size: 12, weight: .medium))
            .foregroundStyle(copied ? Ink.accent : Ink.muted)
            .frame(minWidth: 24, minHeight: 24)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain).help(label).accessibilityLabel(label)
        .task(id: copied) {
            guard copied else { return }
            try? await Task.sleep(for: .seconds(1.6))
            if !Task.isCancelled { copied = false }
        }
    }
}

// Unchanged answers should not reparse their Markdown with each draft keystroke or progress update.
struct MarkdownReply: View, Equatable {
    let text: String
    var fontSize: CGFloat = 13
    private let copyTableTitle = L("复制表格")

    private func inline(_ value: String) -> Text {
        let options = AttributedString.MarkdownParsingOptions(interpretedSyntax: .inlineOnlyPreservingWhitespace)
        return Text((try? AttributedString(markdown: value, options: options)) ?? AttributedString(value))
    }

    var body: some View {
        let blocks = MarkdownBlocks.parse(text)
        VStack(alignment: .leading, spacing: 12) {
            ForEach(blocks.indices, id: \.self) { index in block(blocks[index]) }
        }
        .font(.system(size: fontSize)).lineSpacing(5).textSelection(.enabled)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    @ViewBuilder private func block(_ value: MarkdownBlock) -> some View {
        switch value {
        case .paragraph(let text):
            inline(text).fixedSize(horizontal: false, vertical: true)
        case .heading(let level, let text):
            inline(text)
                .font(.system(size: level == 1 ? 21 : level == 2 ? 18 : 16, weight: .semibold))
                .padding(.top, 5).fixedSize(horizontal: false, vertical: true)
                .accessibilityAddTraits(.isHeader)
        case .list(let marker, let text, let depth):
            HStack(alignment: .top, spacing: 9) {
                Text(marker).foregroundStyle(Ink.muted).frame(minWidth: 12, alignment: .leading)
                inline(text).frame(maxWidth: .infinity, alignment: .leading).fixedSize(horizontal: false, vertical: true)
            }.padding(.leading, CGFloat(depth) * 14)
        case .quote(let text):
            inline(text)
                .foregroundStyle(Ink.text.opacity(0.78)).frame(maxWidth: .infinity, alignment: .leading)
                .fixedSize(horizontal: false, vertical: true).padding(.leading, 14).padding(.vertical, 3)
                .overlay(alignment: .leading) { Capsule().fill(Ink.accent.opacity(0.5)).frame(width: 3) }
        case .rule:
            Divider().padding(.vertical, 4)
        case .code(let language, let text):
            code(language: language, text: text)
        case .table(let headers, let rows):
            table(headers: headers, rows: rows)
        }
    }

    private func code(language: String, text: String) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                Text(verbatim: language.isEmpty ? L("代码") : language)
                    .font(.system(size: 12, weight: .medium)).foregroundStyle(Ink.muted).lineLimit(1)
                Spacer()
                ChatCopyButton(text: text, title: L("复制"), showsTitle: true)
            }.padding(.horizontal, 13).padding(.vertical, 5).background(Ink.selected.opacity(0.4))
            ScrollView(.horizontal) {
                Text(verbatim: text)
                    .font(.system(size: fontSize - 1, design: .monospaced)).lineSpacing(3)
                    .fixedSize().padding(13)
            }.fixedSize(horizontal: false, vertical: true)
        }
        .background(Ink.sidebar).clipShape(RoundedRectangle(cornerRadius: 12))
        .overlay(RoundedRectangle(cornerRadius: 12).strokeBorder(Ink.line, lineWidth: 0.7))
    }

    private func table(headers: [String], rows: [[String]]) -> some View {
        let widths = headers.indices.map { index in
            let longest = ([headers] + rows).reduce(0) { max($0, $1.indices.contains(index) ? $1[index].count : 0) }
            return min(CGFloat(290), max(CGFloat(92), CGFloat(longest) * (fontSize - 1) + 28))
        }
        return VStack(alignment: .leading, spacing: 4) {
            ScrollView(.horizontal) {
                VStack(alignment: .leading, spacing: 0) {
                    ForEach(0...rows.count, id: \.self) { i in
                        let values = i == 0 ? headers : rows[i-1]
                        HStack(alignment: .top, spacing: 0) {
                            ForEach(headers.indices, id: \.self) { col in
                                cell(values.indices.contains(col) ? values[col] : "", header: i == 0, width: widths[col])
                            }
                        }
                        .fixedSize(horizontal: false, vertical: true)
                        .background(i == 0 ? Ink.composer : i.isMultiple(of: 2) ? Ink.sidebar : Ink.canvas)
                        .overlay(alignment: .bottom) { Divider().opacity(0.5) }
                    }
                }
                .compositingGroup().clipShape(RoundedRectangle(cornerRadius: 9))
                .overlay(RoundedRectangle(cornerRadius: 9).strokeBorder(Ink.line, lineWidth: 0.7))
            }.fixedSize(horizontal: false, vertical: true)
            ChatCopyButton(text: Self.tsv(headers: headers, rows: rows), title: copyTableTitle, showsTitle: true)
                .accessibilityIdentifier("chat.copy.table")
        }
    }

    // Format on demand. A streamed table can receive hundreds of partial updates.
    static func tsv(headers: [String], rows: [[String]]) -> String {
        let options = AttributedString.MarkdownParsingOptions(interpretedSyntax: .inlineOnlyPreservingWhitespace)
        return ([headers] + rows).map { row in
            row.map { value in
                let plain = (try? AttributedString(markdown: value, options: options)).map { String($0.characters) } ?? value
                return plain.replacingOccurrences(of: "\t", with: " ").replacingOccurrences(of: "\n", with: " ")
            }.joined(separator: "\t")
        }.joined(separator: "\n")
    }

    private func cell(_ text: String, header: Bool, width: CGFloat) -> some View {
        inline(text).font(.system(size: fontSize - 1, weight: header ? .semibold : .regular))
            .lineSpacing(3).lineLimit(nil)
            .fixedSize(horizontal: false, vertical: true)
            .padding(.horizontal, 12).padding(.vertical, 9)
            .frame(width: width, alignment: .topLeading)
    }
}
