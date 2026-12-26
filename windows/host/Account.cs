using System;
using System.IO;
using System.Security.Cryptography;
using System.Text;
using System.Reflection;

[assembly: AssemblyTitle("Nexo Local Account Protection")]
[assembly: AssemblyVersion("0.63.6.0")]

namespace Nexo.Account
{
    // A single pipe transaction. No file API, environment-based secrets, or diagnostic echoes.
    internal static class Account
    {
        const int Maximum=4*1024*1024;
        static readonly byte[] Purpose=Encoding.UTF8.GetBytes("Nexo.windows.account.v1");
        static void Erase(byte[] data){if(data!=null)Array.Clear(data,0,data.Length);}
        static int Main(string[] args)
        {
            if(args.Length!=1 || (args[0]!="protect" && args[0]!="unprotect"))return 2;
            byte[] buffer=null,request=null,result=null;
            try{
                if(Environment.OSVersion.Platform!=PlatformID.Win32NT)return 3;
                buffer=new byte[Maximum+1];
                int size=0;
                using(var input=Console.OpenStandardInput()){
                    int count;
                    while(size<buffer.Length && (count=input.Read(buffer,size,buffer.Length-size))>0)size+=count;
                }
                if(size==0||size>Maximum)return 4;
                request=new byte[size];
                Buffer.BlockCopy(buffer,0,request,0,size);
                Erase(buffer);
                result=args[0]=="protect"
                    ? ProtectedData.Protect(request,Purpose,DataProtectionScope.CurrentUser)
                    : ProtectedData.Unprotect(request,Purpose,DataProtectionScope.CurrentUser);
                if(result.Length==0||result.Length>Maximum)return 4;
                using(var output=Console.OpenStandardOutput()){
                    output.Write(result,0,result.Length);
                    output.Flush();
                }
                return 0;
            }catch{return 1;}
            finally{Erase(buffer);Erase(request);Erase(result);}
        }
    }
}
