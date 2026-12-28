using System;
using System.Collections.Generic;
using System.IO;
using System.Text;
using System.Web.Script.Serialization;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using ZXing;

namespace Nexo.Windows
{
    // This command takes bytes only. The shared laboratory service verifies
    // the attachment hash before launch and resolves exact identifiers itself.
    internal static class SampleLabels
    {
        const int MaxInput=12*1024*1024;
        const int Side=2400;

        internal static int Run()
        {
            string result="null";
            try {
                using (var input=Console.OpenStandardInput())
                using (var bytes=new MemoryStream()) {
                    var buffer=new byte[65536];
                    while (bytes.Length<=MaxInput) {
                        int count=input.Read(buffer,0,Math.Min(buffer.Length,MaxInput+1-(int)bytes.Length));
                        if(count==0)break;
                        bytes.Write(buffer,0,count);
                    }
                    if(bytes.Length>0 && bytes.Length<=MaxInput) {
                        bytes.Position=0;
                        result=new JavaScriptSerializer().Serialize(Decode(bytes));
                    }
                }
            } catch (Exception) {
                // A failed decode must remain retryable, not an empty cached scan.
            }
            byte[] output=Encoding.UTF8.GetBytes(result);
            using(var stream=Console.OpenStandardOutput())stream.Write(output,0,output.Length);
            return 0;
        }

        static List<string> Decode(MemoryStream bytes)
        {
            var decoder=BitmapDecoder.Create(bytes,BitmapCreateOptions.DelayCreation,BitmapCacheOption.None);
            var frame=decoder.Frames[0];
            int width=frame.PixelWidth,height=frame.PixelHeight;
            if(width<1 || height<1 || (long)width*height>100000000)throw new InvalidDataException();
            double scale=Math.Min(1.0,(double)Side/Math.Max(width,height));
            BitmapSource image=scale<1 ? (BitmapSource)new TransformedBitmap(frame,new ScaleTransform(scale,scale)) : frame;
            var pixels=new FormatConvertedBitmap(image,PixelFormats.Bgr32,null,0);
            int w=pixels.PixelWidth,h=pixels.PixelHeight;
            if(w<1 || w>Side || h<1 || h>Side)throw new InvalidDataException();
            var buffer=new byte[w*h*4];
            pixels.CopyPixels(buffer,w*4,0);
            var reader=new BarcodeReaderGeneric {AutoRotate=true};
            reader.Options.TryHarder=true;
            reader.Options.TryInverted=true;
            reader.Options.PossibleFormats=new List<BarcodeFormat>{BarcodeFormat.QR_CODE,BarcodeFormat.DATA_MATRIX};
            var values=new List<string>();
            var codes=reader.DecodeMultiple(buffer,w,h,RGBLuminanceSource.BitmapFormat.BGR32);
            if(codes!=null)foreach(var code in codes) {
                if((code.BarcodeFormat==BarcodeFormat.QR_CODE || code.BarcodeFormat==BarcodeFormat.DATA_MATRIX) &&
                   !String.IsNullOrEmpty(code.Text) && Encoding.UTF8.GetByteCount(code.Text)<=240 && !values.Contains(code.Text))
                    values.Add(code.Text);
            }
            return values;
        }
    }
}
