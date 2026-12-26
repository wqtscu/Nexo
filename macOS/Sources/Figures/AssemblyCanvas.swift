import SwiftUI
import AppKit

struct AssemblyCanvas:NSViewRepresentable {
    var document:AssemblyDocument;var selected:UUID?;var snap:Bool;var panTool:Bool;var command:String;var commandID:Int
    var onSelect:(UUID?)->Void;var onCommit:(UUID,CGRect)->Void;var onResize:([UUID:CGRect])->Void;var onDrop:(String,CGPoint)->Void
    func makeNSView(context:Context)->AssemblyCanvasView {AssemblyCanvasView()}
    func updateNSView(_ view:AssemblyCanvasView,context:Context){
        view.onSelect=onSelect;view.onCommit=onCommit;view.onDrop=onDrop;view.onResize=onResize
        view.panTool=panTool;view.configure(document,selected:selected,snap:snap)
        if view.commandID != commandID {view.commandID=commandID;view.run(command)}
    }
}

// One stable native view owns transient pointer state. No model writes or image decoding during a gesture.
final class AssemblyCanvasView:NSView {
    var document:AssemblyDocument?;var selected:UUID?;var snap=true;var panTool=false {didSet{if oldValue != panTool{window?.invalidateCursorRects(for:self)}}};var commandID=0
    var onSelect:((UUID?)->Void)?;var onCommit:((UUID,CGRect)->Void)?;var onResize:(([UUID:CGRect])->Void)?;var onDrop:((String,CGPoint)->Void)?
    private(set) var scale:CGFloat=1;private(set) var origin=CGPoint.zero
    private(set) var commitCount=0;private(set) var imageDecodeCount=0
    private var fitMode=true;private var fitContentMode=true;private var pageSize=CGSize.zero;private var images:[String:NSImage]=[:]
    private var dragID:UUID?;private var start=CGPoint.zero;private var original=CGRect.zero;private var transient:CGRect?
    private var resizing=false;private var panning=false;private var panOrigin=CGPoint.zero;private var spaceDown=false
    private var guides:[CanvasGeometry.Guide]=[]
    private var scaleStart:AssemblyDocument?
    override var isFlipped:Bool{true};override var acceptsFirstResponder:Bool{true};override var isOpaque:Bool{true}
    override init(frame:NSRect){super.init(frame:frame);wantsLayer=true;layerContentsRedrawPolicy = .onSetNeedsDisplay;registerForDraggedTypes([.string]);setAccessibilityLabel(L("组图画布"))}
    required init?(coder:NSCoder){fatalError("init(coder:) has not been implemented")}
    func configure(_ d:AssemblyDocument,selected:UUID?,snap:Bool){
        guard dragID==nil && !panning && scaleStart==nil else{return}
        let initial=document==nil;document=d;self.selected=selected;self.snap=snap
        let wanted=Set(d.panels.map{$0.source.preview});images=images.filter{wanted.contains($0.key)}
        for path in wanted where images[path]==nil {if let image=PreviewImages.load(path,pixels:1000){images[path]=image;imageDecodeCount+=1}}
        let size=CGSize(width:d.width,height:d.height)
        pageSize=size;if initial {fitMode=true;fitContents()}else{needsDisplay=true}
    }
    override func setFrameSize(_ newSize:NSSize){let old=bounds.size;super.setFrameSize(newSize);guard newSize != old else{return};if fitMode {if fitContentMode{fitContents()}else{fitPage()}}else{origin.x+=(newSize.width-old.width)/2;origin.y+=(newSize.height-old.height)/2;needsDisplay=true}}
    func fitPage(){fitContentMode=false;guard pageSize.width>0,pageSize.height>0,bounds.width>0,bounds.height>0 else{return};scale=CanvasGeometry.fit(pageSize,in:bounds.size);origin=CGPoint(x:(bounds.width-pageSize.width*scale)/2,y:(bounds.height-pageSize.height*scale)/2);fitMode=true;needsDisplay=true}
    func fitContents(){
        fitContentMode=true;fitMode=true
        guard let d=document,!d.panels.isEmpty,bounds.width>40,bounds.height>40 else{fitPage();fitContentMode=true;return}
        let area=d.panels.dropFirst().reduce(d.panels[0].frame){$0.union($1.frame)}.insetBy(dx:-4,dy:-4)
        let usable=CGSize(width:bounds.width,height:max(41,bounds.height-44))
        scale=CanvasGeometry.fit(area.size,in:usable)
        origin=CGPoint(x:bounds.midX-area.midX*scale,y:usable.height/2-area.midY*scale);needsDisplay=true
    }
    private var targetIndices:[Int] {guard let d=document else{return []};if let selected,let i=d.panels.firstIndex(where:{$0.id==selected}){return [i]};return Array(d.panels.indices)}
    func zoom(_ factor:CGFloat,at point:CGPoint){
        guard dragID==nil,let d=document,!d.panels.isEmpty else{return}
        let frames=CanvasGeometry.scalePanels(d.panels.map{$0.frame},indices:targetIndices,factor:factor,minHeight:10+d.labelHeight)
        applyFrames(frames)
    }
    private func applyFrames(_ frames:[CGRect]){
        guard var d=document,frames != d.panels.map({$0.frame}) else{return}
        var edits:[UUID:CGRect]=[:];for i in d.panels.indices{if frames[i] != d.panels[i].frame {d.panels[i].frame=frames[i];edits[d.panels[i].id]=frames[i]}}
        d.containPanels();document=d;pageSize=CGSize(width:d.width,height:d.height);fitMode=false;if scaleStart==nil{commitCount+=1;onResize?(edits)};needsDisplay=true
    }
    func beginImageScale(){if scaleStart==nil{scaleStart=document}}
    func finishImageScale(cancel:Bool=false){guard let start=scaleStart else{return};scaleStart=nil;if cancel{document=start;pageSize=CGSize(width:start.width,height:start.height);needsDisplay=true;return};guard let d=document else{return};var edits:[UUID:CGRect]=[:];for p in d.panels{if start.panels.first(where:{$0.id==p.id})?.frame != p.frame{edits[p.id]=p.frame}};if !edits.isEmpty{commitCount+=1;onResize?(edits)}}
    func centerImages(){
        guard let d=document,let first=targetIndices.first else{return};let indexes=targetIndices
        let group=indexes.dropFirst().reduce(d.panels[first].frame){$0.union(d.panels[$1].frame)}
        let target=pagePoint(CGPoint(x:bounds.midX,y:(bounds.height-48)/2))
        let dx=max(-group.minX,min(400-group.maxX,target.x-group.midX)),dy=max(-group.minY,min(500-group.maxY,target.y-group.midY))
        var frames=d.panels.map{$0.frame};for i in indexes{frames[i]=frames[i].offsetBy(dx:dx,dy:dy)};applyFrames(frames)
    }
    func run(_ command:String){switch command{case "fit","content","center":centerImages();case "in":zoom(1.1,at:CGPoint(x:bounds.midX,y:bounds.midY));case "out":zoom(1/1.1,at:CGPoint(x:bounds.midX,y:bounds.midY));default:break}}
    func pagePoint(_ point:CGPoint)->CGPoint {CGPoint(x:(point.x-origin.x)/scale,y:(point.y-origin.y)/scale)}
    func screen(_ frame:CGRect)->CGRect {CGRect(x:origin.x+frame.minX*scale,y:origin.y+frame.minY*scale,width:frame.width*scale,height:frame.height*scale)}
    func frameFor(_ panel:AssemblyPanel)->CGRect {panel.id==dragID ? (transient ?? panel.frame):panel.frame}
    override func draw(_ dirtyRect:NSRect){
        NSColor.white.setFill();bounds.fill();guard let d=document else{return}
        let page=bounds
        NSGraphicsContext.saveGraphicsState();NSBezierPath(rect:page).addClip()
        if snap {
            let step:CGFloat=5;let grid=NSBezierPath();grid.lineWidth=0.5;NSColor.black.withAlphaComponent(0.055).setStroke()
            for x in stride(from:floor(pagePoint(.zero).x/step)*step,through:ceil(pagePoint(CGPoint(x:bounds.maxX,y:0)).x/step)*step,by:step){let px=origin.x+x*scale;grid.move(to:CGPoint(x:px,y:page.minY));grid.line(to:CGPoint(x:px,y:page.maxY))}
            for y in stride(from:floor(pagePoint(.zero).y/step)*step,through:ceil(pagePoint(CGPoint(x:0,y:bounds.maxY)).y/step)*step,by:step){let py=origin.y+y*scale;grid.move(to:CGPoint(x:page.minX,y:py));grid.line(to:CGPoint(x:page.maxX,y:py))};grid.stroke()
        }
        for (index,p) in d.panels.enumerated(){
            let r=screen(frameFor(p));NSColor.white.setFill();r.fill()
            if d.labels {let text=p.label ?? String(UnicodeScalar(97+index)!);let font=NSFont(name:"Arial-BoldMT",size:max(1,CGFloat((d.layout["label_pt"] as? NSNumber)?.doubleValue ?? 10)*25.4/72*scale)) ?? .boldSystemFont(ofSize:10);(text as NSString).draw(at:r.origin,withAttributes:[.font:font,.foregroundColor:NSColor.black])}
            let body=CGRect(x:r.minX,y:r.minY+d.labelHeight*scale,width:r.width,height:max(1,r.height-d.labelHeight*scale))
            if let image=images[p.source.preview]{let ratio=min(body.width/image.size.width,body.height/image.size.height);let size=CGSize(width:image.size.width*ratio,height:image.size.height*ratio);let target=CGRect(x:body.midX-size.width/2,y:body.midY-size.height/2,width:size.width,height:size.height);NSGraphicsContext.current?.imageInterpolation = .high;image.draw(in:target,from:.zero,operation:.sourceOver,fraction:1,respectFlipped:true,hints:nil)}
        }
        NSColor.controlAccentColor.withAlphaComponent(0.8).setStroke()
        for g in guides {let line=NSBezierPath();line.lineWidth=1;line.setLineDash([4,3],count:2,phase:0);if g.vertical{let x=origin.x+g.value*scale;line.move(to:CGPoint(x:x,y:page.minY));line.line(to:CGPoint(x:x,y:page.maxY))}else{let y=origin.y+g.value*scale;line.move(to:CGPoint(x:page.minX,y:y));line.line(to:CGPoint(x:page.maxX,y:y))};line.stroke()}
        NSGraphicsContext.restoreGraphicsState()
        if let p=d.panels.first(where:{$0.id==selected}){let r=screen(frameFor(p));NSColor.controlAccentColor.setStroke();let border=NSBezierPath(rect:r);border.lineWidth=1.5;border.stroke();NSColor.controlAccentColor.setFill();NSBezierPath(roundedRect:NSRect(x:r.maxX-5,y:r.maxY-5,width:10,height:10),xRadius:2,yRadius:2).fill()}
    }
    // Exposed internally so isolated component tests can exercise real gesture logic without OS automation.
    func begin(at point:CGPoint,pan:Bool=false){
        guard let d=document else{return};start=point
        if pan {panning=true;panOrigin=origin;fitMode=false;NSCursor.closedHand.set();return}
        if let p=d.panels.first(where:{$0.id==selected}),screen(p.frame).insetBy(dx:-7,dy:-7).contains(point),abs(point.x-screen(p.frame).maxX)<10,abs(point.y-screen(p.frame).maxY)<10 {dragID=p.id;original=p.frame;resizing=true;return}
        if let p=d.panels.reversed().first(where:{screen($0.frame).contains(point)}){selected=p.id;dragID=p.id;original=p.frame;resizing=false;onSelect?(p.id)}else{selected=nil;onSelect?(nil)};needsDisplay=true
    }
    func move(to point:CGPoint,bypass:Bool=false,proportional:Bool=false){
        if panning {origin=CGPoint(x:panOrigin.x+point.x-start.x,y:panOrigin.y+point.y-start.y);needsDisplay=true;return}
        guard let id=dragID,let d=document else{return};var f=original;let dx=(point.x-start.x)/scale,dy=(point.y-start.y)/scale
        if resizing {f.size.width=min(400-f.minX,max(10,f.width+dx));f.size.height=min(500-f.minY,max(10+d.labelHeight,f.height+dy));if proportional {let ratio=original.width/original.height;let h=max(10+d.labelHeight,10/ratio,min(f.width/ratio,f.height));f.size=CGSize(width:h*ratio,height:h)}}else{f.origin.x+=dx;f.origin.y+=dy}
        let result=CanvasGeometry.snap(f,others:d.panels.filter{$0.id != id}.map{$0.frame},page:CGSize(width:400,height:500),scale:scale,resize:resizing,enabled:snap && !bypass && !proportional,gap:CGFloat((d.layout["gap_mm"] as? NSNumber)?.doubleValue ?? 3),minHeight:10+d.labelHeight)
        transient=result.frame;guides=result.guides;needsDisplay=true
    }
    func finish(cancel:Bool=false){
        let id=dragID,value=transient;dragID=nil;transient=nil;guides=[];panning=false;NSCursor.arrow.set()
        if !cancel,let id,let value,value != original,let i=document?.panels.firstIndex(where:{$0.id==id}) {document?.panels[i].frame=value;document?.containPanels();fitMode=false;commitCount+=1;onCommit?(id,value)};needsDisplay=true
    }
    override func resetCursorRects(){addCursorRect(bounds,cursor:panTool ? .openHand:.arrow)}
    override func mouseDown(with event:NSEvent){window?.makeFirstResponder(self);begin(at:convert(event.locationInWindow,from:nil),pan:spaceDown || panTool)}
    override func mouseDragged(with event:NSEvent){move(to:convert(event.locationInWindow,from:nil),bypass:event.modifierFlags.contains(.option),proportional:event.modifierFlags.contains(.shift))}
    override func mouseUp(with event:NSEvent){finish()}
    override func otherMouseDown(with event:NSEvent){begin(at:convert(event.locationInWindow,from:nil),pan:true)}
    override func otherMouseDragged(with event:NSEvent){move(to:convert(event.locationInWindow,from:nil))}
    override func otherMouseUp(with event:NSEvent){finish()}
    override func scrollWheel(with event:NSEvent){guard dragID==nil else{return};if event.modifierFlags.contains(.command) || event.modifierFlags.contains(.control) || !event.hasPreciseScrollingDeltas {zoom(pow(1.08,event.scrollingDeltaY),at:convert(event.locationInWindow,from:nil))}else{origin.x-=event.scrollingDeltaX;origin.y-=event.scrollingDeltaY;fitMode=false;needsDisplay=true}}
    override func magnify(with event:NSEvent){if event.phase == .cancelled{finishImageScale(cancel:true);return};if event.phase == .ended{finishImageScale();return};if !event.phase.isEmpty{beginImageScale()};zoom(1+event.magnification,at:convert(event.locationInWindow,from:nil))}
    override func keyDown(with event:NSEvent){if event.keyCode==49{spaceDown=true;NSCursor.openHand.set()}else if event.keyCode==53{finish(cancel:true);finishImageScale(cancel:true)}else if event.charactersIgnoringModifiers=="0"{centerImages()}else{super.keyDown(with:event)}}
    override func keyUp(with event:NSEvent){if event.keyCode==49{spaceDown=false;NSCursor.arrow.set()}else{super.keyUp(with:event)}}
    override func resignFirstResponder()->Bool {spaceDown=false;finishImageScale(cancel:true);if dragID != nil || panning {finish(cancel:true)};return super.resignFirstResponder()}
    override func draggingEntered(_ sender:NSDraggingInfo)->NSDragOperation {guard let key=sender.draggingPasteboard.string(forType:.string),document?.sources.contains(where:{$0.id==key})==true else{return []};return .copy}
    override func performDragOperation(_ sender:NSDraggingInfo)->Bool {guard let key=sender.draggingPasteboard.string(forType:.string),document?.sources.contains(where:{$0.id==key})==true else{return false};onDrop?(key,pagePoint(convert(sender.draggingLocation,from:nil)));return true}
}
