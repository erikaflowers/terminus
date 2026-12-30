import ImageIO
import UIKit
import UniformTypeIdentifiers

/// What she shared, read out of the other app: words and links to write in the message, files to upload.
struct Shared: Sendable {
    struct File: Identifiable, Sendable { let id = UUID(); let url: URL, name: String, isImage: Bool, bytes: Int }
    var words: [String] = [], files: [File] = [], problems: [String] = []
    var isEmpty: Bool { words.isEmpty && files.isEmpty }

    static let most = 25 << 20          // the host's limit for one file
    static let mostWords = 4000         // longer text goes along as a file
    /// Pictures an agent can read as they are. The rest (HEIC, RAW…) become JPEG.
    private static let readable: [UTType] = [.png, .jpeg, .gif, .webP]

    @MainActor
    static func read(_ items: [NSExtensionItem]) async -> Shared {
        var out = Shared()
        for item in items {
            for p in item.attachments ?? [] {
                do {
                    if p.has(.image) { out.files.append(try await image(p)) }
                    else if p.has(.fileURL) || p.has(.movie) || p.has(.audio) || p.has(.pdf) { out.files.append(try await file(p)) }
                    else if p.has(.url), let u = try await p.item(.url) as? URL { out.add(u.absoluteString) }
                    else if p.has(.plainText) || p.has(.text), let t = try await p.text() { out.add(t) }
                    else if p.has(.data) { out.files.append(try await file(p)) }
                    else { out.problems.append("Something in there can't be shared.") }
                } catch let e as Problem { out.problems.append(e.what) } catch { out.problems.append("Couldn't read \(p.suggestedName ?? "one of the items").") }
            }
            // A page's title, or the words a link came with.
            if let t = item.attributedContentText?.string.trimmingCharacters(in: .whitespacesAndNewlines), !t.isEmpty, !out.words.contains(where: { $0.contains(t) }) { out.words.insert(t, at: 0) }
        }
        let all = out.words.joined(separator: "\n")
        if all.count > mostWords, let f = try? keep("shared-text.txt", { try all.write(to: $0, atomically: true, encoding: .utf8) }) { out.words = []; out.files.append(f) }
        return out
    }
    private mutating func add(_ t: String) {
        let t = t.trimmingCharacters(in: .whitespacesAndNewlines)
        if !t.isEmpty, !words.contains(t) { words.append(t) }
    }

    struct Problem: Error { let what: String }

    /// The file is only there until the other app's callback returns, so it's copied into a folder of our own.
    private static func keep(_ name: String, image: Bool = false, _ write: (URL) throws -> Void) throws -> File {
        let dir = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let to = dir.appending(path: name.replacingOccurrences(of: "/", with: "-"))
        try write(to)
        let n = try to.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0
        guard n > 0 else { throw Problem(what: "\(name) is empty.") }
        guard n <= most else { try? FileManager.default.removeItem(at: dir); throw Problem(what: "\(name) is over 25 MB, the limit for one file.") }
        return File(url: to, name: name, isImage: image, bytes: n)
    }

    private static func file(_ p: NSItemProvider) async throws -> File {
        if p.has(.fileURL), let u = try await p.item(.fileURL) as? URL {
            let open = u.startAccessingSecurityScopedResource(); defer { if open { u.stopAccessingSecurityScopedResource() } }
            if (try? u.resourceValues(forKeys: [.isDirectoryKey]).isDirectory) == true { throw Problem(what: "\(u.lastPathComponent) is a folder. Share the files in it.") }
            return try keep(u.lastPathComponent) { try FileManager.default.copyItem(at: u, to: $0) }
        }
        let type = p.registeredTypeIdentifiers.first { UTType($0)?.conforms(to: .data) == true } ?? UTType.data.identifier
        let name = p.suggestedName
        return try await p.file(type) { u in try keep(named(name, u)) { try FileManager.default.copyItem(at: u, to: $0) } }
    }

    private static func image(_ p: NSItemProvider) async throws -> File {
        let types = p.registeredTypeIdentifiers.compactMap { UTType($0) }.filter { $0.conforms(to: .image) }
        let type = types.first { t in readable.contains { t.conforms(to: $0) } } ?? types.first ?? .image
        let name = p.suggestedName
        do {
            return try await p.file(type.identifier) { u in
                let kind = UTType(filenameExtension: u.pathExtension) ?? type, size = (try? u.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0
                if readable.contains(where: { kind.conforms(to: $0) }), size < 6 << 20 { return try keep(named(name, u), image: true) { try FileManager.default.copyItem(at: u, to: $0) } }
                guard let src = CGImageSourceCreateWithURL(u as CFURL, nil) else { throw Problem(what: "Couldn't read that picture.") }
                return try jpeg(src, (named(name, u) as NSString).deletingPathExtension)
            }
        } catch {
            // Some apps (a screenshot being marked up) hand over a picture in memory, with no file an image reader knows.
            var it = try? await p.item(.image)
            if it as? UIImage == nil, p.canLoadObject(ofClass: UIImage.self) { it = try? await p.picture() }
            if let i = it as? UIImage {
                let big = max(i.size.width, i.size.height) * i.scale, k = min(1, 3000 / max(big, 1)) * i.scale
                let small = k == i.scale ? i : i.preparingThumbnail(of: CGSize(width: i.size.width * k, height: i.size.height * k)) ?? i
                guard let d = small.jpegData(compressionQuality: 0.88) else { throw Problem(what: "Couldn't read that picture.") }
                return try keep("picture.jpg", image: true) { try d.write(to: $0) }
            }
            if let u = it as? URL, let src = CGImageSourceCreateWithURL(u as CFURL, nil) { return try jpeg(src, "picture") }
            guard let d = it as? Data, let src = CGImageSourceCreateWithData(d as CFData, nil) else { throw Problem(what: "Couldn't read that picture.") }
            return try jpeg(src, "picture")
        }
    }
    /// ImageIO scales it down while reading, so a 48-megapixel photo never sits in memory whole (iOS ends an extension at about 120 MB).
    private static func jpeg(_ src: CGImageSource, _ name: String) throws -> File {
        let how = [kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true, kCGImageSourceThumbnailMaxPixelSize: 3000] as CFDictionary
        guard let img = CGImageSourceCreateThumbnailAtIndex(src, 0, how) else { throw Problem(what: "Couldn't read that picture.") }
        return try keep(name + ".jpg", image: true) { to in
            guard let d = CGImageDestinationCreateWithURL(to as CFURL, UTType.jpeg.identifier as CFString, 1, nil) else { throw Problem(what: "Couldn't save that picture.") }
            CGImageDestinationAddImage(d, img, [kCGImageDestinationLossyCompressionQuality: 0.88] as CFDictionary)
            guard CGImageDestinationFinalize(d) else { throw Problem(what: "Couldn't save that picture.") }
        }
    }
    private static func named(_ name: String?, _ u: URL) -> String {
        guard let n = name, !n.isEmpty else { return u.lastPathComponent }
        return (n as NSString).pathExtension.isEmpty && !u.pathExtension.isEmpty ? n + "." + u.pathExtension : n
    }
}

private extension NSItemProvider {
    func has(_ t: UTType) -> Bool { hasItemConformingToTypeIdentifier(t.identifier) }
    func item(_ t: UTType) async throws -> NSSecureCoding? {
        try await withCheckedThrowingContinuation { c in loadItem(forTypeIdentifier: t.identifier) { v, e in if let e { c.resume(throwing: e) } else { c.resume(returning: v) } } }
    }
    func picture() async throws -> UIImage? {
        try await withCheckedThrowingContinuation { c in _ = loadObject(ofClass: UIImage.self) { v, e in if let e { c.resume(throwing: e) } else { c.resume(returning: v as? UIImage) } } }
    }
    func text() async throws -> String? {
        let v = try await item(has(.plainText) ? .plainText : .text)
        return (v as? String) ?? (v as? NSAttributedString)?.string ?? (v as? Data).flatMap { String(data: $0, encoding: .utf8) } ?? (v as? URL).flatMap { try? String(contentsOf: $0, encoding: .utf8) }
    }
    func file<T: Sendable>(_ type: String, _ use: @escaping @Sendable (URL) throws -> T) async throws -> T {
        try await withCheckedThrowingContinuation { c in
            _ = loadFileRepresentation(forTypeIdentifier: type) { u, e in
                guard let u else { return c.resume(throwing: e ?? CocoaError(.fileReadUnknown)) }
                c.resume(with: Result { try use(u) })
            }
        }
    }
}
