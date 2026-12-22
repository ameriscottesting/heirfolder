import UIKit
import Capacitor

/// Downloads and printing for the iPhone app. WKWebView ignores `<a download>` links and
/// `window.print()`, so the web app (src/client/ios-files.ts) calls this plugin instead:
///
/// - `share({ fileName, text })` writes the text to a temporary file with that name and opens the
///   share sheet, where it can be saved to Files, mailed or AirDropped.
/// - `print()` opens the print panel for what the web view shows (the Family guide).
@objc(KinfolioFilesPlugin)
public class KinfolioFilesPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "KinfolioFilesPlugin"
    public let jsName = "KinfolioFiles"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "share", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "print", returnType: CAPPluginReturnPromise),
    ]

    @objc func share(_ call: CAPPluginCall) {
        guard let text = call.getString("text") else {
            call.reject("No file contents")
            return
        }
        // Never a path: only the last part of whatever name the page asked for.
        let requested = (call.getString("fileName") ?? "").components(separatedBy: "/").last ?? ""
        let fileName = requested.trimmingCharacters(in: .whitespaces).isEmpty ? "kinfolio.csv" : requested

        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        let file = folder.appendingPathComponent(fileName)
        do {
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            try text.write(to: file, atomically: true, encoding: .utf8)
        } catch {
            call.reject("Could not prepare the file", nil, error)
            return
        }

        DispatchQueue.main.async {
            guard let presenter = self.bridge?.viewController else {
                call.reject("No screen to show the share sheet on")
                return
            }
            let sheet = UIActivityViewController(activityItems: [file], applicationActivities: nil)
            sheet.popoverPresentationController?.sourceView = presenter.view
            sheet.completionWithItemsHandler = { _, _, _, _ in
                try? FileManager.default.removeItem(at: folder)
            }
            presenter.present(sheet, animated: true)
            call.resolve()
        }
    }

    @objc func print(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard let webView = self.bridge?.webView else {
                call.reject("No page to print")
                return
            }
            let info = UIPrintInfo(dictionary: nil)
            info.outputType = .general
            info.jobName = "HeirFolder family guide"
            let printer = UIPrintInteractionController.shared
            printer.printInfo = info
            printer.printFormatter = webView.viewPrintFormatter()
            printer.present(animated: true) { _, _, _ in call.resolve() }
        }
    }
}
