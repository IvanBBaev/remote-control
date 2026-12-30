// The generated Xcode project compiles every file in this folder into the extension, so the
// tests exist only under the flag that `targets/Package.swift` sets.
#if NATIVE_TARGETS_TESTS
  import CryptoKit
  import Foundation
  import Testing
  import UserNotifications

  @testable import NotificationService
  @testable import WidgetShared

  /// Reads a vector file that the TypeScript tests check too, by its path in the repository.
  private func loadVectors<T: Decodable>(_ path: String, as type: T.Type) throws -> T {
    var root = URL(fileURLWithPath: #filePath)
    for _ in 0..<6 { root.deleteLastPathComponent() }
    return try JSONDecoder().decode(type, from: Data(contentsOf: root.appendingPathComponent(path)))
  }

  private struct PushVectors: Decodable {
    struct Summary: Decodable {
      let p: String?
      let l: String
      let s: String?
      let r: String?
      let k: String?
    }
    struct Vector: Decodable {
      let name: String
      let rid: String
      let sealed: String
      let summary: Summary?
    }
    let vectors: [Vector]

    static func load() throws -> PushVectors {
      try loadVectors("packages/crypto/test-vectors/push-summary.json", as: PushVectors.self)
    }

    /// The notification key of the pairing in the file, derived as in
    /// `packages/crypto/src/notification-key.ts`.
    var symmetricKey: SymmetricKey {
      get throws {
        let phone = try privateKey(filledWith: 1)
        let agent = try privateKey(filledWith: 2)
        return try phone.sharedSecretFromKeyAgreement(with: agent.publicKey)
          .hkdfDerivedSymmetricKey(
            using: SHA256.self, salt: Data(), sharedInfo: Data("rc/v1/push".utf8),
            outputByteCount: 32)
      }
    }

    private func privateKey(filledWith byte: UInt8) throws -> Curve25519.KeyAgreement.PrivateKey {
      try .init(rawRepresentation: Data(repeating: byte, count: 32))
    }
  }

  @Suite struct PushSummaryTests {
    @Test func opensExactlyTheSharedVectorsThatCarryASummary() throws {
      let file = try PushVectors.load()
      let keys = [SymmetricKey(size: .bits256), try file.symmetricKey]
      #expect(!file.vectors.isEmpty)
      for vector in file.vectors {
        let sealed = try #require(Data(base64Encoded: vector.sealed))
        let summary = PushSummaryReader.open(sealed: sealed, rid: vector.rid, keys: keys)
        #expect((summary == nil) == (vector.summary == nil), "\(vector.name)")
        #expect(summary?.p == vector.summary?.p, "\(vector.name)")
        #expect(summary?.l == vector.summary?.l, "\(vector.name)")
        #expect(summary?.s == vector.summary?.s, "\(vector.name)")
        #expect(summary?.r == vector.summary?.r, "\(vector.name)")
        #expect(summary?.k == vector.summary?.k, "\(vector.name)")
      }
    }

    @Test func opensNothingWithoutThePairingKey() throws {
      let vector = try #require(try PushVectors.load().vectors.first)
      let sealed = try #require(Data(base64Encoded: vector.sealed))
      let stranger = [SymmetricKey(size: .bits256)]
      #expect(PushSummaryReader.open(sealed: sealed, rid: vector.rid, keys: stranger) == nil)
      #expect(PushSummaryReader.open(sealed: sealed, rid: vector.rid, keys: []) == nil)
    }

    @Test func offersAllowOnlyOnADecryptedRequest() throws {
      let file = try PushVectors.load()
      let key = try file.symmetricKey
      for vector in file.vectors {
        let content = UNMutableNotificationContent()
        content.title = "generic"
        content.categoryIdentifier = PushSummaryReader.reviewCategory
        content.userInfo = ["rc": ["rid": vector.rid, "sum": vector.sealed]]
        PushSummaryReader.apply(to: content, keys: [key])

        guard let summary = vector.summary else {
          #expect(content.title == "generic", "\(vector.name)")
          #expect(content.categoryIdentifier == PushSummaryReader.reviewCategory, "\(vector.name)")
          continue
        }
        let title = summary.p.map { "\($0): \(summary.l)" } ?? summary.l
        #expect(content.title == title, "\(vector.name)")
        let category =
          summary.k == nil ? PushSummaryReader.pendingCategory : PushSummaryReader.noticeCategory
        #expect(content.categoryIdentifier == category, "\(vector.name)")
        let body = content.userInfo["body"] as? [String: String]
        #expect(body?["request"] == summary.r ?? vector.rid, "\(vector.name)")
      }
    }
  }

  @Suite struct SharedKeysTests {
    private struct Vectors: Decodable {
      let item: String
    }

    @Test func readsTheKeysTheAppWrites() throws {
      let file = try loadVectors("apps/mobile/test-vectors/shared-keys.json", as: Vectors.self)
      let keys = PushSummaryReader.parseKeys(Data(file.item.utf8))
      let written = [UInt8(3), 4].map { SymmetricKey(data: Data(repeating: $0, count: 32)) }
      #expect(keys == written)
    }

    @Test func skipsAKeyOfTheWrongLengthAndRejectsOtherJSON() {
      let short = Data(#"[{"deviceId":"a","key":"AAAA"}]"#.utf8)
      #expect(PushSummaryReader.parseKeys(short).isEmpty)
      #expect(PushSummaryReader.parseKeys(Data("{}".utf8)).isEmpty)
    }
  }

  @Suite struct WidgetSnapshotTests {
    private struct Vectors: Decodable {
      struct Later: Decodable {
        let at: Double
        let waiting: Int
        let needsOk: Int
        let questions: Int
        let errors: Int
        let working: Int
        let nextExpiry: Double?
        let rows: [String]
        let url: String
      }
      let now: Double
      let snapshot: String
      let later: [Later]
    }

    @Test func showsWhatTheAppWouldWriteAtEachLaterTime() throws {
      let file = try loadVectors("apps/mobile/test-vectors/widget-snapshot.json", as: Vectors.self)
      let written = try JSONDecoder().decode(
        WidgetSnapshot.self, from: Data(file.snapshot.utf8))
      #expect(written.version == 1)
      #expect(written.writtenAt == file.now)
      #expect(!file.later.isEmpty)
      for expected in file.later {
        let shown = written.at(Date(timeIntervalSince1970: expected.at / 1000))
        #expect(shown.waiting == expected.waiting, "at \(expected.at)")
        #expect(shown.needsOk == expected.needsOk, "at \(expected.at)")
        #expect(shown.questions == expected.questions, "at \(expected.at)")
        #expect(shown.errors == expected.errors, "at \(expected.at)")
        #expect(shown.working == expected.working, "at \(expected.at)")
        #expect(shown.nextExpiry == expected.nextExpiry, "at \(expected.at)")
        #expect(shown.rows.map(\.id) == expected.rows, "at \(expected.at)")
        #expect(shown.url == expected.url, "at \(expected.at)")
      }
    }
  }
#endif
