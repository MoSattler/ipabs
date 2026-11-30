import Foundation

/// Text as compared: one Unicode form, case and spacing. macOS file names come
/// in decomposed form (NFD), so without this one file can look like two.
func normalize(_ text: String?) -> String {
	guard let text else { return "" }
	return text.precomposedStringWithCanonicalMapping
		.trimmingCharacters(in: .whitespacesAndNewlines)
		.lowercased()
		.split(whereSeparator: \.isWhitespace)
		.joined(separator: " ")
}

/// A file's path in one Unicode form, for use as a key.
func pathKey(_ path: String) -> String {
	path.precomposedStringWithCanonicalMapping
}

/// A short, stable id for a piece of text, such as a file's path: the first 16
/// hex digits of its SHA-1. The same ids the first version of ipabs wrote to
/// iPods, so what it put there is still recognised.
func shortHash(_ text: String) -> String {
	String(SHA1.hex(Array(text.utf8)).prefix(16))
}

/// Sorts names the way people count: "2 Track" before "10 Track".
func naturalLess(_ a: String, _ b: String) -> Bool {
	a.compare(b, options: [.numeric, .caseInsensitive]) == .orderedAscending
}

/// "1.2 GB", "640 MB".
/// "54.6 GB", "120 MB", "<1 MB".
public func formatBytes(_ bytes: Int64) -> String {
	let value = Double(bytes)
	if value >= 1_000_000_000 { return String(format: "%.1f GB", value / 1_000_000_000) }
	if value > 0 && value < 500_000 { return "<1 MB" }
	return "\(Int((value / 1_000_000).rounded())) MB"
}

/// SHA-1, for ids only. Small and portable, so the core needs no crypto library.
enum SHA1 {
	static func hex(_ bytes: [UInt8]) -> String {
		var h: [UInt32] = [0x6745_2301, 0xEFCD_AB89, 0x98BA_DCFE, 0x1032_5476, 0xC3D2_E1F0]
		var message = bytes
		let bitLength = UInt64(message.count) * 8
		message.append(0x80)
		while message.count % 64 != 56 { message.append(0) }
		for shift in stride(from: 56, through: 0, by: -8) { message.append(UInt8((bitLength >> UInt64(shift)) & 0xFF)) }

		var w = [UInt32](repeating: 0, count: 80)
		for chunk in stride(from: 0, to: message.count, by: 64) {
			for i in 0..<16 {
				let b = chunk + i * 4
				w[i] = UInt32(message[b]) << 24 | UInt32(message[b + 1]) << 16 | UInt32(message[b + 2]) << 8 | UInt32(message[b + 3])
			}
			for i in 16..<80 { w[i] = rotate(w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16], 1) }
			var (a, b, c, d, e) = (h[0], h[1], h[2], h[3], h[4])
			for i in 0..<80 {
				let f: UInt32
				let k: UInt32
				switch i {
				case 0..<20: (f, k) = ((b & c) | (~b & d), 0x5A82_7999)
				case 20..<40: (f, k) = (b ^ c ^ d, 0x6ED9_EBA1)
				case 40..<60: (f, k) = ((b & c) | (b & d) | (c & d), 0x8F1B_BCDC)
				default: (f, k) = (b ^ c ^ d, 0xCA62_C1D6)
				}
				let temp = rotate(a, 5) &+ f &+ e &+ k &+ w[i]
				(e, d, c, b, a) = (d, c, rotate(b, 30), a, temp)
			}
			h[0] = h[0] &+ a
			h[1] = h[1] &+ b
			h[2] = h[2] &+ c
			h[3] = h[3] &+ d
			h[4] = h[4] &+ e
		}
		return h.map { String(format: "%08x", $0) }.joined()
	}

	private static func rotate(_ value: UInt32, _ count: UInt32) -> UInt32 {
		(value << count) | (value >> (32 - count))
	}
}
