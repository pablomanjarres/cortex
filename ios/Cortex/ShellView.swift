import SwiftUI
import WebKit

/// Shows Cortex from the Mac, with a spinner on first load and a recovery
/// screen when the Mac can't be reached.
struct ShellView: View {
    let onChangeAddress: () -> Void
    @State private var session: WebSession
    @Environment(\.scenePhase) private var scenePhase

    init(server: URL, onChangeAddress: @escaping () -> Void) {
        _session = State(initialValue: WebSession(server: server))
        self.onChangeAddress = onChangeAddress
    }

    var body: some View {
        ZStack {
            WebContainer(webView: session.webView)
                .ignoresSafeArea()
            switch session.phase {
            case .failed(let detail):
                ConnectionErrorView(
                    host: session.server.host() ?? session.server.absoluteString,
                    detail: detail,
                    onRetry: session.load,
                    onChangeAddress: onChangeAddress
                )
            case .loading where !session.hasLoaded:
                ProgressView().tint(Color.inkMuted)
            default:
                EmptyView()
            }
        }
        .background(Color(.launchBackground))
        .preferredColorScheme(session.prefersDark ? .dark : .light)
        .sheet(item: $session.sharedFile) { file in
            ShareSheet(url: file.url)
        }
        .task {
            session.load()
        }
        .onChange(of: scenePhase) { _, phase in
            // Coming back to the app is the natural moment to retry.
            if phase == .active, case .failed = session.phase { session.load() }
        }
    }
}

/// Hosts the session's web view in SwiftUI.
private struct WebContainer: UIViewRepresentable {
    let webView: WKWebView

    func makeUIView(context: Context) -> WKWebView { webView }
    func updateUIView(_ webView: WKWebView, context: Context) {}
}
