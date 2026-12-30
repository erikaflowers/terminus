import UserNotifications

/// Runs when an alert arrives, before it's shown, even on a locked phone: fills in the question and its buttons.
/// If the Mini can't be reached (Tailscale is off), the alert says which agent it is and nothing more.
final class NotificationService: UNNotificationServiceExtension {
    private var show: ((UNNotificationContent) -> Void)?
    private var content: UNMutableNotificationContent?
    private var work: Task<Void, Never>?

    override func didReceive(_ request: UNNotificationRequest, withContentHandler handler: @escaping (UNNotificationContent) -> Void) {
        guard let c = request.content.mutableCopy() as? UNMutableNotificationContent, let from = Alert.Source(c.userInfo) else { return handler(request.content) }
        show = handler; content = c
        work = Task {
            if let a = try? await Alert.fetch(from) {
                c.title = a.title
                c.body = a.closed.map { "\($0)\n\n\(a.body)" } ?? a.body
                c.categoryIdentifier = await a.registerButtons()
                if a.closed != nil { c.sound = nil; c.interruptionLevel = .passive }
            }
            finish()
        }
    }
    override func serviceExtensionTimeWillExpire() { work?.cancel(); finish() }
    private func finish() { if let c = content { show?(c) }; show = nil }
}
