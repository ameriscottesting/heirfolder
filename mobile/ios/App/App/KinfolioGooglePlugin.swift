import Foundation
import AuthenticationServices
import CryptoKit
import Security
import UIKit
import Capacitor

/// Google sign-in for Drive sync on iPhone: the same `KinfolioGoogle` bridge as Android's
/// GoogleDrivePlugin.java, so the web app's sync code (src/core/phone-google.ts) is shared.
///
/// It uses OAuth 2.0 for installed apps with PKCE, in Apple's own sign-in sheet
/// (ASWebAuthenticationSession). HeirFolder asks for one permission, drive.file, and gets an access
/// token for it. The refresh token Google sends back is kept in the iPhone's Keychain, on this device
/// only, so a new access token can be fetched silently whenever one runs out.
///
/// The client ID belongs to the "iOS" client in the owner's Google Cloud project. It is not a
/// secret (an installed app can't keep one) and comes from Info.plist (KinfolioGoogleClientID).
/// Without it the plugin isn't registered, and the app simply offers no Drive sync.
///
/// authorize({ interactive, clearToken? }) -> { accessToken }
///   interactive: false  never shows anything; rejects with code "consent-required" if the person
///                       hasn't connected yet, or took the permission back.
///   interactive: true   opens Google's sign-in in a sheet if there's no usable permission.
///   clearToken          a token Drive refused; every call already fetches a fresh token.
///   pick: true          always opens Google's sign-in with its file picker (to choose a vault
///                       someone shared); resolves with pickedFileIds too.
@objc(KinfolioGooglePlugin)
public class KinfolioGooglePlugin: CAPPlugin, CAPBridgedPlugin, ASWebAuthenticationPresentationContextProviding {
    public let identifier = "KinfolioGooglePlugin"
    public let jsName = "KinfolioGoogle"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "authorize", returnType: CAPPluginReturnPromise),
    ]

    static let driveFile = "https://www.googleapis.com/auth/drive.file"
    static let authEndpoint = URL(string: "https://accounts.google.com/o/oauth2/v2/auth")!
    static let tokenEndpoint = URL(string: "https://oauth2.googleapis.com/token")!

    /// The iOS client ID from Info.plist, or nil when this build has none.
    static func configuredClientId(_ bundle: Bundle = .main) -> String? {
        guard let id = bundle.object(forInfoDictionaryKey: "KinfolioGoogleClientID") as? String else { return nil }
        let trimmed = id.trimmingCharacters(in: .whitespaces)
        return trimmed.hasSuffix(".apps.googleusercontent.com") ? trimmed : nil
    }

    private var session: ASWebAuthenticationSession?

    override public func load() {
        // The Keychain outlives the app: a reinstalled HeirFolder starts with no Google permission,
        // like the rest of its storage.
        let installed = "kinfolio.google.installMarker"
        if !UserDefaults.standard.bool(forKey: installed) {
            RefreshTokenStore.delete()
            UserDefaults.standard.set(true, forKey: installed)
        }
    }

    @objc func authorize(_ call: CAPPluginCall) {
        let interactive = call.getBool("interactive") ?? false
        let pick = call.getBool("pick") ?? false
        Task { @MainActor in
            do {
                if pick {
                    let picked = try await self.pickFiles()
                    call.resolve(["accessToken": picked.accessToken, "pickedFileIds": picked.fileIds])
                    return
                }
                let token = try await self.accessToken(interactive: interactive)
                call.resolve(["accessToken": token])
            } catch let error as GoogleSignInError {
                call.reject(error.message, error.code)
            } catch {
                call.reject("Google sign-in failed: \(error.localizedDescription)", "failed", error)
            }
        }
    }

    @MainActor
    private func accessToken(interactive: Bool) async throws -> String {
        guard let clientId = Self.configuredClientId() else {
            throw GoogleSignInError(code: "failed", message: "This build has no Google client ID")
        }
        if let refreshToken = RefreshTokenStore.read() {
            do {
                return try await GoogleTokens.refresh(clientId: clientId, refreshToken: refreshToken)
            } catch let error as GoogleSignInError where error.code == "consent-required" {
                // Taken back in the Google account, or expired: forget it and ask again below.
                RefreshTokenStore.delete()
            }
        }
        guard interactive else {
            throw GoogleSignInError(code: "consent-required", message: "Connect Google Drive again.")
        }
        guard session == nil else {
            throw GoogleSignInError(code: "busy", message: "Google sign-in is already open")
        }
        let request = GoogleAuthRequest(clientId: clientId)
        let callback = try await signIn(request)
        let code = try request.code(from: callback)
        let tokens = try await GoogleTokens.exchange(request: request, code: code)
        guard tokens.scopes.contains(Self.driveFile) else {
            throw GoogleSignInError(code: "scope-missing", message: "Google Drive was not connected: tick the box that lets HeirFolder see the files it creates.")
        }
        if let refreshToken = tokens.refreshToken { RefreshTokenStore.write(refreshToken) }
        return tokens.accessToken
    }

    /// Google's sign-in with its file picker: the files picked come back with the code.
    @MainActor
    private func pickFiles() async throws -> (accessToken: String, fileIds: [String]) {
        guard let clientId = Self.configuredClientId() else {
            throw GoogleSignInError(code: "failed", message: "This build has no Google client ID")
        }
        guard session == nil else {
            throw GoogleSignInError(code: "busy", message: "Google sign-in is already open")
        }
        let request = GoogleAuthRequest(clientId: clientId, pick: true)
        let callback = try await signIn(request)
        let code = try request.code(from: callback)
        let fileIds = request.pickedFileIds(from: callback)
        let tokens = try await GoogleTokens.exchange(request: request, code: code)
        guard tokens.scopes.contains(Self.driveFile) else {
            throw GoogleSignInError(code: "scope-missing", message: "Google Drive was not connected: tick the box that lets HeirFolder see the files it creates.")
        }
        if let refreshToken = tokens.refreshToken { RefreshTokenStore.write(refreshToken) }
        return (tokens.accessToken, fileIds)
    }

    @MainActor
    private func signIn(_ request: GoogleAuthRequest) async throws -> URL {
        try await withCheckedThrowingContinuation { continuation in
            let session = ASWebAuthenticationSession(url: request.url, callbackURLScheme: request.callbackScheme) { [weak self] url, error in
                self?.session = nil
                if let url {
                    continuation.resume(returning: url)
                } else if let error = error as? ASWebAuthenticationSessionError, error.code == .canceledLogin {
                    continuation.resume(throwing: GoogleSignInError(code: "consent-refused", message: "Google Drive was not connected: sign-in was cancelled."))
                } else {
                    continuation.resume(throwing: GoogleSignInError(code: "failed", message: "Google sign-in failed: \(error?.localizedDescription ?? "no answer")"))
                }
            }
            session.presentationContextProvider = self
            // No shared Safari cookies: the sign-in is HeirFolder's alone, and iOS doesn't first ask
            // whether HeirFolder may use google.com to sign in.
            session.prefersEphemeralWebBrowserSession = true
            self.session = session
            if !session.start() {
                self.session = nil
                continuation.resume(throwing: GoogleSignInError(code: "failed", message: "Google sign-in could not open"))
            }
        }
    }

    public func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        bridge?.viewController?.view.window ?? ASPresentationAnchor()
    }
}

/// A failure the web app understands: the same codes as Android's plugin.
struct GoogleSignInError: Error {
    let code: String
    let message: String
}

/// One sign-in attempt: the Google address to open, with PKCE and a state check.
struct GoogleAuthRequest {
    let clientId: String
    /// Show Google's file picker after sign-in (Drive's "drive.file" grant for a shared file).
    var pick = false
    let verifier = GoogleAuthRequest.randomString()
    let state = GoogleAuthRequest.randomString()

    /// Google's iOS clients redirect to the client ID turned round, as a URL scheme.
    var callbackScheme: String {
        clientId.components(separatedBy: ".").reversed().joined(separator: ".")
    }

    var redirectUri: String { "\(callbackScheme):/oauth2redirect" }

    var url: URL {
        var parts = URLComponents(url: KinfolioGooglePlugin.authEndpoint, resolvingAgainstBaseURL: false)!
        parts.queryItems = [
            URLQueryItem(name: "client_id", value: clientId),
            URLQueryItem(name: "redirect_uri", value: redirectUri),
            URLQueryItem(name: "response_type", value: "code"),
            URLQueryItem(name: "scope", value: KinfolioGooglePlugin.driveFile),
            URLQueryItem(name: "code_challenge", value: Self.base64url(Data(SHA256.hash(data: Data(verifier.utf8))))),
            URLQueryItem(name: "code_challenge_method", value: "S256"),
            URLQueryItem(name: "state", value: state),
        ]
        if pick {
            parts.queryItems! += [
                URLQueryItem(name: "prompt", value: "consent"),
                URLQueryItem(name: "trigger_onepick", value: "true"),
                URLQueryItem(name: "mimetypes", value: "application/json"),
            ]
        }
        return parts.url!
    }

    /// The files picked, from the redirect's comma-separated "picked_file_ids".
    func pickedFileIds(from callback: URL) -> [String] {
        let items = URLComponents(url: callback, resolvingAgainstBaseURL: false)?.queryItems ?? []
        let value = items.first { $0.name == "picked_file_ids" }?.value ?? ""
        return value.split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
    }

    func code(from callback: URL) throws -> String {
        let items = URLComponents(url: callback, resolvingAgainstBaseURL: false)?.queryItems ?? []
        let value = { (name: String) in items.first { $0.name == name }?.value }
        if let error = value("error") {
            if error == "access_denied" {
                throw GoogleSignInError(code: "consent-refused", message: "Google Drive was not connected: access was not allowed.")
            }
            throw GoogleSignInError(code: "failed", message: "Google sign-in failed: \(error)")
        }
        guard value("state") == state else {
            throw GoogleSignInError(code: "failed", message: "Google sign-in failed: the answer didn't match the request")
        }
        guard let code = value("code"), !code.isEmpty else {
            throw GoogleSignInError(code: "failed", message: "Google sign-in failed: no authorization code")
        }
        return code
    }

    static func randomString() -> String {
        var bytes = [UInt8](repeating: 0, count: 32)
        _ = SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes)
        return base64url(Data(bytes))
    }

    static func base64url(_ data: Data) -> String {
        data.base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }
}

/// Google's token service: trading the sign-in's code for tokens, and refreshing.
enum GoogleTokens {
    struct Answer {
        let accessToken: String
        let refreshToken: String?
        let scopes: Set<String>
    }

    static func exchange(request: GoogleAuthRequest, code: String) async throws -> Answer {
        try await post([
            "grant_type": "authorization_code",
            "code": code,
            "client_id": request.clientId,
            "redirect_uri": request.redirectUri,
            "code_verifier": request.verifier,
        ])
    }

    static func refresh(clientId: String, refreshToken: String) async throws -> String {
        try await post([
            "grant_type": "refresh_token",
            "client_id": clientId,
            "refresh_token": refreshToken,
        ]).accessToken
    }

    private static func post(_ form: [String: String]) async throws -> Answer {
        var request = URLRequest(url: KinfolioGooglePlugin.tokenEndpoint)
        request.httpMethod = "POST"
        request.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
        var body = URLComponents()
        body.queryItems = form.map { URLQueryItem(name: $0.key, value: $0.value) }
        // A form body: "+" must be sent encoded, which URLComponents leaves alone.
        request.httpBody = body.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%2B").data(using: .utf8)

        let (data, response) = try await URLSession.shared.data(for: request)
        let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] ?? [:]
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        if status == 400 || status == 401, json["error"] as? String == "invalid_grant" {
            throw GoogleSignInError(code: "consent-required", message: "Connect Google Drive again.")
        }
        guard status == 200, let accessToken = json["access_token"] as? String else {
            let reason = json["error_description"] as? String ?? json["error"] as? String ?? "HTTP \(status)"
            throw GoogleSignInError(code: "failed", message: "Google sign-in failed: \(reason)")
        }
        let scopes = Set((json["scope"] as? String ?? "").split(separator: " ").map(String.init))
        return Answer(accessToken: accessToken, refreshToken: json["refresh_token"] as? String, scopes: scopes)
    }
}

/// The Google refresh token, in the Keychain: this device only, readable once the phone has been
/// unlocked after a restart, never in backups or iCloud Keychain.
enum RefreshTokenStore {
    private static let query: [String: Any] = [
        kSecClass as String: kSecClassGenericPassword,
        kSecAttrService as String: "io.github.ameriscottesting.kinfolio.google",
        kSecAttrAccount as String: "drive-refresh-token",
    ]

    static func read() -> String? {
        var search = query
        search[kSecReturnData as String] = true
        search[kSecMatchLimit as String] = kSecMatchLimitOne
        var item: CFTypeRef?
        guard SecItemCopyMatching(search as CFDictionary, &item) == errSecSuccess, let data = item as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }

    static func write(_ token: String) {
        delete()
        var item = query
        item[kSecValueData as String] = Data(token.utf8)
        item[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        SecItemAdd(item as CFDictionary, nil)
    }

    static func delete() {
        SecItemDelete(query as CFDictionary)
    }
}
