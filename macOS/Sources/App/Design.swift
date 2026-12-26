import SwiftUI
import AppKit

private struct WorkspaceSizeKey: EnvironmentKey {
    static let defaultValue = CGSize(width:1000,height:720)
}

extension EnvironmentValues {
    var workspaceSize: CGSize {
        get { self[WorkspaceSizeKey.self] }
        set { self[WorkspaceSizeKey.self] = newValue }
    }
}

private func nativeColor(_ value:String)->NSColor {
    let x=UInt32(value.replacingOccurrences(of:"#",with:""),radix:16) ?? 0
    return NSColor(srgbRed:CGFloat((x>>16)&255)/255,green:CGFloat((x>>8)&255)/255,blue:CGFloat(x&255)/255,alpha:1)
}
enum Ink {
    static let shared:[String:Any] = {
        // UI assets belong in the bundle so initial window layout never waits on a data-folder read.
        guard let url=Bundle.main.url(forResource:"design-tokens",withExtension:"json"),let data=try? Data(contentsOf:url),let json=try? JSONSerialization.jsonObject(with:data) as? [String:Any] else{return [:]}
        return json["colors"] as? [String:Any] ?? [:]
    }()
    static func tone(_ name:String,_ light:String,_ dark:String)->Color {
        let day=shared[name] as? String ?? light
        return Color(nsColor:NSColor(name:nil){a in nativeColor(a.bestMatch(from:[.aqua,.darkAqua]) == .darkAqua ? dark:day)})
    }
    static let canvas=tone("canvas","FFFFFF","161719"),sidebar=tone("sidebar","F7F8FA","1D1E20"),surface=tone("surface","FFFFFF","212326"),text=tone("text","22252A","E8E8E8"),muted=tone("muted","646A73","A6AAB0"),line=tone("border","DFE2E7","34373A"),accent=tone("accent","2E67C1","77A9F0"),soft=tone("accentSoft","EAF1FB","29374B"),selected=tone("selection","E8EBF0","2D3034"),composer=tone("composer","F3F4F6","303030"),chrome=tone("chrome","F3F3F3","303133")
    static let rail=Color(nsColor:nativeColor("373737")),railMuted=Color(nsColor:nativeColor("A0A0A0"))
}
struct PlotMark:View {
    private static let mark=Bundle.main.url(forResource:"BrandMark",withExtension:"pdf").flatMap{NSImage(contentsOf:$0)}
    var body:some View {
        Group{if let image=Self.mark{Image(nsImage:image).resizable().interpolation(.high).scaledToFit()}else{Image(systemName:"waveform.path")}}.accessibilityLabel("Nexo（内索）")
    }
}
struct NexoTitle:View {
    let title:String
    init(_ title:String){self.title=title}
    var body:some View {
        HStack(spacing:8){
            PlotMark().frame(width:25,height:25).accessibilityHidden(true)
            Text(title).font(.system(size:16,weight:.semibold)).lineLimit(1)
        }.fixedSize(horizontal:true,vertical:false)
    }
}
extension View {
    func workspaceSidebarRow(selected:Bool) -> some View {
        frame(maxWidth:.infinity,alignment:.leading).padding(10)
            .background(selected ? Ink.selected : Color.clear,in:RoundedRectangle(cornerRadius:8))
            .contentShape(Rectangle())
    }
}
struct SmallButton:View {
    var icon:String;var title:String;var selected=false;var action:()->Void
    @State private var hovered=false
    var body:some View {Button(action:action){Image(systemName:icon).font(.system(size:13,weight:.medium)).frame(width:30,height:30).foregroundStyle(selected ? Ink.accent:Ink.muted).background(selected ? Ink.soft:hovered ? Ink.selected:Color.clear,in:RoundedRectangle(cornerRadius:8,style:.continuous)).contentShape(Rectangle())}.buttonStyle(.plain).overlay{if selected{RoundedRectangle(cornerRadius:8).stroke(Ink.accent,lineWidth:1.5).allowsHitTesting(false)}}.onHover{hovered=$0}.help(L(title)).accessibilityLabel(L(title)).accessibilityAddTraits(selected ? .isSelected:[])}
}
struct StudioButton:ButtonStyle {
    @Environment(\.isEnabled) private var isEnabled
    var primary=false
    func makeBody(configuration:Configuration)->some View {configuration.label.lineLimit(1).fixedSize(horizontal:true,vertical:false).font(.system(size:12,weight:.medium)).padding(.horizontal,12).frame(height:31).foregroundStyle(primary ? Color.white:Ink.text).background(primary ? Color(red:0.15,green:0.37,blue:0.76):Ink.surface,in:RoundedRectangle(cornerRadius:8,style:.continuous)).overlay(RoundedRectangle(cornerRadius:8,style:.continuous).stroke(primary ? Color.clear:Ink.line)).opacity(isEnabled ? (configuration.isPressed ? 0.72:1):0.42)}
}

struct NexoNavigationStyle: ButtonStyle {
    var active=false
    func makeBody(configuration:Configuration)->some View {
        Row(content:configuration.label,active:active,pressed:configuration.isPressed)
    }
    private struct Row<Content:View>:View {
        let content:Content
        let active:Bool
        let pressed:Bool
        @State private var hovering=false
        @Environment(\.isEnabled) private var enabled
        @Environment(\.accessibilityReduceMotion) private var reduceMotion
        var body:some View {
            content
                .foregroundStyle(active ? Ink.text:Ink.text.opacity(0.91))
                .background(Ink.selected.opacity(pressed || active ? 1 : (hovering ? 0.60:0)),
                            in:RoundedRectangle(cornerRadius:9,style:.continuous))
                .opacity(enabled ? 1:0.48)
                .onHover{hovering=$0}
                .animation(reduceMotion ? nil:.easeOut(duration:0.10),value:hovering)
        }
    }
}
