using System;
using System.Collections.Generic;
using System.IO;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using Obj = System.Collections.Generic.Dictionary<string,object>;

namespace Nexo.Windows
{
    // CurrentUser protection and separate purpose entropy per provider.
    // Secret-bearing RPCs stay on the host side of the UI bridge.
    internal sealed class CredentialVault
    {
        readonly string folder;
        readonly Func<string,string,bool,Task> load;
        readonly SemaphoreSlim sequence=new SemaphoreSlim(1,1);
        internal CredentialVault(string profile,Func<string,string,bool,Task> loadSecret)
        {
            folder=Path.Combine(profile,"credentials");
            Directory.CreateDirectory(folder);
            load=loadSecret;
        }
        string FilePath(string provider)
        {
            if (!Policy.IsProvider(provider) && !Policy.ManagedID(provider)) throw new ArgumentException("不支持此密钥提供商。");
            return Path.Combine(folder,provider+".dpapi");
        }
        static byte[] Entropy(string provider) { return Encoding.UTF8.GetBytes("Nexo.windows.v1."+provider); }
        static byte[] Protect(string provider,string key)
        {
            var secret=Encoding.UTF8.GetBytes(key);
            try {return ProtectedData.Protect(secret,Entropy(provider),DataProtectionScope.CurrentUser);}
            finally {Array.Clear(secret,0,secret.Length);}
        }
        string Read(string provider)
        {
            string path=FilePath(provider);
            if (!File.Exists(path)) return "";
            if (new FileInfo(path).Length>16384) throw new InvalidDataException("密钥文件异常。");
            byte[] bytes=ProtectedData.Unprotect(File.ReadAllBytes(path),Entropy(provider),DataProtectionScope.CurrentUser);
            try {
                string value=Encoding.UTF8.GetString(bytes);
                if (String.IsNullOrEmpty(value)||!Policy.ValidKey(value)) throw new InvalidDataException("密钥无效。");
                return value;
            } finally {Array.Clear(bytes,0,bytes.Length);}
        }
        internal async Task<List<string>> RestoreAsync()
        {
            var failed=new List<string>();
            foreach (string provider in Policy.Providers) {
                try {
                    string key=Read(provider);
                    if (key.Length!=0) await load(provider,key,false);
                } catch { failed.Add(provider); }
            }
            return failed;
        }
        internal async Task<object> UpdateAsync(Obj args)
        {
            string provider=args.Get("provider");
            if (!Policy.IsProvider(provider)) throw new ArgumentException();
            string path=FilePath(provider);
            await sequence.WaitAsync();
            try {
                string mode=args.Get("mode");
                if (!Policy.KeyMode(mode,args.ContainsKey("key"),args.Get("key"))) throw new ArgumentException();
                if (mode=="restore") {
                    string saved=Read(provider);
                    await load(provider,saved,false);
                    return new {provider=provider,configured=saved.Length>0};
                }
                if (mode=="temporary") {
                    await load(provider,args.Get("key"),true);
                    return new {provider=provider,configured=true};
                }
                if (!args.ContainsKey("key")) {
                    bool valid=false;
                    try { valid=Read(provider).Length>0; } catch {}
                    return new { provider=provider,configured=valid };
                }
                string key=args["key"] as string;
                if (!Policy.ValidKey(key)) throw new ArgumentException("密钥应为 12 至 300 个字符，不能包含空白。");
                byte[] encrypted=key.Length==0 ? null : Protect(provider,key);
                // Validate the request in the core first. A rejected change must never
                // replace the user's previously saved credential.
                await load(provider,key,false);
                Exception failed=null;
                try {
                    if (encrypted==null) File.Delete(path);
                    else NativeDialogs.WriteAtomically(path,encrypted);
                } catch (Exception ex) { failed=ex; }
                if (failed!=null) {
                    string old="";
                    try {old=Read(provider);} catch {}
                    await load(provider,old,false);
                    throw new IOException("无法保存密钥，已还原本地状态。");
                }
                return new {provider=provider,configured=key.Length>0};
            } finally {sequence.Release();}
        }

        // The core derives this ID from the configured gateway. Never take a
        // storage name, gateway address or verification flag from the WebView.
        internal async Task ManagedAsync(string id,string operation,string token,Func<string,bool,Task> apply)
        {
            if(!Policy.ManagedID(id))throw new ArgumentException();
            await sequence.WaitAsync();
            try {
                string previous=Read(id);
                if(operation=="restore"){
                    if(previous.Length>0)await apply(previous,false);
                    return;
                }
                if(operation=="disconnect")token="";
                else if(operation!="connect" || !Policy.ManagedToken(token))throw new ArgumentException();
                var encrypted=token.Length==0 ? null : Protect(id,token);
                await apply(token,encrypted!=null);
                Exception failed=null;
                try {
                    if(encrypted==null)File.Delete(FilePath(id));
                    else NativeDialogs.WriteAtomically(FilePath(id),encrypted);
                } catch(Exception error){failed=error;}
                if(failed!=null){
                    await apply(previous,false);
                    throw new IOException("平台凭证未能保存。",failed);
                }
            } finally {sequence.Release();}
        }
    }
}
