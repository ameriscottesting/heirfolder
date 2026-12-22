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
import java.lang.reflect.Method;
import java.util.Collections;

/**
 * Google sign-in for Drive sync on the phone, through Android's own account system (Google
 * Identity Services' AuthorizationClient). The web app asks for an access token for one
 * permission, drive.file, and does everything else itself with the same sync code as the PC.
 *
 * There is no client ID or secret in the app: Google recognises HeirFolder by its package name and
 * the fingerprint of the key the APK is signed with, registered as an "Android" client in the
 * owner's Google Cloud project. No refresh token is kept here either: Android keeps the grant,
 * and a fresh access token can be asked for silently at any time.
 *
 * authorize({ interactive, clearToken? }) -> { accessToken }
 *   interactive: false  never shows anything; rejects with code "consent-required" if the person
 *                       hasn't allowed access yet (or took it back).
 *   interactive: true   shows Google's account picker and consent screen if needed.
 *   clearToken          a token Drive refused: dropped from Android's cache first, so a new one comes back.
 *   pick: true          show Google's file picker (to choose a vault someone shared); resolves with
 *                       pickedFileIds too. Rejects with code "pick-unsupported" if this phone's Google
 *                       Play services can't show it.
 */
@CapacitorPlugin(name = "KinfolioGoogle")
public class GoogleDrivePlugin extends Plugin {

    static final String DRIVE_FILE = "https://www.googleapis.com/auth/drive.file";

    private ActivityResultLauncher<IntentSenderRequest> consent;
    private PluginCall waiting;
    private boolean waitingForPick;

    @Override
    public void load() {
        // Must be registered while the activity is being created.
        consent = getActivity().registerForActivityResult(new ActivityResultContracts.StartIntentSenderForResult(), result -> {
            PluginCall call = waiting;
            boolean pick = waitingForPick;
            waiting = null;
            waitingForPick = false;
            if (call == null) return;
            if (result.getResultCode() != Activity.RESULT_OK) {
                call.reject("Google Drive was not connected: access was not allowed.", "consent-refused");
                return;
            }
            try {
                AuthorizationResult granted = client().getAuthorizationResultFromIntent(result.getData());
                resolveWith(call, granted, pick);
            } catch (ApiException e) {
                call.reject("Google sign-in failed: " + e.getMessage(), "failed", e);
            }
        });
    }

    private AuthorizationClient client() {
        return Identity.getAuthorizationClient(getActivity());
    }

    private void resolveWith(PluginCall call, AuthorizationResult result, boolean pick) {
        if (result.getAccessToken() == null) {
            call.reject("Google sent no access token", "failed");
            return;
        }
        if (!result.getGrantedScopes().contains(DRIVE_FILE)) {
            call.reject("Google Drive was not connected: tick the box that lets HeirFolder see the files it creates.", "scope-missing");
            return;
        }
        JSObject out = new JSObject();
        out.put("accessToken", result.getAccessToken());
        if (pick) out.put("pickedFileIds", new com.getcapacitor.JSArray(pickedFileIds(result)));
        call.resolve(out);
    }

    /**
     * The files picked in Google's file picker, from the token response's "picked_file_ids".
     * Looked up by reflection, so the app still builds and runs with a Play services library that
     * predates the picker.
     */
    private static java.util.List<String> pickedFileIds(AuthorizationResult result) {
        java.util.List<String> ids = new java.util.ArrayList<>();
        try {
            Object params = AuthorizationResult.class.getMethod("getTokenResponseParams").invoke(result);
            Object value = null;
            if (params instanceof android.os.Bundle) value = ((android.os.Bundle) params).get("picked_file_ids");
            else if (params instanceof java.util.Map) value = ((java.util.Map<?, ?>) params).get("picked_file_ids");
            if (value != null) {
                for (String id : String.valueOf(value).split(",")) {
                    if (!id.trim().isEmpty()) ids.add(id.trim());
                }
            }
        } catch (ReflectiveOperationException ignored) {
            // No picker support: nothing picked.
        }
        return ids;
    }

    /**
     * Turn a request into a file-picker request: the PICKER_OAUTH_TRIGGER resource parameter, the
     * consent prompt, and only drive.file. False if this Play services library can't do it.
     */
    @SuppressWarnings({"unchecked", "rawtypes"})
    private static boolean askForPicker(AuthorizationRequest.Builder builder) {
        try {
            Class resource = Class.forName("com.google.android.gms.auth.api.identity.AuthorizationRequest$ResourceParameter");
            Object trigger = Enum.valueOf(resource, "PICKER_OAUTH_TRIGGER");
            Object mime = Enum.valueOf(resource, "PICKER_MIMETYPES");
            Method setResource = null;
            Method setPrompt = null;
            Method optOut = null;
            for (Method m : AuthorizationRequest.Builder.class.getMethods()) {
                Class<?>[] types = m.getParameterTypes();
                if (types.length == 2 && types[0] == resource && types[1] == String.class) setResource = m;
                if (types.length == 1 && types[0].getName().endsWith("AuthorizationRequest$Prompt")) setPrompt = m;
                if (m.getName().equals("setOptOutIncludingGrantedScopes") && types.length == 1 && types[0] == boolean.class) optOut = m;
            }
            if (setResource == null) return false;
            setResource.invoke(builder, trigger, "true");
            setResource.invoke(builder, mime, "application/json");
            if (optOut != null) optOut.invoke(builder, true);
            if (setPrompt != null) {
                Class prompt = setPrompt.getParameterTypes()[0];
                setPrompt.invoke(builder, Enum.valueOf(prompt, "CONSENT"));
            }
            return true;
        } catch (ReflectiveOperationException | IllegalArgumentException e) {
            return false;
        }
    }

    @PluginMethod
    public void authorize(PluginCall call) {
        boolean interactive = Boolean.TRUE.equals(call.getBoolean("interactive", false));
        boolean pick = Boolean.TRUE.equals(call.getBoolean("pick", false));
        String stale = call.getString("clearToken");
        if (stale != null && !stale.isEmpty()) {
            client()
                .clearToken(ClearTokenRequest.builder().setToken(stale).build())
                .addOnCompleteListener(done -> request(call, interactive, pick));
        } else {
            request(call, interactive, pick);
        }
    }

    private void request(PluginCall call, boolean interactive, boolean pick) {
        AuthorizationRequest.Builder builder = AuthorizationRequest.builder()
            .setRequestedScopes(Collections.singletonList(new Scope(DRIVE_FILE)));
        if (pick && !askForPicker(builder)) {
            call.reject("Google's file picker isn't available on this phone.", "pick-unsupported");
            return;
        }
        AuthorizationRequest request = builder.build();
        client()
            .authorize(request)
            .addOnSuccessListener(result -> {
                if (!result.hasResolution()) {
                    resolveWith(call, result, pick);
                } else if (!interactive || result.getPendingIntent() == null) {
                    call.reject("Connect Google Drive again.", "consent-required");
                } else if (waiting != null) {
                    call.reject("Google sign-in is already open", "busy");
                } else {
                    waiting = call;
                    waitingForPick = pick;
                    consent.launch(new IntentSenderRequest.Builder(result.getPendingIntent().getIntentSender()).build());
                }
            })
            .addOnFailureListener(e -> call.reject("Google sign-in failed: " + e.getMessage(), "failed", e));
    }
}
