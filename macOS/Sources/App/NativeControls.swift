import SwiftUI
import AppKit
import ImageIO

enum PreviewImages {
    private static let cache:NSCache<NSString,NSImage> = {let c=NSCache<NSString,NSImage>();c.countLimit=24;c.totalCostLimit=16*1024*1024;return c}()
    private static let pressure:DispatchSourceMemoryPressure = {
        let source=DispatchSource.makeMemoryPressureSource(eventMask:[.warning,.critical],queue:.main)
        source.setEventHandler{purge()};source.resume();return source
    }()
    static func purge(){cache.removeAllObjects()}
    static func cached(_ key:String)->NSImage? {cache.object(forKey:key as NSString)}
    static func load(_ data:Data,key:String,pixels:Int)->NSImage? {
        _ = pressure
        if let image=cached(key) {return image}
        let source=CGImageSourceCreateWithData(data as CFData,[kCGImageSourceShouldCache:false] as CFDictionary)
        return thumbnail(source,key:key,pixels:pixels)
    }
    static func load(_ path:String,pixels:Int)->NSImage? {
        _ = pressure
        guard !path.isEmpty else{return nil};let key=(path+"-"+String(pixels)) as NSString
        if let image=cache.object(forKey:key){return image}
        guard let file=path.hasPrefix("file:") ? URL(string:path):URL(fileURLWithPath:path) else{return nil}
        return thumbnail(CGImageSourceCreateWithURL(file as CFURL,[kCGImageSourceShouldCache:false] as CFDictionary),key:key as String,pixels:pixels)
    }
    private static func thumbnail(_ source:CGImageSource?,key:String,pixels:Int)->NSImage? {
        let opts:[CFString:Any]=[kCGImageSourceCreateThumbnailFromImageAlways:true,kCGImageSourceThumbnailMaxPixelSize:pixels,kCGImageSourceCreateThumbnailWithTransform:true]
        guard let source,let cg=CGImageSourceCreateThumbnailAtIndex(source,0,opts as CFDictionary) else{return nil}
        let image=NSImage(cgImage:cg,size:NSSize(width:cg.width,height:cg.height)),cost=cg.bytesPerRow*cg.height
        // A zoomed image belongs to its active canvas; do not retain another large copy in the cache.
        if cost<=8*1024*1024 {cache.setObject(image,forKey:key as NSString,cost:cost)}
        return image
    }
}
struct LocalImage:NSViewRepresentable {
    let path:String;var maxPixels=1400
    func makeNSView(context:Context)->PreviewImageView {let v=PreviewImageView();v.imageScaling = .scaleProportionallyUpOrDown;return v}
    func updateNSView(_ view:PreviewImageView,context:Context){let key=path+"-"+String(maxPixels);guard key != view.sourceKey else{return};view.sourceKey=key;view.image=PreviewImages.load(path,pixels:maxPixels)}
    static func dismantleNSView(_ view:PreviewImageView,coordinator:()){view.image=nil;view.sourceKey=""}
}
final class PreviewImageView:NSImageView {var sourceKey="";override var intrinsicContentSize:NSSize {NSSize(width:NSView.noIntrinsicMetric,height:NSView.noIntrinsicMetric)}}
struct ChatSendButton: View {
    let enabled: Bool
    let title: String
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Image(systemName: "arrow.up").font(.system(size: 13, weight: .semibold))
                .foregroundStyle(Ink.canvas).frame(width: 30, height: 30)
                .background(enabled ? Ink.text : Ink.muted.opacity(0.36), in: Circle())
        }.buttonStyle(.plain).accessibilityLabel(title).disabled(!enabled)
    }
}
struct ComposerEditor:NSViewRepresentable {
    @Binding var text:String;var placeholder:String;var contextID:String;var onSend:()->Void;var onChange:()->Void;var onEscape:()->Void;var onSelectMention:()->Bool;var onNavigateMention:(Int)->Bool;var onPasteImage:((Data)->Void)?=nil;var onDropImages:(([URL],[Data])->Void)?=nil
    var focusOnAppear=false
    var inputLabel:String?=nil
    func makeNSView(context:Context)->NSScrollView {
        let scroll=NSScrollView();scroll.hasVerticalScroller=true;scroll.drawsBackground=false
        let editor=ChatTextView();editor.isRichText=false;editor.importsGraphics=false;editor.font=NSFont.systemFont(ofSize:14);editor.textColor=NSColor.labelColor;editor.drawsBackground=false;editor.isVerticallyResizable=true;editor.isHorizontallyResizable=false;editor.autoresizingMask=[.width];editor.textContainer?.widthTracksTextView=true;editor.textContainerInset=NSSize(width:0,height:6);editor.delegate=context.coordinator;editor.placeholder=placeholder
        editor.onSend=onSend;editor.onEscape=onEscape;editor.onSelectMention=onSelectMention;editor.onNavigateMention=onNavigateMention
        editor.focusOnAppear=focusOnAppear;editor.inputLabel=inputLabel
        editor.onDropImages=onDropImages;editor.onPasteImage=onPasteImage;editor.registerForDraggedTypes(ImageClipboard.types);scroll.documentView=editor;return scroll
    }
    func updateNSView(_ view:NSScrollView,context:Context){
        context.coordinator.parent=self;guard let editor=view.documentView as? ChatTextView else{return};editor.onDropImages=onDropImages;editor.onPasteImage=onPasteImage
        let desired=text,switching=context.coordinator.contextID != contextID
        if switching {
            context.coordinator.contextID=contextID
            // Discard only the previous conversation's marked text, without feeding it into the new draft.
            editor.delegate=nil;editor.inputContext?.discardMarkedText();editor.unmarkText();editor.string=desired
            editor.setSelectedRange(NSRange(location:desired.utf16.count,length:0));editor.delegate=context.coordinator
        } else if !editor.hasMarkedText() && editor.string != desired {editor.string=desired;editor.setSelectedRange(NSRange(location:desired.utf16.count,length:0))}
        if editor.placeholder != placeholder {editor.placeholder=placeholder;editor.needsDisplay=true}
        editor.inputLabel=inputLabel
        editor.onSend=onSend;editor.onEscape=onEscape;editor.onSelectMention=onSelectMention;editor.onNavigateMention=onNavigateMention
    }
    func makeCoordinator()->Coordinator{Coordinator(self)}
    class Coordinator:NSObject,NSTextViewDelegate {var parent:ComposerEditor;var contextID:String;init(_ p:ComposerEditor){parent=p;contextID=p.contextID};func textDidChange(_ n:Notification){guard let e=n.object as? NSTextView else{return};parent.text=e.string;parent.onChange();e.needsDisplay=true}}
}
final class ChatTextView:NSTextView {
    var onPasteImage:((Data)->Void)?
    var onDropImages:(([URL],[Data])->Void)?
    var focusOnAppear=false
    var inputLabel:String?
    override func draggingEntered(_ sender:NSDraggingInfo)->NSDragOperation {if onDropImages != nil,ImageClipboard.hasAttachment(sender.draggingPasteboard){return .copy};return super.draggingEntered(sender)}
    override func draggingUpdated(_ sender:NSDraggingInfo)->NSDragOperation {draggingEntered(sender)}
    override func prepareForDragOperation(_ sender:NSDraggingInfo)->Bool {
        if onDropImages != nil,ImageClipboard.hasAttachment(sender.draggingPasteboard){return true}
        return super.prepareForDragOperation(sender)
    }
    override func performDragOperation(_ sender:NSDraggingInfo)->Bool {
        guard let callback=onDropImages,ImageClipboard.hasAttachment(sender.draggingPasteboard) else{return super.performDragOperation(sender)}
        let urls=ImageClipboard.fileURLs(sender.draggingPasteboard)
        if !urls.isEmpty{callback(urls,[]);return true}
        if let data=ImageClipboard.png(sender.draggingPasteboard){callback([],[data]);return true};return false
    }
    override func validateUserInterfaceItem(_ item:NSValidatedUserInterfaceItem)->Bool {
        if item.action == #selector(paste(_:)),onDropImages != nil,ImageClipboard.hasAttachment(.general){return true}
        if item.action == #selector(paste(_:)),onPasteImage != nil,ImageClipboard.hasImage{return true}
        return super.validateUserInterfaceItem(item)
    }
    func pasteAttachments(_ board:NSPasteboard)->Bool {
        guard onDropImages != nil || onPasteImage != nil else{return false}
        let urls=ImageClipboard.fileURLs(board)
        if !urls.isEmpty,let callback=onDropImages {callback(urls,[]);return true}
        if let callback=onPasteImage,ImageClipboard.hasImage(board),let data=ImageClipboard.png(board) {
            callback(data);return true
        }
        return false
    }
    override func paste(_ sender:Any?) {
        if !pasteAttachments(.general){super.paste(sender)}
    }
    // Some AppKit services negotiate only the text flavor before calling this method.
    override func readSelection(from pboard:NSPasteboard,type:NSPasteboard.PasteboardType)->Bool {
        pasteAttachments(pboard) || super.readSelection(from:pboard,type:type)
    }
    private var focusObserver:NSObjectProtocol?
    override func viewDidMoveToWindow(){
        super.viewDidMoveToWindow()
        if focusObserver==nil {
            focusObserver=NotificationCenter.default.addObserver(forName:Notification.Name("VoltFigureFocusComposer"),object:nil,queue:.main){[weak self] _ in
                if let self {self.window?.makeFirstResponder(self)}
            }
        }
        if focusOnAppear,let window {
            focusOnAppear=false
            DispatchQueue.main.async { [weak self,weak window] in
                if let self,let window,self.window === window {window.makeFirstResponder(self)}
            }
        }
    }
    deinit {if let focusObserver{NotificationCenter.default.removeObserver(focusObserver)}}
    var placeholder="";var onSend:(()->Void)?;var onEscape:(()->Void)?;var onSelectMention:(()->Bool)?;var onNavigateMention:((Int)->Bool)?
    override func keyDown(with event:NSEvent){if !hasMarkedText(){if [125,126].contains(event.keyCode),onNavigateMention?(event.keyCode==125 ? 1:-1)==true{return};if event.keyCode==53{onEscape?();return};if event.keyCode==36 && !event.modifierFlags.contains(.shift){if onSelectMention?() != true {onSend?()};return}};super.keyDown(with:event)}
    override func draw(_ dirtyRect:NSRect){super.draw(dirtyRect);if string.isEmpty {let attrs:[NSAttributedString.Key:Any]=[.font:font ?? NSFont.systemFont(ofSize:14),.foregroundColor:NSColor.placeholderTextColor];placeholder.draw(at:NSPoint(x:5,y:6),withAttributes:attrs)}}
    override func accessibilityLabel()->String?{inputLabel ?? (placeholder.isEmpty ? L("绘图指令，输入 @ 引用工作区对象") : placeholder)}
}
