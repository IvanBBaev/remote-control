// swift-tools-version: 6.0
// Unit tests for the Swift side of the app's TypeScript ↔ Swift contracts. The app itself is
// built from the Xcode project that `expo prebuild` generates; this package only compiles the
// extension sources that have tests. Run it with `swift test` or `xcodebuild test`.
import PackageDescription

let package = Package(
  name: "NativeTargets",
  platforms: [.iOS(.v18), .macOS(.v15)],
  targets: [
    .target(
      name: "NotificationService",
      path: "notification-service",
      sources: ["NotificationService.swift"]
    ),
    .target(
      name: "WidgetShared",
      path: "widgets/_shared",
      sources: ["Snapshot.swift"]
    ),
    .testTarget(
      name: "NativeTargetsTests",
      dependencies: ["NotificationService", "WidgetShared"],
      path: "notification-service/Tests",
      swiftSettings: [.define("NATIVE_TARGETS_TESTS")]
    ),
  ],
  swiftLanguageModes: [.v5]
)
