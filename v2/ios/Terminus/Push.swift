import UIKit
import UserNotifications

/// Alerts from the Mini through Apple: asking for them, and what happens when she answers one.
@MainActor
enum Push {
    /// After Terminus has loaded once. Asks for permission the first time; Apple's address for this phone can
    /// change, so it's sent to the host on every start.
    static func start() async {
        guard (try? await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge])) == true else { return }
        UIApplication.shared.registerForRemoteNotifications()
    }

    static func registered(_ token: Data) {
        var r = URLRequest(url: HostViewController.base.appending(path: "api/alerts/device"), timeoutInterval: 20)
        r.httpMethod = "POST"
        r.setValue("application/json", forHTTPHeaderField: "Content-Type")
        r.setValue("1", forHTTPHeaderField: "X-Terminus")
        var body = ["token": token.map { String(format: "%02x", $0) }.joined(), "topic": Bundle.main.bundleIdentifier ?? "", "env": Bundle.main.object(forInfoDictionaryKey: "APSEnvironment") as? String ?? ""]
        if UserDefaults.standard.string(forKey: "host")?.isEmpty == false { body["host"] = HostViewController.base.absoluteString }
        r.httpBody = try? JSONSerialization.data(withJSONObject: body)
        Task { _ = try? await URLSession.shared.data(for: r) }
    }

    /// A button or typed words on an alert. The app isn't opened; if it didn't go through, a new alert says so.
    static func answered(_ r: UNNotificationResponse) async {
        let content = r.notification.request.content
        guard let to = Alert.Source(content.userInfo) else { return }
        do {
            if let words = (r as? UNTextInputNotificationResponse)?.userText {
                guard !words.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
                try await Alert.answer(to, text: words)
            } else { try await Alert.answer(to, option: String(r.actionIdentifier.dropFirst(4))) }
        } catch {
            let c = UNMutableNotificationContent()
            c.title = "Your answer wasn't sent"
            c.body = error is Alert.Refused ? error.localizedDescription : "The Mini can't be reached. Check Tailscale, then answer in Terminus."
            c.sound = .default
            c.userInfo = ["sid": content.userInfo["sid"] as? String ?? ""]
            try? await UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: "failed-" + to.id, content: c, trigger: nil))
        }
    }

    /// She settled it somewhere else: take the alert off the lock screen.
    static func settled(_ id: String?) async {
        guard let id else { return }
        let center = UNUserNotificationCenter.current()
        let old = await center.deliveredNotifications().filter { $0.request.content.userInfo["id"] as? String == id }.map(\.request.identifier)
        center.removeDeliveredNotifications(withIdentifiers: old)
    }
}
