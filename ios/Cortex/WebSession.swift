import Observation
import UIKit
import WebKit

/// Owns the web view that shows Cortex from the Mac, and tracks whether the
/// page loaded, which theme it uses, and any file it downloaded.
@Observable
final class WebSession: NSObject {
    enum Phase: Equatable {
        case loading
        case ready
        case failed(String)
    }

    let server: URL
    private(set) var phase: Phase = .loading
    /// False until the page loads once; later reloads keep the page on screen.
    private(set) var hasLoaded = false
    private(set) var prefersDark = true
    var sharedFile: SharedFile?

    @ObservationIgnored let webView: WKWebView
    @ObservationIgnored private var themeObservation: NSKeyValueObservation?
    @ObservationIgnored private var downloadTargets: [ObjectIdentifier: URL] = [:]

    init(server: URL) {
        self.server = server
        let configuration = WKWebViewConfiguration()
        configuration.allowsInlineMediaPlayback = true
        webView = WKWebView(frame: .zero, configuration: configuration)
        super.init()

        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.allowsBackForwardNavigationGestures = true
        webView.isOpaque = false
        webView.backgroundColor = UIColor(resource: .launchBackground)
        // The page pads itself with env(safe-area-inset-*), as it does when
        // saved to the Home Screen, so the web view fills the whole screen.
        webView.scrollView.contentInsetAdjustmentBehavior = .never
        #if DEBUG
        webView.isInspectable = true
        #endif

        let refresh = UIRefreshControl()
        refresh.addTarget(self, action: #selector(pulledToRefresh), for: .valueChanged)
        webView.scrollView.refreshControl = refresh

        themeObservation = webView.observe(\.themeColor, options: [.initial, .new]) { [weak self] webView, _ in
            MainActor.assumeIsolated { self?.applyTheme(webView.themeColor) }
        }
    }

    func load() {
        phase = .loading
        webView.load(URLRequest(url: server))
    }

    /// Reloads the page the user is on, or the start page if none loaded yet.
    private func reloadCurrentPage() {
        if hasLoaded, webView.url != nil { phase = .loading; webView.reload() } else { load() }
    }

    @objc private func pulledToRefresh() {
        reloadCurrentPage()
    }

    /// Follows the page's theme-color meta tag, which tracks its light or dark theme.
    private func applyTheme(_ color: UIColor?) {
        guard let color else { return }
        var white: CGFloat = 0
        if color.getWhite(&white, alpha: nil) { prefersDark = white < 0.5 }
        webView.backgroundColor = color
        webView.scrollView.backgroundColor = color
    }

    private func finish(_ outcome: Phase) {
        webView.scrollView.refreshControl?.endRefreshing()
        if outcome == .ready { hasLoaded = true }
        phase = outcome
    }
}

extension WebSession: WKNavigationDelegate {
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
        if action.shouldPerformDownload { return .download }
        guard let url = action.request.url else { return .cancel }
        switch NavigationRoute.decide(url, server: server, isMainFrame: action.targetFrame?.isMainFrame ?? true) {
        case .stay:
            return .allow
        case .leaveApp:
            await UIApplication.shared.open(url)
            return .cancel
        }
    }

    func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse) async -> WKNavigationResponsePolicy {
        response.canShowMIMEType ? .allow : .download
    }

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        download.delegate = self
    }

    func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) {
        download.delegate = self
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        finish(.ready)
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        fail(error)
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        fail(error)
    }

    /// iOS ends the page's process under memory pressure, often while the app
    /// is in the background. Reload where the user was instead of the start page.
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        reloadCurrentPage()
    }

    private func fail(_ error: Error) {
        let error = error as NSError
        // Cancelled loads were replaced by another load; "frame load
        // interrupted" (102) means a navigation became a download.
        let replaced = error.domain == NSURLErrorDomain && error.code == NSURLErrorCancelled
        let becameDownload = error.domain == "WebKitErrorDomain" && error.code == 102
        guard !replaced, !becameDownload else {
            webView.scrollView.refreshControl?.endRefreshing()
            if phase == .loading, hasLoaded { phase = .ready }
            return
        }
        finish(.failed(error.localizedDescription))
    }
}

extension WebSession: WKUIDelegate {
    /// Links that open a new window stay here when they point at Cortex and
    /// open in their own app otherwise.
    func webView(
        _ webView: WKWebView,
        createWebViewWith configuration: WKWebViewConfiguration,
        for action: WKNavigationAction,
        windowFeatures: WKWindowFeatures
    ) -> WKWebView? {
        guard let url = action.request.url else { return nil }
        if ServerAddress.isSameOrigin(url, as: server) {
            webView.load(action.request)
        } else {
            UIApplication.shared.open(url)
        }
        return nil
    }
}

extension WebSession: WKDownloadDelegate {
    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String) async -> URL? {
        let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString, directoryHint: .isDirectory)
        guard (try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)) != nil else { return nil }
        let target = folder.appending(path: suggestedFilename)
        downloadTargets[ObjectIdentifier(download)] = target
        return target
    }

    func downloadDidFinish(_ download: WKDownload) {
        guard let target = downloadTargets.removeValue(forKey: ObjectIdentifier(download)) else { return }
        sharedFile = SharedFile(url: target)
    }

    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        downloadTargets.removeValue(forKey: ObjectIdentifier(download))
    }
}
