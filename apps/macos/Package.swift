// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "CubiqoRuntime",
    platforms: [.macOS(.v14)],
    products: [
        .library(name: "CubiqoRuntimeCore", targets: ["CubiqoRuntimeCore"]),
        .executable(name: "CubiqoRuntime", targets: ["CubiqoRuntime"]),
        .executable(name: "CubiqoRuntimeSmoke", targets: ["CubiqoRuntimeSmoke"])
    ],
    targets: [
        .target(name: "CubiqoRuntimeCore"),
        .executableTarget(name: "CubiqoRuntime", dependencies: ["CubiqoRuntimeCore"]),
        .executableTarget(name: "CubiqoRuntimeSmoke", dependencies: ["CubiqoRuntimeCore"]),
        .testTarget(name: "CubiqoRuntimeCoreTests", dependencies: ["CubiqoRuntimeCore"])
    ]
)

// Linux CI exercises the same portable authorization and evidence code even
// when the macOS runner is queued. Only the shell uses Apple UI/media SDKs.
#if os(Linux)
package.products.removeAll { $0.name == "CubiqoRuntime" }
package.targets.removeAll { $0.name == "CubiqoRuntime" }
#endif
