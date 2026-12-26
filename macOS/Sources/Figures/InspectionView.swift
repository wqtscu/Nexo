import SwiftUI

/// Readable, local evidence. Raw parameters and code live in project exports.
struct InspectionView:View {
    @EnvironmentObject var m:WorkspaceModel
    private var report:[String:Any]{m.inspection}
    var body:some View {
        ScrollView {
            VStack(alignment:.leading,spacing:22) {
                VStack(alignment:.leading,spacing:7){
                    Text(report.string("title")).font(.custom("Arial",size:23)).fontWeight(.semibold)
                    Text(report.string("subtitle")).font(.custom("Arial",size:12)).foregroundStyle(Ink.muted)
                }
                if !report.objects("badges").isEmpty {
                    HStack(spacing:24){ForEach(Array(report.objects("badges").enumerated()),id:\.offset){_,b in
                        VStack(alignment:.leading,spacing:4){Text(b.string("label")).foregroundStyle(Ink.muted).font(.custom("Arial",size:10));Text(b.string("value")).font(.custom("Arial",size:14)).fontWeight(.medium)}
                    }}
                }
                if m.panel=="解读",!m.interpretationAnswer.isEmpty {
                    VStack(alignment:.leading,spacing:8){Text(L("回答")).fontWeight(.semibold);Text(m.interpretationAnswer).textSelection(.enabled).lineSpacing(5)}.font(.custom("Arial",size:13))
                    Divider().overlay(Ink.line)
                }
                ForEach(Array(report.objects("sections").enumerated()),id:\.offset){_,section in
                    if section["collapsed"] as? Bool == true {
                        DisclosureGroup {InspectionSection(section:section).padding(.top,10)} label:{Text(section.string("title")).font(.custom("Arial",size:12)).foregroundStyle(Ink.muted)}.tint(Ink.muted)
                    }else{
                        VStack(alignment:.leading,spacing:12){Text(section.string("title")).font(.custom("Arial",size:14)).fontWeight(.semibold);InspectionSection(section:section)}
                    }
                }
                if let notes=report["notes"] as? [String],!notes.isEmpty {
                    DisclosureGroup {
                        VStack(alignment:.leading,spacing:8){ForEach(Array(notes.enumerated()),id:\.offset){_,note in Text(note).textSelection(.enabled).fixedSize(horizontal:false,vertical:true)}}.font(.custom("Arial",size:11)).foregroundStyle(Ink.muted).padding(.top,10)
                    } label:{Text(L("范围与注意事项")).font(.custom("Arial",size:12)).foregroundStyle(Ink.muted)}.tint(Ink.muted)
                }
                if let suggestions=report["suggestions"] as? [String],!suggestions.isEmpty {
                    VStack(alignment:.leading,spacing:8){
                        Text(L("继续探索")).font(.custom("Arial",size:11)).foregroundStyle(Ink.muted)
                        ForEach(suggestions,id:\.self){s in Button{m.draft=s;NotificationCenter.default.post(name:Notification.Name("VoltFigureFocusComposer"),object:nil)}label:{HStack(spacing:8){Image(systemName:"arrow.turn.down.right");Text(s).multilineTextAlignment(.leading)}}.buttonStyle(.plain).font(.custom("Arial",size:12)).foregroundStyle(Ink.text)}
                    }.padding(.top,2)
                }
                if !report.string("footer").isEmpty{Text(report.string("footer")).font(.custom("Arial",size:11)).foregroundStyle(Ink.muted)}
            }.frame(maxWidth:740,alignment:.leading).padding(24).frame(maxWidth:.infinity,alignment:.topLeading)
        }.background(Ink.canvas).id(m.panel+report.string("artifactID"))
    }
}

private struct InspectionSection:View {
    let section:[String:Any]
    var body:some View {
        VStack(alignment:.leading,spacing:10){
            if !section.string("text").isEmpty{Text(section.string("text")).textSelection(.enabled).fixedSize(horizontal:false,vertical:true).foregroundStyle(Ink.muted)}
            ForEach(Array(section.objects("rows").enumerated()),id:\.offset){_,row in
                HStack(alignment:.top,spacing:12){Text(row.string("label")).foregroundStyle(Ink.muted).frame(width:110,alignment:.leading);Text(row.string("value")).textSelection(.enabled).frame(maxWidth:.infinity,alignment:.leading)}
            }
            if let columns=section.object("table")["columns"] as? [String],let rows=section.object("table")["rows"] as? [[String]] {
                ScrollView(.horizontal){
                    VStack(alignment:.leading,spacing:0){
                        tableRow(columns,header:true)
                        ForEach(Array(rows.enumerated()),id:\.offset){_,r in Divider().overlay(Ink.line);tableRow(r,header:false)}
                    }.frame(minWidth:430)
                }
            }
        }.font(.custom("Arial",size:12)).foregroundStyle(Ink.text)
    }
    private func tableRow(_ cells:[String],header:Bool)->some View {
        HStack(alignment:.top,spacing:10){ForEach(Array(cells.enumerated()),id:\.offset){index,value in Text(value).textSelection(.enabled).font(.custom("Arial",size:header ? 10:11)).foregroundStyle(header ? Ink.muted:Ink.text).frame(width:index==0 ? 150:index==3 ? 130:65,alignment:.leading).fixedSize(horizontal:false,vertical:true)}}.padding(.vertical,9)
    }
}
