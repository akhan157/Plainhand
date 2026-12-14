import XCTest

// This UI test has no app host. Exercise Mobile Safari on the preflight simulator.
final class KeyboardTests: XCTestCase {
    @MainActor
    func testKeyboardDraft() throws {
        continueAfterFailure = false
        let env = ProcessInfo.processInfo.environment
        let device = try XCTUnwrap(env["SIMULATOR_UDID"])
        let port = try XCTUnwrap(UInt16(env["QA_PORT"] ?? ""))
        let safari = XCUIApplication(bundleIdentifier: "com.apple.mobilesafari")
        // Bring up Safari and its accessibility process before opening the URL.
        safari.launch()
        XCTAssertTrue(safari.wait(for: .runningForeground, timeout: 30))
        defer { safari.terminate() }
        safari.open(try XCTUnwrap(URL(string: "http://127.0.0.1:\(port)/")))
        let page = safari.webViews.firstMatch
        let start = page.buttons["Try one job now"].firstMatch
        XCTAssertTrue(start.waitForExistence(timeout: 45))
        start.tap()
        let name = page.textFields.matching(NSPredicate(format: "label CONTAINS[c] %@", "Full name")).firstMatch
        XCTAssertTrue(name.waitForExistence(timeout: 15))
        let expected = "Alex Example"
        XCTAssertNotEqual(name.value as? String, expected)
        name.tap()
        name.typeText(expected)
        XCTAssertEqual(name.value as? String, expected)
        print("KEYBOARD_ENTRY_OK")
        let reload = safari.buttons.matching(NSPredicate(format: "label BEGINSWITH[c] 'Reload'")).firstMatch
        XCTAssertTrue(reload.waitForExistence(timeout: 10))
        reload.tap()
        XCTAssertTrue(name.waitForNonExistence(timeout: 15))
        XCTAssertTrue(start.waitForExistence(timeout: 15))
        start.tap()
        XCTAssertTrue(name.waitForExistence(timeout: 15))
        XCTAssertEqual(name.value as? String, expected)
        print("KEYBOARD_RELOAD_OK=\(device)")
    }
}
