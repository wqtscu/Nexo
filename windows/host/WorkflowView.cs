using System;
using System.Drawing;
using System.IO;
using System.Text;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;
using Obj = System.Collections.Generic.Dictionary<string,object>;

namespace Nexo.Windows
{
    // A separate private WebView, with no connection to Nexo's JavaScript bridge.
    internal sealed class WorkflowView : UserControl
    {
        readonly string origin;
        readonly Button close;
        readonly Label progress;
        readonly TaskCompletionSource<bool> finished =
            new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
        readonly WebView2 web = new WebView2 { Dock=DockStyle.Fill, AllowExternalDrop=false };
        bool signedIn, ready;

        internal WorkflowView(string address,string closeLabel,string loading)
        {
            origin=address;
            Dock=DockStyle.Fill;
            BackColor=Color.White;
            var bar=new Panel { Dock=DockStyle.Top, Height=48, Padding=new Padding(12,5,12,5) };
            close=new Button { Text=closeLabel, AutoSize=true, Dock=DockStyle.Right, FlatStyle=FlatStyle.System };
            close.Click+=delegate {finished.TrySetResult(true);};
            progress=new Label { Text=loading, Dock=DockStyle.Fill, TextAlign=ContentAlignment.MiddleLeft };
            bar.Controls.Add(progress);
            bar.Controls.Add(close);
            Controls.Add(web);
            Controls.Add(bar);
        }

        protected override void Dispose(bool disposing)
        {
            if(disposing)finished.TrySetResult(false);
            base.Dispose(disposing);
        }

        internal async Task<bool> Present(CoreWebView2Environment environment,string password)
        {
            if(!Policy.WorkflowLogin(origin,password))return false;
            var options=environment.CreateCoreWebView2ControllerOptions();
            options.IsInPrivateModeEnabled=true;
            options.ProfileName="NexoWorkflow";
            var init=web.EnsureCoreWebView2Async(environment,options);
            if(await Task.WhenAny(init,finished.Task,Task.Delay(30000))!=init)
                return finished.Task.IsCompleted && finished.Task.Result;
            await init;
            if(IsDisposed || finished.Task.IsCompleted)return false;
            var page=web.CoreWebView2;
            var settings=page.Settings;
            settings.IsWebMessageEnabled=false;
            settings.AreHostObjectsAllowed=false;
            settings.AreDevToolsEnabled=false;
            settings.AreDefaultContextMenusEnabled=false;
            settings.AreBrowserAcceleratorKeysEnabled=false;
            settings.IsStatusBarEnabled=false;
            settings.IsPasswordAutosaveEnabled=false;
            settings.IsGeneralAutofillEnabled=false;
            page.PermissionRequested+=(s,e)=>{e.State=CoreWebView2PermissionState.Deny;e.SavesInProfile=false;};
            page.LaunchingExternalUriScheme+=(s,e)=>{e.Cancel=true;};
            page.NewWindowRequested+=(s,e)=>{
                e.Handled=true;
                if(ready && e.IsUserInitiated && Policy.WorkflowDownload(origin,e.Uri))DownloadLink(e.Uri);
            };
            page.FrameNavigationStarting+=(s,e)=>{e.Cancel=true;};
            page.NavigationStarting+=(s,e)=>{
                if(e.Uri==origin+"/" || (!signedIn && e.Uri==origin+"/login"))return;
                e.Cancel=true;
                if(ready && e.IsUserInitiated && Policy.WorkflowDownload(origin,e.Uri))DownloadLink(e.Uri);
            };
            page.AddWebResourceRequestedFilter("*",CoreWebView2WebResourceContext.All,
                CoreWebView2WebResourceRequestSourceKinds.All);
            page.WebResourceRequested+=(s,e)=>{
                string url=e.Request.Uri;
                if(!Policy.WorkflowResource(origin,url) && !url.StartsWith("data:",StringComparison.Ordinal) &&
                    !url.StartsWith("blob:"+origin+"/",StringComparison.Ordinal))
                    e.Response=environment.CreateWebResourceResponse(null,403,"Blocked","Cache-Control: no-store");
            };
            page.DownloadStarting+=SaveFile;
            page.ProcessFailed+=(s,e)=>{finished.TrySetResult(false);};
            page.NavigationCompleted+=(s,e)=>{
                if(IsDisposed || finished.Task.IsCompleted || ready)return;
                if(!e.IsSuccess || e.HttpStatusCode!=200){finished.TrySetResult(false);return;}
                if(!signedIn && page.Source==origin+"/login"){
                    signedIn=true;
                    page.Navigate(origin+"/");
                }else if(signedIn && page.Source==origin+"/"){
                    ready=true;
                    progress.Text="Gradio";
                    web.Focus();
                }else finished.TrySetResult(false);
            };
            byte[] body=Encoding.UTF8.GetBytes("username=nexo&password="+password);
            using(var stream=new MemoryStream(body)){
                var request=environment.CreateWebResourceRequest(origin+"/login","POST",stream,
                    "Content-Type: application/x-www-form-urlencoded\r\n");
                page.NavigateWithWebResourceRequest(request);
                if(await Task.WhenAny(finished.Task,Task.Delay(45000))!=finished.Task && !ready)return false;
                return await finished.Task;
            }
        }

        // Gradio may open the same result with a new-window link or a download button.
        // Keep the authenticated download in this view and always ask for a new file.
        void DownloadLink(string url)
        {
            BeginInvoke(new Action(async()=>{
                if(IsDisposed || finished.Task.IsCompleted)return;
                try {
                    await web.CoreWebView2.ExecuteScriptAsync("(()=>{const a=document.createElement('a');a.href="+
                        Wire.Encode(url)+";a.download='';document.body.append(a);a.click();a.remove()})()");
                } catch {if(!IsDisposed)System.Media.SystemSounds.Beep.Play();}
            }));
        }

        void SaveFile(object sender,CoreWebView2DownloadStartingEventArgs e)
        {
            e.Handled=true;
            var op=e.DownloadOperation;
            if(!ready || !Policy.WorkflowDownload(origin,op.Uri)){e.Cancel=true;return;}
            var defer=e.GetDeferral();
            try {
                BeginInvoke(new Action(()=>{
                    try {
                        e.Cancel=true;
                        if(IsDisposed || finished.Task.IsCompleted)return;
                        string name=Path.GetFileName(e.ResultFilePath);
                        if(!Policy.SafeName(name))return;
                        using(var picker=new SaveFileDialog { FileName=name,RestoreDirectory=true,CheckPathExists=true,
                            ValidateNames=true,AddExtension=true,DefaultExt=Path.GetExtension(name).TrimStart('.') }){
                            while(picker.ShowDialog(this)==DialogResult.OK){
                                string file=picker.FileName;
                                if(Policy.SafeName(Path.GetFileName(file)) && !File.Exists(file) && !Directory.Exists(file)){
                                    e.ResultFilePath=file;e.Cancel=false;return;
                                }
                                MessageBox.Show(this,"请另存为新文件，不能覆盖原件。","Nexo");
                            }
                        }
                    } catch {e.Cancel=true;}
                    finally {defer.Complete();}
                }));
            } catch {e.Cancel=true;defer.Complete();}
        }
    }

    internal sealed partial class NexoWindow
    {
        async Task<object> ShowWorkflow(Obj args)
        {
            string address=args.Get("url"),password=args.Get("password");
            if(!Policy.WorkflowLogin(address,password))throw new InvalidDataException();
            var labels=Wire.Parse(File.ReadAllText(Path.Combine(root,"shared","locales","ui.json"))).Child(interfaceLanguage);
            using(var view=new WorkflowView(address,labels.Get("关闭配套应用"),labels.Get("正在启动本机应用…"))){
                Controls.Add(view);
                view.BringToFront();
                menu.Enabled=false;
                browser.Visible=false;
                try {
                    return new {closed=await view.Present(core.Environment,password)};
                } finally {
                    if(!closing && !stopped){
                        menu.Enabled=true;
                        browser.Visible=true;
                        browser.Focus();
                    }
                }
            }
        }
    }
}
