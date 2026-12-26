import AppKit
func L(_ value:String)->String {value}
func log(_ value:String){FileHandle.standardError.write(Data((value+"\n").utf8))}
final class DropInfo:NSObject,NSDraggingInfo {
 let draggingPasteboard:NSPasteboard
 init(_ pasteboard:NSPasteboard){draggingPasteboard=pasteboard;super.init()}
 var draggingDestinationWindow:NSWindow? {nil}
 var draggingSourceOperationMask:NSDragOperation {.copy}
 var draggingLocation:NSPoint {.zero}
 var draggedImageLocation:NSPoint {.zero}
 var draggedImage:NSImage? {nil}
 var draggingSource:Any? {nil}
 var draggingSequenceNumber:Int {1}
 var draggingFormation:NSDraggingFormation = .default
 var animatesToDestination=false
 var numberOfValidItemsForDrop=0
 var springLoadingHighlight:NSSpringLoadingHighlight {.none}
 func slideDraggedImage(to:NSPoint){}
 override func namesOfPromisedFilesDropped(atDestination:URL)->[String]? {nil}
 func enumerateDraggingItems(options:NSDraggingItemEnumerationOptions,for:NSView?,classes:[AnyClass],searchOptions:[NSPasteboard.ReadingOptionKey:Any],using:(NSDraggingItem,Int,UnsafeMutablePointer<ObjCBool>)->Void){}
 func resetSpringLoading(){}
}
@main struct ChatImageDropTests {
 @MainActor static func main(){
  _=NSApplication.shared;NSApp.setActivationPolicy(.prohibited)
  let pb=NSPasteboard.withUniqueName();defer{pb.releaseGlobally()}
  let dir=URL(fileURLWithPath:FileManager.default.currentDirectoryPath).appendingPathComponent("build/chat-image-drops")
  try! FileManager.default.createDirectory(at:dir,withIntermediateDirectories:true)
  let bitmap=NSBitmapImageRep(bitmapDataPlanes:nil,pixelsWide:2,pixelsHigh:2,bitsPerSample:8,samplesPerPixel:4,hasAlpha:true,isPlanar:false,colorSpaceName:.deviceRGB,bytesPerRow:0,bitsPerPixel:0)!
  bitmap.setColor(.green,atX:0,y:0);let png=bitmap.representation(using:.png,properties:[:])!
  let urls=[dir.appendingPathComponent("first.png"),dir.appendingPathComponent("second.png")]
  for url in urls{try! png.write(to:url)}

  pb.writeObjects(urls as [NSURL]);let info=DropInfo(pb),editor=ChatTextView()
  var files:[URL]=[],images:[Data]=[]
  editor.onDropImages={files=$0;images=$1};editor.isRichText=false;editor.importsGraphics=false;editor.registerForDraggedTypes([.fileURL,.png,.tiff]);editor.string="保留这段草稿"
  precondition(editor.draggingEntered(info) == .copy);log("PASS native drag accepts two image URLs")
  let prepared=editor.prepareForDragOperation(info);log("prepareForDragOperation \(prepared)");precondition(prepared)
  precondition(editor.performDragOperation(info));precondition(files==urls && images.isEmpty);precondition(editor.string=="保留这段草稿");log("PASS native image drop preserves both attachments and draft")
  let table = dir.appendingPathComponent("observations.csv")
  try! Data("sample,value\nA,3".utf8).write(to:table)
  pb.clearContents();pb.writeObjects([table,urls[0]] as [NSURL])
  precondition(editor.draggingEntered(info) == .copy && editor.performDragOperation(info))
  precondition(files == [table,urls[0]] && images.isEmpty && editor.string=="保留这段草稿")
  log("PASS a CSV and image dropped together both reach the composer without replacing the draft")
  let named=dir.appendingPathComponent("同一 名字 #1.csv")
  try! Data("x\n1".utf8).write(to:named)
  pb.clearContents()
  // The legacy API translates NSFilenamesPboardType. NSPasteboardItem requires UTIs.
  pb.declareTypes([ImageClipboard.filenames,.string],owner:nil)
  precondition(pb.setPropertyList([named.path,table.path,named.path],forType:ImageClipboard.filenames))
  pb.setString(named.lastPathComponent,forType:.string)
  files=[]
  precondition(editor.readSelection(from:pb,type:.string))
  precondition(files.map(\.path)==[named.path,table.path] && editor.string=="保留这段草稿")
  let mixed=[named,table].map { url in
   let item=NSPasteboardItem()
   item.setString(url.lastPathComponent,forType:.string)
   item.setString(url.absoluteString,forType:.URL)
   item.setData(png,forType:.png)
   return item
  }
  pb.clearContents();pb.writeObjects(mixed);files=[]
  precondition(editor.pasteAttachments(pb) && files.map(\.path)==[named.path,table.path])
  pb.clearContents();pb.setString("observations.csv",forType:.string)
  precondition(!editor.pasteAttachments(pb))
  pb.clearContents();pb.setString("https://example.org/data.csv",forType:.URL)
  precondition(ImageClipboard.fileURLs(pb).isEmpty)
  log("PASS legacy Finder names, local URLs, thumbnails and ordinary text stay distinct")
  files=[];images=[]
  pb.clearContents();pb.declareTypes([.png],owner:nil);let bytes=try! Data(contentsOf:urls[0]);pb.setData(bytes,forType:.png)
  log("types \(pb.types ?? []) urls \(ImageClipboard.fileURLs(pb)) hasImage \(ImageClipboard.hasImage(pb)) bytes \(pb.data(forType:.png)?.count ?? -1)");let enter=editor.draggingEntered(info);log("enter \(enter.rawValue)");let prepare=editor.prepareForDragOperation(info);log("prepare \(prepare)");let performed=editor.performDragOperation(info);log("performed \(performed) files \(files.count) images \(images.count)");precondition(enter == .copy && prepare && performed && files.isEmpty && images==[bytes]);log("PASS bitmap drag enters image attachment callback")
 }
}
