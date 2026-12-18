import Foundation
import Testing
@testable import Cortex

struct NavigationRouteTests {
    let server = ServerAddress.parse("https://mac.tailnet.ts.net:8445")!

    @Test(arguments: [
        ("https://mac.tailnet.ts.net:8445/#/finance", NavigationRoute.stay),
        ("https://mac.tailnet.ts.net:8445/api/media?id=1", .stay),
        ("about:blank", .stay),
        ("blob:https://mac.tailnet.ts.net:8445/3f2a", .stay),
        ("https://github.com/pablomanjarres/cortex", .leaveApp),
        ("https://mac.tailnet.ts.net:8443/", .leaveApp),
        ("http://mac.tailnet.ts.net:8445/", .leaveApp),
        ("mailto:someone@example.com", .leaveApp),
        ("tel:+15555550100", .leaveApp),
    ])
    func routesMainFrameLinks(link: String, expected: NavigationRoute) throws {
        let url = try #require(URL(string: link))
        #expect(NavigationRoute.decide(url, server: server, isMainFrame: true) == expected)
    }

    @Test func keepsEmbeddedFramesInTheApp() throws {
        let url = try #require(URL(string: "https://www.example.com/embed"))
        #expect(NavigationRoute.decide(url, server: server, isMainFrame: false) == .stay)
    }
}
