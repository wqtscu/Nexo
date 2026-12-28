// Windows host trust boundaries. These checks apply in addition to the Node-side allowlist.
using System;
using System.Collections.Generic;
using System.IO;
using System.Text.RegularExpressions;

namespace Nexo.Windows
{
    // Exact file names returned by the capture dialog, once per selected file.
    // Do not accept files chosen for another workflow or paths typed by page code.
    internal sealed class CaptureSelection
    {
        readonly HashSet<string> files = new HashSet<string>(StringComparer.Ordinal);
        internal void Replace(string purpose, string[] selected)
        {
            files.Clear();
            if(purpose == "notebookAttach" && selected != null && selected.Length <= 100)
                foreach(string item in selected) if(!String.IsNullOrEmpty(item)) files.Add(item);
        }
        internal bool Take(string file) { return files.Remove(file); }
    }

    // Battery analysis can repeat with different column choices. The current
    // batch remains available only through the panel and is bounded at 12 files.
    internal sealed class BatterySelection
    {
        readonly HashSet<string> files = new HashSet<string>(StringComparer.Ordinal);
        internal void Replace(string purpose, string[] selected)
        {
            files.Clear();
            if(purpose=="notebookBattery" && selected!=null && selected.Length<=12)
                foreach(string item in selected) if(!String.IsNullOrEmpty(item)) files.Add(item);
        }
        internal bool Has(string path) {return files.Contains(path);}
    }

    // A single .nexoagent selection permits one inspection, then one install.
    // Node verifies the package against the exact reference shown at review.
    internal sealed class AgentSelection
    {
        string candidate;
        bool reviewed;
        internal void Replace(string purpose,string[] paths)
        {
            reviewed=false;
            candidate=purpose=="marketInspectFile" && paths!=null && paths.Length==1 &&
                !String.IsNullOrEmpty(paths[0]) && paths[0].EndsWith(".nexoagent",StringComparison.OrdinalIgnoreCase)
                ? paths[0] : null;
        }
        internal bool Inspect(string path)
        {
            if(candidate==null || reviewed || path!=candidate) return false;
            reviewed=true;
            return true;
        }
        internal bool Install(string path)
        {
            if(!reviewed || path!=candidate) return false;
            Replace("",null);
            return true;
        }
    }

    internal static class Policy
    {
        internal const string Host = "nexo.local";
        internal static bool WorkflowLogin(string origin, string password)
        {
            Uri url;
            return !String.IsNullOrEmpty(origin) && !String.IsNullOrEmpty(password) &&
                Regex.IsMatch(origin,@"\Ahttp://127\.0\.0\.1:[1-9][0-9]{0,4}\z") &&
                Uri.TryCreate(origin,UriKind.Absolute,out url) && !url.IsDefaultPort &&
                Regex.IsMatch(password,@"\A[0-9a-f]{64}\z");
        }
        internal static bool WorkflowResource(string origin,string url)
        {
            return !String.IsNullOrEmpty(url) && url.StartsWith(origin+"/",StringComparison.Ordinal) &&
                url.IndexOf('\\')<0 && !Regex.IsMatch(url,@"[\p{Cc}\p{Cf}]");
        }
        internal static bool WorkflowDownload(string origin,string url)
        {
            return WorkflowResource(origin,url) && url.StartsWith(origin+"/gradio_api/file=",StringComparison.Ordinal);
        }
        internal const string Home = "https://nexo.local/index.html";
        internal const string KeyPrefix = "__host_key__:";
        internal const string McpPrefix = "__host_mcp__:";
        internal static bool ValidConfig(string text,string url)
        {
            if(String.IsNullOrEmpty(text) || text.Length>512 || String.IsNullOrEmpty(url) || url.Length>64 ||
                !Regex.IsMatch(url,@"\Ahttp://127\.0\.0\.1:[1-9][0-9]{0,4}/mcp\z")) return false;
            return Regex.IsMatch(text,@"\A\[mcp_servers\.nexo\]\nurl = """+Regex.Escape(url)+
                @"""\nhttp_headers = \{ Authorization = ""Bearer [A-Za-z0-9_-]{43}"" \}\ndefault_tools_approval_mode = ""prompt""\z");
        }
        internal const int MiB = 1024 * 1024;
        internal static int RequestLimit(string method)
        {
            if (method=="voiceFinish" || method=="windows.addRecording") return 26*MiB;
            if (method=="importChatImage") return 24*MiB;
            return 2*MiB;
        }
        internal const int MaxMessage = 64 * MiB; // Includes base64 and JSON wrapper.
        internal const int MaxResponse = 96 * MiB;
        internal static readonly string[] Providers = { "deepseek", "openai", "anthropic", "qwen", "kimi" };

        internal static bool Local(string text, bool document)
        {
            Uri url;
            if (!Uri.TryCreate(text, UriKind.Absolute, out url) || url.Scheme != Uri.UriSchemeHttps ||
                !url.IsDefaultPort || !String.Equals(url.Host, Host, StringComparison.OrdinalIgnoreCase) ||
                url.UserInfo.Length != 0 || text.IndexOf('\\') >= 0) return false;
            if (!document) return true;
            return (url.AbsolutePath == "/index.html" || url.AbsolutePath == "/") && url.Query.Length == 0;
        }

        internal static bool MayRequestMicrophone(string source,string request,bool interactive,bool microphone,bool testing)
        {
            return !testing && microphone && interactive && Local(source,true) && Local(request,true);
        }

        internal static Uri External(string raw)
        {
            Uri url;
            if (String.IsNullOrEmpty(raw) || raw.Length > 4096 ||
                !raw.StartsWith("https://", StringComparison.OrdinalIgnoreCase) || raw.IndexOf('\\') >= 0 ||
                Regex.IsMatch(raw, @"[\p{Cc}\p{Cf}]") || !Uri.TryCreate(raw, UriKind.Absolute, out url) ||
                url.Scheme != Uri.UriSchemeHttps || url.UserInfo.Length != 0 || url.Host.Length == 0)
                throw new ArgumentException("仅支持完整的 HTTPS 链接。");
            return url;
        }

        internal static bool ValidId(string id)
        {
            return !String.IsNullOrEmpty(id) && id.Length <= 160 &&
                !id.StartsWith("__host_", StringComparison.OrdinalIgnoreCase) && !Regex.IsMatch(id, @"[\p{Cc}\p{Cf}]");
        }

        internal static bool CanForward(ISet<string> methods, string method, IDictionary<string,object> args)
        {
            if (!methods.Contains(method) || method.StartsWith("host.",StringComparison.Ordinal) ||
                method.StartsWith("_",StringComparison.Ordinal) ||
                method == "windows.mcpCopy" || method == "windows.managedID" ||
                method == "credentialsKeychainLoad" || method == "commercialCredentialLoad" ||
                method == "credentialsSave" || method.StartsWith("credentialsFile",StringComparison.Ordinal)) return false;
            return !args.ContainsKey("apiKey");
        }

        // The isolated study window can only open bundled tools, run paper data and
        // browse a saved record. It cannot pick files, use secrets, call chat or change settings.
        internal static bool StudyMethod(string method, IDictionary<string,object> args=null)
        {
            switch(method){
                // The market first attaches the bundled tool to an empty, isolated chat.
                case "marketStartComparisonExample":
                case "createSession": return args!=null && args.Count==0;
                case "marketInputEvidence":
                    object port;
                    return args!=null && args.Count==3 && args.ContainsKey("id") && args.ContainsKey("messageId")
                        && args.TryGetValue("port",out port) && (Equals(port,"file") || Equals(port,"paper"));
                case "marketList": case "windows.studies": case "marketInstall": case "marketStart":
                case "sessionGet": case "windows.runStudy": case "marketResultPreview":
                case "marketResultDestinations": case "marketSaveResultToRecord":
                case "notebookState": case "notebookDatabaseState": case "notebookDomainCatalog":
                case "researchResources": case "researchReadResult": case "researchBacklinks":
                case "researchRecordResults": case "researchOpenRunSource": return true;
                default: return false;
            }
        }

        internal static int WindowPreset(string preset)
        {
            return preset=="compact"?560:preset=="standard"?1100:preset=="wide"?1320:0;
        }

        internal static bool IsProvider(string provider)
        {
            return Array.IndexOf(Providers,provider) >= 0;
        }

        internal static bool KeyMode(string mode,bool supplied,string key)
        {
            if (mode=="restore") return !supplied;
            if (mode=="temporary") return supplied && !String.IsNullOrEmpty(key) && ValidKey(key);
            return (mode=="" || mode=="save") && (!supplied || ValidKey(key));
        }

        internal static int PurgeCount(object ids)
        {
            var list=ids as object[];
            if (list==null || list.Length==0 || list.Length>1000) return 0;
            var seen=new HashSet<string>();
            foreach(object value in list) {
                var id=value as string;
                if (String.IsNullOrWhiteSpace(id)||id.Length>128||!seen.Add(id)) return 0;
            }
            return list.Length;
        }

        internal static bool ValidKey(string text)
        {
            return text != null && (text.Length == 0 || (text.Length >= 12 && text.Length <= 300 &&
                !Regex.IsMatch(text, @"[\s\p{Cc}\p{Cf}]")));
        }
        internal static bool ManagedID(string id)
        {
            return id!=null && Regex.IsMatch(id,@"\Anexo-managed-[a-f0-9]{64}\z");
        }
        internal static bool ManagedToken(string value)
        {
            return value!=null && Regex.IsMatch(value,@"\Anexo_[A-Za-z0-9_-]{32,240}\z");
        }

        internal static bool ValidExtension(string ext)
        {
            return Regex.IsMatch(ext ?? "", @"\A[A-Za-z0-9][A-Za-z0-9_-]{0,20}\z");
        }

        internal static bool NewPDFPath(string file)
        {
            return !String.IsNullOrEmpty(file) && Regex.IsMatch(file, @"\A[A-Za-z]:\\[^:]+\z") &&
                file.EndsWith(".pdf",StringComparison.OrdinalIgnoreCase) && SafeName(System.IO.Path.GetFileName(file));
        }

        internal static bool SafeName(string name)
        {
            return !String.IsNullOrWhiteSpace(name) && name.Length <= 180 &&
                name == name.Trim() && !name.EndsWith(".", StringComparison.Ordinal) &&
                !Regex.IsMatch(name, @"[\p{Cc}\p{Cf}\\/:""<>|?*]") &&
                !Regex.IsMatch(name, @"\A(?:CON|AUX|PRN|NUL|COM\d|LPT\d)(?:\.|$)",RegexOptions.IgnoreCase) &&
                !Regex.IsMatch(name, @"\.(?:exe|com|lnk|url|scf|bat|cmd|vbs|vbe|js|jse|wsf|wsh|ps1|psm1|psd1|msi|msp|hta|scr|reg|dll|cpl|pif|inf|application|chm|mde|xll|desktop|appref-ms|sct|msc|library-ms|search-ms|jar|gadget)\z",RegexOptions.IgnoreCase);
        }
    }
}
