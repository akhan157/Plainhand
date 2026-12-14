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
        @MainActor
        func openNameField() throws -> XCUIElement {
            XCTAssertTrue(start.waitForExistence(timeout: 45))
            start.tap()
            let close = page.buttons["Close dialog"].firstMatch
            guard close.waitForExistence(timeout: 20) else {
                print("Dialog did not open. Web buttons: \(page.buttons.allElementsBoundByIndex.map { $0.label })")
                throw NSError(domain: "KeyboardDialog", code: 1)
            }
            // Mobile Safari may expose the HTML label as adjacent static text.
            // Match the DOM identifier too, then use the verified first-field
            // layout only if the label exists separately and the field is unnamed.
            let named = page.textFields.matching(NSPredicate(format:
                "identifier == 'ft-name' OR label CONTAINS[c] 'Full name'")).firstMatch
            if named.waitForExistence(timeout: 3) { return named }
            let fields = page.textFields.allElementsBoundByIndex
            print("Web field identifiers and labels: \(fields.map { [$0.identifier, $0.label] })")
            let first = try XCTUnwrap(fields.first)
            XCTAssertTrue(page.staticTexts.matching(NSPredicate(format:
                "label CONTAINS[c] 'Full name'")).firstMatch.exists)
            XCTAssertTrue(first.label.isEmpty && (first.placeholderValue ?? "").isEmpty)
            return first
        }
        let name = try openNameField()
        let expected = "Alex Example"
        XCTAssertNotEqual(name.value as? String, expected)
        name.tap()
        // XCTest returned from bulk typeText with only "Alex E" visible.
        // Synchronize each native key with WebKit without resending lost keys.
        var prefix = ""
        for character in expected {
            prefix.append(character)
            name.typeText(String(character))
            let updated = XCTNSPredicateExpectation(
                predicate: NSPredicate(format: "value == %@", prefix), object: name)
            XCTAssertEqual(XCTWaiter.wait(for: [updated], timeout: 5), .completed,
                           "Name failed to update after key \(prefix.count)")
        }
        XCTAssertEqual(name.value as? String, expected)
        print("KEYBOARD_ENTRY_OK")
        let reload = safari.buttons.matching(NSPredicate(format: "label BEGINSWITH[c] 'Reload'")).firstMatch
        XCTAssertTrue(reload.waitForExistence(timeout: 10))
        reload.tap()
        XCTAssertTrue(name.waitForNonExistence(timeout: 15))
        let restored = try openNameField()
        XCTAssertEqual(restored.value as? String, expected)
        print("KEYBOARD_RELOAD_OK=\(device)")
    }
}
