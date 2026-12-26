import SwiftUI

struct PaperCollectionMap: View {
    let nodes:[Entry]
    let edges:[[String:Any]]
    let selected:String
    var clusters:[[String:Any]] = []
    let onSelect:(String)->Void
    var onLink:(String,String)->Void = { _,_ in }
    @State private var hovered=""
    @State private var zoom=1.0
    @State private var pan=CGSize.zero
    @GestureState private var drag=CGSize.zero
    @GestureState private var pinch=1.0

    private func group(_ node:Entry)->Int { (node.raw["cluster"] as? Int) ?? (node.raw["component"] as? Int) ?? -1 }
    private func tint(_ id:Int)->Color {
        let palette:[Color]=[.teal,.indigo,.orange,.purple,.blue,.pink]
        return id<0 ? .secondary : palette[id % palette.count]
    }
    var body:some View {
        GeometryReader { area in
            let scale=min(6,max(0.8,zoom*pinch))
            let width=max(180,area.size.width)*scale, height=max(150,area.size.height)*scale
            plot(width:width,height:height)
                .position(x:area.size.width/2+pan.width+drag.width,y:area.size.height/2+pan.height+drag.height)
                .background(Ink.surface)
                .contentShape(Rectangle())
                .gesture(DragGesture(minimumDistance:5).updating($drag){value,state,_ in state=value.translation}
                    .onEnded {value in pan.width+=value.translation.width;pan.height+=value.translation.height})
                .simultaneousGesture(MagnifyGesture().updating($pinch){value,state,_ in state=value.magnification}
                    .onEnded{value in zoom=min(6,max(0.8,zoom*value.magnification))})
                .onChange(of:selected) {_,id in
                    guard let node=nodes.first(where:{$0.id==id}),let i=nodes.firstIndex(where:{$0.id==id}) else{return}
                    let location=point(node,i,width,height)
                    if abs(location.x-width/2+pan.width)>area.size.width*0.43 ||
                       abs(location.y-height/2+pan.height)>area.size.height*0.42 {
                        withAnimation(.easeOut(duration:0.18)) {
                            pan=CGSize(width:width/2-location.x,height:height/2-location.y)
                        }
                    }
                }
            .overlay(alignment:.bottomTrailing) {
                HStack(spacing:9) {
                    Button {withAnimation(.easeOut(duration:0.16)){zoom=max(0.8,zoom/1.35)}} label:{Image(systemName:"minus")}.disabled(zoom<=0.8).accessibilityLabel("缩小关系图")
                    Button {withAnimation(.easeOut(duration:0.18)){zoom=1;pan = .zero}} label:{Image(systemName:"arrow.down.right.and.arrow.up.left")}.accessibilityLabel("显示整个集合")
                    Button {withAnimation(.easeOut(duration:0.16)){zoom=min(6,zoom*1.35)}} label:{Image(systemName:"plus")}.disabled(zoom>=6).accessibilityLabel("放大关系图")
                }.buttonStyle(.plain).padding(9).background(.regularMaterial,in:Capsule()).padding(10)
            }
        }.clipShape(RoundedRectangle(cornerRadius:14)).overlay(RoundedRectangle(cornerRadius:14).strokeBorder(Ink.line.opacity(0.65)))
        .accessibilityIdentifier("literature.collection-map")
    }

    private func point(_ node:Entry,_ index:Int,_ width:CGFloat,_ height:CGFloat)->CGPoint {
        let theta=Double(index)*2.39996,r=0.37*sqrt((Double(index)+0.5)/Double(nodes.count))
        return CGPoint(x:34+node.raw.double("x",0.5+r*cos(theta))*(width-68),
                       y:40+node.raw.double("y",0.5+r*sin(theta))*(height-80))
    }

    private func plot(width:CGFloat,height:CGFloat)->some View {
        let center=hovered.isEmpty ? selected : hovered
        let points=Dictionary(uniqueKeysWithValues:nodes.enumerated().map{($1.id,point($1,$0,width,height))})
        let near=Set(edges.compactMap{e -> String? in
            let a=e.string("from"),b=e.string("to");return a==center ? b : b==center ? a:nil
        })
        let islands=Dictionary(grouping:nodes,by:group)
        let labels=Dictionary(uniqueKeysWithValues:clusters.map{($0.int("id"),$0.string("label"))})
        let ordered=nodes.sorted{a,b in
            func rank(_ n:Entry)->Int {n.id==center ? 100000 : (near.contains(n.id) ? 1000 : 0)+n.raw.int("degree")*4+n.raw.int("crossLinks")}
            return rank(a)==rank(b) ? a.id<b.id : rank(a)>rank(b)
        }
        let sizeFor:(Entry)->CGFloat={node in 12+min(18,sqrt(Double(node.raw.int("degree")))*4)}
        var captions:[String:CGRect]=[:]
        var used:[CGRect]=[]
        for node in ordered.prefix(min(nodes.count,Int(max(5,width*height/9500)))) {
            guard let pt=points[node.id], center.isEmpty || node.id==center || near.contains(node.id) else{continue}
            let length=min(145,max(65,CGFloat(node.title.count)*6.5))
            let x=min(max(pt.x-length/2,5),width-length-5)
            for y in [pt.y+sizeFor(node)/2+3,pt.y-sizeFor(node)/2-22] {
                let box=CGRect(x:x,y:y,width:length,height:20)
                if y>=2 && box.maxY<height-2 && !used.contains(where:{$0.intersects(box)}) {
                    captions[node.id]=box;used.append(box.insetBy(dx:-2,dy:-2));break
                }
            }
        }
        return ZStack(alignment:.topLeading) {
            Canvas { ctx,size in
                ctx.fill(Path(CGRect(origin:.zero,size:size)),with:.color(Ink.surface))
                for key in islands.keys.sorted() {
                    guard key>=0,let members=islands[key],members.count>1 else{continue}
                    var bounds=CGRect.null
                    for node in members {if let p=points[node.id] {bounds=bounds.union(CGRect(x:p.x,y:p.y,width:1,height:1))}}
                    bounds=bounds.insetBy(dx:-25,dy:-24)
                    let color=tint(key)
                    ctx.fill(Path(roundedRect:bounds,cornerRadius:26),with:.linearGradient(Gradient(colors:[color.opacity(0.13),color.opacity(0.025)]),startPoint:bounds.origin,endPoint:CGPoint(x:bounds.maxX,y:bounds.maxY)))
                    if let label=labels[key],!label.isEmpty,bounds.width>125,bounds.height>78 {
                        ctx.draw(Text(label).font(.system(size:10,weight:.semibold)).foregroundStyle(color),
                                 at:CGPoint(x:bounds.minX+8,y:bounds.minY+1),anchor:.bottomLeading)
                    }
                }
                for edge in edges {
                    let f=edge.string("from"),t=edge.string("to")
                    guard let a=points[f],let b=points[t] else{continue}
                    let k=edge.string("kind"),lit=f==center || t==center
                    let color:Color=k=="direct" ? Ink.accent : k=="shared" ? .teal : Ink.muted
                    let opacity=lit ? 1 : (k=="content" ? 0.40 : 0.71)
                    let control=curve(a,b,kind:k)
                    var path=Path();path.move(to:a);path.addQuadCurve(to:b,control:control)
                    ctx.stroke(path,with:.color(color.opacity(opacity)),style:StrokeStyle(lineWidth:lit ? 2.5 : k=="direct" ? 1.7:1,lineCap:.round,dash:k=="direct" ? [] : k=="shared" ? [5,3]:[1,4]))
                    if k=="direct" {
                        let u:CGFloat=0.74,v=1-u,dx=v*(control.x-a.x)+u*(b.x-control.x),dy=v*(control.y-a.y)+u*(b.y-control.y)
                        let x=v*v*a.x+2*v*u*control.x+u*u*b.x,y=v*v*a.y+2*v*u*control.y+u*u*b.y,theta=atan2(dy,dx)
                        var head=Path();head.move(to:.init(x:x-7*cos(theta-0.45),y:y-7*sin(theta-0.45)))
                        head.addLine(to:.init(x:x,y:y));head.addLine(to:.init(x:x-7*cos(theta+0.45),y:y-7*sin(theta+0.45)))
                        ctx.stroke(head,with:.color(color.opacity(opacity)),lineWidth:1.7)
                    }
                }
            }.contentShape(Rectangle()).gesture(SpatialTapGesture().onEnded { tap in
                if let link=link(at:tap.location,points:points) {onLink(link.0,link.1)}
                else if !selected.isEmpty { onSelect(selected) }
            })
            ForEach(nodes) { node in
                if let pt=points[node.id] {
                    let size=sizeFor(node), color=tint(group(node)), active=center==node.id
                    let muted = !center.isEmpty && !active && !near.contains(node.id)
                    Button {onSelect(node.id)} label:{
                        Circle().fill(group(node)<0 ? Ink.surface : color).overlay(Circle().strokeBorder(group(node)<0 ? Ink.muted : Ink.surface,lineWidth:2))
                            .overlay {if active || node.raw.int("crossLinks")>0 {Circle().stroke(color.opacity(active ? 1:0.65),lineWidth:active ? 2.3:1).padding(-3)}}
                            .frame(width:size,height:size).frame(width:max(28,size+8),height:max(28,size+8)).contentShape(Circle())
                    }.buttonStyle(.plain).position(pt).id(node.id).opacity(muted ? 0.82:1)
                        .onHover{inside in if inside {hovered=node.id} else if hovered==node.id {hovered=""}}
                        .accessibilityLabel(node.title).help(node.title).accessibilityIdentifier("literature.paper."+node.id)
                    if let box=captions[node.id] {
                        Text(node.title).font(.system(size:10,weight:active ? .semibold:.medium)).lineLimit(1)
                            .padding(.horizontal,5).padding(.vertical,2).background(Ink.surface.opacity(0.92),in:Capsule())
                            .frame(width:box.width).position(x:box.midX,y:box.midY).allowsHitTesting(false).accessibilityHidden(true)
                    }
                }
            }
        }.frame(width:width,height:height)
    }

    private func curve(_ a:CGPoint,_ b:CGPoint,kind:String)->CGPoint {
        let bend:CGFloat=kind=="direct" ? 0.045 : kind=="shared" ? -0.06:0
        return CGPoint(x:(a.x+b.x)/2-(b.y-a.y)*bend,y:(a.y+b.y)/2+(b.x-a.x)*bend)
    }

    private func link(at location:CGPoint,points:[String:CGPoint])->(String,String)? {
        var closest: (String,String)?
        var distance: CGFloat=8
        for edge in edges {
            let from=edge.string("from"),to=edge.string("to")
            guard let a=points[from],let b=points[to] else{continue}
            let control=curve(a,b,kind:edge.string("kind"))
            var previous=a
            for step in 1...14 {
                let t=CGFloat(step)/14,u=1-t
                let point=CGPoint(x:u*u*a.x+2*u*t*control.x+t*t*b.x,y:u*u*a.y+2*u*t*control.y+t*t*b.y)
                let dx=point.x-previous.x,dy=point.y-previous.y
                let fraction=min(1,max(0,((location.x-previous.x)*dx+(location.y-previous.y)*dy)/max(1,dx*dx+dy*dy)))
                let d=hypot(location.x-previous.x-fraction*dx,location.y-previous.y-fraction*dy)
                if d<distance {distance=d;closest=(from,to)}
                previous=point
            }
        }
        return closest
    }
}
