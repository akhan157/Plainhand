// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "BrowserProbe",
    platforms: [.iOS(.v16)],
    products: [.library(name: "BrowserProbe", targets: ["BrowserProbe"])],
    targets: [
        .target(name: "BrowserProbe"),
        .testTarget(name: "BrowserProbeTests", dependencies: ["BrowserProbe"])
    ]
)
