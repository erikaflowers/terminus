// Terminus 2 for iPhone and iPad. A window onto terminusd, like the Mac app in ../app: the UI is served
// by the host, so a UI change there needs only a reload here. This app adds what a Safari tab can't do
// (see the README) and keeps nothing but the host's address and the last chat that was open.
import UIKit
import UserNotifications

@main
final class AppDelegate: UIResponder, UIApplicationDelegate, UNUserNotificationCenterDelegate {
    func application(_ app: UIApplication, didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        UNUserNotificationCenter.current().delegate = self
        return true
    }

    func application(_ app: UIApplication, configurationForConnecting session: UISceneSession, options: UIScene.ConnectionOptions) -> UISceneConfiguration {
        let config = UISceneConfiguration(name: nil, sessionRole: session.role)
        config.delegateClass = SceneDelegate.self
        return config
    }

    // Alerts through Apple (Push.swift).
    func application(_ app: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken token: Data) { Push.registered(token) }
    func application(_ app: UIApplication, didReceiveRemoteNotification info: [AnyHashable: Any], fetchCompletionHandler done: @escaping (UIBackgroundFetchResult) -> Void) {
        Task { await Push.settled(info["closed"] as? String); done(.noData) }
    }

    // Banners show while the app is open: they're about chats other than the one on screen.
    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent n: UNNotification) async -> UNNotificationPresentationOptions { [.banner, .sound] }

    @MainActor
    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive r: UNNotificationResponse) async {
        if r.actionIdentifier == "reply" || r.actionIdentifier.hasPrefix("opt:") { return await Push.answered(r) }
        if let sid = r.notification.request.content.userInfo["sid"] as? String { SceneDelegate.active?.host.go(.session(sid)) }
    }

    // Keyboard shortcuts for an iPad or a paired keyboard. The same keys as the Mac app.
    override func buildMenu(with builder: UIMenuBuilder) {
        super.buildMenu(with: builder)
        guard builder.system == .main else { return }
        let key = { (title: String, input: String, place: String) in
            UIKeyCommand(title: title, action: #selector(HostViewController.shortcut(_:)), input: input, modifierFlags: .command, propertyList: place)
        }
        builder.insertChild(UIMenu(title: "", options: .displayInline, children: [
            key("New Session…", "n", "new"), key("Factory", "0", "factory"), key("Host Map", "1", "map"), key("Reload", "r", "reload"),
        ]), atStartOfMenu: .view)
    }
}

final class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    static weak var active: SceneDelegate?
    var window: UIWindow?
    let host = HostViewController()

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options: UIScene.ConnectionOptions) {
        guard let scene = scene as? UIWindowScene else { return }
        Self.active = self
        let w = UIWindow(windowScene: scene)
        w.rootViewController = host
        w.makeKeyAndVisible()
        window = w
        if let url = options.urlContexts.first?.url { open(url) }
        if let item = options.shortcutItem { open(item) }
        if options.notificationResponse?.actionIdentifier == UNNotificationDefaultActionIdentifier, let sid = options.notificationResponse?.notification.request.content.userInfo["sid"] as? String { host.go(.session(sid)) }
    }
    func sceneDidBecomeActive(_ scene: UIScene) { Self.active = self }
    func sceneWillEnterForeground(_ scene: UIScene) { host.foreground() }
    func sceneDidEnterBackground(_ scene: UIScene) { host.background() }

    func scene(_ scene: UIScene, openURLContexts contexts: Set<UIOpenURLContext>) { if let url = contexts.first?.url { open(url) } }
    func windowScene(_ scene: UIWindowScene, performActionFor item: UIApplicationShortcutItem, completionHandler done: @escaping (Bool) -> Void) { open(item); done(true) }

    /// terminus2://session/<id>, the same links the Mac app takes.
    private func open(_ url: URL) {
        if url.scheme == "terminus2", url.host() == "session" { host.go(.session(url.lastPathComponent)) }
    }
    private func open(_ item: UIApplicationShortcutItem) { if let p = Place(rawValue: item.type) { host.go(p) } }
}
