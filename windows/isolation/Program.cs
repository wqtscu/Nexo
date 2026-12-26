using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.IO;
using System.Text;
using System.Web.Script.Serialization;
using System.Reflection;

[assembly: AssemblyTitle("Nexo Isolated Python")]
[assembly: AssemblyVersion("0.63.6.0")]

namespace Nexo.Isolation
{
    internal static class Program
    {
        internal const int Limit=28*1024*1024;
        static readonly UTF8Encoding Utf8=new UTF8Encoding(false,true);
        internal static byte[] Read(Stream stream,int maximum)
        {
            using(var buf=new MemoryStream()){
                var part=new byte[32768];int n;
                while((n=stream.Read(part,0,part.Length))>0){
                    if(buf.Length+n>maximum)throw new InvalidDataException();
                    buf.Write(part,0,n);
                }
                return buf.ToArray();
            }
        }
        static void Write(byte[] data)
        {
            using(var s=Console.OpenStandardOutput()){s.Write(data,0,data.Length);s.Flush();}
        }
        static int Main(string[] args)
        {
            string stage="input";
            try{
                if(Environment.OSVersion.Platform!=PlatformID.Win32NT || !Environment.Is64BitProcess)
                    throw new PlatformNotSupportedException();
                if(args.Length==1 && args[0]=="--prepare-runtime"){
                    stage="runtime";
                    new RuntimeCache().Prepare();
                    Write(Utf8.GetBytes("{\"ok\":true,\"result\":true}"));
                    return 0;
                }
                bool test=args.Length==1 && args[0]=="--self-test";
                if(!test && args.Length!=0)throw new ArgumentException();
                byte[] request=test?new byte[0]:Read(Console.OpenStandardInput(),Limit);
                if(!test){
                    if(request.Length==0)throw new InvalidDataException();
                    Utf8.GetCharCount(request);
                }
                stage="runtime";
                var cache=new RuntimeCache();
                cache.Ensure();
                stage="profile";
                byte[] reply; uint exit;
                using(var profile=new Profile(cache.leases,test)){
                    stage="job";
                    using(var executor=new Exec()){
                        stage="isolated process";
                        reply=executor.Execute(profile,cache.engine,test,request,out exit);
                    }
                }
                stage="response";
                if(reply.Length==0 || exit>1)throw new InvalidDataException();
                var json=new JavaScriptSerializer{MaxJsonLength=Limit,RecursionLimit=100};
                var data=json.DeserializeObject(Utf8.GetString(reply)) as Dictionary<string,object>;
                object ok;
                if(data==null || !data.TryGetValue("ok",out ok) || !(ok is bool) || (bool)ok!=(exit==0) ||
                   !data.ContainsKey(exit==0?"result":"error"))throw new InvalidDataException();
                Write(reply);
                return (int)exit;
            }catch(Exception error){
                var win32=error as Win32Exception;
                string condition=win32!=null?"Win32 "+win32.NativeErrorCode.ToString():error.GetType().Name;
                try{Write(Utf8.GetBytes("{\"ok\":false,\"error\":\"Nexo isolation failed ("+stage+", "+condition+").\"}"));}
                catch{}
                return 1;
            }
        }
    }
}
