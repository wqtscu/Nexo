import SwiftUI
import AppKit

struct DataPreviewView:View {
    @EnvironmentObject var m:WorkspaceModel
    private var columns:[String] {if let fields=m.preview["fields"] as? [String]{return fields};if let fields=m.preview["columns"] as? [String]{return fields};return m.preview.objects("columns").map{$0.string("name")}}
    private var rows:[[String:Any]] {let rows=m.preview.objects("preview");return rows.isEmpty ? m.preview.objects("rows"):rows}
    var body:some View {VStack(alignment:.leading,spacing:12){
        HStack{Text(L("数据预览")).font(.custom("Arial",size:16)).fontWeight(.semibold);Spacer();Menu(L("选择数据")){ForEach(m.datasets){entry in Button(entry.title){m.showData(entry)}}}}.padding(.horizontal,24).padding(.top,16)
        if let image=m.preview["image"] as? String {LocalImage(path:image).padding(20)}
        else if !columns.isEmpty {ScrollView([.horizontal,.vertical]){VStack(alignment:.leading,spacing:0){HStack(spacing:0){ForEach(columns,id:\.self){c in Text(c).fontWeight(.semibold).frame(width:150,alignment:.leading).padding(10).background(Ink.sidebar)}};ForEach(Array(rows.enumerated()),id:\.offset){i,row in HStack(spacing:0){ForEach(columns,id:\.self){c in Text(String(describing:row[c] ?? "—")).lineLimit(2).textSelection(.enabled).frame(width:150,alignment:.leading).padding(10)}}.background(i%2==0 ? Ink.surface:Ink.canvas)}}}.font(.custom("Arial",size:12))}
        else {ScrollView{Text(L("暂无可预览的数据，请选择一个文件。")).font(.custom("Arial",size:12)).textSelection(.enabled).frame(maxWidth:.infinity,alignment:.leading).padding(24)}}
        Text(L("原始测量值保持不变 · 预览最多 50 行")).font(.custom("Arial",size:10)).foregroundStyle(Ink.muted).padding(.horizontal,24).padding(.bottom,12)
    }.frame(maxWidth:.infinity,maxHeight:.infinity,alignment:.topLeading)}
}
struct GalleryView:View {
    @EnvironmentObject var m:WorkspaceModel
    @State private var category="科学图表"
    @State private var query=""
    @State private var request=""
    @State private var recommendations:[Entry]=[]
    @State private var recommendationNote=""
    @State private var recommendationError=""
    @State private var recommending=false
    var body:some View {VStack(alignment:.leading,spacing:0){
        HStack{VStack(alignment:.leading,spacing:5){Text(L("图形库")).font(.custom("Arial",size:23)).fontWeight(.medium);Text(L("选择一个起点，继续用对话完善它。")).font(.custom("Arial",size:11)).foregroundStyle(Ink.muted)};Spacer();SmallButton(icon:"xmark",title:"关闭图形库"){m.showingGallery=false}}.padding(25)
        HStack(spacing:10){TextField(L("描述想比较或展示的内容，让 AI 推荐图型…"),text:$request).textFieldStyle(.plain).onSubmit{recommend()};if recommending{ProgressView().controlSize(.small)};Button(L("推荐模板")){recommend()}.buttonStyle(StudioButton()).disabled(recommending || request.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty)}.padding(12).background(Ink.surface,in:RoundedRectangle(cornerRadius:12)).overlay(RoundedRectangle(cornerRadius:12).stroke(Ink.line)).padding(.horizontal,25).padding(.bottom,14)
        if !recommendationError.isEmpty{Text(recommendationError).foregroundStyle(.orange).font(.custom("Arial",size:11)).padding(.horizontal,25).padding(.bottom,10)}
        if !recommendations.isEmpty || !recommendationNote.isEmpty {VStack(alignment:.leading,spacing:8){ForEach(recommendations){item in Button{m.showingGallery=false;m.perform{if m.selectedID.isEmpty{m.apply(try await m.call("createSession"))};m.apply(try await m.call("applyTemplateRecommendation",["id":m.selectedID,"choice":item.id,"text":request]));m.panel="图表"}}label:{HStack(alignment:.top){VStack(alignment:.leading,spacing:5){Text(item.title).fontWeight(.medium);Text(item.raw.string("reason")).font(.custom("Arial",size:11)).foregroundStyle(Ink.muted).fixedSize(horizontal:false,vertical:true)};Spacer();Text(L(m.datasets.isEmpty ? "打开样例":"使用此方案")).font(.custom("Arial",size:11))}.padding(10).background(Ink.surface,in:RoundedRectangle(cornerRadius:8))}.buttonStyle(.plain)};if !recommendationNote.isEmpty{Text(recommendationNote).font(.custom("Arial",size:11)).foregroundStyle(Ink.muted)}}.padding(.horizontal,25).padding(.bottom,14)}
        HStack(spacing:8){ForEach(["科学图表","材料表征","期刊参考"],id:\.self){c in Button{category=c}label:{Text(L(c)).padding(.horizontal,13).padding(.vertical,8).background(category==c ? Ink.soft:Color.clear,in:RoundedRectangle(cornerRadius:5)).foregroundStyle(category==c ? Ink.accent:Ink.muted)}.buttonStyle(.plain)};Spacer();TextField(L("搜索图型"),text:$query).textFieldStyle(.roundedBorder).frame(width:160)}.padding(.horizontal,25).padding(.bottom,16)
        Divider()
        ScrollView{LazyVGrid(columns:[GridItem(.adaptive(minimum:200),spacing:14)],spacing:14){
            if category=="期刊参考" {ForEach(m.paperGallery.filter{query.isEmpty || $0.raw.string("journal").localizedCaseInsensitiveContains(query) || $0.raw.string("plotType").localizedCaseInsensitiveContains(query)}){entry in paperCard(entry)}}
            else {ForEach(m.gallery.filter{(category=="材料表征" ? $0.raw.string("category").contains("material") || ["xrd","micrograph"].contains($0.raw.string("plot_type")) : !["xrd","micrograph"].contains($0.raw.string("plot_type"))) && (query.isEmpty || $0.title.localizedCaseInsensitiveContains(query))}){entry in
                Button{m.example(entry)}label:{VStack(alignment:.leading,spacing:9){if let image=entry.raw["image"] as? String {LocalImage(path:image,maxPixels:600).frame(height:126).frame(maxWidth:.infinity).background(Color.white,in:RoundedRectangle(cornerRadius:6))};Text(L(entry.title)).font(.custom("Arial",size:13)).fontWeight(.medium);Text(L(entry.raw.string("description"))).font(.custom("Arial",size:11)).foregroundStyle(Ink.muted).lineLimit(2);Text(entry.raw.string("dataset_label")).font(.custom("Arial",size:10)).foregroundStyle(Ink.accent).lineLimit(1)}.padding(12).background(Ink.surface,in:RoundedRectangle(cornerRadius:7)).overlay(RoundedRectangle(cornerRadius:7).stroke(Ink.line))}.buttonStyle(.plain)
            }}
        }.padding(24)}
    }.background(Ink.sidebar).font(.custom("Arial",size:12)).foregroundStyle(Ink.text)}
    private func recommend(){guard !recommending else{return};guard m.hasKey else{recommendationError=L("请先在设置中配置 API Key");return};recommending=true;recommendationError="";Task{do{let r=try await m.call("recommendTemplates",["id":m.selectedID,"text":request]);recommendations=r.objects("recommendations").map{Entry(raw:$0)};recommendationNote=r.string("note")}catch{recommendationError=error.localizedDescription};recommending=false}}
    private func paperCard(_ entry:Entry)->some View {Button{m.example(entry,paper:true)}label:{VStack(alignment:.leading,spacing:9){if let image=entry.raw["image"] as? String{LocalImage(path:image,maxPixels:600).frame(height:126).frame(maxWidth:.infinity).background(Color.white,in:RoundedRectangle(cornerRadius:6))};Text(entry.raw.string("journal")+" · "+String(entry.raw.int("year"))).fontWeight(.medium);Text(entry.raw.string("figure")+" · "+entry.raw.string("plotType")).font(.custom("Arial",size:11)).foregroundStyle(Ink.muted);Text(L("独立重绘 · 文献风格参考")).font(.custom("Arial",size:10)).foregroundStyle(Ink.accent)}.padding(12).background(Ink.surface,in:RoundedRectangle(cornerRadius:7)).overlay(RoundedRectangle(cornerRadius:7).stroke(Ink.line))}.buttonStyle(.plain)}
}
