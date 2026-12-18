import Foundation

/// Decides where a link opens: inside the app or in another app.
enum NavigationRoute: Equatable {
    case stay
    case leaveApp

    static func decide(_ url: URL, server: URL, isMainFrame: Bool) -> NavigationRoute {
        // Embedded frames and in-page documents never leave the app.
        if !isMainFrame { return .stay }
        switch url.scheme?.lowercased() {
        case "about", "blob", "data":
            return .stay
        case "https":
            return ServerAddress.isSameOrigin(url, as: server) ? .stay : .leaveApp
        default:
            // http, mailto:, tel: and other links belong to Safari or their own app.
            return .leaveApp
        }
    }
}
