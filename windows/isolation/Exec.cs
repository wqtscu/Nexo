using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading.Tasks;
using Microsoft.Win32.SafeHandles;

namespace Nexo.Isolation
{
    internal sealed class Pipe : IDisposable
    {
        internal IntPtr child;
        IntPtr parent;
        readonly bool input;
        internal Pipe(bool toChild)
        {
            input=toChild;
            var security=new Native.SA {size=Marshal.SizeOf(typeof(Native.SA)),inherit=1};
            IntPtr read,write;
            Native.Check(Native.CreatePipe(out read,out write,ref security,0));
            parent=input?write:read;
            child=input?read:write;
            try{Native.Check(Native.SetHandleInformation(parent,1,0));}catch{Dispose();throw;}
        }
        internal FileStream Transfer()
        {
            var handle=new SafeFileHandle(parent,true);
            parent=IntPtr.Zero;
            return new FileStream(handle,input?FileAccess.Write:FileAccess.Read,16384,false);
        }
        public void Dispose(){Native.Close(ref child);Native.Close(ref parent);}
    }

    internal sealed class Attributes : IDisposable
    {
        internal IntPtr list;
        readonly List<IntPtr> buffers=new List<IntPtr>();
        internal Attributes()
        {
            IntPtr size=IntPtr.Zero;
            Native.InitializeProcThreadAttributeList(IntPtr.Zero,3,0,ref size);
            if(size==IntPtr.Zero)throw new InvalidOperationException();
            var address=Marshal.AllocHGlobal(size);
            try{Native.Check(Native.InitializeProcThreadAttributeList(address,3,0,ref size));list=address;}
            catch{Marshal.FreeHGlobal(address);throw;}
        }
        void Set(int key,IntPtr address,int size)
        {
            buffers.Add(address);
            Native.Check(Native.UpdateProcThreadAttribute(list,0,new IntPtr(key),address,new IntPtr(size),IntPtr.Zero,IntPtr.Zero));
        }
        internal void Configure(IntPtr sid,IntPtr job,IntPtr[] handles)
        {
            int size=Marshal.SizeOf(typeof(Native.Caps));
            IntPtr caps=Marshal.AllocHGlobal(size);
            Marshal.StructureToPtr(new Native.Caps{sid=sid},caps,false);
            Set(0x20009,caps,size); // PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES: empty capability list
            IntPtr array=Marshal.AllocHGlobal(IntPtr.Size*handles.Length);
            Marshal.Copy(handles,0,array,handles.Length);
            Set(0x20002,array,IntPtr.Size*handles.Length); // HANDLE_LIST
            IntPtr jobHandle=Marshal.AllocHGlobal(IntPtr.Size);
            Marshal.WriteIntPtr(jobHandle,job);
            Set(0x2000D,jobHandle,IntPtr.Size); // JOB_LIST: atomically contain even a suspended child
        }
        public void Dispose()
        {
            if(list!=IntPtr.Zero){Native.DeleteProcThreadAttributeList(list);Marshal.FreeHGlobal(list);list=IntPtr.Zero;}
            foreach(IntPtr memory in buffers)Marshal.FreeHGlobal(memory);
            buffers.Clear();
        }
    }

    internal sealed class Exec : IDisposable
    {
        IntPtr job;
        Native.ProcessInfo pi;
        internal Exec()
        {
            if(IntPtr.Size!=8 || Marshal.SizeOf(typeof(Native.Start))!=112 ||
                Marshal.SizeOf(typeof(Native.JobExtended))!=144)throw new PlatformNotSupportedException();
            job=Native.CreateJobObject(IntPtr.Zero,null);
            Native.Check(job!=IntPtr.Zero);
            var rule=new Native.JobExtended();
            rule.basic.cpu=20L*10000000; // user-mode time in 100 ns intervals
            rule.basic.active=1;
            // Process CPU, active count, process and job memory, die on unhandled exception, kill on close.
            rule.basic.flags=0x0002|0x0008|0x0100|0x0200|0x0400|0x2000;
            rule.memory=rule.jobMemory=new UIntPtr(1024u*1024*1024);
            try{Native.Check(Native.SetInformationJobObject(job,9,ref rule,(uint)Marshal.SizeOf(rule)));}
            catch{Native.Close(ref job);throw;}
        }

        static string EnvironmentBlock(string engine,string folder)
        {
            var win=Environment.GetFolderPath(Environment.SpecialFolder.Windows);
            var system=Environment.GetFolderPath(Environment.SpecialFolder.System);
            if(!Path.IsPathRooted(win)||!Path.IsPathRooted(system))throw new InvalidDataException();
            // Construct a new environment; never copy credentials, proxies, PYTHONPATH or startup hooks.
            var env=new SortedDictionary<string,string>(StringComparer.OrdinalIgnoreCase){
                {"SystemRoot",win},{"WINDIR",win},{"PATH",engine+";"+system},
                {"LOCALAPPDATA",folder},{"APPDATA",folder},{"USERPROFILE",folder},{"HOME",folder},
                {"TMP",folder},{"TEMP",folder},{"MPLCONFIGDIR",folder},{"MPLBACKEND","Agg"},
                {"OMP_NUM_THREADS","1"},{"OPENBLAS_NUM_THREADS","1"},{"MKL_NUM_THREADS","1"},
                {"NUMEXPR_NUM_THREADS","1"},{"PROCESSOR_ARCHITECTURE","AMD64"},{"NUMBER_OF_PROCESSORS","1"}};
            var block=new StringBuilder();
            foreach(var e in env)block.Append(e.Key).Append('=').Append(e.Value).Append('\0');
            return block.Append('\0').ToString();
        }

        void Start(Profile profile,string engine,bool test,Pipe input,Pipe output,Pipe error)
        {
            string exe=Path.Combine(engine,"python.exe");
            string runner=Path.Combine(engine,"runner.py");
            var command=new StringBuilder("\""+exe+"\" -I -S -B -X utf8 \""+runner+"\"");
            if(test) command.Append(" --self-test \"").Append(profile.canary).Append("\"");
            using(var attrs=new Attributes()){
                attrs.Configure(profile.sid,job,new[]{input.child,output.child,error.child});
                var start=new Native.Start{size=(uint)Marshal.SizeOf(typeof(Native.Start)),flags=0x100,
                    stdin=input.child,stdout=output.child,stderr=error.child,attributes=attrs.list};
                var environment=Marshal.StringToHGlobalUni(EnvironmentBlock(engine,profile.folder));
                try{
                    // EXTENDED_STARTUPINFO_PRESENT, CREATE_SUSPENDED, CREATE_NO_WINDOW, CREATE_UNICODE_ENVIRONMENT.
                    Native.Check(Native.CreateProcessW(exe,command,IntPtr.Zero,IntPtr.Zero,true,0x08080404,
                        environment,engine,ref start,out pi));
                }finally{Marshal.FreeHGlobal(environment);}
                Native.Close(ref input.child);Native.Close(ref output.child);Native.Close(ref error.child);
                Native.Verify(pi.process,job,profile.sid);
                if(Native.ResumeThread(pi.thread)!=1)throw new UnauthorizedAccessException();
                Native.Close(ref pi.thread);
            }
        }

        internal byte[] Execute(Profile profile,string engine,bool test,byte[] request,out uint exit)
        {
            using(var input=new Pipe(true))
            using(var output=new Pipe(false))
            using(var error=new Pipe(false)){
                Start(profile,engine,test,input,output,error);
                Task writer=Task.Run(()=>{using(var s=input.Transfer()){s.Write(request,0,request.Length);}});
                Task<byte[]> reader=Task.Run(()=>{using(var s=output.Transfer())return Program.Read(s,Program.Limit);});
                Task drain=Task.Run(()=>{using(var s=error.Transfer()){
                    var discard=new byte[8192];while(s.Read(discard,0,discard.Length)>0){}
                }});
                if(Native.WaitForSingleObject(pi.process,45000)!=0)throw new TimeoutException();
                Native.Check(Native.GetExitCodeProcess(pi.process,out exit));
                if(!Task.WaitAll(new Task[]{writer,reader,drain},3000))throw new TimeoutException();
                return reader.Result;
            }
        }

        public void Dispose()
        {
            // Explicit fallback covers any partial failure before token validation.
            if(pi.process!=IntPtr.Zero && Native.WaitForSingleObject(pi.process,0)!=0)
                Native.TerminateProcess(pi.process,1);
            Native.Close(ref job);
            if(pi.process!=IntPtr.Zero)Native.WaitForSingleObject(pi.process,2000);
            Native.Close(ref pi.process);Native.Close(ref pi.thread);
        }
    }
}
