import SafariServices
import SwiftUI
import UIKit
import UserNotifications
import WebKit

/// Somewhere in the page the app can be asked to go.
enum Place: Equatable {
    case new, pad, factory, map, home, session(String)

    init?(rawValue: String) {
        switch rawValue { case "new": self = .new; case "pad": self = .pad; case "factory": self = .factory; case "map": self = .map; default: return nil }
    }
    /// What web/ios.js is told. Ids go into JavaScript, so nothing but a UUID gets through.
    var name: String? {
        switch self {
        case .new: "new"
        case .pad: "pad"
        case .factory: "factory"
        case .map: "map"
        case .home: "home"
        case .session(let id): UUID(uuidString: id).map { "s=" + $0.uuidString.lowercased() }
        }
    }
}

final class HostViewController: UIViewController {
    /// The host's address, with a trailing slash. Settings app → Terminus changes it.
    static var base: URL {
        let typed = (UserDefaults.standard.string(forKey: "host") ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let url = URL(string: typed).flatMap { ["https", "http"].contains($0.scheme) && $0.host() != nil ? $0 : nil } ?? URL(string: Alert.mini)!
        return url.absoluteString.hasSuffix("/") ? url : url.appending(path: "", directoryHint: .isDirectory)
    }

    private static let build = Int(Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "") ?? 0

    private var base = HostViewController.base
    private lazy var web = makeWeb()
    private let offline = OfflineModel()
    private var offlineView: UIHostingController<OfflineView>?
    private var retry: Task<Void, Never>?
    private var ready = false                 // the page has loaded and web/ios.js answers
    private var pending: Place?               // asked for before the page was ready
    private var asked = false                 // for alerts, once per start
    private var leftAt: Date?
    private var urlWatch: NSKeyValueObservation?
    private var overlay = false               // something in the page lies over the chat
    private var dark = UserDefaults.standard.bool(forKey: "look.dark")
    private let tap = UISelectionFeedbackGenerator(), thump = UIImpactFeedbackGenerator(style: .medium), notice = UINotificationFeedbackGenerator()

    override var preferredStatusBarStyle: UIStatusBarStyle { dark ? .lightContent : .darkContent }

    // ── Set up ───────────────────────────────────────────────────────────────
    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = UserDefaults.standard.string(forKey: "look.bg").flatMap(UIColor.init(css:)) ?? .systemBackground
        view.addSubview(web)
        web.translatesAutoresizingMaskIntoConstraints = false
        // The page ends where the keyboard starts, so its header and the message box both stay on screen.
        view.keyboardLayoutGuide.usesBottomSafeArea = false
        NSLayoutConstraint.activate([
            web.topAnchor.constraint(equalTo: view.topAnchor), web.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            web.trailingAnchor.constraint(equalTo: view.trailingAnchor), web.bottomAnchor.constraint(equalTo: view.keyboardLayoutGuide.topAnchor),
        ])
        let edge = UIScreenEdgePanGestureRecognizer(target: self, action: #selector(edgeSwipe(_:)))
        edge.edges = .left
        edge.delegate = self
        web.addGestureRecognizer(edge)
        urlWatch = web.observe(\.url) { [weak self] _, _ in Task { @MainActor in self?.moved() } }
        // Straight back to the chat she was in, unless that was a while ago: then the list of who needs her.
        if pending == nil, let sid = UserDefaults.standard.string(forKey: "last.sid"), Date().timeIntervalSince1970 - UserDefaults.standard.double(forKey: "last.at") < 3600 { pending = .session(sid) }
        load()
    }

    private func makeWeb() -> WKWebView {
        let config = WKWebViewConfiguration()
        config.allowsInlineMediaPlayback = true
        config.applicationNameForUserAgent = "TerminusApp"
        // Tells the page where it is. What it does with that is in web/ios.js, served by the host.
        config.userContentController.addUserScript(WKUserScript(source: "window.terminusApp = { app: true, platform: 'ios', build: \(Self.build) };", injectionTime: .atDocumentStart, forMainFrameOnly: true))
        config.userContentController.add(Relay(self), name: "terminus")
        let w = PageView(frame: .zero, configuration: config)
        w.navigationDelegate = self
        w.uiDelegate = self
        w.isOpaque = false
        w.backgroundColor = .clear
        w.allowsLinkPreview = false
        w.scrollView.contentInsetAdjustmentBehavior = .never   // the page handles the notch itself (env(safe-area-…))
        w.scrollView.bounces = false
        #if DEBUG
        w.isInspectable = true
        #endif
        return w
    }

    // ── Loading, and not being able to ───────────────────────────────────────
    private func load() {
        retry?.cancel(); retry = nil
        ready = false
        base = Self.base
        web.load(URLRequest(url: base, cachePolicy: .useProtocolCachePolicy, timeoutInterval: 15))
    }

    private func goOffline(_ why: String) {
        ready = false
        offline.why = why
        offline.host = base.host() ?? base.absoluteString
        if offlineView == nil {
            let v = UIHostingController(rootView: OfflineView(model: offline, retry: { [weak self] in self?.load() }))
            addChild(v)
            v.view.frame = view.bounds
            v.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
            view.addSubview(v.view)
            v.didMove(toParent: self)
            offlineView = v
        }
        retry?.cancel()
        retry = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(5))
                guard let self, !Task.isCancelled else { return }
                if await self.reachable() { self.load(); return }
            }
        }
    }

    private func reachable() async -> Bool {
        var r = URLRequest(url: Self.base.appending(path: "api/health"), cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 4)
        r.httpMethod = "GET"
        guard let (_, res) = try? await URLSession.shared.data(for: r) else { return false }
        return (res as? HTTPURLResponse)?.statusCode == 200
    }

    private func arrived() {
        ready = true
        if !asked { asked = true; Task { await Push.start() } }
        if let v = offlineView { v.willMove(toParent: nil); v.view.removeFromSuperview(); v.removeFromParent(); offlineView = nil }
        if let p = pending { pending = nil; go(p) }
    }

    // ── Coming and going ─────────────────────────────────────────────────────
    func foreground() {
        let away = leftAt.map { Date().timeIntervalSince($0) } ?? 0
        leftAt = nil
        guard ready else { return }
        if base != Self.base { return load() }
        tell("foreground", away)
    }
    func background() {
        leftAt = Date()
        UserDefaults.standard.set(Date().timeIntervalSince1970, forKey: "last.at")
    }

    func go(_ place: Place) {
        guard let name = place.name else { return }
        guard ready else { pending = place; return }
        presentedViewController?.dismiss(animated: true)
        tell("go", name)
    }

    /// Calls terminusNative(event, value) in web/ios.js. Values travel as arguments, never as code.
    private func tell(_ event: String, _ value: Any = "") {
        web.callAsyncJavaScript("return window.terminusNative ? terminusNative(event, value) : 'none'", arguments: ["event": event, "value": value], in: nil, in: .page) { [weak self] r in
            if case .success(let v) = r, v as? String == "reload" { self?.reload() }
        }
    }

    private func reload() {
        if let f = web.url?.fragment(), f.hasPrefix("s=") { pending = .session(String(f.dropFirst(2))) }
        load()
    }

    @objc func shortcut(_ c: UIKeyCommand) {
        guard let place = c.propertyList as? String else { return }
        if place == "reload" { reload() } else if let p = Place(rawValue: place) { go(p) }
    }

    /// The page moved to another chat or view.
    private func moved() {
        let f = web.url?.fragment() ?? ""
        UserDefaults.standard.set(f.hasPrefix("s=") ? String(f.dropFirst(2)) : nil, forKey: "last.sid")
    }

    /// A swipe from the left edge. With something open over the chat it closes that; otherwise the page
    /// follows the finger and goes back. (The web view's own back swipe retraces every chat she visited.)
    @objc private func edgeSwipe(_ g: UIScreenEdgePanGestureRecognizer) {
        let x = max(0, g.translation(in: view).x), width = view.bounds.width
        let far = g.state == .ended && (x > width * 0.35 || g.velocity(in: view).x > 500)
        if overlay {
            if far { tap.selectionChanged(); tell("close") }
            return
        }
        switch g.state {
        case .began, .changed: web.transform = CGAffineTransform(translationX: x, y: 0)
        case .ended where far:
            tap.selectionChanged()
            UIView.animate(withDuration: 0.16, delay: 0, options: .curveEaseIn) { self.web.transform = CGAffineTransform(translationX: width, y: 0) } completion: { _ in
                self.tell("back")
                self.web.transform = CGAffineTransform(translationX: -width * 0.25, y: 0)
                self.web.alpha = 0
                UIView.animate(withDuration: 0.2, delay: 0.03, options: .curveEaseOut) { self.web.transform = .identity; self.web.alpha = 1 }
            }
        default: UIView.animate(withDuration: 0.2) { self.web.transform = .identity }
        }
    }

    // ── What the page asks for ───────────────────────────────────────────────
    fileprivate func received(_ m: [String: Any]) {
        switch m["type"] as? String {
        case "haptic":
            switch m["kind"] as? String {
            case "tap": tap.selectionChanged()
            case "send": thump.impactOccurred()
            case "done": notice.notificationOccurred(.success)
            case "needs": notice.notificationOccurred(.warning)
            default: break
            }
        case "look":
            guard let bg = m["bg"] as? String, let color = UIColor(css: bg), let d = m["dark"] as? Bool else { return }
            view.backgroundColor = color
            dark = d
            overrideUserInterfaceStyle = d ? .dark : .light   // the keyboard, menus and alerts match too
            UserDefaults.standard.set(bg, forKey: "look.bg"); UserDefaults.standard.set(d, forKey: "look.dark")
            setNeedsStatusBarAppearanceUpdate()
        case "overlay":
            overlay = m["open"] as? Bool ?? false
        case "notify":
            if let title = m["title"] as? String { banner(title, m["body"] as? String ?? "", m["sid"] as? String ?? "") }
        default: break
        }
    }

    private func banner(_ title: String, _ body: String, _ sid: String) {
        let c = UNMutableNotificationContent()
        c.title = title; c.body = String(body.prefix(200)); c.userInfo = ["sid": sid]; c.threadIdentifier = sid; c.sound = .default
        Task {
            let center = UNUserNotificationCenter.current()
            guard (try? await center.requestAuthorization(options: [.alert, .sound, .badge])) == true else { return }
            try? await center.add(UNNotificationRequest(identifier: "chat-" + sid, content: c, trigger: nil))   // one per chat
        }
    }

    /// Anything outside Terminus: the site's own app if there is one (GitHub), otherwise a Safari sheet.
    private func openOutside(_ url: URL) {
        switch url.scheme?.lowercased() {
        case "http", "https":
            let sheet = { [weak self] in
                let s = SFSafariViewController(url: url)
                s.preferredControlTintColor = .label
                (self?.presentedViewController ?? self)?.present(s, animated: true)
            }
            if url.host() == base.host() { return sheet() }
            UIApplication.shared.open(url, options: [.universalLinksOnly: true]) { if !$0 { sheet() } }
        case "mailto", "tel": UIApplication.shared.open(url)
        case "itms-services":   // "Update the app" in the page: only a build this host serves
            let from = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first { $0.name == "url" }?.value.flatMap(URL.init(string:))
            if let from, isTerminus(from) { UIApplication.shared.open(url) }
        default: break   // an agent's text can hold any link; other apps' schemes are not opened
        }
    }
    private func isTerminus(_ url: URL) -> Bool {
        url.scheme == base.scheme && url.host() == base.host() && url.port == base.port && (url.path() + "/").hasPrefix(base.path())
    }
}

extension HostViewController: UIGestureRecognizerDelegate {
    // Only the edge swipe has this delegate. On the home screen there's nothing to go back to.
    func gestureRecognizerShouldBegin(_ g: UIGestureRecognizer) -> Bool { ready && (overlay || !(web.url?.fragment() ?? "").isEmpty) }
    func gestureRecognizer(_ g: UIGestureRecognizer, shouldBeRequiredToFailBy other: UIGestureRecognizer) -> Bool { true }
}

// ── The web view ─────────────────────────────────────────────────────────────
extension HostViewController: WKNavigationDelegate, WKUIDelegate {
    func webView(_ w: WKWebView, decidePolicyFor a: WKNavigationAction) async -> WKNavigationActionPolicy {
        guard let url = a.request.url, let frame = a.targetFrame, frame.isMainFrame else { return .allow }   // Relic's frame; new windows go to createWebViewWith
        if isTerminus(url) || url.absoluteString == "about:blank" { return .allow }
        openOutside(url)
        return .cancel
    }
    func webView(_ w: WKWebView, decidePolicyFor r: WKNavigationResponse) async -> WKNavigationResponsePolicy {
        guard r.isForMainFrame, let code = (r.response as? HTTPURLResponse)?.statusCode, code >= 400 else { return .allow }
        goOffline(code == 403 ? "The Mini doesn't have this device on its list." : "The Mini answered, but Terminus isn't running on it (\(code)).")
        return .cancel
    }
    func webView(_ w: WKWebView, createWebViewWith c: WKWebViewConfiguration, for a: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = a.request.url { openOutside(url) }
        return nil
    }
    func webView(_ w: WKWebView, didFinish n: WKNavigation!) { arrived() }
    func webView(_ w: WKWebView, didFailProvisionalNavigation n: WKNavigation!, withError e: Error) { failed(e) }
    func webView(_ w: WKWebView, didFail n: WKNavigation!, withError e: Error) { failed(e) }
    private func failed(_ e: Error) {
        let e = e as NSError
        if e.code == NSURLErrorCancelled || e.domain == "WebKitErrorDomain" { return }   // replaced by another load, or turned down above
        goOffline(e.localizedDescription)
    }
    /// iOS ends the page's process when it's short of memory. Drafts are saved in the page, so just load it again.
    func webViewWebContentProcessDidTerminate(_ w: WKWebView) { reload() }

    // The page's alert() and confirm(). Without these a web view answers them silently, with "no".
    func webView(_ w: WKWebView, runJavaScriptAlertPanelWithMessage m: String, initiatedByFrame f: WKFrameInfo) async { _ = await ask(m, ["OK"]) }
    func webView(_ w: WKWebView, runJavaScriptConfirmPanelWithMessage m: String, initiatedByFrame f: WKFrameInfo) async -> Bool { await ask(m, ["Cancel", "OK"]) == "OK" }

    private func ask(_ message: String, _ buttons: [String]) async -> String {
        // The page writes "Question?\n\nDetails".
        let parts = message.components(separatedBy: "\n\n")
        let a = UIAlertController(title: parts[0], message: parts.count > 1 ? parts.dropFirst().joined(separator: "\n\n") : nil, preferredStyle: .alert)
        return await withCheckedContinuation { done in
            for b in buttons { a.addAction(UIAlertAction(title: b, style: b == "Cancel" ? .cancel : .default) { _ in done.resume(returning: b) }) }
            var top: UIViewController = self
            while let p = top.presentedViewController, !p.isBeingDismissed { top = p }
            top.present(a, animated: true)
        }
    }
}

/// No bar over the keyboard (its arrows step between form fields). A drag down the chat puts the keyboard away.
private final class PageView: WKWebView {
    override var inputAccessoryView: UIView? { nil }
}

/// The content controller keeps its handler alive; this keeps it from keeping the whole screen alive.
private final class Relay: NSObject, WKScriptMessageHandler {
    weak var to: HostViewController?
    init(_ to: HostViewController) { self.to = to }
    func userContentController(_ c: WKUserContentController, didReceive m: WKScriptMessage) {
        guard m.frameInfo.isMainFrame, let body = m.body as? [String: Any] else { return }   // not from a frame (Relic)
        to?.received(body)
    }
}

extension UIColor {
    /// "#0B0B0B"
    convenience init?(css: String) {
        guard css.hasPrefix("#"), css.count == 7, let v = Int(css.dropFirst(), radix: 16) else { return nil }
        self.init(red: CGFloat(v >> 16) / 255, green: CGFloat(v >> 8 & 255) / 255, blue: CGFloat(v & 255) / 255, alpha: 1)
    }
}
