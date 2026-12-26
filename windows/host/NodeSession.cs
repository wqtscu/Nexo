using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using Microsoft.Win32.SafeHandles;
using Obj = System.Collections.Generic.Dictionary<string,object>;

namespace Nexo.Windows
{
    internal static class Wire
    {
        static JavaScriptSerializer Json() { return new JavaScriptSerializer { MaxJsonLength=Policy.MaxResponse, RecursionLimit=150 }; }
        internal static string Encode(object value) { return Json().Serialize(value); }
        internal static Obj Parse(string value)
        {
            var obj=Json().DeserializeObject(value) as Obj;
            if (obj==null) throw new FormatException("需要 JSON 对象。");
            return obj;
        }
        internal static string Get(this Obj obj,string key)
        {
            object value;
            return obj!=null && obj.TryGetValue(key,out value) ? value as string ?? "" : "";
        }
        internal static bool Flag(this Obj obj,string key)
        {
            object value;
            return obj!=null && obj.TryGetValue(key,out value) && value is bool && (bool)value;
        }
        internal static Obj Child(this Obj obj,string key)
        {
            object value;
            if (!obj.TryGetValue(key,out value) || value==null) return new Obj();
            return value as Obj ?? InvalidObject();
        }
        static Obj InvalidObject() { throw new FormatException("参数必须是对象。"); }
        internal static object[] List(this Obj obj,string key)
        {
            object value;
            return obj.TryGetValue(key,out value) && value is object[] ? (object[])value : new object[0];
        }
        internal static HashSet<string> ReadMethods(string path)
        {
            var methods=Json().Deserialize<string[]>(File.ReadAllText(path,Encoding.UTF8));
            if (methods==null || methods.Length==0) throw new InvalidDataException("缺少 Windows 方法列表。");
            return new HashSet<string>(methods,StringComparer.Ordinal);
        }
    }

    // A job owns the core and all descendants, including helpers that survive stdin closing.
    internal sealed class ProcessJob : IDisposable
    {
        [StructLayout(LayoutKind.Sequential)]
        struct Basic
        {
            public long UserTime,JobTime;
            public uint Flags;
            public UIntPtr MinWorkingSet,MaxWorkingSet;
            public uint ActiveProcesses;
            public UIntPtr Affinity;
            public uint Priority,Scheduling;
        }
        [StructLayout(LayoutKind.Sequential)]
        struct Limits
        {
            public Basic Basic;
            public ulong Read,Write,Other,ReadBytes,WriteBytes,OtherBytes;
            public UIntPtr ProcessLimit,JobLimit,PeakProcess,PeakJob;
        }
        [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
        static extern SafeFileHandle CreateJobObject(IntPtr attributes,string name);
        [DllImport("kernel32.dll",SetLastError=true)]
        static extern bool SetInformationJobObject(SafeFileHandle job,int infoClass,ref Limits limits,uint size);
        [DllImport("kernel32.dll",SetLastError=true)]
        static extern bool AssignProcessToJobObject(SafeFileHandle job,IntPtr process);
        readonly SafeFileHandle handle;
        internal ProcessJob()
        {
            handle=CreateJobObject(IntPtr.Zero,null);
            if (handle.IsInvalid) throw new Win32Exception(Marshal.GetLastWin32Error());
            var options=new Limits();
            options.Basic.Flags=0x2000; // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
            if (!SetInformationJobObject(handle,9,ref options,(uint)Marshal.SizeOf(typeof(Limits)))) {
                int err=Marshal.GetLastWin32Error(); handle.Dispose(); throw new Win32Exception(err);
            }
        }
        internal void Attach(Process process)
        {
            if (!AssignProcessToJobObject(handle,process.Handle)) throw new Win32Exception(Marshal.GetLastWin32Error());
        }
        public void Dispose() { handle.Dispose(); }
    }

    internal sealed class NodeSession : IDisposable
    {
        readonly Process process;
        readonly ProcessJob job;
        readonly StreamWriter input;
        readonly SemaphoreSlim writer=new SemaphoreSlim(1,1);
        readonly Action<Obj,string> deliver;
        readonly Action failed;
        volatile bool stopping;
        int queued;
        static readonly UTF8Encoding Utf8=new UTF8Encoding(false,true);

        internal static string LocateNode(string root)
        {
            var bundled=Path.Combine(root,"runtime","node","node.exe");
            if (File.Exists(bundled)) return bundled;
            foreach (string entry in (Environment.GetEnvironmentVariable("PATH")??"").Split(';')) {
                var dir=entry.Trim().Trim('"');
                if (dir.Length<3 || dir[1]!=':' || (dir[2]!='\\' && dir[2]!='/')) continue;
                try {
                    var path=Path.GetFullPath(Path.Combine(dir,"node.exe"));
                    if (File.Exists(path)) return path;
                } catch (ArgumentException) {} catch (NotSupportedException) {} catch (PathTooLongException) {}
            }
            throw new FileNotFoundException("找不到 runtime\\node\\node.exe。请检查完整安装包或安装支持的 Node.js。");
        }

        internal NodeSession(string root,string profile,bool smoke,Action<Obj,string> onMessage,Action onFailure)
        {
            deliver=onMessage; failed=onFailure;
            string server=Path.Combine(root,"windows","server.cjs");
            if (!File.Exists(server) || !File.Exists(Path.Combine(root,"shared","server.cjs")))
                throw new FileNotFoundException("缺少 Windows 服务入口或共享核心，请完整解压程序。");
            var start=new ProcessStartInfo(LocateNode(root),"\""+server+"\"") {
                WorkingDirectory=root,UseShellExecute=false,CreateNoWindow=true,
                RedirectStandardInput=true,RedirectStandardOutput=true,RedirectStandardError=true,
                StandardOutputEncoding=Utf8,StandardErrorEncoding=Encoding.UTF8
            };
            var env=start.EnvironmentVariables;
            if(smoke){
                string bundle=Path.Combine(root,"runtime","node","node.exe");
                if(!String.Equals(bundle,start.FileName,StringComparison.OrdinalIgnoreCase))throw new FileNotFoundException();
                env.Clear();
                foreach(string key in new[]{"SystemRoot","WINDIR","SystemDrive","ComSpec","PATHEXT","OS","PROCESSOR_ARCHITECTURE","NUMBER_OF_PROCESSORS"}){
                    var value=Environment.GetEnvironmentVariable(key);if(!String.IsNullOrEmpty(value))env[key]=value;
                }
                env["PATH"]=Environment.SystemDirectory+";"+Path.GetDirectoryName(bundle);
                foreach(string key in new[]{"APPDATA","LOCALAPPDATA","HOME","USERPROFILE"})env[key]=profile;
                env["TMP"]=env["TEMP"]=Directory.CreateDirectory(Path.Combine(profile,"temp")).FullName;
            }
            foreach (var name in new[]{"NODE_OPTIONS","NODE_PATH","NODE_REPL_EXTERNAL_MODULE","ELECTRON_RUN_AS_NODE","NEXO_STORE_BUILD","PYTHONHOME","PYTHONPATH"})
                env.Remove(name);
            env["VOLTF_ROOT"]=root;
            env["VOLTF_NATIVE_DATA"]=Path.Combine(profile,"native-data");
            env["NEXO_WORKFLOW_DATA"]=Path.Combine(profile,"workflow-data");
            env["NEXO_NATIVE_UI"]="1";
            env["NEXO_INITIAL_UI_LANGUAGE"]="zh-Hans";
            env["NEXO_AGENT_CATALOG"]=Path.Combine(root,"resources","agent-catalog");
            env["VOLTF_NODE"]=start.FileName;
            var python=(env["VOLTF_PYTHON"]??"").Trim().Trim('"');
            if (python.Length==0) python=Path.Combine(root,"runtime","python","python.exe");
            if (!Path.IsPathRooted(python)) throw new InvalidDataException("VOLTF_PYTHON 需要指向绝对路径。");
            env["VOLTF_PYTHON"]=Path.GetFullPath(python);
            env["NEXO_WORKFLOW_PYTHON"]=env["VOLTF_PYTHON"];
            env["PYTHONUTF8"]="1";
            env["PYTHONDONTWRITEBYTECODE"]="1";
            Directory.CreateDirectory(env["VOLTF_NATIVE_DATA"]);
            Directory.CreateDirectory(env["NEXO_WORKFLOW_DATA"]);
            process=new Process { StartInfo=start };
            job=new ProcessJob();
            try {
                process.Start();
                job.Attach(process);
                input=new StreamWriter(process.StandardInput.BaseStream,Utf8,8192,true) { NewLine="\n" };
                Task.Run((Action)ReadLoop);
                Task.Run((Action)DrainErrors);
            } catch {
                try { if (!process.HasExited) process.Kill(); } catch {}
                job.Dispose(); process.Dispose(); throw;
            }
        }

        // Stderr can contain user content or secrets: drain it, never forward or persist it.
        void DrainErrors()
        {
            try { var chars=new char[4096]; while (process.StandardError.Read(chars,0,chars.Length)>0) {} } catch {}
        }

        void ReadLoop()
        {
            try {
                var text=new StringBuilder(); var buf=new char[16384]; int n;
                while (!stopping && (n=process.StandardOutput.Read(buf,0,buf.Length))>0) {
                    int start=0;
                    for (int i=0;i<n;i++) {
                        if (buf[i]!='\n') continue;
                        text.Append(buf,start,i-start); start=i+1;
                        if (text.Length > Policy.MaxResponse) throw new InvalidDataException();
                        var line=text.ToString().TrimEnd('\r'); text.Clear();
                        if (line.Length==0) continue;
                        deliver(Wire.Parse(line),line);
                    }
                    text.Append(buf,start,n-start);
                    if (text.Length>Policy.MaxResponse) throw new InvalidDataException();
                }
            } catch {}
            if (!stopping) failed();
        }

        internal async Task SendAsync(object obj)
        {
            if (stopping) throw new IOException("核心已停止。");
            string line=Wire.Encode(obj);
            var packet=obj as Obj;
            int cap=Policy.RequestLimit(packet==null ? null : packet.Get("method"));
            if (Utf8.GetByteCount(line)>cap) throw new InvalidDataException("本次请求过大，请改用文件选择器。");
            int size=line.Length;
            if (Interlocked.Add(ref queued,size)>32*Policy.MiB) {
                Interlocked.Add(ref queued,-size); throw new IOException("请求过多，请稍后再试。");
            }
            try {
                await writer.WaitAsync().ConfigureAwait(false);
                try {
                    if (stopping) throw new IOException("核心已停止。");
                    await input.WriteLineAsync(line).ConfigureAwait(false);
                    await input.FlushAsync().ConfigureAwait(false);
                } finally { writer.Release(); }
            } finally { Interlocked.Add(ref queued,-size); }
        }

        public void Dispose()
        {
            if (stopping) return;
            stopping=true;
            try {
                if (writer.Wait(300)) {
                    try { input.Dispose(); process.StandardInput.Close(); } catch {}
                    finally { writer.Release(); }
                }
                process.WaitForExit(2400);
            } catch {}
            finally { job.Dispose(); process.Dispose(); }
        }
    }
}
