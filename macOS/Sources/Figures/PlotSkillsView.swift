import SwiftUI
import AppKit

final class ExportAccessory:NSView {
    let project=NSButton(checkboxWithTitle:"附带数据、元数据与对应绘图代码（独立文件夹）",target:nil,action:nil)
    var choices:[String:NSButton]=[:]
    var formats:[String]{["png","svg","pdf","pptx"].filter{choices[$0]?.state == .on}}
    init(defaults:[String],supported:[String],project include:Bool){
        super.init(frame:NSRect(x:0,y:0,width:500,height:105))
        let title=NSTextField(labelWithString:"保存选项");title.frame=NSRect(x:0,y:80,width:480,height:20);addSubview(title)
        for (i,item) in [("png","PNG"),("svg","SVG 矢量"),("pdf","PDF"),("pptx","PPTX 可编辑")].enumerated(){let b=NSButton(checkboxWithTitle:item.1,target:self,action:#selector(changed(_:)));b.frame=NSRect(x:i*123,y:49,width:123,height:24);b.state=defaults.contains(item.0) ? .on:.off;b.isEnabled=supported.contains(item.0);if !b.isEnabled{b.state = .off;b.toolTip="此图类型暂不支持此格式"};choices[item.0]=b;addSubview(b)}
        project.frame=NSRect(x:0,y:14,width:500,height:24);project.state=include ? .on:.off;addSubview(project)
    }
    @objc func changed(_ button:NSButton){if formats.isEmpty {button.state = .on}}
    required init?(coder:NSCoder){fatalError()}
}

struct PlotSkillsView:View {
    @EnvironmentObject var m:WorkspaceModel
    @Environment(\.dismiss) var dismiss
    @State private var catalog:[String:Any]=[:]
    @State private var draft:[String:Any]?
    @State private var name=""
    @State private var summary=""
    @State private var steps=""
    @State private var remember=false
    @State private var working=false
    @State private var issue=""
    @State private var notice=""
    var body:some View {VStack(alignment:.leading,spacing:16){
        HStack{Label("绘图 Skills",systemImage:"sparkles").font(.custom("Arial",size:19));Spacer();Button(L("完成")){dismiss()}}
        Text("新图的风格和可复用的数据处理会自动记录。说「就这样」或导出单张图可定稿。").foregroundStyle(Ink.muted)
        if var item=draft {
            TextField("Skill 名称",text:$name).textFieldStyle(.roundedBorder)
            TextField("适用场景",text:$summary).textFieldStyle(.roundedBorder)
            Text((item["appliesTo"] as? [String] ?? []).joined(separator:" · ")).font(.caption).foregroundStyle(Ink.muted)
            Text(L("方法（每行一条，可修改）")).fontWeight(.medium)
            TextEditor(text:$steps).font(.custom("Arial",size:12)).frame(height:160).padding(6).overlay(RoundedRectangle(cornerRadius:8).stroke(Ink.line))
            if !item.objects("preferences").isEmpty {
                Toggle(L("同时记住这些长期偏好"),isOn:$remember)
                ForEach(Array(item.objects("preferences").enumerated()),id:\.offset){_,p in Text((["font_pt":"字号","font_family":"字体","line_pt":"线宽","marker":"点标记","marker_pt":"点大小","palette_colors":"配色","legend_font_pt":"图例字号","grid":"网格","show_top":"上边框","show_right":"右边框","grid_alpha":"网格透明度"][p.string("key")] ?? p.string("key"))+" · “"+p.string("quote")+"”").font(.caption).foregroundStyle(Ink.muted)}
            }
            HStack{Button(L("返回")){draft=nil};Spacer();Button(L("保存 Skill")){item["name"]=name;item["description"]=summary;item["steps"]=steps.split(separator:"\n").map(String.init);task{let result=try await m.call("savePlotSkill",["id":m.selectedID,"draftId":item.string("draftId"),"skillId":item.string("id"),"skill":item,"rememberPreferences":remember]);m.apply(result.object("session"));draft=nil;try await load()}}.buttonStyle(StudioButton(primary:true))}
        } else {
            HStack{
                Button("记住当前图风格"){task{let item=try await m.call("rememberFigureStyle",["id":m.selectedID]);notice="已设为"+item.string("label")+"的默认风格";try await load()}}.buttonStyle(StudioButton(primary:true)).disabled(m.artifact.isEmpty)
                Button("记住数据读法和处理"){task{let item=try await m.call("rememberDataWorkflow",["id":m.selectedID]);notice=item["hasProcessing"] as? Bool == true ? "已记住读取和处理方式":"已记住读取方式";try await load()}}.buttonStyle(StudioButton()).disabled(m.datasets.isEmpty)
                Button("整理 Skill"){task{edit(try await m.call("draftPlotSkill",["id":m.selectedID]))}}.buttonStyle(StudioButton()).disabled(m.artifact.isEmpty)
            }
            ScrollView{VStack(alignment:.leading,spacing:12){ForEach(catalog.objects("items").map{Entry(raw:$0)}){entry in
                VStack(alignment:.leading,spacing:7){HStack{Text(entry.raw.string("name")).fontWeight(.semibold);Spacer();Button(L("使用")){task{m.apply(try await m.call("activatePlotSkill",["id":m.selectedID,"skillId":entry.id]));dismiss()}};Menu{Button(L("编辑")){edit(entry.raw)};Button(L("删除"),role:.destructive){task{_ = try await m.call("deletePlotSkill",["skillId":entry.id]);try await load()}}}label:{Image(systemName:"ellipsis")}.menuStyle(.borderlessButton).frame(width:24)};Text(entry.raw.string("description")).foregroundStyle(Ink.muted)}.padding(13).background(Ink.canvas,in:RoundedRectangle(cornerRadius:12))
            };if catalog.objects("items").isEmpty {Text(L("还没有 Skill。调整一张满意的图后，在这里整理保存。")).foregroundStyle(Ink.muted).padding(.vertical,20)}
            if !catalog.objects("preferences").isEmpty {Divider();Text(L("已记住的偏好")).fontWeight(.medium);ForEach(Array(catalog.objects("preferences").enumerated()),id:\.offset){_,p in HStack{Text(p.string("quote")).lineLimit(2);Spacer();Button(L("忘记")){task{_ = try await m.call("forgetPlotPreference",["key":p.string("key")]);try await load()}}}}}
            if !catalog.objects("styleMemories").isEmpty {
                Divider();Text("自动复用的图型风格").fontWeight(.medium)
                ForEach(catalog.objects("styleMemories").map{Entry(raw:$0.merging(["id":$0.string("kind")]){old,_ in old})}){entry in
                    HStack{Text(entry.raw.string("label"));Text(entry.raw.string("sourceTitle")).foregroundStyle(Ink.muted).lineLimit(1)
                        if entry.raw.string("state")=="draft"{Text("待定稿").foregroundStyle(Ink.muted)};Spacer()
                        Button("忘记"){task{_ = try await m.call("forgetFigureStyle",["kind":entry.id]);try await load()}}}
                }
            }
            if !catalog.objects("dataMemories").isEmpty {
                Divider();Text("数据读取和处理记忆").fontWeight(.medium)
                ForEach(catalog.objects("dataMemories").map{Entry(raw:$0)}){entry in
                    HStack{Text(entry.raw.string("name")).lineLimit(1);Text(entry.raw["hasProcessing"] as? Bool == true ? "读取和处理":"读取").foregroundStyle(Ink.muted)
                        if entry.raw.string("state")=="draft"{Text("待定稿").foregroundStyle(Ink.muted)};Spacer()
                        Button("忘记"){task{_ = try await m.call("forgetDataWorkflow",["memoryId":entry.id]);try await load()}}}
                }
            }
            }}.frame(maxHeight:.infinity)
        }
        if working{ProgressView().controlSize(.small)};if !issue.isEmpty {Text(issue).font(.caption).foregroundStyle(.red)}
        if !notice.isEmpty {Text(notice).font(.caption).foregroundStyle(Ink.muted)}
    }.padding(22).frame(maxWidth:560,maxHeight:.infinity,alignment:.topLeading).background(Ink.surface).foregroundStyle(Ink.text).font(.custom("Arial",size:12)).disabled(working).task{do{try await load();if let pending=m.pendingSkillDraft{edit(pending);m.pendingSkillDraft=nil}}catch{issue=error.localizedDescription}}}
    func edit(_ item:[String:Any]){draft=item;name=item.string("name");summary=item.string("description");steps=(item["steps"] as? [String] ?? []).joined(separator:"\n");remember=false}
    func load()async throws{catalog=try await m.call("plotSkills");m.plotSkills=catalog.objects("items")}
    func task(_ body:@escaping () async throws->Void){working=true;issue="";notice="";Task{do{try await body()}catch{issue=error.localizedDescription};working=false}}
}

extension WorkspaceModel {
    func purgeTrash(_ ids:[String]){guard !ids.isEmpty else{return};let alert=NSAlert();alert.messageText="永久删除 \(ids.count) 个已删除聊天？";alert.informativeText="无法恢复。仅清理这些聊天独占的应用副本，原始数据和其他聊天仍在使用的文件保留。";alert.addButton(withTitle:"永久删除");alert.addButton(withTitle:"取消");guard alert.runModal() == .alertFirstButtonReturn else{return};perform{let r=try await self.call("purgeTrash",["ids":ids,"confirmed":true]);try await self.reload();if let failures=r["failures"] as? [String],!failures.isEmpty{self.error="部分文件尚未清理："+failures.joined(separator:"；")}}}
}
