import BrowserProbe
import XCTest

final class BrowserProbeTests: XCTestCase {
    func testSimulatorWebContentProcess() async throws {
        #if targetEnvironment(simulator) && os(iOS)
        let ready = try await canRunJavaScript()
        XCTAssertTrue(ready)
        let id = try XCTUnwrap(ProcessInfo.processInfo.environment["SIMULATOR_UDID"])
        print("BROWSER_PROBE_UDID=\(id)")
        #else
        XCTFail("Expected an iOS Simulator")
        #endif
    }
}
