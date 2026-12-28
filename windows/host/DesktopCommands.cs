// WinForms owns window lifetime, sizing and menus. The workspace owns the command handlers.
using System;
using System.Drawing;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace Nexo.Windows
{
    internal sealed partial class NexoWindow
    {
        readonly MenuStrip menu = new MenuStrip { Dock = DockStyle.Top, AccessibleName="主菜单" };
        ToolStripMenuItem searchItem, settingsItem;
        bool checkingExit, approvedExit;

        ToolStripMenuItem Group(string title)
        {
            var item = new ToolStripMenuItem(title);
            menu.Items.Add(item);
            return item;
        }

        ToolStripMenuItem Item(ToolStripMenuItem parent, string title, string key, string action)
        {
            // Shortcuts are processed once, by the focused document, including IME and modal checks.
            var item = new ToolStripMenuItem(title) { ShortcutKeyDisplayString = key };
            item.Click += delegate {
                if(action=="quit"){Close();return;}
                if (!opened || stopped || closing) return;
                browser.Focus();
                if (Policy.WindowPreset(action)>0) SizeWorkspace(action);
                else Post(Wire.Encode(new { @event="desktop:command", data=new {action=action} }));
            };
            parent.DropDownItems.Add(item);
            return item;
        }

        void SetupMenus()
        {
            var file=Group("文件(&F)");
            Item(file,"新聊天(&N)","Ctrl+N","new");
            Item(file,"导入数据…(&O)","Ctrl+O","open");
            Item(file,"绘图示例…(&T)","Ctrl+Shift+T","plot");
            file.DropDownItems.Add(new ToolStripSeparator());
            settingsItem=Item(file,"设置…(&S)","Ctrl+,","preferences");
            Item(file,"退出(&X)","Alt+F4","quit");
            var go=Group("前往(&G)");
            Item(go,"聊天(&1)","Ctrl+1","chat");
            Item(go,"文献库(&2)","Ctrl+2","literature");
            Item(go,"数据库(&3)","Ctrl+3","notebook");
            Item(go,"扩展(&4)","Ctrl+4","market");
            go.DropDownItems.Add(new ToolStripSeparator());
            searchItem=Item(go,"搜索聊天…(&F)","Ctrl+Shift+F","search");
            var chat=Group("聊天(&C)");
            Item(chat,"引用图表、数据或图片(&K)","Ctrl+K","reference");
            Item(chat,"显示或隐藏聊天记录(&J)","Ctrl+J","sidebar");
            Item(chat,"导出当前图…(&E)","Ctrl+Shift+E","export");
            chat.DropDownItems.Add(new ToolStripSeparator());
            Item(chat,"本地语音输入…(&L)","","localVoice");
            Item(chat,"使用系统语音键入…(&V)","","dictate");
            var view=Group("窗口(&W)");
            Item(view,"紧凑(&1)","Ctrl+Shift+1","compact");
            Item(view,"标准(&2)","Ctrl+Shift+2","standard");
            Item(view,"宽屏(&3)","Ctrl+Shift+3","wide");
            MainMenuStrip=menu;
            Controls.Add(menu);
            menu.SendToBack();
        }

        bool SizeWorkspace(string preset)
        {
            int width=Policy.WindowPreset(preset);
            if(width==0)throw new ArgumentException("Unknown window preset");
            if(WindowState!=FormWindowState.Normal) WindowState=FormWindowState.Normal;
            Rectangle work=Screen.FromControl(this).WorkingArea;
            float dpi;
            using (Graphics g=CreateGraphics()) dpi=g.DpiX/96f;
            int frameW=Width-ClientSize.Width, frameH=Height-ClientSize.Height+menu.Height;
            MinimumSize=new Size(Math.Min(work.Width,(int)Math.Round(560*dpi)+frameW),
                Math.Min(work.Height,(int)Math.Round(540*dpi)+frameH));
            int height=width==560?540:width==1100?760:850;
            int w=Math.Min(work.Width,(int)Math.Round(width*dpi)+frameW);
            int h=Math.Min(work.Height,(int)Math.Round(height*dpi)+frameH);
            int x=Math.Max(work.Left,Math.Min(work.Right-w,Left+(Width-w)/2));
            int y=Math.Max(work.Top,Math.Min(work.Bottom-h,Top+(Height-h)/2));
            Bounds=new Rectangle(x,y,w,h);
            return true;
        }

        protected override void OnFormClosing(FormClosingEventArgs e)
        {
            base.OnFormClosing(e);
            if (e.Cancel || approvedExit || smoke || !opened || stopped || closing ||
                    e.CloseReason!=CloseReason.UserClosing) return;
            e.Cancel=true;
            if(checkingExit)return;
            checkingExit=true;
            // Avoid nesting a WebView request inside FormClosing or WebMessageReceived.
            Dispatch(CheckBeforeExit);
        }

        async void CheckBeforeExit()
        {
            bool accept=false;
            try {
                if(!Policy.Local(core.Source,true))throw new InvalidOperationException();
                var query=core.ExecuteScriptAsync("window.nexoDesktop ? window.nexoDesktop.exitState() : 'unknown'");
                if(await Task.WhenAny(query,Task.Delay(4000))!=query)throw new TimeoutException();
                string status=await query;
                if(closing || stopped)return;
                switch(status){
                case "\"clear\"":
                    accept=true;
                    break;
                case "\"saving\"":
                    MessageBox.Show(this,"正在保存或导入实验记录，请等待操作完成后再退出。","Nexo",MessageBoxButtons.OK,MessageBoxIcon.Information);
                    break;
                case "\"notebook\"":
                    MessageBox.Show(this,"有未保存的实验记录。请先保存或放弃修改，再退出。","Nexo",MessageBoxButtons.OK,MessageBoxIcon.Information);
                    Post(Wire.Encode(new { @event="desktop:command",data=new { action="pendingRecord" } }));
                    break;
                case "\"editing\"":
                    MessageBox.Show(this,"当前工具或图形仍有未应用的编辑，请返回处理后再退出。","Nexo",MessageBoxButtons.OK,MessageBoxIcon.Information);
                    break;
                case "\"busy\"":
                    MessageBox.Show(this,"仍有任务正在执行，请等待完成或先停止任务。","Nexo",MessageBoxButtons.OK,MessageBoxIcon.Information);
                    break;
                case "\"draft\"":
                    accept=MessageBox.Show(this,"还有未发送的聊天内容，退出会丢失草稿。确定退出吗？","Nexo",MessageBoxButtons.YesNo,MessageBoxIcon.Warning,MessageBoxDefaultButton.Button2)==DialogResult.Yes;
                    break;
                default:throw new InvalidOperationException();
                }
            } catch {
                if(!closing && !stopped)accept=MessageBox.Show(this,"暂时无法确认工作区的保存状态。强制退出可能丢失修改，仍要退出吗？","Nexo",MessageBoxButtons.YesNo,MessageBoxIcon.Warning,MessageBoxDefaultButton.Button2)==DialogResult.Yes;
            } finally {checkingExit=false;}
            if(!closing && !stopped && accept){approvedExit=true;Close();}
            else if(!closing && !stopped)browser.Focus();
        }

        // Use only fixed scripts on the trusted local top-level document. The failure code
        // indicates the last UI step, without including user content or local paths in logs.
        async Task<int> CheckStudySurface()
        {
            if(!studySmoke || !freshBootstrap)return 9;
            string[] steps={
                "document.querySelector('#samples')",
                "document.querySelector('.mk-item[data-study=astronomy] > button')",
                "document.querySelector('.mk-study') && document.querySelector('.mk-actions .primary')",
                "document.querySelector('.message .result .value')?.textContent.trim()==='17 条' && document.querySelector('.result .archive')",
                "document.querySelector('#panel[open] #store:not(:disabled)')",
                "document.querySelector('.result .archiveLink:not([hidden])')",
                "document.querySelector('.nb-result')?.textContent.trim()==='17 条' && document.querySelector('.nb-panel .nb-row .primary')",
                "document.querySelector('.linkedResult .result .value')?.textContent.trim()==='17 条' && document.querySelector('.linkedResult .archiveLink:not([hidden])')"
            };
            for(int n=0;n<steps.Length;n++){
                bool ok=false;
                int limit=(n==3 || n==6)?500:200;
                for(int i=0;i<limit&&!closing&&!stopped;i++){
                    if(!Policy.Local(core.Source,true))return 9;
                    string script="(()=>{const node="+steps[n]+";if(!node||node.disabled||node.closest('[inert]'))return false;"+
                        (n==steps.Length-1?"":"node.click();")+"return true})()";
                    if(await core.ExecuteScriptAsync(script)=="true"){ok=true;break;}
                    await Task.Delay(120);
                }
                if(!ok)return 10+n;
            }
            return 0;
        }

        async Task<bool> CheckConnectionSurface()
        {
            // Inspect the offline settings without approving a connection or opening a browser.
            settingsItem.PerformClick();
            const string probe=@"(() => {
                const p=document.querySelector('#panel[open] #prefs-network');
                if(!p)return false;
                const get=id=>p.querySelector('#'+id),entry=get('chatGPTEntry');
                const policy=get('networkPolicy');
                if(!entry?.getClientRects().length || policy?.value!=='offline')return false;
                entry.click();
                const login=get('chatGPTLogin');
                policy.value='cloud';
                policy.dispatchEvent(new Event('change'));
                if(!get('allowCloud') || !get('cancelCloud') || !login?.disabled)return false;
                get('cancelCloud').click();
                return policy.value==='offline' && get('modelConnection')?.value==='chatgpt' && login.disabled &&
                    login.getClientRects().length>0 && !get('key').getClientRects().length &&
                    get('chatGPTOffline')?.getClientRects().length>0;
            })()";
            for(int i=0;i<50&&!closing&&!stopped;i++){
                await Task.Delay(100);
                if(!Policy.Local(core.Source,true))return false;
                if(await core.ExecuteScriptAsync(probe)=="true")return true;
            }
            return false;
        }

        // This check runs in a fresh, local-only profile. Exercise a real menu binding and
        // verify PDF worker rendering in the embedded browser rather than Chromium alone.
        async Task<bool> CheckNativeSurface()
        {
            if(!menu.Visible || menu.Items.Count!=4 || !searchItem.Enabled)return false;
            foreach(string preset in new[]{"wide","compact","standard","wide"}){
                SizeWorkspace(preset);
                if(browser.Top<menu.Bottom || browser.Bottom!=ClientRectangle.Bottom)return false;
            }
            searchItem.PerformClick();
            for(int i=0;i<55&&!closing&&!stopped;i++){
                if(await core.ExecuteScriptAsync("Boolean(document.querySelector('#panel[open] #query'))")=="true"){
                    await core.ExecuteScriptAsync("document.getElementById('dismiss').click();window.nexoDesktop.testLocalReader();void 0");
                    for(int n=0;n<120&&!closing&&!stopped;n++){
                        string result=await core.ExecuteScriptAsync("window.nexoDesktop.testStatus()");
                        if(result=="\"ready\"")return await CheckConnectionSurface();
                        if(result=="\"failed\"")return false;
                        await Task.Delay(100);
                    }
                    return false;
                }
                await Task.Delay(100);
            }
            return false;
        }
    }
}
