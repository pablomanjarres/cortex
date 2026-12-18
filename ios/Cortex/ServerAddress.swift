import Foundation

/// The HTTPS origin of the Mac that serves Cortex.
enum ServerAddress {
    /// Reduces typed or pasted text to an HTTPS origin such as `https://host:8445/`.
    /// A missing scheme means HTTPS. Paths, queries and fragments are dropped.
    /// Returns nil for anything that is not HTTPS or that carries credentials.
    static func parse(_ text: String) -> URL? {
        var trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return nil }
        if !trimmed.contains("://") { trimmed = "https://" + trimmed }
        guard let components = URLComponents(string: trimmed),
              components.scheme?.lowercased() == "https",
              let host = components.host, !host.isEmpty,
              components.user == nil, components.password == nil
        else { return nil }

        var origin = URLComponents()
        origin.scheme = "https"
        origin.host = host.lowercased()
        origin.port = components.port
        origin.path = "/"
        return origin.url
    }

    /// True when `url` is served by the same origin as `server`.
    static func isSameOrigin(_ url: URL, as server: URL) -> Bool {
        guard url.scheme?.lowercased() == "https",
              let host = url.host()?.lowercased(),
              host == server.host()?.lowercased()
        else { return false }
        return (url.port ?? 443) == (server.port ?? 443)
    }
}
