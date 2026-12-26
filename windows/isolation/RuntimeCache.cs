using System;
using System.IO;
using System.Security.AccessControl;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Collections.Generic;
using System.Text;
using System.Threading;

namespace Nexo.Isolation
{
    internal sealed class RuntimeCache
    {
        readonly string source;
        readonly Dictionary<string,string> inventory=new Dictionary<string,string>(StringComparer.OrdinalIgnoreCase);
        readonly Dictionary<string,byte[]> embedded=new Dictionary<string,byte[]>(StringComparer.OrdinalIgnoreCase);
        readonly string state;
        internal readonly string engine;
        internal readonly string leases;

        static DirectorySecurity Permissions(bool publicRuntime)
        {
            var acl=new DirectorySecurity();
            acl.SetAccessRuleProtection(true,false);
            const InheritanceFlags children=InheritanceFlags.ContainerInherit|InheritanceFlags.ObjectInherit;
            var owner=WindowsIdentity.GetCurrent().User;
            foreach(var sid in new[]{owner,new SecurityIdentifier(WellKnownSidType.LocalSystemSid,null)})
                acl.AddAccessRule(new FileSystemAccessRule(sid,FileSystemRights.FullControl,children,PropagationFlags.None,AccessControlType.Allow));
            // No user data is ever staged here. Only public, release-pinned libraries.
            if (publicRuntime) acl.AddAccessRule(new FileSystemAccessRule(new SecurityIdentifier("S-1-15-2-1"),
                FileSystemRights.ReadAndExecute,children,PropagationFlags.None,AccessControlType.Allow));
            return acl;
        }

        static byte[] Resource(string name)
        {
            using(var stream=Assembly.GetExecutingAssembly().GetManifestResourceStream(name))
            using(var ms=new MemoryStream()) {
                if(stream==null) throw new InvalidDataException();
                stream.CopyTo(ms);return ms.ToArray();
            }
        }

        static void NoLink(string path)
        {
            if((File.GetAttributes(path)&FileAttributes.ReparsePoint)!=0) throw new UnauthorizedAccessException();
        }
        static string Hex(byte[] hash){return BitConverter.ToString(hash).Replace("-","").ToLowerInvariant();}
        static string Hash(byte[] bytes){using(var sha=SHA256.Create())return Hex(sha.ComputeHash(bytes));}
        static string HashFile(string path)
        {
            NoLink(path);
            using(var stream=new FileStream(path,FileMode.Open,FileAccess.Read,FileShare.Read,65536,FileOptions.SequentialScan))
            using(var sha=SHA256.Create())return Hex(sha.ComputeHash(stream));
        }
        void Add(string file,byte[] payload)
        {
            inventory.Add(file,Hash(payload));embedded.Add(file,payload);
        }
        internal RuntimeCache()
        {
            source=Path.Combine(AppDomain.CurrentDomain.BaseDirectory,"runtime","python");
            NoLink(source);
            var local=Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            if(!Path.IsPathRooted(local)||local.StartsWith(@"\\",StringComparison.Ordinal))throw new InvalidDataException();
            var parent=Directory.CreateDirectory(Path.Combine(local,"Nexo")).FullName;
            NoLink(parent);
            state=Path.Combine(parent,"Isolated");
            Directory.CreateDirectory(state,Permissions(false));
            NoLink(state);
            leases=Path.Combine(state,"leases");
            Directory.CreateDirectory(leases,Permissions(false));
            NoLink(leases);
            var index=Resource("engine.index");
            foreach(var line in Encoding.ASCII.GetString(index).Split(new[]{'\r','\n'},StringSplitOptions.RemoveEmptyEntries)){
                var pair=line.Split('\t');
                if(pair.Length!=2 || pair[0].Length!=64 || pair[1].Contains("..") || pair[1].Contains(":") ||
                    Path.IsPathRooted(pair[1])) throw new InvalidDataException();
                inventory.Add(pair[1].Replace('/','\\'),pair[0]);
            }
            Add("runner.py",Resource("runner.py"));
            Add("python312._pth",Encoding.ASCII.GetBytes("python312.zip\r\n.\r\nLib/site-packages\r\n"));
            string version=Hash(Encoding.ASCII.GetBytes(Hash(index)+inventory["runner.py"]+inventory["python312._pth"]));
            engine=Path.Combine(state,"py-"+version.Substring(0,24));
        }

        FileStream Lock()
        {
            string file=Path.Combine(state,"prepare.lock");
            for(int count=0;;count++){
                try{return new FileStream(file,FileMode.OpenOrCreate,FileAccess.ReadWrite,FileShare.None);}
                catch(IOException){if(count>1200)throw;Thread.Sleep(100);}
            }
        }
        // Enumerate without following junctions. Reject extra modules and modified files.
        int Validate(string dir)
        {
            NoLink(dir);
            int seen=0;
            foreach(var path in Directory.EnumerateFileSystemEntries(dir)){
                NoLink(path);
                if(Directory.Exists(path)){seen+=Validate(path);continue;}
                string key=path.Substring(engine.Length+1), signature;
                if(!inventory.TryGetValue(key,out signature) || HashFile(path)!=signature)throw new InvalidDataException();
                seen++;
            }
            return seen;
        }
        internal void Prepare()
        {
            if(!inventory.ContainsKey("python.exe") || inventory["python.exe"]!=HashFile(Path.Combine(source,"python.exe")))
                throw new InvalidDataException();
            if(!Directory.Exists(engine)){
                using(Lock()){
                    if(!Directory.Exists(engine)){
                        string stage=Path.Combine(state,"build-"+Guid.NewGuid().ToString("N"));
                        Directory.CreateDirectory(stage,Permissions(true));NoLink(stage);
                        foreach(var entry in inventory){
                            string dest=Path.Combine(stage,entry.Key);
                            Directory.CreateDirectory(Path.GetDirectoryName(dest));
                            byte[] payload;
                            if(embedded.TryGetValue(entry.Key,out payload)) File.WriteAllBytes(dest,payload);
                            else {
                                string src=Path.Combine(source,entry.Key);
                                NoLink(src);
                                // Do not use copy-on-write links, inherited source ACLs or alternate streams.
                                using(var input=new FileStream(src,FileMode.Open,FileAccess.Read,FileShare.Read))
                                using(var sha=SHA256.Create()){
                                    // Validate the opened source before placing any byte in the public library tree.
                                    if(input.Length>256*1024*1024 || Hex(sha.ComputeHash(input))!=entry.Value)
                                        throw new InvalidDataException();
                                    input.Position=0;
                                    using(var output=new FileStream(dest,FileMode.CreateNew,FileAccess.Write,FileShare.None))
                                        input.CopyTo(output);
                                }
                            }
                            if(HashFile(dest)!=entry.Value)throw new InvalidDataException();
                        }
                        Directory.Move(stage,engine);
                    }
                }
            }
        }
        internal void Ensure()
        {
            Prepare();
            if(!Directory.GetAccessControl(engine).AreAccessRulesProtected || Validate(engine)!=inventory.Count)
                throw new InvalidDataException();
        }
    }

    internal sealed class Profile : IDisposable
    {
        const string Prefix="Nexo.Isolated.Step.";
        readonly string leasePath, name;
        FileStream lease;
        internal IntPtr sid;
        internal string folder;
        internal readonly string canary;

        static void Recover(string dir)
        {
            // A killed helper cannot run finally. Only clean our own expired leases.
            foreach(string path in Directory.EnumerateFiles(dir,"*.lease")){
                string id=Path.GetFileNameWithoutExtension(path);Guid parsed;
                if(!Guid.TryParseExact(id,"N",out parsed)) continue;
                try{
                    using(var stale=new FileStream(path,FileMode.Open,FileAccess.Read,FileShare.None)){
                        if(stale.Length!=1 || stale.ReadByte()!=1)continue;
                        if(Native.DeleteAppContainerProfile(Prefix+id)<0)continue;
                    }
                    File.Delete(path);
                    File.Delete(Path.Combine(dir,id+".test"));
                } catch(IOException){} catch(UnauthorizedAccessException){}
            }
        }

        internal Profile(string dir,bool test)
        {
            Recover(dir);
            string id=Guid.NewGuid().ToString("N");
            name=Prefix+id;
            leasePath=Path.Combine(dir,id+".lease");
            canary=Path.Combine(dir,id+".test");
            lease=new FileStream(leasePath,FileMode.CreateNew,FileAccess.Write,FileShare.None);
            try{
                // A profile is never reused or opened if it already exists.
                IntPtr raw;
                int result=Native.CreateAppContainerProfile(name,"Nexo Python","Nexo isolated task",IntPtr.Zero,0,out raw);
                if(result!=0 || raw==IntPtr.Zero)throw new UnauthorizedAccessException();
                sid=raw;
                lease.WriteByte(1);lease.Flush(true);
                IntPtr memory;
                int hr=Native.GetAppContainerFolderPath(new SecurityIdentifier(sid).Value,out memory);
                if(hr!=0 || memory==IntPtr.Zero)throw new UnauthorizedAccessException();
                try{folder=Marshal.PtrToStringUni(memory);}finally{Marshal.FreeCoTaskMem(memory);}
                if(!Path.IsPathRooted(folder)||!Directory.Exists(folder))throw new InvalidDataException();
                if(test)using(File.Create(canary)){}
            }catch{Dispose();throw;}
        }
        public void Dispose()
        {
            bool removed=true;
            if(sid!=IntPtr.Zero){
                Native.FreeSid(sid);sid=IntPtr.Zero;
                removed=Native.DeleteAppContainerProfile(name)>=0;
            }
            if(lease!=null){lease.Dispose();lease=null;}
            try{if(removed)File.Delete(leasePath);File.Delete(canary);}catch(IOException){}
        }
    }
}
