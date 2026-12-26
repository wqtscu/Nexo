import SwiftUI

// Editing modes belong to the canvas. Selection context stays near the instruction.
struct FigureWorkspaceCanvas:View {
    @EnvironmentObject var m:WorkspaceModel
    var body:some View {
        HStack(spacing:8){
            if !m.readOnlyCanvas{CanvasToolPalette().padding(.leading,10)}
            VStack(spacing:4){
                InteractiveFigure().frame(maxWidth:.infinity,maxHeight:.infinity)
                    .accessibilityLabel(L("当前科研图表"))
                HStack{Spacer(minLength:0);CanvasZoomControls()}
                    .padding(.trailing,12).padding(.bottom,8)
            }
        }
    }
}

struct CanvasToolPalette:View {
    @EnvironmentObject var m:WorkspaceModel
    private let tools=[("point","cursorarrow","选择与框选","V"),
                       ("freehand","lasso","圈选","L"),
                       ("brush","paintbrush.pointed","划选","B")]
    var body:some View {
        VStack(spacing:3){
            ForEach(tools,id:\.0){t in tool(t.0,t.1,t.2,t.3)}
            Divider().frame(width:22).padding(.vertical,3)
            tool("pan","hand.draw","平移图片","H")
            tool("sketch","pencil.tip","随手画","P")
        }
        .padding(5).background(Ink.surface,in:RoundedRectangle(cornerRadius:13))
        .overlay(RoundedRectangle(cornerRadius:13).stroke(Ink.line.opacity(0.8),lineWidth:0.7))
        .shadow(color:.black.opacity(0.045),radius:7,y:2)
        .fixedSize().disabled(m.busy || m.navigating)
        .accessibilityElement(children:.contain).accessibilityLabel("画布工具")
    }
    private func tool(_ mode:String,_ icon:String,_ title:String,_ key:String)->some View {
        CanvasToolButton(icon:icon,title:title,key:key,selected:m.objectMode==mode){m.selectCanvasTool(mode)}
    }
}

private struct CanvasToolButton:View {
    var icon:String;var title:String;var key:String;var selected:Bool;var action:()->Void
    @State private var hovered=false
    var body:some View {
        Button(action:action){Image(systemName:icon).font(.system(size:14,weight:.medium))
            .frame(width:32,height:32).contentShape(RoundedRectangle(cornerRadius:8))
            .foregroundStyle(selected ? Ink.text:Ink.muted)
            .background(selected ? Ink.selected:hovered ? Ink.selected.opacity(0.5):Color.clear,in:RoundedRectangle(cornerRadius:8))}
        .buttonStyle(.plain).onHover{hovered=$0}
        .help(L(title)+" · "+key+"\n按住空格可临时平移；Esc 清除选择")
        .accessibilityLabel(L(title)).accessibilityValue(selected ? "已选中":"未选中")
        .accessibilityAddTraits(selected ? .isSelected:[])
    }
}

struct CanvasZoomControls:View {
    @EnvironmentObject var m:WorkspaceModel
    var body:some View {
        HStack(spacing:0){
            Button{m.zoomFigure(1/1.25)}label:{Image(systemName:"minus").frame(width:30,height:30)}
                .help("缩小图片 · −").accessibilityLabel("缩小图片").disabled(m.figureZoom<=0.25)
            Menu {
                Button("适合窗口 · 0"){m.fitFigure()}
                Divider()
                ForEach([25,50,100,200,400,800],id:\.self){percent in
                    Button("\(percent)%"){m.figureZoom=Double(percent)/100}
                }
            } label:{Text(String(format:"%.0f%%",m.figureZoom*100)).monospacedDigit().frame(minWidth:52,minHeight:30)}
                .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize()
                .accessibilityLabel("图片缩放比例").accessibilityValue(String(format:"%.0f%%",m.figureZoom*100))
                .help("相对适合窗口的比例；点击选择倍率")
            Button{m.zoomFigure(1.25)}label:{Image(systemName:"plus").frame(width:30,height:30)}
                .help("放大图片 · +").accessibilityLabel("放大图片").disabled(m.figureZoom>=8)
            Divider().frame(height:14).padding(.horizontal,3)
            Button{m.fitFigure()}label:{Image(systemName:"arrow.down.right.and.arrow.up.left").frame(width:30,height:30)}
                .help("适合窗口 · 0").accessibilityLabel("适合窗口")
        }
        .font(.system(size:11)).buttonStyle(.plain).foregroundStyle(Ink.muted)
        .padding(.horizontal,3).background(Ink.surface,in:RoundedRectangle(cornerRadius:10))
        .overlay(RoundedRectangle(cornerRadius:10).stroke(Ink.line.opacity(0.8),lineWidth:0.7))
        .fixedSize().disabled(m.navigating)
        .accessibilityElement(children:.contain).accessibilityLabel("画布缩放")
    }
}
