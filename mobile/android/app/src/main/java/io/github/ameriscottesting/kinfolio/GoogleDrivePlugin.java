package io.github.ameriscottesting.kinfolio;

import android.app.Activity;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.IntentSenderRequest;
import androidx.activity.result.contract.ActivityResultContracts;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.android.gms.auth.api.identity.AuthorizationClient;
import com.google.android.gms.auth.api.identity.AuthorizationRequest;
import com.google.android.gms.auth.api.identity.AuthorizationResult;
import com.google.android.gms.auth.api.identity.ClearTokenRequest;
import com.google.android.gms.auth.api.identity.Identity;
import com.google.android.gms.common.api.ApiException;
import com.google.android.gms.common.api.Scope;
import java.util.Collections;

/**
 * Google sign-in for Drive sync on the phone, through Android's own account system (Google
 * Identity Services' AuthorizationClient). The web app asks for an access token for one
 * permission, drive.file, and does everything else itself with the same sync code as the PC.
 *
 * There is no client ID or secret in the app: Google recognises Kinfolio by its package name and
 * the fingerprint of the key the APK is signed with, registered as an "Android" client in the
 * owner's Google Cloud project. No refresh token is kept here either: Android keeps the grant,
 * and a fresh access token can be asked for silently at any time.
 *
 * authorize({ interactive, clearToken? }) -> { accessToken }
 *   interactive: false  never shows anything; rejects with code "consent-required" if the person
 *                       hasn't allowed access yet (or took it back).
 *   interactive: true   shows Google's account picker and consent screen if needed.
 *   clearToken          a token Drive refused: dropped from Android's cache first, so a new one comes back.
 */
@CapacitorPlugin(name = "KinfolioGoogle")
public class GoogleDrivePlugin extends Plugin {

    static final String DRIVE_FILE = "https://www.googleapis.com/auth/drive.file";

    private ActivityResultLauncher<IntentSenderRequest> consent;
    private PluginCall waiting;

    @Override
    public void load() {
        // Must be registered while the activity is being created.
        consent = getActivity().registerForActivityResult(new ActivityResultContracts.StartIntentSenderForResult(), result -> {
            PluginCall call = waiting;
            waiting = null;
            if (call == null) return;
            if (result.getResultCode() != Activity.RESULT_OK) {
                call.reject("Google Drive was not connected: access was not allowed.", "consent-refused");
                return;
            }
            try {
                AuthorizationResult granted = client().getAuthorizationResultFromIntent(result.getData());
                resolveWith(call, granted);
            } catch (ApiException e) {
                call.reject("Google sign-in failed: " + e.getMessage(), "failed", e);
            }
        });
    }

    private AuthorizationClient client() {
        return Identity.getAuthorizationClient(getActivity());
    }

    private void resolveWith(PluginCall call, AuthorizationResult result) {
        if (result.getAccessToken() == null) {
            call.reject("Google sent no access token", "failed");
            return;
        }
        if (!result.getGrantedScopes().contains(DRIVE_FILE)) {
            call.reject("Google Drive was not connected: tick the box that lets Kinfolio see the files it creates.", "scope-missing");
            return;
        }
        JSObject out = new JSObject();
        out.put("accessToken", result.getAccessToken());
        call.resolve(out);
    }

    @PluginMethod
    public void authorize(PluginCall call) {
        boolean interactive = Boolean.TRUE.equals(call.getBoolean("interactive", false));
        String stale = call.getString("clearToken");
        if (stale != null && !stale.isEmpty()) {
            client()
                .clearToken(ClearTokenRequest.builder().setToken(stale).build())
                .addOnCompleteListener(done -> request(call, interactive));
        } else {
            request(call, interactive);
        }
    }

    private void request(PluginCall call, boolean interactive) {
        AuthorizationRequest request = AuthorizationRequest.builder()
            .setRequestedScopes(Collections.singletonList(new Scope(DRIVE_FILE)))
            .build();
        client()
            .authorize(request)
            .addOnSuccessListener(result -> {
                if (!result.hasResolution()) {
                    resolveWith(call, result);
                } else if (!interactive || result.getPendingIntent() == null) {
                    call.reject("Connect Google Drive again.", "consent-required");
                } else if (waiting != null) {
                    call.reject("Google sign-in is already open", "busy");
                } else {
                    waiting = call;
                    consent.launch(new IntentSenderRequest.Builder(result.getPendingIntent().getIntentSender()).build());
                }
            })
            .addOnFailureListener(e -> call.reject("Google sign-in failed: " + e.getMessage(), "failed", e));
    }
}
