import SwiftUI

@main
struct CortexApp: App {
    var body: some Scene {
        WindowGroup {
            RootView()
                .tint(Color.action)
        }
    }
}

/// Shows Cortex once a Mac address is known, and the setup screen otherwise.
private struct RootView: View {
    @State private var store = ServerStore()
    @State private var changingAddress = false

    var body: some View {
        if let server = store.url, !changingAddress {
            ShellView(server: server) { changingAddress = true }
                .id(server)
        } else {
            SetupView(
                initial: store.url,
                onSave: { url in
                    store.save(url)
                    changingAddress = false
                },
                onCancel: store.url == nil ? nil : { changingAddress = false }
            )
            // Cortex is dark-first; this also matches the dark launch screen.
            .preferredColorScheme(.dark)
        }
    }
}
