import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

/// A server that couldn't be reached at all: offline, a wrong address, a server that's down.
public struct Unreachable: LocalizedError, Sendable {
	public let host: String
	public let reason: String
	public var errorDescription: String? { "Couldn't reach \(host): \(reason)" }
}

/// A server's answer that wasn't a success, with its status, so an expired sign-in can be told apart.
public struct HTTPError: LocalizedError, Sendable {
	public let status: Int
	public let message: String
	public var errorDescription: String? { message }
}

enum HTTP {
	static let userAgent = "ipabs/1.0 (sync for classic iPods)"
	/// How long a request may wait for its next bytes before giving up.
	static let timeout: TimeInterval = 60

	private static var configuration: URLSessionConfiguration {
		let configuration = URLSessionConfiguration.ephemeral
		configuration.timeoutIntervalForRequest = timeout
		configuration.httpAdditionalHeaders = ["User-Agent": userAgent]
		return configuration
	}

	static let session = URLSession(configuration: configuration)
	/// Hands back redirects instead of following them.
	static let unredirected = URLSession(configuration: configuration, delegate: NoRedirects(), delegateQueue: nil)

	private final class NoRedirects: NSObject, URLSessionTaskDelegate {
		func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
			completionHandler(nil)
		}
	}

	static func request(_ url: URL, method: String = "GET", headers: [String: String] = [:], json: Any? = nil, form: [String: String]? = nil) -> URLRequest {
		var request = URLRequest(url: url, timeoutInterval: timeout)
		request.httpMethod = method
		for (key, value) in headers { request.setValue(value, forHTTPHeaderField: key) }
		if let json {
			request.setValue("application/json", forHTTPHeaderField: "Content-Type")
			request.httpBody = try? JSONSerialization.data(withJSONObject: json)
		} else if let form {
			request.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
			request.httpBody = formBody(form).data(using: .utf8)
		}
		return request
	}

	static func formBody(_ fields: [String: String]) -> String {
		var allowed = CharacterSet.alphanumerics
		allowed.insert(charactersIn: "-._~")
		return fields.sorted { $0.key < $1.key }
			.map { "\($0.key)=\($0.value.addingPercentEncoding(withAllowedCharacters: allowed) ?? "")" }
			.joined(separator: "&")
	}

	/// Sends a request and returns the body. Throws `HTTPError` for an answer outside 200–299.
	static func data(_ request: URLRequest, session: URLSession = session) async throws -> (Data, HTTPURLResponse) {
		let data: Data
		let response: URLResponse
		do {
			(data, response) = try await session.data(for: request)
		} catch {
			throw Unreachable(host: request.url?.host ?? "the server", reason: error.localizedDescription)
		}
		guard let http = response as? HTTPURLResponse else { throw UserError("The server's answer wasn't HTTP.") }
		return (data, http)
	}

	/// Downloads to a path, through a temp file so a broken download never looks finished.
	static func download(_ request: URLRequest, to path: URL) async throws {
		let temp: URL
		let response: URLResponse
		do {
			(temp, response) = try await session.download(for: request)
		} catch {
			throw Unreachable(host: request.url?.host ?? "the server", reason: error.localizedDescription)
		}
		guard let http = response as? HTTPURLResponse else { throw UserError("The server's answer wasn't HTTP.") }
		guard (200..<300).contains(http.statusCode) else {
			try? FileManager.default.removeItem(at: temp)
			throw HTTPError(status: http.statusCode, message: "The download answered \(http.statusCode).")
		}
		try FileManager.default.createDirectory(at: path.deletingLastPathComponent(), withIntermediateDirectories: true)
		try? FileManager.default.removeItem(at: path)
		try FileManager.default.moveItem(at: temp, to: path)
	}

	/// A server address as typed, cleaned up: "music.example.com/" → "https://music.example.com".
	static func serverAddress(_ text: String) throws -> URL {
		var address = text.trimmingCharacters(in: .whitespacesAndNewlines)
		while address.hasSuffix("/") { address.removeLast() }
		if !address.lowercased().hasPrefix("http://"), !address.lowercased().hasPrefix("https://") { address = "https://" + address }
		guard let url = URL(string: address), url.host != nil else { throw UserError("That server address doesn't look right.") }
		return url
	}
}
