import Foundation

/// The host's side of sharing: who's running, a file uploaded, a message sent. The same routes the page uses.
enum Mini {
    // An extension can't read the app's settings without an App Group, so this is always the Mini's own address.
    static let base = URL(string: Alert.mini)!

    struct Agent: Decodable, Identifiable, Hashable, Sendable {
        let id: String, agent: String, agentKey: String?, tmux: String?, state: String, repo: String?, lastAt: String?, startedAt: Double?
        var asking: Bool { state == "waiting" }
        /// When it last did something, or started if it hasn't yet.
        var last: Date { (lastAt.flatMap { try? Date($0, strategy: .iso8601.year().month().day().time(includingFractionalSeconds: true)) }) ?? Date(timeIntervalSince1970: (startedAt ?? 0) / 1000) }
        /// The same chat after a restart: ids change, tmux names don't.
        var key: String { tmux ?? id }
        var portrait: URL? { agentKey.map { Mini.base.appending(path: "portrait/\($0).jpg") } }
    }
    private struct Host: Decodable { let sessions: [Agent] }

    struct Failed: LocalizedError { let errorDescription: String? }

    static func agents() async throws -> [Agent] {
        try JSONDecoder().decode(Host.self, from: try await ask(URLRequest(url: base.appending(path: "api/host"), cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 15))).sessions
            .sorted { $0.last > $1.last }
    }

    /// Written to disk piece by piece and sent from there: iOS ends an extension that uses too much memory.
    static func upload(_ f: Shared.File) async throws -> String {
        let to = f.url.deletingLastPathComponent().appending(path: "body.json")
        FileManager.default.createFile(atPath: to.path(percentEncoded: false), contents: nil)
        let from = try FileHandle(forReadingFrom: f.url), out = try FileHandle(forWritingTo: to)
        defer { try? from.close(); try? out.close(); try? FileManager.default.removeItem(at: to) }
        try out.write(contentsOf: Data("{\"name\":".utf8) + JSONEncoder().encode(f.name) + Data(",\"data\":\"".utf8))
        while let part = try from.read(upToCount: 3 << 18), !part.isEmpty { try autoreleasepool { try out.write(contentsOf: part.base64EncodedData()) } } // whole groups of 3 bytes, so the pieces join up
        try out.write(contentsOf: Data("\"}".utf8))
        struct Saved: Decodable { let path: String }
        return try JSONDecoder().decode(Saved.self, from: try await ask(post("api/upload", 180), file: to)).path
    }

    static func send(_ text: String, to a: Agent) async throws {
        var r = post("api/session/\(a.id)/send", 45)
        r.httpBody = try JSONEncoder().encode(["text": text])
        do { _ = try await ask(r) } catch let e as URLError where e.code == .timedOut || e.code == .networkConnectionLost {
            throw Failed(errorDescription: "The Mini didn't answer in time. It may have been sent: check \(a.agent)'s chat before you send it again.")
        }
    }

    private static func post(_ path: String, _ timeout: TimeInterval) -> URLRequest {
        var r = URLRequest(url: base.appending(path: path), timeoutInterval: timeout)
        r.httpMethod = "POST"
        r.setValue("application/json", forHTTPHeaderField: "Content-Type")
        r.setValue("1", forHTTPHeaderField: "X-Terminus")
        return r
    }
    private static func ask(_ r: URLRequest, file: URL? = nil) async throws -> Data {
        let (d, res) = file == nil ? try await URLSession.shared.data(for: r) : try await URLSession.shared.upload(for: r, fromFile: file!)
        guard (res as? HTTPURLResponse)?.statusCode == 200 else {
            throw Failed(errorDescription: (try? JSONSerialization.jsonObject(with: d) as? [String: Any])?["error"] as? String ?? "The Mini turned it down.")
        }
        return d
    }
}
