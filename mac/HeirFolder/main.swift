// HeirFolder for Mac: a window for the same server and page as the Windows app.
//
// The app carries its own copy of Node, which runs the server (src/server/launcher.ts, bundled by
// scripts/build-mac.ts) on http://localhost:4310, on this Mac only. The window shows that page with
// WebKit, which comes with macOS, so no browser is needed. Profiles are kept in
// ~/Library/Application Support/HeirFolder, away from the app, so replacing or deleting the app never
// touches them.
//
// A page in a WebKit view can't do a few things a browser does by itself, so this file does them:
// printing, saving downloads, choosing files, and Google's sign-in (which Google only allows in a
// real browser).

import AppKit
import AuthenticationServices
import WebKit

/// Shows a panel from the run loop rather than from the main queue. While a block on the main queue is
/// running, nothing else on that queue can, so a panel opened there can stop the whole app answering.
func present(_ panel: @escaping () -> Void) { RunLoop.main.perform(panel) }

/// A message in HeirFolder's own window style. The icon comes straight from the app's file: asking macOS
/// for it, as an alert does by itself, can keep the message from showing for minutes when macOS's icon
/// service is stuck.
func message(_ title: String, _ details: String) -> NSAlert {
    let alert = NSAlert()
    if let icon = Bundle.main.url(forResource: "heirfolder", withExtension: "icns").flatMap(NSImage.init(contentsOf:)) { alert.icon = icon }
    alert.messageText = title
    alert.informativeText = details
    return alert
}

final class AppDelegate: NSObject, NSApplicationDelegate {
    private let server = Server()
    private var window: MainWindow?

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.mainMenu = makeMenu()
        server.start { [weak self] problem in
            if let problem { self?.fail(problem) } else { self?.showWindow() }
        }
    }

    private func showWindow() {
        guard window == nil else { return }
        window = MainWindow(address: server.address)
        window?.show()
    }

    private func fail(_ problem: String) {
        present { [self] in
            window?.hide()
            NSApp.activate(ignoringOtherApps: true)
            message("HeirFolder has to close", problem).runModal()
            NSApp.terminate(nil)
        }
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { window != nil }

    /// The server finishes first: a change made just before is still sent to Google Drive.
    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        window?.hide()
        server.stop { NSApp.reply(toApplicationShouldTerminate: true) }
        return .terminateLater
    }

    @objc private func printPage(_ sender: Any?) { window?.printPage() }

    private func makeMenu() -> NSMenu {
        func item(_ title: String, _ action: Selector?, _ key: String = "", _ modifiers: NSEvent.ModifierFlags = .command) -> NSMenuItem {
            let item = NSMenuItem(title: title, action: action, keyEquivalent: key)
            item.keyEquivalentModifierMask = modifiers
            return item
        }
        let printItem = item("Print…", #selector(printPage(_:)), "p")
        printItem.target = self
        let menus: [(String, [NSMenuItem])] = [
            ("HeirFolder", [
                item("About HeirFolder", #selector(NSApplication.orderFrontStandardAboutPanel(_:))),
                .separator(),
                item("Hide HeirFolder", #selector(NSApplication.hide(_:)), "h"),
                item("Hide Others", #selector(NSApplication.hideOtherApplications(_:)), "h", [.command, .option]),
                item("Show All", #selector(NSApplication.unhideAllApplications(_:))),
                .separator(),
                item("Quit HeirFolder", #selector(NSApplication.terminate(_:)), "q"),
            ]),
            ("File", [printItem, .separator(), item("Close Window", #selector(NSWindow.performClose(_:)), "w")]),
            // Without this menu, ⌘C and ⌘V wouldn't work in the page.
            ("Edit", [
                item("Undo", Selector(("undo:")), "z"),
                item("Redo", Selector(("redo:")), "z", [.command, .shift]),
                .separator(),
                item("Cut", #selector(NSText.cut(_:)), "x"),
                item("Copy", #selector(NSText.copy(_:)), "c"),
                item("Paste", #selector(NSText.paste(_:)), "v"),
                item("Select All", #selector(NSText.selectAll(_:)), "a"),
            ]),
            ("Window", [
                item("Minimize", #selector(NSWindow.performMiniaturize(_:)), "m"),
                item("Zoom", #selector(NSWindow.performZoom(_:))),
            ]),
        ]
        let bar = NSMenu()
        for (title, items) in menus {
            let menu = NSMenu(title: title)
            items.forEach(menu.addItem)
            let holder = NSMenuItem()
            holder.submenu = menu
            bar.addItem(holder)
        }
        return bar
    }
}

/// The HeirFolder server, run as a separate program for as long as the app is open.
final class Server {
    let address: URL
    private let port: String
    private let process = Process()
    private let input = Pipe()
    private let log: URL
    private var report: (String?) -> Void = { _ in }
    private var waiting = true
    private var onStopped: (() -> Void)?
    private var stopping = false

    init() {
        port = ProcessInfo.processInfo.environment["PORT"] ?? "4310"
        address = URL(string: "http://localhost:\(port)") ?? URL(string: "http://localhost:4310")!
        log = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Library/Logs/HeirFolder.log")
    }

    /// Calls back with nothing once HeirFolder answers, or with what went wrong, then or later.
    func start(_ done: @escaping (String?) -> Void) {
        report = done
        let files = FileManager.default
        let page = Bundle.main.resourceURL!.appendingPathComponent("server")
        var env = ProcessInfo.processInfo.environment
        env.removeValue(forKey: "NODE_OPTIONS")
        env["KINFOLIO_LAUNCHER"] = "1"
        env["KINFOLIO_NO_BROWSER"] = "1"
        env["KINFOLIO_STOP_WITH_INPUT"] = "1"
        env["KINFOLIO_SIGN_IN_RETURN"] = "\(MainWindow.returnScheme)://return"
        env["PORT"] = port
        if env["KINFOLIO_DATA_DIR"] == nil {
            env["KINFOLIO_DATA_DIR"] = files.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
                .appendingPathComponent("HeirFolder").path
        }
        process.executableURL = Bundle.main.bundleURL.appendingPathComponent("Contents/Helpers/heirfolder-server")
        process.arguments = [page.appendingPathComponent("heirfolder.cjs").path]
        process.currentDirectoryURL = page
        process.environment = env
        // Closing this is how the server is told to stop. It also closes if this app crashes.
        process.standardInput = input
        process.standardOutput = FileHandle.nullDevice
        try? files.createDirectory(at: log.deletingLastPathComponent(), withIntermediateDirectories: true)
        files.createFile(atPath: log.path, contents: nil)
        process.standardError = (try? FileHandle(forWritingTo: log)) ?? FileHandle.nullDevice
        process.terminationHandler = { [weak self] process in
            let status = process.terminationStatus
            DispatchQueue.main.async { self?.ended(status) }
        }
        do {
            try process.run()
        } catch {
            started("HeirFolder could not start: \(error.localizedDescription)")
            return
        }
        checkHealth()
    }

    private func checkHealth() {
        guard waiting, !stopping else { return }
        var request = URLRequest(url: address.appendingPathComponent("api/health"))
        request.timeoutInterval = 2
        URLSession.shared.dataTask(with: request) { [weak self] data, response, _ in
            let ok = (response as? HTTPURLResponse)?.statusCode == 200
                && ((try? JSONSerialization.jsonObject(with: data ?? Data())) as? [String: Any])?["ok"] as? Bool == true
            DispatchQueue.main.async {
                if ok { self?.started(nil) } else {
                    DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) { self?.checkHealth() }
                }
            }
        }.resume()
    }

    /// Tell the app once that HeirFolder is ready, and any number of times that something's wrong.
    private func started(_ problem: String?) {
        if let problem {
            stopping = true
            return report(problem)
        }
        guard waiting else { return }
        waiting = false
        report(nil)
    }

    private func ended(_ status: Int32) {
        if let onStopped { return onStopped() }
        // It stops by itself, with no error, when another HeirFolder is already running on this port.
        if status == 0 { return started(nil) }
        let said = (try? String(contentsOf: log, encoding: .utf8))?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        started(waiting && !said.isEmpty ? String(said.suffix(600))
            : "It stopped unexpectedly. Everything already saved is safe. Open HeirFolder again to carry on.")
    }

    func stop(_ done: @escaping () -> Void) {
        stopping = true
        guard process.isRunning else { return DispatchQueue.main.async(execute: done) }
        var finished = false
        onStopped = {
            if !finished { finished = true; done() }
        }
        try? input.fileHandleForWriting.close()
        // The server gives itself 20 seconds at most.
        DispatchQueue.main.asyncAfter(deadline: .now() + 25) { [weak self] in
            if !finished { self?.process.terminate() }
        }
    }
}

final class MainWindow: NSObject {
    static let returnScheme = "heirfolder"
    private let address: URL
    private let window: NSWindow
    private let web: WKWebView
    private var signIn: ASWebAuthenticationSession?

    init(address: URL) {
        self.address = address
        let settings = WKWebViewConfiguration()
        // The page's Print buttons call window.print(), which a WebKit view ignores.
        settings.userContentController.addUserScript(WKUserScript(
            source: "window.print = () => window.webkit.messageHandlers.print.postMessage(null);",
            injectionTime: .atDocumentStart, forMainFrameOnly: true))
        web = WKWebView(frame: NSRect(x: 0, y: 0, width: 1180, height: 820), configuration: settings)
        window = NSWindow(contentRect: web.frame, styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
        super.init()
        settings.userContentController.add(self, name: "print")
        web.navigationDelegate = self
        web.uiDelegate = self
        web.allowsBackForwardNavigationGestures = true
        window.title = "HeirFolder"
        window.contentView = web
        window.contentMinSize = NSSize(width: 380, height: 480)
        window.isReleasedWhenClosed = false
        window.center()
        window.setFrameAutosaveName("HeirFolder")
    }

    func show() {
        web.load(URLRequest(url: address))
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
    }
    func hide() { window.orderOut(nil) }

    func printPage() {
        present { [self] in
            let print = web.printOperation(with: NSPrintInfo.shared)
            print.showsPrintPanel = true
            print.showsProgressPanel = true
            // Without a size, a WebKit view prints blank pages.
            print.view?.frame = web.bounds
            print.runModal(for: window, delegate: nil, didRun: nil, contextInfo: nil)
        }
    }

    private func isOurs(_ url: URL) -> Bool {
        guard let host = url.host else { return ["about", "blob"].contains(url.scheme ?? "") }
        return url.scheme == "http" && ["localhost", "127.0.0.1"].contains(host) && url.port == address.port
    }

    /// Google's sign-in (and its file picker) comes back to HeirFolder's own server, so its address
    /// says so. Everything else is an ordinary link.
    private func isSignIn(_ url: URL) -> Bool {
        let back = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first { $0.name == "redirect_uri" }?.value
        return back.flatMap(URL.init(string:)).map(isOurs) ?? false
    }

    /// Google refuses to sign anyone in inside another app's window, so macOS shows its page in the
    /// person's own browser. The server then sends the browser to heirfolder://return/#/…, which
    /// closes it, and the window goes to that same place.
    private func startSignIn(_ url: URL) {
        let session = ASWebAuthenticationSession(url: url, callbackURLScheme: Self.returnScheme) { [weak self] back, _ in
            DispatchQueue.main.async { self?.finishSignIn(back) }
        }
        session.presentationContextProvider = self
        signIn = session
        if !session.start() { finishSignIn(nil) }
    }

    private func finishSignIn(_ back: URL?) {
        signIn = nil
        if let back, let fragment = URLComponents(url: back, resolvingAgainstBaseURL: false)?.percentEncodedFragment {
            web.callAsyncJavaScript("history.replaceState(null, '', '/#' + place); location.reload();",
                                    arguments: ["place": fragment], in: nil, in: .page)
        } else {
            // Cancelled. The page was waiting to be left, so load it afresh.
            web.reload()
        }
        window.makeKeyAndOrderFront(nil)
    }
}

extension MainWindow: WKNavigationDelegate {
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = action.request.url else { return decisionHandler(.cancel) }
        if isOurs(url) { return decisionHandler(action.shouldPerformDownload ? .download : .allow) }
        decisionHandler(.cancel)
        if isSignIn(url) {
            startSignIn(url)
        } else if ["http", "https", "mailto", "tel"].contains(url.scheme ?? "") {
            NSWorkspace.shared.open(url)
        }
    }

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        download.delegate = self
    }

    /// macOS can stop a page's process to free memory. Bring the page back rather than leave it blank.
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { webView.reload() }
}

extension MainWindow: WKUIDelegate {
    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        let several = parameters.allowsMultipleSelection
        present { [self] in
            let panel = NSOpenPanel()
            panel.allowsMultipleSelection = several
            panel.beginSheetModal(for: window) { completionHandler($0 == .OK ? panel.urls : nil) }
        }
    }
}

extension MainWindow: WKDownloadDelegate {
    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String, completionHandler: @escaping (URL?) -> Void) {
        present { [self] in
            let panel = NSSavePanel()
            panel.nameFieldStringValue = suggestedFilename
            panel.beginSheetModal(for: window) { answer in
                guard answer == .OK, let url = panel.url else { return completionHandler(nil) }
                // The panel has already asked about replacing a file, and WebKit won't write over one.
                try? FileManager.default.removeItem(at: url)
                completionHandler(url)
            }
        }
    }

    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        if (error as NSError).code == NSURLErrorCancelled { return }
        present { [self] in message("The file couldn’t be saved", error.localizedDescription).beginSheetModal(for: window) }
    }
}

extension MainWindow: WKScriptMessageHandler {
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) { printPage() }
}

extension MainWindow: ASWebAuthenticationPresentationContextProviding {
    func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor { window }
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
