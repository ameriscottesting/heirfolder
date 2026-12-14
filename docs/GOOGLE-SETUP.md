# Setting up Google Drive sync

Kinfolio signs in to Google with your own Google Cloud project, so your data goes through nobody else's app. You do this set-up once. It takes about ten minutes and costs nothing.

## 1. Create the project

1. Open the [Google Cloud console](https://console.cloud.google.com/) with the Google account whose Drive you want to use.
2. Create a project, for example **Kinfolio**. You don't need a free trial or a billing account.

## 2. Turn on the Drive API

**APIs & Services → Library**, search for **Google Drive API**, and choose **Enable**.

## 3. Set up the sign-in page (Google Auth Platform)

Go to **Google Auth Platform** and choose **Get started**:

1. **App information:** app name **Kinfolio**, and your email as the support email.
2. **Audience:** choose **Personal** if it's offered. Otherwise choose **External**. **Internal** is only for Google Workspace accounts.
3. **Contact information:** your email. Agree to the policy and choose **Create**.

If you chose **External**:

- Open **Audience** and leave the app in **Testing**. Under **Test users**, add your own Google address. Only the test users can sign in.
- While the app is in Testing, **Google ends the sign-in after 7 days**. Settings will then say "Google sign-in has expired". Choose **Connect Google Drive** again and you're back in one click. Nothing is lost while it's disconnected: edits wait on the computer and are uploaded on the next sync. Publishing the app removes the 7-day limit. That needs a privacy policy page, which comes with the release step.

## 4. Allow access to Kinfolio's own files only

**Data Access → Add or remove scopes**, tick **`.../auth/drive.file`** ("See, edit, create, and delete only the specific Google Drive files you use with this app"), then **Update** and **Save**.

Kinfolio asks for nothing else. It can't see any file in your Drive that it didn't create.

## 5. Create the desktop client

1. **Clients → Create client**, type **Desktop app**, name **Kinfolio desktop**, then **Create**.
2. Choose **Download JSON**.
3. Save the file as **`google-client.json`** in Kinfolio's `data` folder:
   - with `npm start`: the `data` folder in the project (or wherever `KINFOLIO_DATA_DIR` points)
   - with `Kinfolio.exe`: the `data` folder next to the .exe
4. Restart Kinfolio.

Don't email this file or commit it. For a desktop app Google doesn't treat the "client secret" in it as truly secret, but there's no reason to share it. `data/` is ignored by Git, and `npm run check:vaults` (run in CI) fails if a Google client file or a saved sign-in is ever committed, whatever it's called.

You can also give the client through settings instead of the file: `KINFOLIO_GOOGLE_CLIENT_ID` and `KINFOLIO_GOOGLE_CLIENT_SECRET`.

## 6. Connect

Sign in to Kinfolio with your owner passphrase and go to **Settings → Google Drive sync**:

1. **Connect Google Drive.** Your browser opens Google's sign-in page. In Testing mode Google warns that it "hasn't verified this app". That's expected, because it's your own app: choose **Continue**. Make sure the Drive box is ticked.
2. Google sends you back to Settings, which shows **Connected as** your address.
3. **Sync this profile.** A **Kinfolio** folder appears in your Drive, holding the encrypted vault file.

## 7. The phone (Android)

The phone signs in through Android's own Google account system, so it needs no client file. Google recognises the app by its **package name** and the **fingerprint of the key the APK is signed with**. That means it needs its own client, and the APK has to be signed with a fixed key.

### Make Kinfolio's signing key (once)

You need `keytool`, which comes with any Java JDK. Android Studio has one at `C:\Program Files\Android\Android Studio\jbr\bin\keytool.exe`, or you can install [Temurin 21](https://adoptium.net/). In PowerShell, in a folder that is **not** inside the Kinfolio project:

```powershell
keytool -genkeypair -keystore kinfolio-release.jks -alias kinfolio -keyalg RSA -keysize 4096 -validity 10000 -dname "CN=Kinfolio"
```

Choose a strong password when asked, and use the same one for the key. Then:

- **Back up `kinfolio-release.jks` and its password** (a password manager is ideal). Updates to the app must be signed with this same key.
- Copy it to GitHub as two secrets. Go to the repository's **Settings → Secrets and variables → Actions → New repository secret**:
  - `KINFOLIO_KEYSTORE_PASSWORD`: the password
  - `KINFOLIO_KEYSTORE_BASE64`: the file as text, copied to the clipboard with
    `[Convert]::ToBase64String([IO.File]::ReadAllBytes("kinfolio-release.jks")) | Set-Clipboard`

CI then signs every APK with it. The "Android app" job's log shows the key's SHA-1 fingerprint. The fingerprint isn't secret.

### Register the Android client

1. Get the SHA-1: `keytool -list -v -keystore kinfolio-release.jks -alias kinfolio` (the line starting `SHA1:`), or copy it from the CI log.
2. In Google Cloud, **Clients → Create client**, type **Android**:
   - **Package name:** `io.github.ameriscottesting.kinfolio`
   - **SHA-1 certificate fingerprint:** the one from step 1
3. **Create.** There's nothing to download.

### Connect on the phone

Install the APK from the latest CI run (the `kinfolio-debug-apk` artifact). On the launch screen choose **Add from Google Drive → Connect Google Drive**, pick your Google account, and allow access. Then pick the profile your computer synced, and enter its passphrase. From then on the profile syncs in both directions, just as on the computer. A profile you create on the phone can be synced from **Settings → Google Drive sync**.

## How it works

- Sign-in uses Google's recommended flow for desktop apps: the browser comes back to Kinfolio on `http://127.0.0.1:<port>`, with PKCE and a one-time `state`, so the sign-in code is useless to anything else.
- The long-lived sign-in is saved as `data/google-token.json`, readable by your account only. Short-lived access tokens stay in memory.
- Kinfolio remembers, in `data/sync.json`, which Drive file belongs to which profile and a fingerprint of the file at the last sync. That's how it tells which side changed. There's nothing secret in it.
- **Disconnect Google Drive** revokes the sign-in with Google and deletes the token. Your profiles stay on the computer, and their copies stay in Drive.

## Troubleshooting

| Settings says | What to do |
|---|---|
| Google sign-in isn't set up on this computer yet | Save `google-client.json` in the data folder (step 5) and restart Kinfolio. |
| …is for a "Web application" client | Create a **Desktop app** client instead (step 5). |
| Error 403: access_denied on Google's page | Add your address under **Audience → Test users** (step 3). |
| Google Drive was not connected: tick the box… | Connect again and leave the Drive permission ticked. |
| Google sign-in has expired | Choose **Connect Google Drive** again. In Testing mode this happens every 7 days. |
| (phone) Google sign-in failed: … DEVELOPER_ERROR | The APK isn't signed with the key registered for the Android client: check the SHA-1 and the package name (step 7). |
| Couldn't reach Google Drive | You're offline. Kinfolio tries again on the next save, sign-in or **Sync now**. |
