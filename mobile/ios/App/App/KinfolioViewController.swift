import UIKit
import Capacitor

/// HeirFolder's own bridge view controller: registers HeirFolder's native plugins (files, Google sign-in)
/// and hides the app's
/// content whenever it isn't the active app.
///
/// iOS can't block screenshots the way Android's FLAG_SECURE does, but it takes a snapshot of the
/// screen for the app switcher as the app leaves. HeirFolder shows balances and account details, so a
/// plain cover goes over the web view before that snapshot and comes off when the app is active
/// again. (The web app also locks itself when it goes to the background: local-setup.ts.)
class KinfolioViewController: CAPBridgeViewController {
    private let privacyCover: UIView = {
        let cover = UIView()
        cover.backgroundColor = .systemBackground
        cover.accessibilityIdentifier = "kinfolio-privacy-cover"
        let label = UILabel()
        label.text = "HeirFolder"
        label.font = .preferredFont(forTextStyle: .title1)
        label.textColor = .secondaryLabel
        label.translatesAutoresizingMaskIntoConstraints = false
        cover.addSubview(label)
        NSLayoutConstraint.activate([
            label.centerXAnchor.constraint(equalTo: cover.centerXAnchor),
            label.centerYAnchor.constraint(equalTo: cover.centerYAnchor),
        ])
        return cover
    }()

    override func capacitorDidLoad() {
        bridge?.registerPluginInstance(KinfolioFilesPlugin())
        // Google Drive sync, only in builds that carry the iOS client ID (Info.plist).
        if KinfolioGooglePlugin.configuredClientId() != nil {
            bridge?.registerPluginInstance(KinfolioGooglePlugin())
        }
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        let center = NotificationCenter.default
        center.addObserver(self, selector: #selector(cover), name: UIScene.willDeactivateNotification, object: nil)
        center.addObserver(self, selector: #selector(uncover), name: UIScene.didActivateNotification, object: nil)
    }

    @objc private func cover() {
        guard privacyCover.superview == nil else { return }
        privacyCover.frame = view.bounds
        privacyCover.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(privacyCover)
    }

    @objc private func uncover() {
        privacyCover.removeFromSuperview()
    }
}
