import Foundation

/// Checks that an address answers like the Cortex data API. A JSON body is
/// required, because proxies can answer every path with an HTML page.
enum CortexProbe {
    static func check(_ server: URL, session: URLSession = .shared) async -> Bool {
        var request = URLRequest(url: server.appending(path: "api/data/keys"), timeoutInterval: 6)
        request.cachePolicy = .reloadIgnoringLocalCacheData
        guard let (data, response) = try? await session.data(for: request),
              (response as? HTTPURLResponse)?.statusCode == 200,
              let body = try? JSONSerialization.jsonObject(with: data)
        else { return false }
        return body is [Any] || body is [String: Any]
    }
}
