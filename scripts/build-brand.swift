// Package the shared Nexo artwork for the app icon and in-app mark.
import Foundation
import AppKit
import ImageIO

let root=URL(fileURLWithPath:CommandLine.arguments[1])
let output=root.appendingPathComponent("resources/brand")
let iconset=root.appendingPathComponent("build/brand/Nexo.iconset")
try FileManager.default.createDirectory(at:iconset,withIntermediateDirectories:true)
let source=CGImageSourceCreateWithURL(output.appendingPathComponent("Nexo.png") as CFURL,nil)!
let artwork=CGImageSourceCreateImageAtIndex(source,0,nil)!
let space=CGColorSpace(name:CGColorSpace.sRGB)!

func draw(_ context:CGContext,size:CGFloat) {
    let scale=min(size/CGFloat(artwork.width),size/CGFloat(artwork.height))
    let width=CGFloat(artwork.width)*scale
    let height=CGFloat(artwork.height)*scale
    context.interpolationQuality = .high
    context.draw(artwork,in:CGRect(x:(size-width)/2,y:(size-height)/2,width:width,height:height))
}
func png(_ size:Int,_ url:URL) {
    let context=CGContext(data:nil,width:size,height:size,bitsPerComponent:8,bytesPerRow:0,
                         space:space,bitmapInfo:CGImageAlphaInfo.premultipliedLast.rawValue)!
    draw(context,size:CGFloat(size))
    let destination=CGImageDestinationCreateWithURL(url as CFURL,"public.png" as CFString,1,nil)!
    CGImageDestinationAddImage(destination,context.makeImage()!,nil)
    precondition(CGImageDestinationFinalize(destination))
}
for size in [16,32,128,256,512] {
    png(size,iconset.appendingPathComponent("icon_\(size)x\(size).png"))
    png(size*2,iconset.appendingPathComponent("icon_\(size)x\(size)@2x.png"))
}
var box=CGRect(x:0,y:0,width:1024,height:1024)
let pdf=CGContext(output.appendingPathComponent("BrandMark.pdf") as CFURL,mediaBox:&box,nil)!
pdf.beginPDFPage(nil)
draw(pdf,size:1024)
pdf.endPDFPage()
pdf.closePDF()
