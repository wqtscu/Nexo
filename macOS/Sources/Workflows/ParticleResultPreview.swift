import SwiftUI
import ImageIO

/// Original pixel coordinates and physical units from a verified local run.
struct ParticleMeasurement {
    struct Particle {
        let x: Double, y: Double, diameter: Double
    }
    let image: CGImage
    let width: Double, height: Double, scale: Double, median: Double
    let particles: [Particle]
    let counts: [Int]
    let step: Double
    let lowerBound: Double

    // Use the same clamped bin for drawing, brushing and accessible selection.
    func bin(for diameter: Double) -> Int {
        min(counts.count-1,max(0,Int((diameter-lowerBound)/step)))
    }

    struct Invalid: LocalizedError {
        var errorDescription: String? { L("颗粒预览数据不完整") }
    }

    init(raw: [String:Any]) throws {
        func number(_ row: [String:Any], _ key: String) throws -> Double {
            guard let value = row[key] as? NSNumber, CFGetTypeID(value) != CFBooleanGetTypeID(),
                  value.doubleValue.isFinite else {throw Invalid()}
            return value.doubleValue
        }
        let w = try number(raw,"width"), h = try number(raw,"height")
        let nm = try number(raw,"nm_per_px"), d50 = try number(raw,"d50_nm")
        let n = try number(raw,"count")
        guard w > 0, h > 0, nm > 0, d50 > 0,
              let rows = raw["particles"] as? [[String:Any]], !rows.isEmpty,
              n == Double(rows.count), rows.count <= 100_000 else { throw Invalid() }
        let points = try rows.map { row in
            let x = try number(row,"x_px"), y = try number(row,"y_px"), d = try number(row,"diameter_nm")
            guard x >= 0, x < w, y >= 0, y < h, d > 0, d/nm <= 2 * hypot(w,h) else {throw Invalid()}
            return Particle(x:x,y:y,diameter:d)
        }
        guard let base64 = raw["image"] as? String, let bytes = Data(base64Encoded:base64),
              let source = CGImageSourceCreateWithData(bytes as CFData,nil),
              let info = CGImageSourceCopyPropertiesAtIndex(source,0,nil) as? [CFString:Any],
              info[kCGImagePropertyPixelWidth] as? Double == w,
              info[kCGImagePropertyPixelHeight] as? Double == h else {throw Invalid()}
        let options: [CFString:Any] = [kCGImageSourceCreateThumbnailFromImageAlways:true,
                                      kCGImageSourceThumbnailMaxPixelSize:1600,
                                      kCGImageSourceShouldCacheImmediately:true]
        guard let raster = CGImageSourceCreateThumbnailAtIndex(source,0,options as CFDictionary) else {throw Invalid()}
        let lower = points.lazy.map(\.diameter).min() ?? d50
        let upper = points.lazy.map(\.diameter).max() ?? d50
        // Keep all six bins in the measured range when the particles are tightly clustered.
        let start = upper > lower && lower > upper / 3 ? floor(lower) : 0
        let span = upper - start
        let size = span > 12 ? ceil(span / 6) : span / 6
        guard size > 0 else {throw Invalid()}
        var bins = Array(repeating:0,count:6)
        for p in points { bins[min(5, Int((p.diameter - start) / size))] += 1 }
        lowerBound = start
        image=raster; width=w; height=h; scale=nm; median=d50
        particles=points; counts=bins; step=size
    }
}

struct ParticleResultPreview: View {
    @EnvironmentObject private var model: WorkspaceModel
    let sessionID: String
    let messageID: String
    let width: CGFloat
    var onMetricsVisible: (Bool) -> Void = { _ in }
    @State private var preview: ParticleMeasurement?
    @State private var issue: String?
    @State private var retry = 0

    var body: some View {
        Group {
            if let preview {
                ParticleMeasurementView(data:preview,width:width,
                                        appReduceMotion:model.settings.object("preferences")["reduceMotion"] as? Bool == true,
                                        embedded:true)
                    .onAppear { onMetricsVisible(true) }
                    .onDisappear { onMetricsVisible(false) }
            } else if let issue {
                HStack {
                    Label(L("暂时无法加载颗粒预览"),systemImage:"exclamationmark.circle").help(issue)
                    Button(L("重试")) {retry += 1}.buttonStyle(.link)
                }.font(.caption)
            } else {
                ProgressView(L("颗粒尺寸预览")).controlSize(.small).frame(maxWidth:.infinity,minHeight:80)
            }
        }
        .task(id:retry) {
            guard preview == nil else {return}
            issue=nil
            do {
                let raw = try await model.call("marketParticlePreview",["id":sessionID,"messageId":messageID])
                try Task.checkCancellation()
                let result = try await Task.detached(priority:.userInitiated) {try ParticleMeasurement(raw:raw)}.value
                try Task.checkCancellation()
                guard sessionID == model.selectedID else {return}
                preview=result
            } catch {
                if !Task.isCancelled {issue=error.localizedDescription}
            }
        }
        .onDisappear {preview=nil}
    }
}

struct ParticleMeasurementView: View {
    let data: ParticleMeasurement
    let width: CGFloat
    var appReduceMotion = false
    var embedded = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var circles=true
    @State private var selected: Int?
    @State private var hoveredBin: Int?
    @State private var pinnedBin: Int?
    private var activeBin: Int? {
        if let selected { return data.bin(for:data.particles[selected].diameter) }
        return hoveredBin ?? pinnedBin
    }
    @State private var revealed=false
    private var motion: Animation? { reduceMotion || appReduceMotion ? nil : .easeOut(duration:0.26) }
    private var tint: Color {Color(red:0.23,green:0.72,blue:1.0)}
    private var sideBySide: Bool {width >= 505}
    private var plotHeight: CGFloat {sideBySide ? min(295,max(216,width*0.4)) : min(285,max(175,width*0.74))}

    var body: some View {
        VStack(alignment:.leading,spacing:12) {
            HStack(spacing:12) {
                metric(L("颗粒数"),String(data.particles.count))
                metric("D50",String(format:"%.2f nm",data.median))
                Spacer(minLength:0)
                Toggle(L("等效圆"),isOn:$circles).toggleStyle(.switch).controlSize(.small)
                    .font(.system(size:12)).tint(Ink.accent)
                    .onChange(of:circles) { _,enabled in
                        if !enabled { selected=nil; pinnedBin=nil; hoveredBin=nil }
                    }
                    .accessibilityIdentifier("market.particles.circles")
            }
            if sideBySide {
                HStack(alignment:.center,spacing:16) {
                    micrograph
                    histogram.frame(width:min(236,width*0.36))
                }
            } else {
                micrograph
                histogram
            }
        }
        .padding(embedded ? 0:12).frame(maxWidth:.infinity,alignment:.leading)
        .background { if !embedded {RoundedRectangle(cornerRadius:12,style:.continuous).fill(Ink.surface)} }
        .overlay { if !embedded {RoundedRectangle(cornerRadius:12,style:.continuous).strokeBorder(Ink.line,lineWidth:0.75)} }
        .accessibilityElement(children:.contain)
        .accessibilityLabel(L("颗粒尺寸预览"))
        .accessibilityIdentifier("market.particles")
        .onAppear {withAnimation(motion){revealed=true}}
    }

    private func metric(_ label:String, _ value:String) -> some View {
        VStack(alignment:.leading,spacing:2) {
            Text(label).font(.caption).foregroundStyle(Ink.muted)
            Text(verbatim:value).font(.system(size:width < 350 ? 16:19,weight:.semibold)).monospacedDigit().lineLimit(1).minimumScaleFactor(0.75)
        }.accessibilityElement(children:.combine)
    }

    private var reading: String {
        guard let selected else { return L("颗粒数")+" "+String(data.particles.count) }
        return String(format:L("第 %ld 颗"),selected+1)+"  ·  "+String(format:"%.2f nm",data.particles[selected].diameter)
    }

    private var micrograph: some View {
        GeometryReader { proxy in
            let scale = min(proxy.size.width/data.width,proxy.size.height/data.height)
            let size = CGSize(width:data.width*scale,height:data.height*scale)
            ZStack {
                Image(decorative:data.image,scale:1).resizable()
                Canvas { context, _ in
                    let highlight = activeBin
                    for (index,p) in data.particles.enumerated() {
                        let center = CGPoint(x:(p.x+0.5)*scale,y:(p.y+0.5)*scale)
                        let r = p.diameter*scale/(2*data.scale)
                        let circle = CGRect(x:center.x-r,y:center.y-r,width:2*r,height:2*r)
                        let focus = index==selected
                        let matches = highlight == nil || data.bin(for:p.diameter) == highlight
                        let opacity = matches ? 1.0 : 0.22
                        if matches && highlight != nil {
                            context.fill(Path(ellipseIn:circle),with:.color(tint.opacity(0.17)))
                        }
                        context.stroke(Path(ellipseIn:circle),with:.color(focus ? .white : tint.opacity(opacity)),
                                       lineWidth:focus ? 2.5 : 1.35)
                        context.fill(Path(ellipseIn:CGRect(x:center.x-1.5,y:center.y-1.5,width:3,height:3)),with:.color(.white.opacity(opacity)))
                    }
                }
                .opacity(circles && revealed ? 1 : 0)
                .animation(motion,value:circles)
            }
            .frame(width:size.width,height:size.height)
            .clipShape(RoundedRectangle(cornerRadius:9,style:.continuous))
            .contentShape(Rectangle())
            .onContinuousHover { phase in
                guard case let .active(point)=phase, circles else {selected=nil;return}
                var best = Double.infinity
                var match: Int?
                for (index,p) in data.particles.enumerated() {
                    let d = hypot(point.x/scale-p.x-0.5,point.y/scale-p.y-0.5)
                    if d < best && d <= p.diameter/(2*data.scale) {best=d;match=index}
                }
                if selected != match {selected=match}
            }
            .frame(width:proxy.size.width,height:proxy.size.height)
        }
        .frame(height:plotHeight)
        .overlay(alignment:.bottomLeading) {
            if circles,selected != nil {
                Text(verbatim:reading)
                    .font(.caption.monospacedDigit()).padding(6).foregroundStyle(.white)
                    .background(.black.opacity(0.8),in:RoundedRectangle(cornerRadius:6)).padding(6).allowsHitTesting(false)
            }
        }
        .accessibilityElement(children:.ignore)
        .accessibilityLabel(L("原始电镜图"))
        .accessibilityValue(reading)
        .accessibilityAdjustableAction { direction in
            switch direction {
            case .increment: selected=min((selected ?? -1)+1,data.particles.count-1)
            case .decrement: selected=max((selected ?? data.particles.count)-1,0)
            @unknown default: return
            }
        }
    }

    private func rangeLabel(_ bin: Int) -> String {
        let lower=data.lowerBound+Double(bin)*data.step
        return String(format:"%.3g–%.3g nm",lower,lower+data.step)
    }

    private func bar(_ index: Int) -> some View {
        let count=data.counts[index]
        let peak=data.counts.max() ?? 1
        let emphasized=activeBin == index
        let opacity=activeBin == nil ? 0.77 : (emphasized ? 1.0 : 0.28)
        return Button {
            if !circles { circles=true }
            selected=nil
            pinnedBin = pinnedBin == index ? nil:index
        } label: {
            VStack(spacing:4) {
                Text(verbatim:String(count)).monospacedDigit().fontWeight(emphasized ? .semibold:.regular)
                RoundedRectangle(cornerRadius:3,style:.continuous).fill(Ink.accent.opacity(opacity))
                    .frame(height:revealed ? 74*CGFloat(count)/CGFloat(peak) : 0)
            }
            .frame(maxWidth:.infinity,maxHeight:.infinity,alignment:.bottom)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .onHover { inside in
            if inside { hoveredBin=index }
            else if hoveredBin == index {hoveredBin=nil}
        }
        .help(rangeLabel(index))
        .accessibilityLabel(rangeLabel(index))
        .accessibilityValue(L("颗粒数")+" "+String(count))
        .accessibilityAddTraits(pinnedBin == index ? .isSelected:[])
        .accessibilityIdentifier("market.particles.bin."+String(index))
    }

    private var histogram: some View {
        VStack(alignment:.leading,spacing:8) {
            HStack {
                Text(L("粒径分布")).fontWeight(.medium)
                Spacer(minLength:3)
                Text(verbatim:activeBin.map(rangeLabel) ?? "nm").monospacedDigit()
                    .foregroundStyle(Ink.muted).lineLimit(1).minimumScaleFactor(0.75)
            }
            HStack(alignment:.bottom,spacing:5) {
                ForEach(data.counts.indices,id:\.self) { i in bar(i) }
            }.frame(height:96,alignment:.bottom).overlay(alignment:.bottom){Divider()}
            HStack {
                Text(verbatim:String(format:"%.4g",data.lowerBound));Spacer()
                Text(verbatim:String(format:"%.4g",data.lowerBound+data.step*3));Spacer()
                Text(verbatim:String(format:"%.4g",data.lowerBound+data.step*6))
            }.monospacedDigit().foregroundStyle(Ink.muted)
            HStack {
                Text(verbatim:L("标定")+"  "+String(format:"%.4g nm/px",data.scale))
                Spacer(minLength:0)
                if pinnedBin != nil {
                    Button { pinnedBin=nil } label: {
                        Image(systemName:"xmark.circle.fill").frame(width:20,height:20).contentShape(Rectangle())
                    }.buttonStyle(.plain).help(L("取消")).accessibilityLabel(L("取消"))
                        .accessibilityIdentifier("market.particles.clearBin")
                }
            }.frame(height:20).foregroundStyle(Ink.muted)
        }.font(.caption)
    }
}
