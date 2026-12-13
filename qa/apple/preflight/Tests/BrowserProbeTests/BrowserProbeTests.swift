import BrowserProbe
import XCTest

final class BrowserProbeTests: XCTestCase {
    func testSimulatorWebContentProcess() async throws {
        #if targetEnvironment(simulator) && os(iOS)
        let ready = try await canRunJavaScript()
        XCTAssertTrue(ready)
        #else
        XCTFail("Expected an iOS Simulator")
        #endif
    }
}
