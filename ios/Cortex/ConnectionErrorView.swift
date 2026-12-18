import SwiftUI

/// Shown when the Mac that serves Cortex can't be reached.
struct ConnectionErrorView: View {
    let host: String
    let detail: String
    let onRetry: () -> Void
    let onChangeAddress: () -> Void

    var body: some View {
        PanelScreen(
            title: "Can't reach your Mac",
            message: "Cortex runs on your Mac at \(host). Check that Tailscale is on here and on the Mac, and that the Cortex app is open."
        ) {
            Text(detail)
                .font(.system(.footnote, design: .monospaced))
                .foregroundStyle(Color.inkMuted)
                .fixedSize(horizontal: false, vertical: true)
            Button("Try again", action: onRetry)
                .buttonStyle(CortexButtonStyle())
            Button("Change address", action: onChangeAddress)
                .buttonStyle(CortexButtonStyle(kind: .secondary))
        }
    }
}
