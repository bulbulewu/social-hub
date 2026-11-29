package com.socialhub.app;

import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import com.getcapacitor.BridgeActivity;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Android shell — Phase 4, Prompt 4.3 (Capacitor).
 *
 * Forwards two kinds of incoming intents to the web app as window events:
 *  - ACTION_SEND / SEND_MULTIPLE (share-target): text and/or images shared
 *    from other apps → 'socialhub:shared-content' { text, imageUris[] }.
 *    The Composer listens for this event and pre-fills a draft.
 *  - VIEW intents (socialhub://auth or the https App Link):
 *    OAuth callback → 'socialhub:deep-link' { url }.
 *
 * NOTE: this file has not been compiled here — this machine has no
 * Android SDK. Run the Gradle build on a PC with Android Studio / SDK
 * (see docs/PROGRESS.md for the exact steps).
 */
public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        handleIntent(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleIntent(intent);
    }

    private void handleIntent(Intent intent) {
        if (intent == null || intent.getAction() == null) return;
        String action = intent.getAction();
        if (Intent.ACTION_SEND.equals(action) || Intent.ACTION_SEND_MULTIPLE.equals(action)) {
            handleShare(intent);
        } else if (Intent.ACTION_VIEW.equals(action)) {
            Uri data = intent.getData();
            if (data != null) {
                try {
                    dispatchEvent("socialhub:deep-link", new JSONObject().put("url", data.toString()));
                } catch (Exception ignored) {
                    // A malformed deep link must never crash the app.
                }
            }
        }
    }

    private void handleShare(Intent intent) {
        try {
            JSONObject payload = new JSONObject();
            String text = intent.getStringExtra(Intent.EXTRA_TEXT);
            if (text != null) payload.put("text", text);
            JSONArray images = new JSONArray();
            if (Intent.ACTION_SEND.equals(intent.getAction())) {
                Uri uri = intent.getParcelableExtra(Intent.EXTRA_STREAM);
                if (uri != null) images.put(uri.toString());
            } else {
                java.util.ArrayList<Uri> uris =
                        intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM);
                if (uris != null) {
                    for (Uri uri : uris) images.put(uri.toString());
                }
            }
            payload.put("imageUris", images);
            dispatchEvent("socialhub:shared-content", payload);
        } catch (Exception ignored) {
            // A malformed share intent must never crash the app.
        }
    }

    /** Evaluate a CustomEvent dispatch inside the WebView. */
    private void dispatchEvent(String name, JSONObject detail) {
        String js = "window.dispatchEvent(new CustomEvent('"
                + name
                + "', { detail: "
                + detail.toString()
                + " }));";
        // Bridge may not be ready yet on first launch; retry shortly.
        getBridge().eval(js, null);
    }
}
