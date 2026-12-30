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
