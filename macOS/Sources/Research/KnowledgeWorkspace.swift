import SwiftUI
import WebKit

struct DotsAvatar:View {
    let size:CGFloat
    var body:some View {
        Circle().fill(Ink.accent.gradient).frame(width:size,height:size)
            .overlay { HStack(spacing:size*0.09) {
                ForEach(0..<3,id:\.self){ _ in Circle().fill(.white).frame(width:size*0.14) }
            } }.accessibilityHidden(true)
    }
}

struct KnowledgeWorkspace: View {
    @EnvironmentObject private var model: WorkspaceModel
    var body: some View {
        VStack(spacing:0) {
            HStack {
                Text("对话与跟进").font(.headline)
                Spacer()
                SmallButton(icon:"xmark",title:"收起侧栏") { model.showDotManager=false }
            }.padding(.horizontal,18).padding(.vertical,12)
            Divider()
            KnowledgePanel(model:model, close:{model.showDotManager=false})
        }.frame(maxWidth:.infinity,maxHeight:.infinity)
    }
}

private struct KnowledgePanel:NSViewRepresentable {
    let model: WorkspaceModel
    let close:()->Void
    @MainActor final class Coordinator:NSObject, WKScriptMessageHandlerWithReply, WKNavigationDelegate {
        let model:WorkspaceModel
        let close:()->Void
        init(_ model:WorkspaceModel,close:@escaping ()->Void) { self.model=model; self.close=close }
        func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage, replyHandler: @escaping (Any?, String?) -> Void) {
            guard message.frameInfo.isMainFrame, let args=message.body as? [String:Any] else {
                replyHandler(nil,"请求无效");return
            }
            if args["action"] as? String == "activeChat" {
                replyHandler(["id":model.selectedID],nil);return
            }
            Task { @MainActor in
                do {
                    if args.string("action")=="openDot" {
                        let id=args.string("id"), goal=args.string("goal")
                        guard id.isEmpty || goal.isEmpty || goal=="重试" else {replyHandler(nil,"请在原对话中发送指令。");return}
                        try await model.openAssistantTask(id:id,instruction:goal)
                        replyHandler(["ok":true],nil);close();return
                    }
                    let response=try await model.call("researchSpace",args,timeout:90)
                    if args.string("action")=="dotManage" {
                        let value=try await model.call("sessionGet",["id":args.string("id")])
                        if model.selectedID==args.string("id"){model.apply(value)}else{model.updateSummary(value)}
                    }
                    replyHandler(response,nil)
                } catch { replyHandler(nil,error.localizedDescription) }
            }
        }
        func webView(_ webView:WKWebView,decidePolicyFor navigationAction:WKNavigationAction,decisionHandler:@escaping (WKNavigationActionPolicy)->Void) {
            decisionHandler(navigationAction.request.url?.scheme == "about" && navigationAction.targetFrame?.isMainFrame == true ? .allow : .cancel)
        }
    }
    func makeCoordinator()->Coordinator { Coordinator(model,close:close) }
    func makeNSView(context:Context)->WKWebView {
        let config=WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.userContentController.addScriptMessageHandler(context.coordinator,contentWorld:.page,name:"research")
        let browser=WKWebView(frame:.zero,configuration:config)
        browser.navigationDelegate=context.coordinator
        guard let url=Bundle.main.url(forResource:"research-space",withExtension:"js"),
              let source=try? String(contentsOf:url,encoding:.utf8) else {
            browser.loadHTMLString("Dots 界面资源未安装，请重新构建应用。",baseURL:nil)
            return browser
        }
        let markup="""
        <!doctype html><html lang="zh-CN"><meta charset="UTF-8">
        <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
        <style>html,body,main{height:100%;margin:0}</style>
        <main></main><script>
        \(source)
        globalThis.mountNexoSpace(document.querySelector('main'),p=>window.webkit.messageHandlers.research.postMessage(p))
        </script></html>
        """
        browser.loadHTMLString(markup,baseURL:nil)
        return browser
    }
    func updateNSView(_ nsView:WKWebView,context:Context) {}
    static func dismantleNSView(_ nsView:WKWebView,coordinator:Coordinator) {
        nsView.configuration.userContentController.removeScriptMessageHandler(forName:"research",contentWorld:.page)
    }
}
