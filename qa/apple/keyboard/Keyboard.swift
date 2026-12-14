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
        safari.open(try XCTUnwrap(URL(string: "http://127.0.0.1:\(port)/qa-touch")))
        // Search the active application instead of binding to the first
        // WebView while Safari is still switching tabs. WebKit can expose an
        // anchor with a button role as either accessibility element type.
        let launchButton = safari.buttons["Open Plainhand"].firstMatch
        let launchLink = safari.links["Open Plainhand"].firstMatch
        let readyBy = Date().addingTimeInterval(90)
        var control: XCUIElement?
        while Date() < readyBy {
            control = [launchButton, launchLink].first { $0.exists && $0.isHittable }
            if control != nil { break }
            RunLoop.current.run(until: Date().addingTimeInterval(0.5))
        }
        guard let launch = control else {
            print("Touch page unavailable. Web views: \(safari.webViews.count), links: \(safari.webViews.links.count), buttons: \(safari.webViews.buttons.count), alerts: \(safari.alerts.count)")
            throw NSError(domain: "SafariTouchStart", code: 1)
        }
        launch.tap()
        // A cold browser may consume the first tap. Retry only this inert
        // link, never a Plainhand interaction or a partially typed name.
        if !launch.waitForNonExistence(timeout: 8) && launch.isHittable {
            print("Safari still shows the standalone link after the first tap")
            launch.tap()
        }
        XCTAssertTrue(launch.waitForNonExistence(timeout: 20), "Safari failed the standalone link check")
        let page = safari.webViews.firstMatch
        print("SAFARI_LINK_OK")
        let start = page.buttons["Try one job now"].firstMatch
        @MainActor
        func openNameField() throws -> XCUIElement {
            XCTAssertTrue(start.waitForExistence(timeout: 45))
            // Accessibility can expose the button before first paint settles.
            // Wait for two hittable samples at the same location, then use
            // its center rather than XCTest's inferred activation point.
            var previous = CGRect.null
            let deadline = Date().addingTimeInterval(15)
            var stable = false
            while Date() < deadline {
                let frame = start.exists && start.isHittable ? start.frame : CGRect.null
                if !frame.isEmpty && frame == previous {
                    stable = true
                    break
                }
                previous = frame
                RunLoop.current.run(until: Date().addingTimeInterval(0.5))
            }
            XCTAssertTrue(stable, "First-job button did not settle")
            print("Tapping first-job button at \(start.frame)")
            start.tap()
            let close = page.buttons["Close dialog"].firstMatch
            if !close.waitForExistence(timeout: 8) && start.exists && start.isHittable &&
                start.frame == previous && page.textFields.count == 0 && safari.alerts.count == 0 {
                // Fail closed on any delivered gesture or unavailable observer.
                let idle = XCTestExpectation(description: "No first touch reached the current document")
                let status = try XCTUnwrap(URL(string: "http://127.0.0.1:\(port)/qa-contact"))
                let request = URLRequest(url: status, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 4)
                URLSession.shared.dataTask(with: request) { data, response, _ in
                    if (response as? HTTPURLResponse)?.statusCode == 200 && data == Data("ready".utf8) {
                        idle.fulfill()
                    }
                }.resume()
                if XCTWaiter.wait(for: [idle], timeout: 5) == .completed &&
                    !close.exists && start.isHittable && start.frame == previous {
                    print("No touch delivered to Home. Sending one native center tap.")
                    start.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
                }
            }
            guard close.waitForExistence(timeout: 20) else {
                print("Dialog did not open. Web buttons: \(page.buttons.allElementsBoundByIndex.map { $0.label })")
                print("Safari alerts: \(safari.alerts.count), web fields: \(page.textFields.count), keyboard: \(safari.keyboards.count)")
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
        // Safari can hide Reload in the compact toolbar while editing.
        // Use the browser shortcut with the draft still open in the same tab.
        let reload = safari.buttons.matching(NSPredicate(format:
            "label BEGINSWITH[c] 'Reload' OR identifier == 'ReloadButton'")).firstMatch
        if reload.waitForExistence(timeout: 3) && reload.isHittable {
            print("Reloading with Safari toolbar")
            reload.tap()
        } else {
            print("Reloading with Safari Command-R")
            safari.typeKey("r", modifierFlags: .command)
        }
        XCTAssertTrue(name.waitForNonExistence(timeout: 30), "Safari did not leave the original draft")
        XCTAssertTrue(start.waitForExistence(timeout: 45), "Reload did not return to Home")
        let restored = try openNameField()
        XCTAssertEqual(restored.value as? String, expected)
        print("KEYBOARD_RELOAD_OK=\(device)")

        // Keep touch coverage independent of the WebDriver keyboard path.
        // A different query forces Safari to load the Workspace document.
        safari.open(try XCTUnwrap(URL(string: "http://127.0.0.1:\(port)/?view=qa#workspace")))
        let guide = page.buttons["Add to iPhone Home Screen"].firstMatch
        XCTAssertTrue(guide.waitForExistence(timeout: 45))
        guide.tap()
        let done = page.buttons["Done"].firstMatch
        XCTAssertTrue(done.waitForExistence(timeout: 15))
        done.tap()
        XCTAssertTrue(done.waitForNonExistence(timeout: 15))
        XCTAssertTrue(guide.exists)
        print("GUIDE_TOUCH_OK=\(device)")
    }
}
