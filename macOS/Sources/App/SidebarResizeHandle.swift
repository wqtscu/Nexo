import SwiftUI
import AppKit

enum SidebarSizing {
    static let preferenceKey="workspaceSidebarWidth"
    static let defaultWidth=260.0
    static let dividerWidth:CGFloat=10
    static func width(_ preferred:Double,in available:CGFloat)->CGFloat {
        let value=preferred.isFinite ? preferred:defaultWidth
        return min(max(220,CGFloat(value)),min(440,max(220,available-560)))
    }
}

struct SidebarResizeHandle:NSViewRepresentable {
    enum Edge {
        case sidebar, paperPreview

        var defaultWidth:Double {self == .sidebar ? SidebarSizing.defaultWidth : 420}
        var label:String {self == .sidebar ? "调整侧边栏宽度" : "调整文献阅读区宽度"}

        func width(_ preferred:Double,in available:CGFloat)->CGFloat {
            if self == .sidebar {return SidebarSizing.width(preferred,in:available)}
            let value=preferred.isFinite ? preferred:defaultWidth
            return min(max(300,CGFloat(value)),max(300,available-SidebarSizing.dividerWidth-300))
        }
    }

    @Binding var width:Double
    let availableWidth:CGFloat
    var edge:Edge = .sidebar
    func makeNSView(context:Context)->SidebarDividerView {SidebarDividerView()}
    func updateNSView(_ view:SidebarDividerView,context:Context){
        view.edge=edge
        view.width=Double(edge.width(width,in:availableWidth))
        view.availableWidth=availableWidth
        view.onResize={width=$0}
    }
}

final class SidebarDividerView:NSView {
    var width=SidebarSizing.defaultWidth
    var availableWidth:CGFloat=1100
    var onResize:((Double)->Void)?
    var edge:SidebarResizeHandle.Edge = .sidebar
    private var startX:CGFloat=0
    private var startWidth=SidebarSizing.defaultWidth
    private var tracking:NSTrackingArea?
    private var hovered=false {didSet {needsDisplay=true}}
    private var dragging=false {didSet {needsDisplay=true}}

    override init(frame:NSRect){super.init(frame:frame);setAccessibilityElement(true);setAccessibilityRole(.splitter)}
    override func accessibilityLabel()->String?{L(edge.label)}
    override func accessibilityHelp()->String?{L("左右拖动调整宽度；双击恢复默认。")}
    required init?(coder:NSCoder){fatalError("init(coder:) has not been implemented")}
    override func resetCursorRects(){super.resetCursorRects();addCursorRect(visibleRect,cursor:.resizeLeftRight)}
    override func updateTrackingAreas(){
        super.updateTrackingAreas()
        if let tracking {removeTrackingArea(tracking)}
        let tracking=NSTrackingArea(rect:.zero,options:[.inVisibleRect,.activeInActiveApp,.mouseEnteredAndExited,.cursorUpdate],owner:self)
        addTrackingArea(tracking)
        self.tracking=tracking
        window?.invalidateCursorRects(for:self)
    }
    override func mouseEntered(with event:NSEvent){hovered=true;NSCursor.resizeLeftRight.set()}
    override func mouseExited(with event:NSEvent){hovered=false}
    override func cursorUpdate(with event:NSEvent){NSCursor.resizeLeftRight.set()}
    override func viewDidChangeEffectiveAppearance(){super.viewDidChangeEffectiveAppearance();needsDisplay=true}
    override func draw(_ dirtyRect:NSRect){
        NSColor.separatorColor.setFill()
        NSRect(x:bounds.midX-0.5,y:0,width:1,height:bounds.height).fill()
        if hovered || dragging {
            NSColor.controlAccentColor.setFill()
            let grip=NSRect(x:bounds.midX-1.5,y:bounds.midY-17,width:3,height:34)
            NSBezierPath(roundedRect:grip,xRadius:1.5,yRadius:1.5).fill()
        }
    }
    override func mouseDown(with event:NSEvent){
        if event.clickCount==2{resize(to:edge.defaultWidth);return}
        dragging=true
        startX=event.locationInWindow.x;startWidth=width
    }
    override func mouseDragged(with event:NSEvent){
        guard dragging else{return}
        let delta=Double(event.locationInWindow.x-startX)
        resize(to:startWidth+(edge == .sidebar ? delta : -delta))
    }
    override func mouseUp(with event:NSEvent){
        dragging=false
        hovered=bounds.contains(convert(event.locationInWindow,from:nil))
    }
    func resize(to value:Double){width=Double(edge.width(value,in:availableWidth));onResize?(width)}
    override func accessibilityValue()->Any?{Int(width)}
    override func accessibilityPerformIncrement()->Bool{resize(to:width+20);return true}
    override func accessibilityPerformDecrement()->Bool{resize(to:width-20);return true}
}
