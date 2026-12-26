import AppKit
import SwiftUI

@MainActor final class NotebookEditorController: ObservableObject {
  weak var editor: NSTextView?
  var insertMenu: (() -> Void)?
  var pendingInsertion: (() -> Void)?
  var openReference: ((String)->Void)?
  func insertReference(id:String,title:String) {
    guard let editor else{return}
    var url=URLComponents();url.scheme="research-note";url.host="resource";url.path="/"+id
    guard let link=url.url else{return}
    let table=NSTextTable();table.numberOfColumns=1;table.setValue(100,type:.percentageValueType,for:.width)
    let block=NSTextTableBlock(table:table,startingRow:0,rowSpan:1,startingColumn:0,columnSpan:1)
    block.setWidth(10,type:.absoluteValueType,for:.padding);block.setWidth(0.5,type:.absoluteValueType,for:.border);block.setBorderColor(.separatorColor);block.backgroundColor = .controlBackgroundColor
    let style=NSMutableParagraphStyle();style.textBlocks=[block]
    let text=NSMutableAttributedString(string:"\n")
    text.append(NSAttributedString(string:"↗ "+title+"\n",attributes:[.link:link,.font:NSFont.systemFont(ofSize:13,weight:.medium),.paragraphStyle:style,.foregroundColor:NSColor.controlAccentColor]))
    text.append(NSAttributedString(string:"\n",attributes:[.font:NSFont.systemFont(ofSize:15),.paragraphStyle:NSMutableParagraphStyle(),.foregroundColor:NSColor.labelColor]))
    editor.window?.makeFirstResponder(editor);editor.insertText(text,replacementRange:editor.selectedRange())
    editor.typingAttributes=[.font:NSFont.systemFont(ofSize:15),.paragraphStyle:NSMutableParagraphStyle(),.foregroundColor:NSColor.labelColor]
  }
  func insert(_ text: String, rtf: String = "") {
    guard let editor else { return }
    editor.window?.makeFirstResponder(editor)
    if let data = Data(base64Encoded: rtf), let rich = try? NSAttributedString(data: data, options: [.documentType: NSAttributedString.DocumentType.rtf], documentAttributes: nil), rich.string == text {
      editor.insertText(rich, replacementRange: editor.selectedRange())
    } else { editor.insertText(text, replacementRange: editor.selectedRange()) }
  }
  func insertDay() {
    guard let editor else { return }
    let f = DateFormatter(); f.dateFormat = "yyyy年M月d日 EEEE"
    let style = NSMutableParagraphStyle(); style.paragraphSpacingBefore = 18; style.paragraphSpacing = 12
    let day = NSMutableAttributedString(string: "\n" + f.string(from: Date()) + "\n", attributes: [.font:NSFont.systemFont(ofSize:13,weight:.semibold),.paragraphStyle:style,.foregroundColor:NSColor.secondaryLabelColor])
    day.append(NSAttributedString(string:"\n",attributes:[.font:NSFont.systemFont(ofSize:15),.foregroundColor:NSColor.labelColor]))
    editor.window?.makeFirstResponder(editor); editor.insertText(day,replacementRange:editor.selectedRange())
    editor.typingAttributes = [.font:NSFont.systemFont(ofSize:15),.foregroundColor:NSColor.labelColor]
  }
  func insertTable(rows: Int, columns: Int) {
    guard let editor else { return }
    let table = NSTextTable(); table.numberOfColumns = columns; table.collapsesBorders = true
    table.setValue(100, type: .percentageValueType, for: .width)
    let result = NSMutableAttributedString(string: "\n")
    for row in 0..<rows {
      for column in 0..<columns {
        let block = NSTextTableBlock(table: table, startingRow: row, rowSpan: 1, startingColumn: column, columnSpan: 1)
        block.setWidth(0.5,type:.absoluteValueType,for:.border)
        block.setBorderColor(.separatorColor)
        block.setWidth(8,type:.absoluteValueType,for:.padding)
        block.setValue(CGFloat(100)/CGFloat(columns), type:.percentageValueType,for:.width)
        if row == 0 { block.backgroundColor = NSColor.controlBackgroundColor }
        let style = NSMutableParagraphStyle(); style.textBlocks = [block]
        result.append(NSAttributedString(string: row == 0 ? "列 \(column+1)\n" : "\n",attributes:[.paragraphStyle:style,.font:NSFont.systemFont(ofSize:14,weight:row == 0 ? .medium : .regular),.foregroundColor:NSColor.labelColor]))
      }
    }
    result.append(NSAttributedString(string:"\n",attributes:[.font:NSFont.systemFont(ofSize:15),.paragraphStyle:NSMutableParagraphStyle(),.foregroundColor:NSColor.labelColor]))
    editor.window?.makeFirstResponder(editor); editor.insertText(result,replacementRange:editor.selectedRange())
    editor.typingAttributes = [.font:NSFont.systemFont(ofSize:15),.foregroundColor:NSColor.labelColor,.paragraphStyle:NSMutableParagraphStyle()]
  }
  func format(_ command: String) {
    guard let editor, let storage = editor.textStorage else { return }
    editor.window?.makeFirstResponder(editor)
    let selection = editor.selectedRange()
    if command == "bullet" || command == "check" || command == "number" {
      let line = (editor.string as NSString).paragraphRange(for: selection)
      if command == "check", line.length > 0 {
        let first = (editor.string as NSString).substring(with:NSRange(location:line.location,length:1))
        if first == "☐" || first == "☑" { editor.insertText(first == "☐" ? "☑" : "☐",replacementRange:NSRange(location:line.location,length:1)); return }
      }
      editor.insertText(
        command == "bullet" ? "• " : command == "number" ? "1. " : "☐ ",
        replacementRange: NSRange(location: line.location, length: 0))
      return
    }
    let range =
      command.hasPrefix("heading") || command == "body"
      ? (editor.string as NSString).paragraphRange(for: selection) : selection
    var attributes = editor.typingAttributes
    if range.length > 0 { attributes = storage.attributes(at: range.location, effectiveRange: nil) }
    let font = attributes[.font] as? NSFont ?? .systemFont(ofSize: 15)
    switch command {
    case "bold", "italic":
      let trait: NSFontTraitMask = command == "bold" ? .boldFontMask : .italicFontMask
      attributes[.font] =
        NSFontManager.shared.traits(of: font).contains(trait)
        ? NSFontManager.shared.convert(font, toNotHaveTrait: trait)
        : NSFontManager.shared.convert(font, toHaveTrait: trait)
    case "underline":
      attributes[.underlineStyle] =
        (attributes[.underlineStyle] as? Int ?? 0) == 0 ? NSUnderlineStyle.single.rawValue : 0
    case "superscript": attributes[.superscript] = (attributes[.superscript] as? Int ?? 0) == 1 ? 0 : 1
    case "subscript": attributes[.superscript] = (attributes[.superscript] as? Int ?? 0) == -1 ? 0 : -1
    case "strike": attributes[.strikethroughStyle] = (attributes[.strikethroughStyle] as? Int ?? 0) == 0 ? 1 : 0
    case "heading1": attributes[.font] = NSFont.systemFont(ofSize: 23, weight: .semibold)
    case "heading2": attributes[.font] = NSFont.systemFont(ofSize: 18, weight: .semibold)
    default: attributes[.font] = NSFont.systemFont(ofSize: 15)
    }
    if range.length > 0, editor.shouldChangeText(in: range, replacementString: nil) {
      let before = storage.attributedSubstring(from: range)
      editor.undoManager?.registerUndo(withTarget: editor) { view in
        view.textStorage?.replaceCharacters(in: range, with: before)
        view.didChangeText()
      }
      storage.addAttributes(attributes, range: range)
      editor.didChangeText()
    }
    editor.typingAttributes = attributes
  }
  private func exportBody() -> NSAttributedString? {
    guard let body=editor?.textStorage,
      let data=try? body.data(from:NSRange(location:0,length:body.length),documentAttributes:[.documentType:NSAttributedString.DocumentType.rtf]),
      let copy=try? NSMutableAttributedString(data:data,options:[.documentType:NSAttributedString.DocumentType.rtf],documentAttributes:nil) else{return nil}
    copy.addAttribute(.foregroundColor,value:NSColor.black,range:NSRange(location:0,length:copy.length))
    copy.enumerateAttribute(.paragraphStyle,in:NSRange(location:0,length:copy.length)){value,_,_ in
      if let style=value as? NSParagraphStyle{for block in style.textBlocks{block.setBorderColor(.lightGray);if block.backgroundColor != nil{block.backgroundColor=NSColor(white:0.96,alpha:1)}}}
    }
    return copy
  }
  func exportRTF(title: String, detail: String, onError: @escaping (String)->Void) {
    guard let editor, let body = exportBody() else { return }
    let content = NSMutableAttributedString(string:title+"\n"+detail+"\n\n",attributes:[.font:NSFont.systemFont(ofSize:18)])
    content.append(body)
    guard let data=try? content.data(from:NSRange(location:0,length:content.length),documentAttributes:[.documentType:NSAttributedString.DocumentType.rtf]) else { return }
    let panel=NSSavePanel(); panel.nameFieldStringValue=title.replacingOccurrences(of:"/",with:"-")+".rtf"
    DispatchQueue.main.async {
      let done:(NSApplication.ModalResponse)->Void = { response in
        guard response == .OK, let url=panel.url else{return}
        do{try data.write(to:url,options:.atomic)}catch{onError(error.localizedDescription)}
      }
      if let window=editor.window { panel.beginSheetModal(for:window,completionHandler:done) } else { panel.begin(completionHandler:done) }
    }
  }
  func printDocument(title: String) {
    guard let editor,let body=exportBody() else{return}
    let content=NSMutableAttributedString(string:title+"\n\n",attributes:[.font:NSFont.systemFont(ofSize:22,weight:.semibold)]);content.append(body)
    let view=NSTextView(frame:NSRect(x:0,y:0,width:510,height:720));view.appearance=NSAppearance(named:.aqua);view.textStorage?.setAttributedString(content)
    view.isVerticallyResizable=true;view.sizeToFit()
    let info=NSPrintInfo.shared.copy() as! NSPrintInfo;info.horizontalPagination = .fit;info.verticalPagination = .automatic
    info.leftMargin=40;info.rightMargin=40;info.topMargin=40;info.bottomMargin=40
    let op=NSPrintOperation(view:view,printInfo:info)
    if let window=editor.window{op.runModal(for:window,delegate:nil,didRun:nil,contextInfo:nil)}else{op.run()}
  }
}

struct NotebookRichEditor: NSViewRepresentable {
  let identity: String
  let text: String
  let rtf: String
  let controller: NotebookEditorController
  @Binding var height: CGFloat
  let changed: (String, String) -> Void
  final class Coordinator: NSObject, NSTextViewDelegate {
    var parent: NotebookRichEditor
    var identity = ""
    var lastRTF = ""
    var applying = false
    init(_ parent: NotebookRichEditor) { self.parent = parent }
    func textView(_ textView:NSTextView,clickedOnLink link:Any,at charIndex:Int)->Bool {
      let url=(link as? URL) ?? (link as? String).flatMap(URL.init(string:))
      guard let url,url.scheme=="research-note" else{return false}
      // Resolve only IDs in this record's verified association list, never a
      // path supplied in pasted rich text or an external application's URL.
      if url.host=="resource" {parent.controller.openReference?(String(url.path.dropFirst()))}
      return true
    }
    func textDidChange(_ notification: Notification) {
      guard !applying, let view = notification.object as? NSTextView else { return }
      let data = view.textStorage.flatMap {
        try? $0.data(
          from: NSRange(location: 0, length: $0.length),
          documentAttributes: [.documentType: NSAttributedString.DocumentType.rtf])
      }
      lastRTF = data?.base64EncodedString() ?? ""
      parent.changed(view.string, lastRTF)
      measure(view)
    }
    func measure(_ view: NSTextView) {
      guard let layout = view.layoutManager, let container = view.textContainer else { return }
      layout.ensureLayout(for: container)
      let value = max(380, ceil(layout.usedRect(for: container).height) + 48)
      if abs(parent.height - value) > 2 { DispatchQueue.main.async { self.parent.height = value } }
    }
  }
  func makeCoordinator() -> Coordinator { Coordinator(self) }
  final class Surface: NSView {
    let editor = NSTextView(frame: .zero)
    override var isFlipped: Bool { true }
    override init(frame: NSRect) {
      super.init(frame: frame)
      addSubview(editor)
    }
    required init?(coder: NSCoder) { nil }
    override func layout() {
      super.layout()
      editor.frame = bounds
    }
  }
  func makeNSView(context: Context) -> Surface {
    let surface = Surface(frame: .zero)
    let view = surface.editor
    view.delegate = context.coordinator
    view.isRichText = true
    view.allowsUndo = true
    view.importsGraphics = false
    view.drawsBackground = false
    view.textColor = .labelColor
    view.font = .systemFont(ofSize: 15)
    view.isHorizontallyResizable = false
    view.isVerticallyResizable = false
    view.autoresizingMask = [.width]
    view.textContainer?.widthTracksTextView = true
    view.textContainerInset = NSSize(width: 0, height: 12)
    view.textContainer?.lineFragmentPadding = 0
    view.setAccessibilityLabel("实验记录正文")
    return surface
  }
  func updateNSView(_ surface: Surface, context: Context) {
    let view = surface.editor
    let coordinator = context.coordinator
    coordinator.parent = self
    controller.editor = view
    if coordinator.identity != identity || view.string != text || coordinator.lastRTF != rtf {
      coordinator.applying = true
      if let data = Data(base64Encoded: rtf),
        let rich = try? NSAttributedString(
          data: data, options: [.documentType: NSAttributedString.DocumentType.rtf],
          documentAttributes: nil), rich.string == text
      {
        view.textStorage?.setAttributedString(rich)
      } else {
        view.string = text
        view.font = .systemFont(ofSize: 15)
      }
      view.textStorage?.addAttribute(
        .foregroundColor, value: NSColor.labelColor,
        range: NSRange(location: 0, length: view.string.utf16.count))
      let style = NSMutableParagraphStyle()
      style.lineSpacing = 5
      style.paragraphSpacing = 8
      view.typingAttributes = [
        .font: NSFont.systemFont(ofSize: 15), .foregroundColor: NSColor.labelColor,
        .paragraphStyle: style,
      ]
      coordinator.identity = identity
      coordinator.lastRTF = rtf
      coordinator.applying = false
    }
    DispatchQueue.main.async { coordinator.measure(view) }
    if let insertion = controller.pendingInsertion {
      controller.pendingInsertion = nil
      DispatchQueue.main.async { insertion() }
    }
  }
}
