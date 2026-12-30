import SwiftUI
import UIKit

/// Terminus in the share sheet: pick an agent, add a few words, and what she shared lands in that chat.
@objc(ShareViewController)
final class ShareViewController: UIViewController {
    override func viewDidLoad() {
        super.viewDidLoad()
        let model = ShareModel(items: extensionContext?.inputItems.compactMap { $0 as? NSExtensionItem } ?? []) { [weak self] sent in
            if sent { self?.extensionContext?.completeRequest(returningItems: nil) } else { self?.extensionContext?.cancelRequest(withError: CocoaError(.userCancelled)) }
        }
        let c = UIHostingController(rootView: ShareView(model: model))
        addChild(c); view.addSubview(c.view); c.didMove(toParent: self)
        c.view.frame = view.bounds
        c.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    }
}

@MainActor @Observable
final class ShareModel {
    var note = ""
    var picked: Mini.Agent?
    private(set) var shared: Shared?
    private(set) var agents: [Mini.Agent] = []
    private(set) var loading = true
    private(set) var problem: String?
    private(set) var sending: String?
    private(set) var sent = false
    private let items: [NSExtensionItem]
    private let done: (Bool) -> Void
    @ObservationIgnored private var uploaded: [UUID: String] = [:]   // kept, so a second try doesn't upload again
    @ObservationIgnored private var work: Task<Void, Never>?

    init(items: [NSExtensionItem], done: @escaping (Bool) -> Void) { self.items = items; self.done = done }

    var canSend: Bool { picked != nil && picked?.asking == false && shared?.isEmpty == false && sending == nil && !sent }

    func load() async {
        async let read: Void = readShared()
        await findAgents()
        await read
    }
    private func readShared() async { if shared == nil { shared = await Shared.read(items) } }
    func findAgents() async {
        loading = true; problem = nil
        do {
            agents = try await Mini.agents()
            let last = UserDefaults.standard.string(forKey: "last")
            picked = agents.first { $0.key == picked?.key ?? last && !$0.asking }
        } catch { problem = "Can't reach the Mini. Check that Tailscale is on, then try again." }
        loading = false
    }

    func send() {
        guard canSend, let a = picked, let shared else { return }
        problem = nil; sending = "Sending…"
        work = Task {
            do {
                var paths: [String] = []
                for (i, f) in shared.files.enumerated() {
                    if uploaded[f.id] == nil {
                        sending = shared.files.count == 1 ? "Uploading…" : "Uploading \(i + 1) of \(shared.files.count)…"
                        uploaded[f.id] = try await Mini.upload(f)
                    }
                    paths.append(uploaded[f.id]!)
                }
                try Task.checkCancellation()
                sending = "Sending…"
                try await Mini.send(Self.message(note: note, words: shared.words, files: paths), to: a)
                UserDefaults.standard.set(a.key, forKey: "last")
                sending = nil; sent = true
                UINotificationFeedbackGenerator().notificationOccurred(.success)
                try? await Task.sleep(for: .milliseconds(700))
                done(true)
            } catch {
                sending = nil
                problem = error is Mini.Failed ? error.localizedDescription : "Not sent. Can't reach the Mini: check that Tailscale is on."
                UINotificationFeedbackGenerator().notificationOccurred(.error)
            }
        }
    }
    func cancel() { work?.cancel(); done(false) }

    /// Her words first. What she shared is marked as shared: it's someone else's text, and never the start of the
    /// message, where "/" and "!" would make it a command.
    nonisolated static func message(note: String, words: [String], files: [String]) -> String {
        let n = note.trimmingCharacters(in: .whitespacesAndNewlines)
        var out = n.isEmpty ? [] : [n]
        if !words.isEmpty { out.append("Shared from my phone:\n" + words.joined(separator: "\n")) }
        if !files.isEmpty { out.append((words.isEmpty && n.isEmpty ? "Shared from my phone: " : "") + files.map { "@" + $0 }.joined(separator: " ")) }
        return out.joined(separator: "\n\n")
    }
}
