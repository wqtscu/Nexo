using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Reflection;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;
using Obj = System.Collections.Generic.Dictionary<string, object>;

[assembly: AssemblyTitle("Nexo")]
[assembly: AssemblyProduct("Nexo")]
[assembly: AssemblyDescription("Nexo for Windows")]
[assembly: AssemblyVersion("0.63.6.0")]
[assembly: AssemblyFileVersion("0.63.6.0")]

namespace Nexo.Windows
{
    internal static class Program
    {
        [STAThread]
        static int Main(string[] args)
        {
            if(args.Length==1 && args[0]=="--local-sample-labels")return SampleLabels.Run();
            bool study=args.Length==1 && args[0]=="--study-smoke";
            bool smoke=study || (args.Length==1 && args[0]=="--ui-smoke");
            if(args.Length>0 && !smoke)return 2;
            string temporary=null;
            try {
                if(smoke){
                    foreach(string name in new[]{"WEBVIEW2_USER_DATA_FOLDER","WEBVIEW2_BROWSER_EXECUTABLE_FOLDER",
                        "WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS","WEBVIEW2_PIPE_FOR_SCRIPT_DEBUGGER"})
                        Environment.SetEnvironmentVariable(name,null);
                    var local=Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
                    if(!Path.IsPathRooted(local))return 3;
                    var root=Directory.CreateDirectory(Path.Combine(local,"Nexo"));
                    if((root.Attributes&FileAttributes.ReparsePoint)!=0)return 3;
                    var qa=Directory.CreateDirectory(Path.Combine(root.FullName,"qa"));
                    if((qa.Attributes&FileAttributes.ReparsePoint)!=0)return 3;
                    string fresh=Path.Combine(qa.FullName,"ui-"+Guid.NewGuid().ToString("N"));
                    if(Directory.Exists(fresh))return 3;
                    if((Directory.CreateDirectory(fresh).Attributes&FileAttributes.ReparsePoint)!=0)return 3;
                    temporary=fresh;
                }
                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                using (var window = new NexoWindow(temporary,study)) {
                    Application.ThreadException += delegate {
                        window.Fail("窗口遇到异常，请关闭 Nexo 后重试。");
                    };
                    Application.Run(window);
                    return window.ExitCode;
                }
            } catch {
                if(smoke)return 4;
                MessageBox.Show("Nexo 无法启动。请完整解压安装包，检查 .NET Framework 4.8 与 Microsoft Edge WebView2 运行时。",
                    "Nexo", MessageBoxButtons.OK, MessageBoxIcon.Error);
                return 1;
            } finally {
                if(temporary!=null)for(int i=0;i<8;i++){
                    try{if(Directory.Exists(temporary))RemoveTemporary(temporary);break;}
                    catch(IOException){Thread.Sleep(250);}
                    catch(UnauthorizedAccessException){break;}
                }
            }
        }

        static void RemoveTemporary(string path)
        {
            if((File.GetAttributes(path)&FileAttributes.ReparsePoint)!=0)throw new UnauthorizedAccessException();
            foreach(string file in Directory.EnumerateFiles(path)){
                if((File.GetAttributes(file)&FileAttributes.ReparsePoint)!=0)throw new UnauthorizedAccessException();
                File.Delete(file);
            }
            foreach(string sub in Directory.EnumerateDirectories(path))RemoveTemporary(sub);
            Directory.Delete(path);
        }
    }

    internal sealed partial class NexoWindow : Form
    {
        readonly AgentSelection agent = new AgentSelection();
        readonly Dictionary<string,TaskCompletionSource<string>> copies =
            new Dictionary<string,TaskCompletionSource<string>>(StringComparer.Ordinal);
        readonly BatterySelection battery = new BatterySelection();
        readonly CaptureSelection capture = new CaptureSelection();
        readonly string root = Path.GetFullPath(AppDomain.CurrentDomain.BaseDirectory);
        readonly string profile = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Nexo");
        readonly Panel cover = new Panel { Dock=DockStyle.Fill, BackColor=Color.White };
        readonly Label details = new Label { Dock=DockStyle.Fill, TextAlign=ContentAlignment.MiddleCenter,
            Text="正在启动 Nexo…", ForeColor=Color.FromArgb(48,52,65) };
        readonly Button runtime = new Button { Text="获取 WebView2", Width=160, Height=36, Visible=false };
        readonly NativeDialogs dialogs;
        readonly HashSet<string> requests = new HashSet<string>(StringComparer.Ordinal);
        readonly Dictionary<string,TaskCompletionSource<string>> privateCalls =
            new Dictionary<string,TaskCompletionSource<string>>(StringComparer.Ordinal);
        string managedID="";
        readonly SemaphoreSlim modal = new SemaphoreSlim(1,1);
        HashSet<string> methods;
        WebView2 browser;
        CoreWebView2 core;
        NodeSession node;
        CredentialVault vault;
        bool stopped, closing, opened;

        readonly bool smoke, studySmoke;
        readonly System.Windows.Forms.Timer deadline;
        bool freshBootstrap;
        internal int ExitCode {get;private set;}
        internal NexoWindow(string testProfile,bool study)
        {
            smoke=testProfile!=null;
            studySmoke=smoke && study;
            if(smoke){
                profile=testProfile;
                ExitCode=5;
                deadline=new System.Windows.Forms.Timer {Interval=studySmoke?150000:45000};
                deadline.Tick+=delegate{ExitCode=6;Close();};
            }
            Text="Nexo";
            StartPosition=FormStartPosition.CenterScreen;
            AutoScaleMode=AutoScaleMode.Dpi;
            ClientSize=new Size(1320,850);
            MinimumSize=new Size(560,540);
            Font=new Font("Microsoft YaHei UI",10);
            Icon=Icon.ExtractAssociatedIcon(Application.ExecutablePath);
            dialogs=new NativeDialogs(this);
            var close=new Button { Text="关闭", Width=96, Height=36, DialogResult=DialogResult.Cancel };
            close.Click+=delegate {Close();};
            runtime.Click+=delegate {
                try {dialogs.OpenExternal("https://developer.microsoft.com/microsoft-edge/webview2/");}
                catch {MessageBox.Show(this,"请通过 Microsoft 官网获取 WebView2 Evergreen 运行时。","Nexo");}
            };
            var actions=new FlowLayoutPanel { Height=60, Dock=DockStyle.Bottom, FlowDirection=FlowDirection.RightToLeft, Padding=new Padding(10,0,10,0) };
            actions.Controls.AddRange(new Control[]{close,runtime});
            cover.Controls.Add(details);
            cover.Controls.Add(actions);
            Controls.Add(cover);
            SetupMenus();
        }

        protected override async void OnShown(EventArgs e)
        {
            base.OnShown(e);
            SizeWorkspace("wide");
            if(smoke)deadline.Start();
            string stage="缺少 Windows 界面或方法清单，请完整解压安装包。";
            bool webStage=false;
            try {
                string ui=Path.Combine(root,"windows","ui");
                if (!File.Exists(Path.Combine(ui,"index.html"))) throw new FileNotFoundException();
                methods=Wire.ReadMethods(Path.Combine(root,"windows","methods.json"));
                stage="无法写入本地用户目录，请检查磁盘空间和权限。";
                Directory.CreateDirectory(profile);
                if(!smoke)vault=new CredentialVault(profile,LoadSecret);
                webStage=true;
                stage="无法初始化 Microsoft Edge WebView2，请更新 Evergreen 运行时并确认完整解压程序。";
                CoreWebView2Environment.SetLoaderDllFolderPath(root);
                browser=new WebView2 { Dock=DockStyle.Fill };
                Controls.Add(browser);
                // WinForms docks in reverse z-order. Reserve the menu's actual DPI-scaled
                // height before either fill control takes the remaining client area.
                menu.SendToBack();
                cover.BringToFront();
                var environment=await CoreWebView2Environment.CreateAsync(null, Path.Combine(profile,"WebView2"));
                if (closing) return;
                if(smoke && !String.Equals(Path.GetFullPath(environment.UserDataFolder).TrimEnd('\\'),
                    Path.Combine(profile,"WebView2"),StringComparison.OrdinalIgnoreCase))throw new IOException();
                await browser.EnsureCoreWebView2Async(environment);
                if (closing) return;
                core=browser.CoreWebView2;
                ConfigureBrowser(environment,ui);
                webStage=false;
                stage="无法启动本地计算核心。请检查 runtime\\node\\node.exe、windows\\server.cjs 和数据目录权限。";
                details.Text="正在连接本地计算核心…";
                node=new NodeSession(root,profile,smoke,
                    (msg,line)=>Dispatch(()=>Receive(msg,line)),
                    ()=>Dispatch(()=>Fail("本地计算核心意外退出或响应异常。请确认安装包完整，关闭其他 Nexo 窗口后重新启动。")));
                var failed=smoke ? new List<string>() : await vault.RestoreAsync();
                if(!smoke && !String.IsNullOrEmpty(Environment.GetEnvironmentVariable("NEXO_MANAGED_GATEWAY_URL"))){
                    try {
                        managedID=await PrivateRequest("windows.managedID",new {});
                        if(Policy.ManagedID(managedID))await vault.ManagedAsync(managedID,"restore","",ApplyManaged);
                    } catch {failed.Add("Nexo");}
                }
                if (closing || stopped) return;
                if (failed.Count>0) {
                    MessageBox.Show(this,"以下服务的密钥无法载入，请在设置中重新配置。\r\n\r\n"+String.Join(", ",failed),
                        "Nexo",MessageBoxButtons.OK,MessageBoxIcon.Warning);
                }
                stage="无法打开本地界面，请检查 windows\\ui 目录。";
                if (!closing && !stopped) core.Navigate(Policy.Home);
            } catch {
                if (closing) return;
                runtime.Visible=webStage;
                Fail(stage);
            }
        }

        void ConfigureBrowser(CoreWebView2Environment environment,string ui)
        {
            // The local document accepts image bytes only on its composer. Navigation is independently blocked.
            browser.AllowExternalDrop=!smoke;
            var settings=core.Settings;
            settings.AreDevToolsEnabled=false;
            settings.AreDefaultContextMenusEnabled=false;
            settings.AreBrowserAcceleratorKeysEnabled=false;
            settings.AreHostObjectsAllowed=false;
            settings.IsStatusBarEnabled=false;
            settings.IsPasswordAutosaveEnabled=false;
            settings.IsGeneralAutofillEnabled=false;
            settings.IsWebMessageEnabled=true;
            core.SetVirtualHostNameToFolderMapping(Policy.Host,ui,CoreWebView2HostResourceAccessKind.Deny);
            core.NavigationStarting+=(sender,e)=>{e.Cancel=opened || !Policy.Local(e.Uri,true);};
            core.FrameNavigationStarting+=(sender,e)=>{e.Cancel=true;};
            core.NewWindowRequested+=(sender,e)=>{e.Handled=true;};
            core.DownloadStarting+=(sender,e)=>{e.Cancel=true;};
            core.PermissionRequested+=(sender,e)=>{
                e.State=CoreWebView2PermissionState.Deny;
                e.SavesInProfile=false;
                if(!Policy.MayRequestMicrophone(core.Source,e.Uri,e.IsUserInitiated,
                        e.PermissionKind==CoreWebView2PermissionKind.Microphone,smoke))return;
                // Only a direct user action in this top-level document can ask.
                // Never retain permission, including across a denial and retry.
                var request=e.GetDeferral();
                try {
                    BeginInvoke(new Action(()=>{
                        try {
                            if(stopped || closing || !Policy.Local(core.Source,true))return;
                            var answer=MessageBox.Show(this,"允许 Nexo 为本次录音使用麦克风？\r\n\r\n语音在本机处理。停止或取消录音将关闭麦克风。",
                                "Nexo · 本地语音",MessageBoxButtons.YesNo,MessageBoxIcon.Question,MessageBoxDefaultButton.Button2);
                            if(answer==DialogResult.Yes && !closing && !stopped && Policy.Local(core.Source,true))
                                e.State=CoreWebView2PermissionState.Allow;
                        } finally {request.Complete();}
                    }));
                } catch {request.Complete();}
            };
            core.LaunchingExternalUriScheme+=(sender,e)=>{e.Cancel=true;};
            core.AddWebResourceRequestedFilter("*",CoreWebView2WebResourceContext.All,CoreWebView2WebResourceRequestSourceKinds.All);
            core.WebResourceRequested+=(sender,e)=>{
                string url=e.Request.Uri;
                if (!Policy.Local(url,false) && !url.StartsWith("data:",StringComparison.Ordinal) &&
                        !url.StartsWith("blob:https://nexo.local/",StringComparison.Ordinal)) {
                    e.Response=environment.CreateWebResourceResponse(null,403,"Blocked","Cache-Control: no-store");
                }
            };
            core.NavigationCompleted+=(sender,e)=>{
                if (stopped || closing || opened || core.Source=="about:blank") return;
                if (!e.IsSuccess || !Policy.Local(core.Source,true)) {
                    Dispatch(()=>Fail("界面加载失败，请检查 windows\\ui 目录与 WebView2 运行时。"));
                    return;
                }
                opened=true;
                cover.Visible=false;
                browser.Focus();
                if(smoke)Dispatch(VerifyScreen);
            };
            core.ProcessFailed+=(sender,e)=>{
                if (e.ProcessFailedKind==CoreWebView2ProcessFailedKind.BrowserProcessExited ||
                    e.ProcessFailedKind==CoreWebView2ProcessFailedKind.RenderProcessExited)
                    Dispatch(()=>Fail("WebView2 窗口已意外退出。请关闭 Nexo 后重试。"));
            };
            core.WebMessageReceived+=(sender,e)=>{
                if (stopped || closing || !Policy.Local(e.Source,true) || !Policy.Local(core.Source,true)) return;
                string json=e.WebMessageAsJson;
                // A modal native dialog must never run inside a WebView2 callback.
                Dispatch(()=>Request(json));
            };
        }

        async void VerifyScreen()
        {
            if(!smoke)return;
            const string readiness="Boolean(document.readyState==='complete' && document.querySelector('#surface textarea#prompt') && document.querySelector('#rail #go-new') && document.querySelector('#rail #settings') && !document.querySelector('#retry'))";
            try{
                while(!closing && !stopped){
                    if(freshBootstrap && Policy.Local(core.Source,true) && await core.ExecuteScriptAsync(readiness)=="true"){
                        if(closing || stopped)return;
                        int result=studySmoke?await CheckStudySurface():(await CheckNativeSurface()?0:8);
                        if(closing || stopped)return;
                        ExitCode=result;
                        Close();
                        return;
                    }
                    await Task.Delay(200);
                }
            }catch{if(!closing)Fail("界面检查失败。");}
        }

        void Dispatch(Action work)
        {
            try {BeginInvoke(new Action(()=>{if (!closing && !stopped) work();}));}
            catch (InvalidOperationException) {} // Shut down while the Node reader was posting.
        }

        void Post(string json)
        {
            if (stopped || closing || core==null) return;
            try {if (Policy.Local(core.Source,true)) core.PostWebMessageAsJson(json);}
            catch {Fail("无法与 Nexo 界面通信，请关闭程序后重试。");}
        }

        async Task LoadSecret(string provider,string apiKey,bool temporary)
        {
            await PrivateRequest(temporary?"credentialsSave":"credentialsKeychainLoad",
                new { provider=provider,apiKey=apiKey,supersedesTemporary=true });
        }

        async Task ApplyManaged(string token,bool verify)
        {
            await PrivateRequest("commercialCredentialLoad",new {credentialID=managedID,token=token,verify=verify});
        }

        async Task<string> PrivateRequest(string method,object args)
        {
            if (stopped || closing) throw new IOException();
            string id=Policy.KeyPrefix+Guid.NewGuid().ToString("N");
            var response=new TaskCompletionSource<string>(TaskCreationOptions.RunContinuationsAsynchronously);
            privateCalls.Add(id,response);
            try {
                await node.SendAsync(new { id=id, method=method, @params=args });
                if (await Task.WhenAny(response.Task,Task.Delay(30000))!=response.Task || await response.Task==null)
                    throw new IOException("密钥载入失败。");
                return await response.Task;
            } finally {privateCalls.Remove(id);}
        }

        async Task<bool> CopyConnection(Obj args)
        {
            if (MessageBox.Show(this,"复制后，本机应用可能读取剪贴板中的临时密钥。\r\n仅粘贴到受信任的本机 Codex 配置中。用完请断开连接。\r\n\r\n继续复制？",
                "Nexo · 本机连接",MessageBoxButtons.YesNo,MessageBoxIcon.Warning,MessageBoxDefaultButton.Button2)!=DialogResult.Yes) return false;
            string id=Policy.McpPrefix+Guid.NewGuid().ToString("N"), url=args.Get("url");
            var response=new TaskCompletionSource<string>(TaskCreationOptions.RunContinuationsAsynchronously);
            copies.Add(id,response);
            try {
                await node.SendAsync(new {id=id,method="windows.mcpCopy",
                    @params=new {id=args.Get("id"),kind=args.Get("kind"),url=url}});
                if (await Task.WhenAny(response.Task,Task.Delay(15000))!=response.Task || stopped || closing)
                    throw new IOException();
                string text=await response.Task;
                if (!Policy.ValidConfig(text,url)) throw new IOException();
                var data=new DataObject();
                data.SetData(DataFormats.UnicodeText,false,text);
                using(var marker=new MemoryStream(new byte[4])) {
                    data.SetData("ExcludeClipboardContentFromMonitorProcessing",false,marker);
                    Clipboard.SetDataObject(data,true,5,80);
                }
                return true;
            } finally {copies.Remove(id);}
        }

        async void Receive(Obj message,string line)
        {
            string id=message.Get("id"), name=message.Get("event");
            if (id.StartsWith(Policy.McpPrefix,StringComparison.Ordinal)) {
                TaskCompletionSource<string> waiter;
                if (copies.TryGetValue(id,out waiter)) waiter.TrySetResult(message.Get("result"));
                return;
            }
            if (id.StartsWith(Policy.KeyPrefix,StringComparison.Ordinal)) {
                TaskCompletionSource<string> waiter;
                if (privateCalls.TryGetValue(id,out waiter)) {
                    object error;
                    waiter.TrySetResult(message.TryGetValue("error",out error) && error!=null ? null : message.Get("result"));
                }
                return;
            }
            if (name=="host") {
                if(smoke){Fail("测试模式不允许本机操作。");return;}
                string requestId=message.Get("requestId");
                if (requestId.Length==0 || requestId.Length>160) return;
                object result;
                await modal.WaitAsync();
                try {
                    if (stopped || closing) return;
                    if(message.Get("method")=="workflowApp")
                        result=await ShowWorkflow(message.Child("args"));
                    else result=dialogs.HandleCore(message);
                } catch {result=new { canceled=true,filePaths=new string[0],error="原生操作失败，请重新选择文件或路径。" };}
                finally {modal.Release();}
                try {await node.SendAsync(new {method="host.reply",@params=new {requestId=requestId,result=result}});}
                catch {Fail("无法发送系统对话框结果，请重新启动 Nexo。");}
                return;
            }
            if (name.Length>0 && id.Length==0) Post(line);
            else if (requests.Remove(id)){
                if(smoke && !freshBootstrap){
                    var boot=message.Child("result");
                    freshBootstrap=boot.Child("settings").Get("networkMode")=="offline" &&
                        boot.ContainsKey("sessions") && boot.List("sessions").Length==0;
                    if(!freshBootstrap){Fail("测试目录状态异常。");return;}
                }
                Post(line);
            }
        }

        async Task<object> InvokeNative(string method,Obj args)
        {
            if (method=="host.size") return SizeWorkspace(args.Get("preset"));
            if (method=="host.language") return LocalizeMenu(args.Get("language"));
            if (method=="host.apiKey") return await vault.UpdateAsync(args);
            if (method=="host.managed") {
                string op=args.Get("operation");
                if(op!="connect" && op!="disconnect")throw new ArgumentException();
                await vault.ManagedAsync(managedID,op,args.Get("key"),ApplyManaged);
                return true;
            }
            if (method=="host.modelKeyFile") {
                string op=args.Get("operation"),provider=args.Get("provider"),key=args.Get("key");
                if(op=="open" || op=="reload"){
                    await PrivateRequest(op=="open"?"credentialsFileOpen":"credentialsFileReload",new {});
                    return true;
                }
                if(op!="save" || !Policy.IsProvider(provider) || !args.ContainsKey("key") ||
                    !(args["key"] is string) || !Policy.ValidKey(key))throw new ArgumentException();
                string warning=key.Length>0 ? "将新输入的 "+provider+" 密钥以明文写入本机兼容文件？请勿共享该文件。" :
                    "从本机兼容文件移除 "+provider+" 的密钥？本机加密保存的密钥将保留。";
                if(MessageBox.Show(this,warning,"Nexo",MessageBoxButtons.YesNo,MessageBoxIcon.Warning,
                    MessageBoxDefaultButton.Button2)!=DialogResult.Yes)return false;
                await PrivateRequest("credentialsFileSave",new {provider=provider,apiKey=key,qwenRegion=args.Get("qwenRegion")});
                return true;
            }
            await modal.WaitAsync();
            try {
                if (stopped || closing) throw new IOException();
                switch (method) {
                case "host.openStorage":
                    string folder=Path.Combine(profile,"native-data");
                    if (!Directory.Exists(folder) || (File.GetAttributes(folder)&FileAttributes.ReparsePoint)!=0) throw new IOException();
                    System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo(folder){UseShellExecute=true});
                    return true;
                case "host.notices":
                    return File.ReadAllText(Path.Combine(root,"docs","THIRD_PARTY_NOTICES.txt"));
                case "host.releaseBattery":
                    battery.Replace("",null);
                    return true;
                case "host.copyMcp": return await CopyConnection(args);
                case "host.pickFiles":
                    agent.Replace("",null);
                    battery.Replace("",null);
                    capture.Replace("",null);
                    string[] picked=dialogs.PickFiles(args);
                    agent.Replace(args.Get("purpose"),picked);
                    capture.Replace(args.Get("purpose"),picked);
                    battery.Replace(args.Get("purpose"),picked);
                    return picked;
                case "host.pickFolder": return dialogs.PickFolder(args);
                case "host.save": return dialogs.Save(args);
                case "host.openExternal": return dialogs.OpenExternal(args.Get("url"));
                default: throw new InvalidOperationException();
                }
            } finally {modal.Release();}
        }

        async void Request(string json)
        {
            string id="",method="";
            try {
                if (String.IsNullOrEmpty(json) || json.Length>Policy.MaxResponse || !Policy.Local(core.Source,true)) return;
                Obj req=Wire.Parse(json);
                id=req.Get("id");
                if (!Policy.ValidId(id) || requests.Contains(id)) return;
                if (requests.Count>=256 || json.Length>Policy.MaxMessage) {
                    Post(Wire.Encode(new {id=id,error="请求过多或文件过大，请稍后重试或使用文件选择器。"}));
                    return;
                }
                requests.Add(id);
                method=req.Get("method");
                Obj args=req.Child("params");
                if(smoke && method!="bootstrap" && !(studySmoke && freshBootstrap && Policy.StudyMethod(method,args)))
                    throw new InvalidOperationException();
                if (method.StartsWith("host.",StringComparison.Ordinal)) {
                    object result=await InvokeNative(method,args);
                    requests.Remove(id);
                    Post(Wire.Encode(new {id=id,result=result}));
                    return;
                }
                if (!Policy.CanForward(methods,method,args)) throw new InvalidOperationException();
                if ((method=="notebookBatteryPreview" || method=="notebookBatteryRun") &&
                    !battery.Has(args.Get("path"))) throw new InvalidOperationException();
                if (method=="marketInspectFile" && !agent.Inspect(args.Get("path"))) throw new InvalidOperationException();
                if (method=="windows.importAgent" && !agent.Install(args.Get("path"))) throw new InvalidOperationException();
                if (method=="purgeTrash" || method=="usageReset") {
                    if (!args.Flag("confirmed")) throw new InvalidOperationException();
                    string warning="清零本机用量统计？此操作不会改变服务商的计费记录。";
                    if (method=="purgeTrash") {
                        int count=Policy.PurgeCount(args["ids"]);
                        if (count==0) throw new InvalidOperationException();
                        warning="永久删除回收站中选定的 "+count+" 个聊天及其独占文件？\r\n\r\n此操作无法撤销。";
                    }
                    if (MessageBox.Show(this,warning,"Nexo",MessageBoxButtons.YesNo,MessageBoxIcon.Warning,MessageBoxDefaultButton.Button2)!=DialogResult.Yes) {
                        requests.Remove(id);
                        Post(Wire.Encode(new {id=id,result=new {canceled=true}}));return;
                    }
                }
                if (method=="notebookAttach" && !capture.Take(args.Get("path"))) throw new InvalidOperationException();
                await node.SendAsync(new Obj {{"id",id},{"method",method},{"params",args}});
            } catch {
                if (!requests.Remove(id)) return;
                string error=method=="host.apiKey" || method=="host.modelKeyFile" ? "密钥操作失败，请检查服务名称、密钥格式和本机存储权限。" :
                    method=="host.managed" ? "平台操作失败，请检查联网权限、凭证和本机存储。" :
                    method=="notebookBatteryPreview" || method=="notebookBatteryRun" ? "请从电池工具面板重新选择本次分析文件。" :
                    method=="host.copyMcp" ? "配置复制失败，请检查连接状态和剪贴板权限。" :
                    method=="host.save" ? "导出失败，请检查文件名、格式和目标文件夹权限。" :
                    "请求不受支持或处理失败，请检查参数和数据大小。";
                Post(Wire.Encode(new {id=id,error=error}));
            }
        }

        internal void Fail(string message)
        {
            if (closing || stopped) return;
            stopped=true;
            if(smoke){ExitCode=7;BeginInvoke(new Action(Close));return;}
            details.Text=message;
            cover.Visible=true;
            cover.BringToFront();
            StopCore();
        }

        void StopCore()
        {
            foreach (var waiter in copies.Values) waiter.TrySetResult("");
            foreach (var waiter in privateCalls.Values) waiter.TrySetResult(null);
            if (node!=null) {node.Dispose(); node=null;}
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing && !closing) {
                closing=true;
                if(deadline!=null)deadline.Dispose();
                StopCore();
            }
            base.Dispose(disposing);
        }
    }
}
