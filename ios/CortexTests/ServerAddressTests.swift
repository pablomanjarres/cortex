import Foundation
import Testing
@testable import Cortex

struct ServerAddressTests {
    @Test(arguments: [
        ("https://mac.tailnet.ts.net:8445", "https://mac.tailnet.ts.net:8445/"),
        ("  mac.tailnet.ts.net:8445 \n", "https://mac.tailnet.ts.net:8445/"),
        ("https://mac.tailnet.ts.net:8445/#/gym", "https://mac.tailnet.ts.net:8445/"),
        ("https://mac.tailnet.ts.net/cortex?x=1", "https://mac.tailnet.ts.net/"),
        ("HTTPS://Mac.Tailnet.TS.net", "https://mac.tailnet.ts.net/"),
    ])
    func reducesInputToAnHttpsOrigin(input: String, expected: String) {
        #expect(ServerAddress.parse(input)?.absoluteString == expected)
    }

    @Test(arguments: [
        "",
        "   ",
        "http://mac.tailnet.ts.net:3456",
        "ftp://mac.tailnet.ts.net",
        "https://",
        "https://user:secret@mac.tailnet.ts.net",
    ])
    func rejectsAnythingButAPlainHttpsAddress(input: String) {
        #expect(ServerAddress.parse(input) == nil)
    }

    @Test func comparesOriginsIncludingTheDefaultPort() throws {
        let server = try #require(ServerAddress.parse("mac.tailnet.ts.net"))
        #expect(ServerAddress.isSameOrigin(URL(string: "https://MAC.tailnet.ts.net:443/#/daily")!, as: server))
        #expect(!ServerAddress.isSameOrigin(URL(string: "https://mac.tailnet.ts.net:8445/")!, as: server))
        #expect(!ServerAddress.isSameOrigin(URL(string: "http://mac.tailnet.ts.net/")!, as: server))
    }
}
