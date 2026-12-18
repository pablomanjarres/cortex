import Foundation
import Observation

/// Remembers which Mac the app shows. An address saved in the app wins over
/// the one built into the app by the install script.
@Observable
final class ServerStore {
    private static let key = "serverURL"
    @ObservationIgnored private let defaults: UserDefaults
    private(set) var url: URL?

    init(
        defaults: UserDefaults = .standard,
        builtInAddress: String? = Bundle.main.object(forInfoDictionaryKey: "CortexServerURL") as? String
    ) {
        self.defaults = defaults
        let saved = defaults.string(forKey: Self.key).flatMap(ServerAddress.parse)
        url = saved ?? builtInAddress.flatMap(ServerAddress.parse)
    }

    func save(_ url: URL) {
        defaults.set(url.absoluteString, forKey: Self.key)
        self.url = url
    }
}
