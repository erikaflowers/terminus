import Foundation
import UserNotifications

/// An agent's question as an alert (terminusd/src/alerts.ts). Apple carries only its id and the agent's name;
/// the question and its answers come from the host over Tailscale.
struct Alert: Decodable, Sendable {
    struct Option: Decodable, Sendable { let n: String; let label: String }
    let id: String, sid: String, title: String, body: String, options: [Option], reply: String?, closed: String?

    static let mini = "https://julians-mac-mini.taila3dc77.ts.net:7840/terminus"

    /// What a push says about where it came from. `host` is there only when she set another address in Settings.
    struct Source {
        let id: String, base: URL
        init?(_ info: [AnyHashable: Any]) {
            guard let id = info["id"] as? String, id.range(of: "^[0-9a-f]{12}$", options: .regularExpression) != nil,
                  let base = URL(string: info["host"] as? String ?? Alert.mini), ["https", "http"].contains(base.scheme) else { return nil }
            self.id = id; self.base = base
        }
        var url: URL { base.appending(path: "api/alerts/\(id)") }
    }

    static func fetch(_ from: Source) async throws -> Alert {
        let (data, res) = try await URLSession.shared.data(for: URLRequest(url: from.url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 12))
        guard (res as? HTTPURLResponse)?.statusCode == 200 else { throw URLError(.badServerResponse) }
        return try JSONDecoder().decode(Alert.self, from: data)
    }

    struct Refused: LocalizedError { let errorDescription: String? }
    /// Her answer: a button's number, or her own words.
    static func answer(_ to: Source, option: String? = nil, text: String? = nil) async throws {
        var r = URLRequest(url: to.url.appending(path: "answer"), timeoutInterval: 25)
        r.httpMethod = "POST"
        r.setValue("application/json", forHTTPHeaderField: "Content-Type")
        r.setValue("1", forHTTPHeaderField: "X-Terminus")
        r.httpBody = try JSONSerialization.data(withJSONObject: option.map { ["option": $0] } ?? ["text": text ?? ""])
        let (data, res) = try await URLSession.shared.data(for: r)
        guard (res as? HTTPURLResponse)?.statusCode == 200 else {
            let why = (try? JSONSerialization.jsonObject(with: data) as? [String: Any])?["error"] as? String
            throw Refused(errorDescription: why ?? "The Mini turned it down.")
        }
    }

    // ── Buttons ──────────────────────────────────────────────────────────────
    // iOS takes an alert's buttons from a category the app has registered, so each question gets its own, made
    // when it arrives. Every answer needs the phone unlocked (Face ID on the lock screen).
    static func category(_ name: String, _ options: [Option], reply: String?) -> UNNotificationCategory {
        var acts: [UNNotificationAction] = options.map {
            let no = $0.label.range(of: "^no\\b", options: [.regularExpression, .caseInsensitive]) != nil
            return UNNotificationAction(identifier: "opt:" + $0.n, title: $0.label, options: no ? [.authenticationRequired, .destructive] : [.authenticationRequired])
        }
        if let reply { acts.append(UNTextInputNotificationAction(identifier: "reply", title: "Reply…", options: [.authenticationRequired], textInputButtonTitle: "Send", textInputPlaceholder: reply)) }
        return UNNotificationCategory(identifier: name, actions: acts, intentIdentifiers: [], options: [])
    }

    /// Registers this question's buttons and says which category to use. The last 20 questions keep theirs.
    func registerButtons() async -> String {
        guard closed == nil, !options.isEmpty || reply != nil else { return "" }
        let center = UNUserNotificationCenter.current(), name = "ask-" + id
        let shown = Set(await center.deliveredNotifications().map(\.request.content.categoryIdentifier))
        let old = await center.notificationCategories().filter { $0.identifier != name }
        let keep = old.filter { shown.contains($0.identifier) } .prefix(20)
        center.setNotificationCategories(Set(keep).union([Self.category(name, options, reply: reply)]))
        // Registering takes a moment. An alert that arrives before its buttons do is shown without them.
        for _ in 0..<20 {
            if await center.notificationCategories().contains(where: { $0.identifier == name }) { break }
            try? await Task.sleep(for: .milliseconds(50))
        }
        return name
    }
}
