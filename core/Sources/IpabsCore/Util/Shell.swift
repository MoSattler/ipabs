import Foundation

/// A message for the user, from whatever went wrong.
public struct UserError: LocalizedError, Sendable {
	public let message: String
	public init(_ message: String) { self.message = message }
	public var errorDescription: String? { message }
}

enum Shell {
	/// Where to look for ffmpeg and friends: Homebrew first, then the PATH.
	static func find(_ name: String) -> String? {
		var dirs = ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"]
		if let path = ProcessInfo.processInfo.environment["PATH"] { dirs += path.split(separator: ":").map(String.init) }
		for dir in dirs {
			let candidate = (dir as NSString).appendingPathComponent(name)
			if FileManager.default.isExecutableFile(atPath: candidate) { return candidate }
		}
		return nil
	}

	/// Runs a program and returns what it printed. Throws with its error output when it fails.
	/// Cancelling the task stops the program. `onLine` hears each line it prints, as it prints it.
	static func run(_ executable: String, _ arguments: [String], onLine: (@Sendable (String) -> Void)? = nil) async throws -> Data {
		let process = Process()
		process.executableURL = URL(fileURLWithPath: executable)
		process.arguments = arguments
		return try await withTaskCancellationHandler {
			try await withCheckedThrowingContinuation { continuation in
				guard !Task.isCancelled else {
					continuation.resume(throwing: CancellationError())
					return
				}
				let out = Pipe()
				let err = Pipe()
				process.standardOutput = out
				process.standardError = err
				process.standardInput = FileHandle.nullDevice

				let output = Output()
				let group = DispatchGroup()
				process.terminationHandler = { process in
					group.notify(queue: .global()) {
						if process.terminationStatus == 0 {
							continuation.resume(returning: output.stdout)
						} else {
							let message = String(decoding: output.stderr, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines)
							let name = (executable as NSString).lastPathComponent
							continuation.resume(throwing: UserError(message.isEmpty ? "\(name) failed." : "\(name): \(message.suffix(400))"))
						}
					}
				}
				do {
					try process.run()
				} catch {
					continuation.resume(throwing: UserError("Couldn't start \((executable as NSString).lastPathComponent): \(error.localizedDescription)"))
					return
				}
				// Both pipes are read while the program runs: a full pipe would stall it.
				group.enter()
				DispatchQueue.global().async {
					var line = Data()
					while true {
						let chunk = out.fileHandleForReading.availableData
						if chunk.isEmpty { break }
						output.stdout.append(chunk)
						guard let onLine else { continue }
						line.append(chunk)
						while let end = line.firstIndex(of: 0x0A) {
							onLine(String(decoding: line[line.startIndex ..< end], as: UTF8.self))
							line.removeSubrange(line.startIndex ... end)
						}
					}
					group.leave()
				}
				group.enter()
				DispatchQueue.global().async {
					output.stderr = err.fileHandleForReading.readDataToEndOfFile()
					group.leave()
				}
			}
		} onCancel: {
			if process.isRunning { process.terminate() }
		}
	}

	private final class Output: @unchecked Sendable {
		var stdout = Data()
		var stderr = Data()
	}
}
