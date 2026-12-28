using System;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Text;
using ZXing;
using ZXing.Common;

class SampleLabelTests
{
    static byte[] ImageBytes(BarcodeFormat format,string value,int size)
    {
        var writer=new BarcodeWriter {Format=format,Options=new EncodingOptions {Height=size,Width=size,Margin=4}};
        using(var image=writer.Write(value))
        using(var png=new MemoryStream()) {
            image.RotateFlip(RotateFlipType.Rotate90FlipNone);
            image.Save(png,ImageFormat.Png);
            return png.ToArray();
        }
    }

    static void Check(string path,byte[] input,string expected)
    {
        var start=new ProcessStartInfo(path,"--local-sample-labels") {
            UseShellExecute=false,CreateNoWindow=true,RedirectStandardInput=true,RedirectStandardOutput=true
        };
        using(var host=Process.Start(start)) {
            using(var stream=host.StandardInput.BaseStream)stream.Write(input,0,input.Length);
            if(!host.WaitForExit(8000)){host.Kill();throw new Exception("Label scan timeout");}
            string output=host.StandardOutput.ReadToEnd();
            if(host.ExitCode!=0 || output!=expected)throw new Exception("Label scan expected "+expected+" received "+output);
        }
    }

    static int Main(string[] args)
    {
        // .NET Framework flushes the stdin writer's preamble when starting
        // a child. A UTF-8 console can otherwise prepend a BOM to the PNG.
        var original=Console.InputEncoding;
        if(original.GetPreamble().Length==0)return Run(args);
        try {
            Console.InputEncoding=new UTF8Encoding(false);
            return Run(args);
        } finally {
            Console.InputEncoding=original;
        }
    }

    static int Run(string[] args)
    {
        Check(args[0],ImageBytes(BarcodeFormat.QR_CODE,"sample_id=C-007",3000),"[\"sample_id=C-007\"]");
        Check(args[0],ImageBytes(BarcodeFormat.DATA_MATRIX,"cell_id=AB-104",480),"[\"cell_id=AB-104\"]");
        Check(args[0],ImageBytes(BarcodeFormat.CODE_128,"123456789",380),"[]");
        Check(args[0],ImageBytes(BarcodeFormat.QR_CODE,new String('x',241),640),"[]");
        Check(args[0],new byte[]{1,2,3},"null");
        Check(args[0],new byte[12*1024*1024+1],"null");
        Console.WriteLine("Sample labels passed: QR, Data Matrix, unrelated symbology, long payload, invalid and oversize inputs");
        return 0;
    }
}
