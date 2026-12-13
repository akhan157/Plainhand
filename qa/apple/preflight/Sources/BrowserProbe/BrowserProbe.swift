import WebKit

// Exercise the simulator's web content process before requesting Mobile Safari.
@MainActor
public func canRunJavaScript() async throws -> Bool {
    let view = WKWebView(frame: .zero)
    let result = try await view.evaluateJavaScript("document.createElement('form').tagName")
    return result as? String == "FORM"
}
