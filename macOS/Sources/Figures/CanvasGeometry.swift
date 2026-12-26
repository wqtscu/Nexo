import Foundation

// All document geometry is in millimetres. Pointer tolerance is in screen pixels.
enum CanvasGeometry {
    struct Guide:Equatable {var vertical:Bool;var value:CGFloat}
    struct Result {var frame:CGRect;var guides:[Guide]}
    static func fit(_ page:CGSize,in viewport:CGSize)->CGFloat {max(0.05,min((viewport.width-40)/page.width,(viewport.height-40)/page.height))}
    static func zoomOrigin(_ origin:CGPoint,anchor:CGPoint,oldScale:CGFloat,newScale:CGFloat)->CGPoint {
        CGPoint(x:anchor.x-(anchor.x-origin.x)*newScale/oldScale,y:anchor.y-(anchor.y-origin.y)*newScale/oldScale)
    }
    static func constrain(_ frame:CGRect,page:CGSize,minHeight:CGFloat)->CGRect {
        let w=min(page.width,max(10,frame.width)),h=min(page.height,max(minHeight,frame.height))
        return CGRect(x:min(max(0,frame.minX),page.width-w),y:min(max(0,frame.minY),page.height-h),width:w,height:h)
    }
    static func snap(_ proposed:CGRect,others:[CGRect],page:CGSize,scale:CGFloat,resize:Bool,enabled:Bool,gap:CGFloat=3,margin:CGFloat=4,minHeight:CGFloat=10)->Result {
        var f=constrain(proposed,page:page,minHeight:minHeight);guard enabled else{return Result(frame:f,guides:[])}
        let tolerance=min(3,6/max(0.05,scale));var guides:[Guide]=[]
        func align(_ low:CGFloat,_ size:CGFloat,_ limit:CGFloat,_ vertical:Bool)->CGFloat {
            var targets:[CGFloat]=[0,margin,limit/2,limit-margin,limit]
            for o in others {targets += vertical ? [o.minX,o.midX,o.maxX]:[o.minY,o.midY,o.maxY]}
            let anchors=resize ? [low+size]:[low,low+size/2,low+size]
            var best:CGFloat=tolerance+0.001,delta:CGFloat=0,guide:CGFloat?
            func candidate(_ d:CGFloat,_ target:CGFloat){if abs(d)<best {best=abs(d);delta=d;guide=target}}
            for a in anchors {for t in targets {candidate(t-a,t)}}
            if !resize {
                // Match gutters next to a neighbouring panel, or distribute between two neighbours.
                let aligned=others.filter{vertical ? min(f.maxY,$0.maxY)>max(f.minY,$0.minY):min(f.maxX,$0.maxX)>max(f.minX,$0.minX)}
                for o in aligned {let a=vertical ? o.minX:o.minY,b=vertical ? o.maxX:o.maxY;candidate(b+gap-low,b+gap);candidate(a-gap-(low+size),a-gap)}
                let before=aligned.map{vertical ? $0.maxX:$0.maxY}.filter{$0<=low+tolerance}.max()
                let after=aligned.map{vertical ? $0.minX:$0.minY}.filter{$0>=low+size-tolerance}.min()
                if let a=before,let b=after,b-a>=size {let t=(a+b-size)/2;candidate(t-low,t)}
            }
            if let guide,best<=tolerance {guides.append(Guide(vertical:vertical,value:guide));return delta}
            let value=resize ? low+size:low
            return value.rounded()-value // 1 mm grid; Option bypasses both grid and magnets.
        }
        let dx=align(f.minX,f.width,page.width,true),dy=align(f.minY,f.height,page.height,false)
        if resize {f.size.width=min(page.width-f.minX,max(10,f.width+dx));f.size.height=min(page.height-f.minY,max(minHeight,f.height+dy))}
        else {f.origin.x+=dx;f.origin.y+=dy}
        let bounded=constrain(f,page:page,minHeight:minHeight)
        if bounded != f {guides=[]}
        return Result(frame:bounded,guides:guides)
    }
    static func scalePanels(_ frames:[CGRect],indices:[Int],factor:CGFloat,minHeight:CGFloat)->[CGRect] {
        guard let first=indices.first,!frames.isEmpty else{return frames}
        let group=indices.dropFirst().reduce(frames[first]){$0.union(frames[$1])}
        let minimum=indices.reduce(CGFloat(0)){max($0,10/frames[$1].width,minHeight/frames[$1].height)}
        let maximum=min(400/group.width,500/group.height),amount=min(maximum,max(minimum,factor))
        var result=frames
        for i in indices {let f=frames[i];result[i]=CGRect(x:group.midX+(f.minX-group.midX)*amount,y:group.midY+(f.minY-group.midY)*amount,width:f.width*amount,height:f.height*amount)}
        let changed=indices.dropFirst().reduce(result[first]){$0.union(result[$1])}
        let dx=max(-changed.minX,min(0,400-changed.maxX)),dy=max(-changed.minY,min(0,500-changed.maxY))
        for i in indices {result[i]=result[i].offsetBy(dx:dx,dy:dy)}
        return result
    }

}
