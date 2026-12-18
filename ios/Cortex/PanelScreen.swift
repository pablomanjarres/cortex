import SwiftUI

/// The full-screen layout shared by the app's native screens: a serif title,
/// a short message and the screen's own controls on the Cortex canvas.
struct PanelScreen<Content: View>: View {
    let title: String
    let message: String
    @ViewBuilder let content: Content

    var body: some View {
        VStack(alignment: .leading, spacing: 20) {
            Spacer()
            Text(title)
                .font(.system(size: 40, design: .serif).italic())
                .foregroundStyle(Color.ink)
            Text(message)
                .font(.callout)
                .foregroundStyle(Color.inkMuted)
                .fixedSize(horizontal: false, vertical: true)
            content
            Spacer()
            Spacer()
        }
        .padding(24)
        .frame(maxWidth: 480)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Color.canvas)
    }
}

/// Primary and secondary buttons in the Cortex teal.
struct CortexButtonStyle: ButtonStyle {
    enum Kind { case primary, secondary }
    var kind: Kind = .primary
    @Environment(\.isEnabled) private var isEnabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.body.weight(.semibold))
            .frame(maxWidth: .infinity, minHeight: 48)
            .foregroundStyle(kind == .primary ? Color.onAction : Color.action)
            .background(kind == .primary ? Color.action : Color.clear, in: .rect(cornerRadius: 12))
            .overlay {
                if kind == .secondary { RoundedRectangle(cornerRadius: 12).stroke(Color.line) }
            }
            .opacity(isEnabled ? (configuration.isPressed ? 0.8 : 1) : 0.5)
    }
}
