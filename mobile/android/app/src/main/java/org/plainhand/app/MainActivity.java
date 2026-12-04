package org.plainhand.app;

import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;

import com.getcapacitor.BridgeActivity;

import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * The hosted Plainhand app in a WebView, plus the in-app application browser.
 *
 * Share → Plainhand from LinkedIn, Indeed, Chrome or a message opens the same
 * "Add a job" dialog the installed web app's share target opens
 * (/?share_url=…&share_title=…&share_text=…). Nothing is saved until the
 * candidate confirms it there.
 */
public class MainActivity extends BridgeActivity {
    private static final Pattern URL = Pattern.compile("https?://[^\\s<>\"]+", Pattern.CASE_INSENSITIVE);

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(ApplicationBrowserPlugin.class);
        registerPlugin(AndroidUpdatesPlugin.class);
        super.onCreate(savedInstanceState);
        openIntent(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        openIntent(intent);
    }

    private void openIntent(Intent intent) {
        if (getBridge() == null || intent == null) return;
        String target = Intent.ACTION_VIEW.equals(intent.getAction())
            ? HostedSignIn.callback(intent.getDataString(), getBridge().getServerUrl())
            : shareTarget(intent, getBridge().getServerUrl());
        if (target != null) getBridge().getWebView().post(() -> getBridge().getWebView().loadUrl(target));
    }

    /** The hosted address for a shared link, or null when the intent is not a text share. */
    static String shareTarget(Intent intent, String server) {
        if (intent == null || server == null || !Intent.ACTION_SEND.equals(intent.getAction())) return null;
        if (intent.getType() == null || !intent.getType().startsWith("text/")) return null;
        String text = intent.getStringExtra(Intent.EXTRA_TEXT);
        String subject = intent.getStringExtra(Intent.EXTRA_SUBJECT);
        if (text == null) return null;
        Matcher match = URL.matcher(text);
        String link = match.find() ? match.group() : null;
        if (link == null) return null;
        Uri.Builder builder = Uri.parse(server).buildUpon().path("/")
            .appendQueryParameter("share_url", link)
            .appendQueryParameter("share_text", text.length() > 2000 ? text.substring(0, 2000) : text);
        if (subject != null) builder.appendQueryParameter("share_title", subject.length() > 300 ? subject.substring(0, 300) : subject);
        return builder.build().toString();
    }
}
