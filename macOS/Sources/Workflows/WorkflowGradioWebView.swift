import AppKit
import SwiftUI
import WebKit

struct WorkflowGradioWebView: NSViewRepresentable {
    let url: URL
    let password: String

    final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate {
        let origin: URL
        weak var webView: WKWebView?
        var loggingIn = true

        init(_ url: URL) { origin = url }

        private func isLocalApp(_ target: URL?) -> Bool {
            guard let target else { return false }
            return target.scheme == origin.scheme && target.host == origin.host && target.port == origin.port
        }

        private func isLocalFile(_ target: URL?) -> Bool {
            isLocalApp(target) && target?.path.hasPrefix("/gradio_api/file=") == true
        }

        private func isFileDownload(_ action: WKNavigationAction) -> Bool {
            isLocalApp(action.sourceFrame.request.url) && isLocalFile(action.request.url)
                && (action.navigationType == .linkActivated || action.shouldPerformDownload)
        }

        private func downloadFile(_ view: WKWebView, request: URLRequest) {
            // Use the same WebKit data store as the authenticated Gradio form.
            view.startDownload(using: request) { [weak self] download in
                download.delegate = self
            }
        }

        func webView(_ view: WKWebView, decidePolicyFor action: WKNavigationAction,
                     decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
            guard isLocalApp(action.request.url) else {
                decisionHandler(.cancel)
                return
            }
            if isFileDownload(action) {
                decisionHandler(.cancel)
                downloadFile(view, request: action.request)
            } else {
                decisionHandler(action.shouldPerformDownload ? .cancel : .allow)
            }
        }

        func webView(_ view: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                     for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
            if isFileDownload(action) { downloadFile(view, request: action.request) }
            return nil
        }

        func webView(_ view: WKWebView, decidePolicyFor response: WKNavigationResponse,
                     decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
            if !isLocalApp(response.response.url) { decisionHandler(.cancel) }
            else if response.canShowMIMEType { decisionHandler(.allow) }
            else { decisionHandler(isLocalFile(response.response.url) ? .download : .cancel) }
        }

        func webView(_ view: WKWebView, didFinish navigation: WKNavigation!) {
            if loggingIn, view.url?.path == "/login" {
                loggingIn = false
                view.load(URLRequest(url: origin))
            }
        }

        func webView(_ view: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
                     initiatedByFrame frame: WKFrameInfo,
                     completionHandler: @escaping @MainActor @Sendable ([URL]?) -> Void) {
            guard isLocalApp(frame.request.url), let window = view.window else {
                completionHandler(nil)
                return
            }
            let panel = NSOpenPanel()
            panel.canChooseFiles = true
            panel.canChooseDirectories = parameters.allowsDirectories
            panel.allowsMultipleSelection = parameters.allowsMultipleSelection
            panel.beginSheetModal(for: window) { result in
                completionHandler(result == .OK ? panel.urls : nil)
            }
        }

        func webView(_ view: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
            download.delegate = self
        }

        func webView(_ view: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) {
            download.delegate = self
        }

        func download(_ download: WKDownload, decideDestinationUsing response: URLResponse,
                      suggestedFilename: String, completionHandler: @escaping (URL?) -> Void) {
            guard isLocalFile(response.url), let window = webView?.window else {
                completionHandler(nil)
                return
            }
            let panel = NSSavePanel()
            panel.nameFieldStringValue = URL(fileURLWithPath: suggestedFilename).lastPathComponent
            panel.beginSheetModal(for: window) { result in completionHandler(result == .OK ? panel.url : nil) }
        }

        func download(_ download: WKDownload, willPerformHTTPRedirection response: HTTPURLResponse,
                      newRequest request: URLRequest, decisionHandler: @escaping (WKDownload.RedirectPolicy) -> Void) {
            decisionHandler(isLocalFile(request.url) ? .allow : .cancel)
        }
    }

    func makeCoordinator() -> Coordinator { Coordinator(url) }

    func makeNSView(context: Context) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        let view = WKWebView(frame: .zero, configuration: configuration)
        context.coordinator.webView = view
        view.navigationDelegate = context.coordinator
        view.uiDelegate = context.coordinator
        guard url.scheme == "http", url.host == "127.0.0.1", url.port != nil,
              !password.isEmpty, password.allSatisfy(\.isHexDigit) else { return view }
        var request = URLRequest(url: url.appendingPathComponent("login"))
        request.httpMethod = "POST"
        request.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
        request.httpBody = Data(("username=nexo&password=" + password).utf8)
        view.load(request)
        return view
    }

    func updateNSView(_ view: WKWebView, context: Context) {}
}
