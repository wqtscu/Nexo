using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Security.Principal;
using System.Text;

namespace Nexo.Isolation
{
    internal static class Native
    {
        [StructLayout(LayoutKind.Sequential)]
        internal struct SA { public int size; public IntPtr descriptor; public int inherit; }
        [StructLayout(LayoutKind.Sequential)]
        internal struct Caps { public IntPtr sid, list; public uint count, reserved; }
        [StructLayout(LayoutKind.Sequential)]
        internal struct Start
        {
            public uint size;
            public IntPtr reserved, desktop, title;
            public uint x,y,cx,cy,charsX,charsY,fill,flags;
            public ushort show, reservedCount;
            public IntPtr reserved2, stdin, stdout, stderr, attributes;
        }
        [StructLayout(LayoutKind.Sequential)]
        internal struct ProcessInfo { public IntPtr process, thread; public uint pid, tid; }
        [StructLayout(LayoutKind.Sequential)]
        internal struct JobBasic
        {
            public long cpu, jobCpu;
            public uint flags;
            public UIntPtr minSet,maxSet;
            public uint active;
            public UIntPtr affinity;
            public uint priority,schedule;
        }
        [StructLayout(LayoutKind.Sequential)]
        internal struct JobExtended
        {
            public JobBasic basic;
            public ulong a,b,c,d,e,f;
            public UIntPtr memory, jobMemory, peak, jobPeak;
        }

        [DllImport("userenv.dll", CharSet=CharSet.Unicode, ExactSpelling=true)]
        internal static extern int CreateAppContainerProfile(string name,string label,string description,IntPtr capabilities,uint count,out IntPtr sid);
        [DllImport("userenv.dll", CharSet=CharSet.Unicode, ExactSpelling=true)]
        internal static extern int DeleteAppContainerProfile(string name);
        [DllImport("userenv.dll", CharSet=CharSet.Unicode, ExactSpelling=true)]
        internal static extern int GetAppContainerFolderPath(string sid,out IntPtr folder);
        [DllImport("advapi32.dll")] internal static extern IntPtr FreeSid(IntPtr sid);
        [DllImport("advapi32.dll",SetLastError=true)]
        static extern bool OpenProcessToken(IntPtr process,uint access,out IntPtr token);
        [DllImport("advapi32.dll",SetLastError=true)]
        static extern bool GetTokenInformation(IntPtr token, int infoClass,IntPtr buffer,int length,out int needed);
        [DllImport("advapi32.dll")]
        static extern bool EqualSid(IntPtr first,IntPtr second);
        [DllImport("kernel32.dll",SetLastError=true)]
        internal static extern bool CreatePipe(out IntPtr read,out IntPtr write,ref SA flags,uint size);
        [DllImport("kernel32.dll",SetLastError=true)]
        internal static extern bool SetHandleInformation(IntPtr handle,uint mask,uint flags);
        [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)]
        internal static extern IntPtr CreateJobObject(IntPtr attributes,string name);
        [DllImport("kernel32.dll",SetLastError=true)]
        internal static extern bool SetInformationJobObject(IntPtr job,int kind,ref JobExtended limits,uint size);
        [DllImport("kernel32.dll",SetLastError=true)]
        static extern bool IsProcessInJob(IntPtr process,IntPtr job,out bool inside);
        [DllImport("kernel32.dll",SetLastError=true)]
        internal static extern bool InitializeProcThreadAttributeList(IntPtr list,int count,int flags,ref IntPtr size);
        [DllImport("kernel32.dll",SetLastError=true)]
        internal static extern bool UpdateProcThreadAttribute(IntPtr list,uint flags,IntPtr key,IntPtr data,IntPtr size,IntPtr old,IntPtr used);
        [DllImport("kernel32.dll")] internal static extern void DeleteProcThreadAttributeList(IntPtr list);
        [DllImport("kernel32.dll",SetLastError=true,CharSet=CharSet.Unicode,ExactSpelling=true)]
        internal static extern bool CreateProcessW(string exe,StringBuilder command,IntPtr processAttrs,IntPtr threadAttrs,
            bool inherit,uint flags,IntPtr environment,string cwd,ref Start start,out ProcessInfo result);
        [DllImport("kernel32.dll",SetLastError=true)]
        internal static extern uint ResumeThread(IntPtr thread);
        [DllImport("kernel32.dll")]
        internal static extern bool TerminateProcess(IntPtr process,uint exit);
        [DllImport("kernel32.dll")]
        internal static extern uint WaitForSingleObject(IntPtr handle,uint ms);
        [DllImport("kernel32.dll",SetLastError=true)]
        internal static extern bool GetExitCodeProcess(IntPtr process,out uint code);
        [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);

        internal static void Check(bool result)
        {
            if (!result) throw new Win32Exception(Marshal.GetLastWin32Error());
        }
        internal static void Close(ref IntPtr h)
        {
            if(h!=IntPtr.Zero) {CloseHandle(h);h=IntPtr.Zero;}
        }
        // TokenIsAppContainer=29, TokenCapabilities=30, TokenAppContainerSid=31,
        // TokenIntegrityLevel=25. All are inspected on the suspended child.
        internal static void Verify(IntPtr process,IntPtr job,IntPtr sid)
        {
            bool assigned;
            Check(IsProcessInJob(process,job,out assigned));
            if (!assigned) throw new UnauthorizedAccessException();
            IntPtr token=IntPtr.Zero, buf=IntPtr.Zero;
            try {
                Check(OpenProcessToken(process,8,out token));
                buf=Marshal.AllocHGlobal(8192);
                int required;
                Check(GetTokenInformation(token,29,buf,8192,out required));
                if (Marshal.ReadInt32(buf)!=1) throw new UnauthorizedAccessException();
                Check(GetTokenInformation(token,30,buf,8192,out required));
                if (Marshal.ReadInt32(buf)!=0) throw new UnauthorizedAccessException();
                Check(GetTokenInformation(token,31,buf,8192,out required));
                if (!EqualSid(Marshal.ReadIntPtr(buf),sid)) throw new UnauthorizedAccessException();
                Check(GetTokenInformation(token,25,buf,8192,out required));
                string label=new SecurityIdentifier(Marshal.ReadIntPtr(buf)).Value;
                if (label!="S-1-16-4096" && label!="S-1-16-0") throw new UnauthorizedAccessException();
            } finally {
                Close(ref token);
                if(buf!=IntPtr.Zero) Marshal.FreeHGlobal(buf);
            }
        }
    }
}
