using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Windows.Forms;
using Obj = System.Collections.Generic.Dictionary<string,object>;

namespace Nexo.Windows
{
    internal sealed class NativeDialogs
    {
        readonly Form owner;
        internal NativeDialogs(Form form) { owner=form; }
        static string Title(Obj args,string fallback)
        {
            string t=args.Get("title").Trim();
            return t.Length>0 && t.Length<=160 && !t.Any(Char.IsControl) ? t : fallback;
        }
        static string[] Extensions(Obj args)
        {
            var values=args.List("extensions").OfType<string>();
            foreach (var filter in args.List("filters").OfType<Obj>())
                values=values.Concat(filter.List("extensions").OfType<string>());
            return values.Select(x=>x.Trim().TrimStart('*','.')).Where(Policy.ValidExtension)
                .Distinct(StringComparer.OrdinalIgnoreCase).Take(80).ToArray();
        }
        internal string[] PickFiles(Obj args)
        {
            var extensions=Extensions(args);
            using (var picker=new OpenFileDialog()) {
                picker.Title=Title(args,"选择数据文件");
                picker.RestoreDirectory=true;
                picker.Multiselect=args.Flag("multiple") || args.List("properties").Contains("multiSelections");
                picker.CheckFileExists=true;
                picker.CheckPathExists=true;
                picker.Filter=extensions.Length==0 ? "所有文件|*.*" :
                    "支持的文件|"+String.Join(";",extensions.Select(x=>"*."+x));
                if (picker.ShowDialog(owner)!=DialogResult.OK) return new string[0];
                if (extensions.Length>0 && picker.FileNames.Any(file=>!extensions.Contains(Path.GetExtension(file).TrimStart('.'),StringComparer.OrdinalIgnoreCase)))
                    throw new ArgumentException("所选文件类型不符合要求。");
                return picker.FileNames.Select(Path.GetFullPath).ToArray();
            }
        }
        internal string PickFolder(Obj args)
        {
            using (var picker=new FolderBrowserDialog()) {
                picker.Description=Title(args,"选择文件夹");
                picker.ShowNewFolderButton=true;
                return picker.ShowDialog(owner)==DialogResult.OK ? Path.GetFullPath(picker.SelectedPath) : "";
            }
        }

        internal object Dialog(Obj args)
        {
            string[] paths;
            if (args.List("properties").Contains("openDirectory")) {
                string folder=PickFolder(args);
                paths=folder.Length==0 ? new string[0] : new[]{folder};
            } else paths=PickFiles(args);
            var response=new Obj { {"canceled",paths.Length==0},{"filePaths",paths} };
            if (paths.Length>0 && args.Flag("exportOptions")) {
                var supported=args.List("supportedFormats").OfType<string>().Where(Policy.ValidExtension).Distinct().Take(12).ToArray();
                if (supported.Length==0) supported=new[]{"png","svg","pdf","pptx"};
                var formats=args.List("defaultFormats").OfType<string>().ToArray();
                using (var prompt=new Form {Text="导出选项",ClientSize=new Size(365,275),FormBorderStyle=FormBorderStyle.FixedDialog,
                        StartPosition=FormStartPosition.CenterParent,ShowInTaskbar=false,MinimizeBox=false,MaximizeBox=false,Font=owner.Font})
                using (var list=new CheckedListBox {Left=18,Top=18,Width=325,Height=150,CheckOnClick=true})
                using (var project=new CheckBox {Text="包含项目文件",Left=18,Top=171,AutoSize=true,Checked=args.Flag("includeProject")})
                using (var cancel=new Button {Text="取消",Left=155,Top=218,Width=88,Height=34,DialogResult=DialogResult.Cancel})
                using (var export=new Button {Text="导出",Left=255,Top=218,Width=88,Height=34,DialogResult=DialogResult.OK}) {
                    foreach (string item in supported) list.Items.Add(item,formats.Contains(item,StringComparer.OrdinalIgnoreCase));
                    if (list.CheckedItems.Count==0) list.SetItemChecked(0,true);
                    prompt.Controls.AddRange(new Control[]{list,project,cancel,export});
                    prompt.AcceptButton=export; prompt.CancelButton=cancel;
                    if (prompt.ShowDialog(owner)!=DialogResult.OK || list.CheckedItems.Count==0)
                        return new { canceled=true,filePaths=new string[0] };
                    response["formats"]=list.CheckedItems.OfType<string>().ToArray();
                    response["includeProject"]=project.Checked;
                }
            }
            return response;
        }

        // This dialog is requested by the core, never by a WebView-supplied
        // destination. Return the path only over the private host reply.
        internal object TranslatedPDFDestination(Obj args)
        {
            string name=args.Get("name");
            if (!Policy.SafeName(name) || !String.Equals(Path.GetExtension(name),".pdf",StringComparison.OrdinalIgnoreCase))
                name="文献 中文版.pdf";
            using (var picker=new SaveFileDialog { Title="导出中文 PDF",FileName=name,Filter="PDF (*.pdf)|*.pdf",
                RestoreDirectory=true,OverwritePrompt=false,CheckPathExists=true,ValidateNames=true,AddExtension=true,DefaultExt="pdf" }) {
                while (picker.ShowDialog(owner)==DialogResult.OK) {
                    string file=Path.GetFullPath(picker.FileName);
                    if (Policy.NewPDFPath(file) && !File.Exists(file) && !Directory.Exists(file))
                        return new { destination=file };
                    MessageBox.Show(owner,"请另存为新的本地 PDF，不能覆盖原件或已有文件。","Nexo",
                        MessageBoxButtons.OK,MessageBoxIcon.Information);
                }
            }
            return new { canceled=true };
        }

        internal string Save(Obj args)
        {
            string name=args.Get("name"), b64=args.Get("base64");
            if (!Policy.SafeName(name)) throw new ArgumentException("文件名或扩展名不受支持。");
            if (!args.ContainsKey("base64") || !(args["base64"] is string)) throw new ArgumentException("缺少导出数据。");
            byte[] bytes=Convert.FromBase64String(b64);
            using (var picker=new SaveFileDialog { Title="另存为",FileName=name,RestoreDirectory=true,
                OverwritePrompt=true,CheckPathExists=true,ValidateNames=true,AddExtension=true,DefaultExt=Path.GetExtension(name).TrimStart('.') }) {
                if (picker.ShowDialog(owner)!=DialogResult.OK) return "";
                string destination=Path.GetFullPath(picker.FileName);
                if (!Policy.SafeName(Path.GetFileName(destination))) throw new ArgumentException("保存名称不受支持。");
                WriteAtomically(destination,bytes);
                return destination;
            }
        }

        internal static void WriteAtomically(string path,byte[] bytes)
        {
            string temp=Path.Combine(Path.GetDirectoryName(path),".nexo-"+Guid.NewGuid().ToString("N")+".tmp");
            try {
                using (var stream=new FileStream(temp,FileMode.CreateNew,FileAccess.Write,FileShare.None)) {
                    stream.Write(bytes,0,bytes.Length); stream.Flush(true);
                }
                if (File.Exists(path)) File.Replace(temp,path,null);
                else File.Move(temp,path);
            } finally {
                if (File.Exists(temp)) File.Delete(temp);
            }
        }

        internal bool OpenExternal(string raw)
        {
            Uri url=Policy.External(raw);
            string target=url.AbsoluteUri;
            // A reauthorization URL may contain an identity hint. Keep it out of the prompt.
            string display=url.GetLeftPart(UriPartial.Path)=="https://auth.openai.com/api/accounts/authorize"
                ? url.GetLeftPart(UriPartial.Path) : target;
            if (MessageBox.Show(owner,"要在默认浏览器中打开这个外部链接吗？\r\n\r\n"+display,
                "Nexo · "+url.IdnHost,MessageBoxButtons.YesNo,MessageBoxIcon.Question,MessageBoxDefaultButton.Button2)!=DialogResult.Yes) return false;
            Process.Start(new ProcessStartInfo(target) {UseShellExecute=true});
            return true;
        }

        // Never execute a file chosen by a model. Reveal it in the native shell instead.
        bool Reveal(string path)
        {
            if (path.Length<3 || !Char.IsLetter(path[0]) || path[1]!=':' || path[2]!='\\' || path.Contains("\"")) return false;
            path=Path.GetFullPath(path);
            bool directory=Directory.Exists(path);
            if (!directory && !File.Exists(path)) return false;
            if (MessageBox.Show(owner,"要在文件资源管理器中显示此位置吗？\r\n\r\n"+path,"Nexo",
                    MessageBoxButtons.YesNo,MessageBoxIcon.Question,MessageBoxDefaultButton.Button2)!=DialogResult.Yes) return false;
            string explorer=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Windows),"explorer.exe");
            Process.Start(new ProcessStartInfo(explorer,(directory?"":"/select,")+"\""+path+"\"") { UseShellExecute=false });
            return true;
        }

        internal object HandleCore(Obj message)
        {
            Obj args=message.Child("args");
            switch (message.Get("method")) {
            case "dialog": return Dialog(args);
            case "translatedPDFDestination": return TranslatedPDFDestination(args);
            case "openExternal":
                try { return OpenExternal(args.Get("url")); }
                catch (System.ComponentModel.Win32Exception) { return false; }
                catch (ArgumentException) { return false; }
            case "openPath": return Reveal(args.Get("path"));
            case "commitExport":
                if (args.Get("path").Length==0) return true;
                return new {error="该导出需要应用商店的目录授权。Windows 下请直接选择导出文件夹。"};
            case "projectFileAccess": return new {error="Windows 不支持 macOS 安全书签，请重新选择本地目录。",code="PROJECT_ACCESS"};
            default: return false;
            }
        }
    }
}
