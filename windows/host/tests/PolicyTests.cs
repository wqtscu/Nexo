using System;
using System.Collections.Generic;
namespace Nexo.Windows
{
    internal static class PolicyTests
    {
        static int count;
        static void Check(bool value,string name)
        {
            if (!value) throw new Exception("Failed: "+name);
            count++;
        }
        static int Main()
        {
            const string document="https://nexo.local/index.html";
            const string local="http://127.0.0.1:8067";
            string secret=new String('a',64);
            Check(Policy.WorkflowLogin(local,secret),"workflow login");
            Check(!Policy.WorkflowLogin(local,secret+"x"),"invalid workflow password");
            foreach(string other in new[]{"http://localhost:8067","https://127.0.0.1:8067",
                "http://127.0.0.1:0","http://127.0.0.1:65536",
                local+"/next",local+"@other.local",local+"?next"})
                Check(!Policy.WorkflowLogin(other,secret),"reject other workflow origins");
            Check(Policy.WorkflowResource(local,local+"/assets/app.js"),"workflow resource");
            Check(Policy.WorkflowDownload(local,local+"/gradio_api/file=table.csv"),"workflow output");
            foreach(string other in new[]{local+"0/file",local+"@other/file","http://127.0.0.1:8068/",document,
                "file:///C:/file",local+@"/\other"})
                Check(!Policy.WorkflowResource(local,other),"workflow view isolation");
            Check(!Policy.WorkflowDownload(local,local+"/api/file"),"only file API downloads");
            Check(Policy.MayRequestMicrophone(document,"https://nexo.local/",true,true,false),"foreground recording");
            Check(!Policy.MayRequestMicrophone(document,document,false,true,false),"microphone requires gesture");
            Check(!Policy.MayRequestMicrophone(document,document,true,true,true),"no microphone in smoke");
            Check(!Policy.MayRequestMicrophone(document,document,true,false,false),"no other permission");
            Check(!Policy.MayRequestMicrophone(document,"https://other.local/",true,true,false),"no foreign origin");
            Check(!Policy.MayRequestMicrophone("file:///demo.html",document,true,true,false),"no file URL");
            Check(!Policy.MayRequestMicrophone(document,"https://nexo.local/child.html",true,true,false),"no child document");
            Check(Policy.SafeName("实验一.wav") && Policy.SafeName("录音.m4a"),"audio export names");
            string gateway="nexo-managed-"+new String('a',64);
            Check(Policy.ManagedID(gateway) && !Policy.IsProvider(gateway),"separate platform vault");
            Check(!Policy.ManagedID(gateway+"/..") && !Policy.ManagedID("chatgpt"),"reject other vaults");
            Check(Policy.ManagedToken("nexo_"+new String('x',32)),"platform format");
            Check(!Policy.ManagedToken("nexo_short") && !Policy.ManagedToken("nexo_"+new String('x',241)),"platform length");
            var agent=new AgentSelection();
            const string bundle=@"C:\测试\工具.nexoagent";
            agent.Replace("notebookAttach",new[]{bundle});
            Check(!agent.Inspect(bundle),"agent purpose");
            agent.Replace("marketInspectFile",new[]{bundle,bundle});
            Check(!agent.Inspect(bundle),"agent count");
            agent.Replace("marketInspectFile",new[]{bundle+".exe"});
            Check(!agent.Inspect(bundle+".exe"),"agent extension");
            agent.Replace("marketInspectFile",new[]{bundle});
            Check(!agent.Install(bundle),"no direct install");
            Check(!agent.Inspect(bundle+"2"),"original selection");
            Check(agent.Inspect(bundle)&&!agent.Inspect(bundle),"single inspection");
            Check(!agent.Install(bundle+"2"),"same path");
            Check(agent.Install(bundle)&&!agent.Install(bundle),"single install");
            agent.Replace("marketInspectFile",new[]{bundle});
            agent.Inspect(bundle);
            agent.Replace("",null);
            Check(!agent.Install(bundle),"cancelled selection");
            const string endpoint="http://127.0.0.1:30000/mcp";
            string config="[mcp_servers.nexo]\nurl = \""+endpoint+"\"\nhttp_headers = { Authorization = \"Bearer "+new string('a',43)+"\" }\ndefault_tools_approval_mode = \"prompt\"";
            Check(Policy.ValidConfig(config,endpoint),"verified MCP config");
            Check(!Policy.ValidConfig(config+"\n",endpoint),"extra setting");
            Check(!Policy.ValidConfig(config.Replace("prompt","allow"),endpoint),"changed approval");
            Check(!Policy.ValidConfig(config.Replace("127.0.0.1","example.org"),endpoint.Replace("127.0.0.1","example.org")),"local only");
            Check(!Policy.ValidConfig(config,endpoint.Replace("30000","30001")),"changed session");
            Check(!Policy.ValidId(Policy.McpPrefix+"a"),"private MCP reply");
            Check(!Policy.CanForward(new HashSet<string>{"windows.mcpCopy"},"windows.mcpCopy",new Dictionary<string,object>()),"private MCP method");
            var capture = new CaptureSelection();
            const string purpose = "notebookAttach";
            var selection = new[]{@"C:\实验\样品.png",@"C:\实验\记录.txt"};
            var battery=new BatterySelection();
            battery.Replace(purpose,selection);
            Check(!battery.Has(selection[0]),"battery purpose");
            battery.Replace("notebookBattery",selection);
            Check(battery.Has(selection[0]) && battery.Has(selection[0]),"battery retry");
            Check(battery.Has(selection[1]),"battery multi file");
            Check(!battery.Has(selection[0]+"b"),"battery exact");
            battery.Replace("notebookBattery",new string[13]);
            Check(!battery.Has(selection[0]),"battery over limit clears");
            battery.Replace("notebookBattery",selection);
            battery.Replace("",null);
            Check(!battery.Has(selection[1]),"battery cleared");
            capture.Replace("other",selection);
            Check(!capture.Take(selection[0]),"capture purpose");
            capture.Replace(purpose,selection);
            Check(!capture.Take(selection[1]+"2"),"capture exact");
            Check(capture.Take(selection[0]),"capture selected");
            Check(!capture.Take(selection[0]),"capture single use");
            Check(capture.Take(selection[1]),"capture multi select");
            capture.Replace(purpose,selection);
            capture.Replace(purpose,null);
            Check(!capture.Take(selection[1]),"capture cancel");
            foreach(var allowed in new[]{"marketList","windows.runStudy","researchReadResult","researchOpenRunSource"})
                Check(Policy.StudyMethod(allowed),"study:"+allowed);
            Check(Policy.StudyMethod("createSession",new Dictionary<string,object>()),"study blank chat");
            Check(!Policy.StudyMethod("createSession"),"study missing chat parameters");
            Check(Policy.StudyMethod("marketStartComparisonExample",new Dictionary<string,object>()),"comparison sample");
            Check(!Policy.StudyMethod("marketStartComparisonExample",new Dictionary<string,object>{{"path","example"}}),"sample rejects paths");
            Check(!Policy.StudyMethod("marketInputEvidence",new Dictionary<string,object>{{"id","a"},{"messageId","b"},{"port","other"}}),"sample evidence port");
            Check(Policy.StudyMethod("marketInputEvidence",new Dictionary<string,object>{{"id","a"},{"messageId","b"},{"port","paper"}}),"sample paper");
            Check(!Policy.StudyMethod("createSession",new Dictionary<string,object>{{"projectId","example"}}),"study project chat rejected");
            Check(!Policy.StudyMethod("createSession",new Dictionary<string,object>{{"excludeId","example"}}),"study exclude chat rejected");
            foreach(var forbidden in new[]{"host.save","host.apiKey","host.pickFiles","settingsSave","chat","marketRun",
                    "marketPreviewDraft","importPaths","literatureFetchFullText","credentialsKeychainLoad","windows.importAgent",null})
                Check(!Policy.StudyMethod(forbidden),"study rejected:"+forbidden);
            Check(Policy.WindowPreset("compact")==560,"compact width");
            Check(Policy.WindowPreset("standard")==1100,"standard width");
            Check(Policy.WindowPreset("wide")==1320,"wide width");
            Check(Policy.WindowPreset("1000x1000")==0,"unknown size");
            Check(Policy.WindowPreset(null)==0,"missing size");
            Check(Policy.Local(Policy.Home,true),"startup");
            Check(Policy.Local("https://nexo.local/",true),"root");
            Check(Policy.Local("https://nexo.local/literature.js",false),"asset");
            foreach (var origin in new[]{"https://nexo.local/literature.js","https://nexo.local/index.html?x=1",
                "https://nexo.local.evil.invalid/index.html","https://nexo.local@evil.invalid/","https://other@nexo.local/",
                "https://nexo.local:8080/","http://nexo.local/","file:///C:/secrets","data:text/html,hi","about:blank"})
                Check(!Policy.Local(origin,true),origin);
            Check(Policy.External("https://doi.org/10.0000/paper").Host=="doi.org","DOI");
            foreach (var target in new[]{"javascript:alert(1)","file:///C:/file","http://unsafe.invalid/","https://a@b.invalid/","https://doi.org/\r\nx"})
            {
                bool rejected=false;
                try { Policy.External(target); } catch(ArgumentException) { rejected=true; }
                Check(rejected,target);
            }
            Check(Policy.ValidId("win-1"),"web ID");
            Check(!Policy.ValidId(Policy.KeyPrefix+Guid.NewGuid().ToString("N")),"private ID");
            var allow = new HashSet<string>{"windows.runStudy","windows.studies","settingsSave","credentialsKeychainLoad","host.reply","_private"};
            var args=new Dictionary<string,object>();
            foreach (var method in new[]{"windows.runStudy","windows.studies","settingsSave"}) Check(Policy.CanForward(allow,method,args),method);
            foreach (var method in new[]{"host.reply","credentialsKeychainLoad","_private","unknown"}) Check(!Policy.CanForward(allow,method,args),method);
            args["apiKey"]="invalid";
            Check(!Policy.CanForward(allow,"settingsSave",args),"direct credentials");
            Check(Policy.ValidKey("") && !Policy.ValidKey("wrong") && Policy.ValidKey("sample-credential-0000"),"secret length");
            Check(Policy.KeyMode("temporary",true,"sample-credential-0000"),"temporary key");
            Check(!Policy.KeyMode("temporary",true,""),"empty temporary key");
            Check(Policy.KeyMode("restore",false,""),"restore saved");
            Check(!Policy.KeyMode("restore",true,"sample-credential-0000"),"restore with payload");
            Check(!Policy.KeyMode("other",true,"sample-credential-0000"),"unknown key mode");
            Check(!Policy.CanForward(new HashSet<string>{"credentialsSave"},"credentialsSave",args),"private key only");
            Check(Policy.PurgeCount(new object[]{"left","right"})==2,"trash selection");
            Check(Policy.PurgeCount(new object[]{"a","a"})==0,"duplicate records");
            Check(Policy.PurgeCount(new object[]{null})==0,"invalid records");
            Check(Policy.PurgeCount(new object[1001])==0,"too many records");
            Check(Policy.NewPDFPath(@"C:\文献\研究 1 中文版.PDF"),"new local PDF");
            foreach (string unsafePdf in new[]{null, @"\\host\file.pdf", @"C:\file.pdf:alt.pdf", @"C:\file.pdf.exe", @"..\file.pdf", @"C:\NUL.pdf"})
                Check(!Policy.NewPDFPath(unsafePdf),"invalid edition destination");
            Check(Policy.SafeName("研究记录 1（导出）.csv"),"UTF-8 name");
            foreach (var name in new[]{"NUL.doc","CON","COM2.ini","file.js","fake.pdf.exe","filename.txt ","..","..\\a.txt","a.txt:foo","file\u202ecod.scr"})
                Check(!Policy.SafeName(name),name);
            int wavWithEnvelope=((16000*600*2+44+2)/3)*4+4096;
            foreach (var name in new[]{"voiceFinish","windows.addRecording"}) {
                Check(Policy.RequestLimit(name)>=wavWithEnvelope,"10 minute audio "+name);
                Check(Policy.RequestLimit(name)==26*Policy.MiB,"bounded audio "+name);
            }
            Check(Policy.RequestLimit("importChatImage")==24*Policy.MiB,"image limit");
            foreach (var name in new[]{null,"voicefinish","windows.addRecording.extra","send"})
                Check(Policy.RequestLimit(name)==2*Policy.MiB,"regular request limit "+name);
            Console.WriteLine("Windows host policy checks passed: "+count);
            return 0;
        }
    }
}
