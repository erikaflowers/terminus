import SwiftUI

@Observable final class OfflineModel {
    var why = ""
    var host = ""
}

/// Shown when the page can't load. It goes away by itself: the app tries the host every five seconds.
struct OfflineView: View {
    let model: OfflineModel
    let retry: () -> Void
    @Environment(\.openURL) private var openURL

    var body: some View {
        VStack(spacing: 12) {
            Image(systemName: "network.slash").font(.system(size: 40, weight: .light)).padding(.bottom, 6)
            Text("Can't reach the Mini").font(.title2.weight(.semibold))
            Text(model.why).foregroundStyle(.secondary)
            Text(model.host).font(.footnote.monospaced()).foregroundStyle(.secondary)
            Text("Your agents keep running there. Most often this means Tailscale is off on this device.").padding(.top, 6)
            Button {
                openURL(URL(string: "tailscale://")!) { if !$0 { openURL(URL(string: "https://apps.apple.com/app/tailscale/id1470499037")!) } }
            } label: { Text("Open Tailscale").frame(maxWidth: 260).padding(.vertical, 4) }
                .buttonStyle(.borderedProminent).padding(.top, 10)
            Button("Try now", action: retry).padding(.top, 2)
            HStack(spacing: 8) { ProgressView(); Text("Trying again every 5 seconds") }.font(.footnote).foregroundStyle(.secondary).padding(.top, 10)
        }
        .multilineTextAlignment(.center)
        .tint(.primary)
        .padding(28)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Color(.systemBackground))
    }
}
