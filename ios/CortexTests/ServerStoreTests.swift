import Foundation
import Testing
@testable import Cortex

struct ServerStoreTests {
    private func emptyDefaults() -> UserDefaults {
        let name = "ServerStoreTests-\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: name)!
        defaults.removePersistentDomain(forName: name)
        return defaults
    }

    @Test func usesTheBuiltInAddressUntilOneIsSaved() {
        let defaults = emptyDefaults()
        let store = ServerStore(defaults: defaults, builtInAddress: "https://built.tailnet.ts.net:8445")
        #expect(store.url?.absoluteString == "https://built.tailnet.ts.net:8445/")

        store.save(ServerAddress.parse("saved.tailnet.ts.net")!)
        let reopened = ServerStore(defaults: defaults, builtInAddress: "https://built.tailnet.ts.net:8445")
        #expect(reopened.url?.absoluteString == "https://saved.tailnet.ts.net/")
    }

    @Test func treatsAnEmptyBuiltInAddressAsMissing() {
        #expect(ServerStore(defaults: emptyDefaults(), builtInAddress: "").url == nil)
        #expect(ServerStore(defaults: emptyDefaults(), builtInAddress: nil).url == nil)
    }
}
