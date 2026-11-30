import Foundation

/// What an iPod model can play, as far as conversion cares.
public struct Caps: Sendable, Equatable {
	public var alac: Bool
	/// The firmware doesn't resample: anything faster plays at the wrong speed or not at all.
	public var maxSampleRate: Int

	/// From PodCenter's per-model table (research/podcenter/features.md).
	public static func forGeneration(_ generation: String?) -> Caps {
		let g = (generation ?? "").lowercased()
		func has(_ patterns: [String]) -> Bool { patterns.contains { g.contains($0) } }
		if has(["regular (1st", "regular (2nd", "shuffle (1st", "shuffle (2nd"]) { return Caps(alac: false, maxSampleRate: 48000) }
		if has(["nano (1st", "nano (2nd", "shuffle (3rd", "shuffle (4th"]) { return Caps(alac: true, maxSampleRate: 44100) }
		return Caps(alac: true, maxSampleRate: 48000)
	}
}

public enum Decision: Equatable, Sendable {
	case copy
	/// `sampleRate`: resample to this rate; nil keeps the source's.
	case convert(codec: Codec, sampleRate: Int?, downmix: Bool, reason: String)
	case skip(reason: String)

	public enum Codec: String, Sendable { case alac, aac }
}

/// Whether a file can go on the iPod as it is. Formats the iPod can't play are
/// converted: lossless ones to Apple Lossless where the model plays it, the rest
/// to AAC. Spoken word (audiobooks, podcasts) never becomes lossless.
func decide(_ info: AudioInfo, caps: Caps, spoken: Bool = false) -> Decision {
	let codec = info.codec
	let container = info.container
	if container == "m4p" || codec.contains("drm") {
		return .skip(reason: "It's copy-protected (DRM), so no iPod outside iTunes can play it.")
	}

	let tooFast = info.sampleRate > caps.maxSampleRate
	let tooManyChannels = info.channels > 2
	func convert(_ to: Decision.Codec, _ reason: String) -> Decision {
		.convert(codec: to, sampleRate: tooFast ? fitRate(info.sampleRate, caps) : nil, downmix: tooManyChannels, reason: reason)
	}
	let limitReason = tooFast ? "\(Double(info.sampleRate) / 1000) kHz is faster than this iPod plays" : "iPods play stereo, not surround"

	let isMp3 = codec == "mp3"
	let isAac = codec == "aac"
	let isAlac = codec == "alac"
	let isPcm = codec.hasPrefix("pcm_")
	let isAiff = container == "aiff"
	let lossless = info.lossless || isAlac || isPcm || codec == "flac"

	if isMp3 || isAac { return tooFast || tooManyChannels ? convert(.aac, limitReason) : .copy }

	if isAlac && !spoken {
		if !caps.alac { return convert(.aac, "This iPod can't play Apple Lossless") }
		return tooFast || tooManyChannels ? convert(.alac, limitReason) : .copy
	}

	// 16-bit AIFF plays natively up to 44.1 kHz. WAV doesn't, whatever old spec sheets said.
	if isAiff && isPcm && (info.bitsPerSample ?? 16) <= 16 && info.sampleRate <= 44100 && !tooManyChannels && !spoken {
		return .copy
	}

	let name = codec == "flac" ? "FLAC" : isPcm ? (isAiff ? "this AIFF" : "WAV") : (codec.isEmpty ? container : codec)
	let reason = "iPods can't play \(name)"
	if lossless && caps.alac && !spoken { return convert(.alac, "\(reason); it becomes Apple Lossless") }
	return convert(.aac, reason)
}

private func fitRate(_ rate: Int, _ caps: Caps) -> Int {
	let family = rate % 44100 == 0 ? 44100 : 48000
	return min(family, caps.maxSampleRate)
}

/// The bitrate an AAC conversion uses, in kbit/s.
func aacBitrate(spoken: Bool, channels: Int) -> Int {
	spoken ? (channels > 1 ? 96 : 64) : 256
}

/// Roughly how big a file is once it's on the iPod.
func estimateBytes(size: Int64, durationMs: Int, decision: Decision, spoken: Bool, channels: Int) -> Int64 {
	guard case .convert(let codec, _, _, _) = decision else { return size }
	if codec == .alac { return Int64(Double(size) * 0.6) }
	return Int64(Double(durationMs) / 1000 * Double(aacBitrate(spoken: spoken, channels: channels)) * 1000 / 8)
}
