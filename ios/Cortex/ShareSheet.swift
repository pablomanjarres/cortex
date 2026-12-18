import SwiftUI
import UIKit

/// A file the page downloaded, waiting to be shared or saved.
struct SharedFile: Identifiable {
    let id = UUID()
    let url: URL
}

/// The system share sheet, used to save or send files the page downloads.
struct ShareSheet: UIViewControllerRepresentable {
    let url: URL

    func makeUIViewController(context: Context) -> UIActivityViewController {
        UIActivityViewController(activityItems: [url], applicationActivities: nil)
    }

    func updateUIViewController(_ controller: UIActivityViewController, context: Context) {}
}
