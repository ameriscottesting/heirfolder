package io.github.ameriscottesting.kinfolio;

import android.os.Bundle;
import android.view.WindowManager;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        // HeirFolder's own native code: Google sign-in for Drive sync.
        registerPlugin(GoogleDrivePlugin.class);
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
        // HeirFolder shows account details and balances: no screenshots, no screen recording, and a
        // blank preview in the recent-apps list.
        getWindow().setFlags(WindowManager.LayoutParams.FLAG_SECURE, WindowManager.LayoutParams.FLAG_SECURE);
    }
}
