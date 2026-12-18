import SwiftUI

/// Asks which Mac serves Cortex and saves the address once Cortex answers there.
struct SetupView: View {
    let initial: URL?
    let onSave: (URL) -> Void
    var onCancel: (() -> Void)?

    @State private var text = ""
    @State private var checking = false
    @State private var problem: String?

    var body: some View {
        PanelScreen(
            title: "Cortex",
            message: "Enter the HTTPS address your Mac serves Cortex on. Tailscale must be on for this iPhone."
        ) {
            TextField("https://your-mac.your-tailnet.ts.net:8445", text: $text)
                .font(.system(.body, design: .monospaced))
                .foregroundStyle(Color.ink)
                .keyboardType(.URL)
                .textContentType(.URL)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .submitLabel(.go)
                .onSubmit(connect)
                .padding(14)
                .background(Color.surface, in: .rect(cornerRadius: 12))
                .overlay { RoundedRectangle(cornerRadius: 12).stroke(Color.line) }

            if let problem {
                Text(problem)
                    .font(.footnote)
                    .foregroundStyle(Color.danger)
                    .fixedSize(horizontal: false, vertical: true)
            }

            Button(action: connect) {
                if checking { ProgressView().tint(Color.onAction) } else { Text("Connect") }
            }
            .buttonStyle(CortexButtonStyle())
            .disabled(checking || text.trimmingCharacters(in: .whitespaces).isEmpty)

            if let onCancel {
                Button("Cancel", action: onCancel)
                    .buttonStyle(CortexButtonStyle(kind: .secondary))
                    .disabled(checking)
            }
        }
        .onAppear {
            if text.isEmpty { text = initial?.absoluteString ?? "" }
        }
    }

    private func connect() {
        guard let url = ServerAddress.parse(text) else {
            problem = "Use an https:// address, like the one Tailscale Serve prints."
            return
        }
        checking = true
        problem = nil
        Task {
            let answered = await CortexProbe.check(url)
            checking = false
            if answered {
                onSave(url)
            } else {
                problem = "Cortex didn't answer at \(url.host() ?? "that address"). Check that Tailscale is on and the Cortex app is open on your Mac."
            }
        }
    }
}
