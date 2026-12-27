import Foundation
import WalletContext

struct TonAddress {
    private static let testOnlyFlag: UInt8 = 0x80
    private static let bounceableTag: UInt8 = 0x11
    private static let tags: Set<UInt8> = [bounceableTag, 0x51]
    private static let workchains: [Substring: Int8] = ["0": 0, "-1": -1]
    private static let hashLength = 32
    private static let hexDigits = Array("0123456789abcdef".utf8)

    let isTestOnly: Bool
    private let workchain: Int8
    private let hash: Data

    /// Takes `workchain:hash` and both Base64 alphabets
    init?(_ address: String) {
        let parts = address.split(separator: ":", omittingEmptySubsequences: false)
        if parts.count == 2 {
            guard let workchain = Self.workchains[parts[0]], let hash = Data(hexString: String(parts[1])),
                  hash.count == Self.hashLength else { return nil }

            self.isTestOnly = false
            self.workchain = workchain
            self.hash = hash
            return
        }

        let base64 = address.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        guard let bytes = Data(base64Encoded: base64), bytes.count == Self.hashLength + 4,
              Self.tags.contains(bytes[0] & ~Self.testOnlyFlag),
              Self.checksum(bytes.dropLast(2)) == bytes.suffix(2) else {
            return nil
        }

        self.isTestOnly = bytes[0] & Self.testOnlyFlag != 0
        self.workchain = Int8(bitPattern: bytes[1])
        self.hash = bytes[2..<(2 + Self.hashLength)]
    }

    /// `workchain:hash`, which bounceable and non-bounceable spellings of an address share
    var rawForm: String {
        let digits = hash.flatMap { [Self.hexDigits[Int($0 >> 4)], Self.hexDigits[Int($0 & 0xF)]] }
        return "\(workchain):\(String(decoding: digits, as: UTF8.self))"
    }

    var spellings: Set<String> {
        let base64Forms = Self.tags.flatMap { [makeBase64Form(tag: $0), makeBase64Form(tag: $0 | Self.testOnlyFlag)] }
        return Set(base64Forms + base64Forms.map(Self.makeURLSafe) + [rawForm])
    }

    /// The only spelling the SDK checks: Base64 for URLs, which a typed one keeps its flags in
    static func sdkForm(_ address: String, network: ApiNetwork) -> String? {
        guard let parsed = TonAddress(address) else { return nil }
        guard address.contains(":") else { return makeURLSafe(address) }

        return makeURLSafe(parsed.makeBase64Form(tag: network == .testnet ? bounceableTag | testOnlyFlag : bounceableTag))
    }

    private func makeBase64Form(tag: UInt8) -> String {
        let bytes = Data([tag, UInt8(bitPattern: workchain)]) + hash
        return (bytes + Self.checksum(bytes)).base64EncodedString()
    }

    private static func makeURLSafe(_ base64: String) -> String {
        base64.replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_")
    }

    /// CRC16-XMODEM
    private static func checksum(_ bytes: Data) -> Data {
        let crc = bytes.reduce(UInt16(0)) { crc, byte in
            (0..<8).reduce(crc ^ UInt16(byte) << 8) { crc, _ in crc & 0x8000 == 0 ? crc << 1 : crc << 1 ^ 0x1021 }
        }
        return Data([UInt8(crc >> 8), UInt8(crc & 0xFF)])
    }
}
