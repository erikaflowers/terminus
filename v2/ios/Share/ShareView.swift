import SwiftUI

struct ShareView: View {
    @Bindable var model: ShareModel
    @FocusState private var typing: Bool

    var body: some View {
        NavigationStack {
            List {
                Section {
                    TextField("Add a message (optional)", text: $model.note, axis: .vertical).lineLimit(1...6).focused($typing)
                    if let s = model.shared { SharedRows(shared: s) } else { ProgressView() }
                }
                Section("Send to") {
                    if model.agents.isEmpty {
                        if model.loading { ProgressView() } else if model.problem == nil { Text("No agents are running.").foregroundStyle(.secondary) }
                    }
                    ForEach(model.agents) { a in AgentRow(agent: a, copy: model.agents.filter { $0.agent == a.agent }.count > 1 ? a.tmux : nil, on: model.picked == a) { model.picked = a; typing = false } }
                }
            }
            .safeAreaInset(edge: .bottom) { if let p = model.problem { trouble(p) } }
            .navigationTitle("Terminus").navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { model.cancel() } }
                ToolbarItem(placement: .confirmationAction) {
                    if model.sent { Label("Sent", systemImage: "checkmark").labelStyle(.titleAndIcon).foregroundStyle(.green) }
                    else if let s = model.sending { HStack(spacing: 6) { ProgressView(); Text(s).font(.subheadline).foregroundStyle(.secondary) } }
                    else { Button("Send") { typing = false; model.send() }.bold().disabled(!model.canSend) }
                }
            }
            .disabled(model.sent)
        }
        .tint(.primary)
        .interactiveDismissDisabled(model.sending != nil)
        .task { await model.load() }
    }

    private func trouble(_ p: String) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(p).font(.subheadline)
            if model.agents.isEmpty { Button("Try again") { Task { await model.findAgents() } }.buttonStyle(.bordered) }
        }
        .frame(maxWidth: .infinity, alignment: .leading).padding()
        .background(Color(.secondarySystemGroupedBackground)).overlay(alignment: .top) { Rectangle().fill(.red).frame(height: 3) }
    }
}

private struct SharedRows: View {
    let shared: Shared
    var body: some View {
        if !shared.words.isEmpty { Text(shared.words.joined(separator: "\n")).font(.subheadline).foregroundStyle(.secondary).lineLimit(4) }
        ForEach(shared.files) { f in
            HStack(spacing: 12) {
                if f.isImage, let i = UIImage(contentsOfFile: f.url.path(percentEncoded: false))?.preparingThumbnail(of: CGSize(width: 132, height: 132)) {
                    Image(uiImage: i).resizable().scaledToFill().frame(width: 44, height: 44).clipped()
                } else { Image(systemName: "doc").frame(width: 44, height: 44).background(Color(.tertiarySystemFill)) }
                VStack(alignment: .leading) {
                    Text(f.name).font(.subheadline).lineLimit(1).truncationMode(.middle)
                    Text(f.bytes.formatted(.byteCount(style: .file))).font(.caption).foregroundStyle(.secondary)
                }
            }
        }
        ForEach(shared.problems, id: \.self) { Text($0).font(.subheadline).foregroundStyle(.red) }
        if shared.isEmpty && shared.problems.isEmpty { Text("There's nothing here Terminus can send.").foregroundStyle(.secondary) }
    }
}

private struct AgentRow: View {
    let agent: Mini.Agent, copy: String?, on: Bool, pick: () -> Void
    var body: some View {
        Button(action: pick) {
            HStack(spacing: 12) {
                AsyncImage(url: agent.portrait) { $0.resizable().scaledToFill() } placeholder: {
                    Text(agent.agent.prefix(1).uppercased()).font(.headline).foregroundStyle(.white).frame(width: 40, height: 40).background(Color(white: 0.25))
                }
                .frame(width: 40, height: 40).clipped()
                VStack(alignment: .leading, spacing: 1) {
                    HStack(spacing: 8) { Text(agent.agent).fontWeight(.semibold); if let r = agent.repo { Text(r).font(.caption.monospaced()).foregroundStyle(.secondary).lineLimit(1) } }
                    Text(agent.asking ? "Has a question open. Answer it first." : (agent.state == "working" ? "Working" : "Idle") + (copy.map { " · \($0)" } ?? "")).font(.caption).foregroundStyle(.secondary)
                }
                Spacer()
                if on { Image(systemName: "checkmark").fontWeight(.bold) }
            }
            .contentShape(Rectangle())
        }
        .disabled(agent.asking).opacity(agent.asking ? 0.5 : 1)
        .accessibilityAddTraits(on ? .isSelected : [])
    }
}
