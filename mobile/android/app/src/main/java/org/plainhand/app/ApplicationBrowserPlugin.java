package org.plainhand.app;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.Intent;
import android.graphics.Color;
import android.graphics.Typeface;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.TextView;

import androidx.activity.OnBackPressedCallback;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;

/**
 * The in-app application browser.
 *
 * A second, plain WebView laid over the Plainhand app. It loads the employer's
 * application page and runs the same page helper as the browser extension
 * (extension/content/fill.js plus its vendor bundle, copied into the APK's assets):
 * read the form, fill approved answers, read a posting. The page never gets a
 * JavaScript interface, the Capacitor bridge or file access; results come back by
 * polling a random page global.
 *
 * It never submits. fill.js refuses any click the shared submit guard calls a
 * submit control, and this class has no method that clicks anything. The
 * candidate taps the employer's Submit button themselves in this view.
 */
@CapacitorPlugin(name = "ApplicationBrowser")
public class ApplicationBrowserPlugin extends Plugin {
    private static final String ASSET_VENDOR = "public/plainhand-fill/plainhand-vendor.js";
    private static final String ASSET_FILL = "public/plainhand-fill/fill.js";
    private static final long POLL_MS = 150;
    private static final SecureRandom RANDOM = new SecureRandom();

    private FrameLayout overlay;
    private WebView page;
    private TextView titleView;
    private TextView statusView;
    private ProgressBar progress;
    private Button fillButton;
    private OnBackPressedCallback backCallback;
    private ValueCallback<Uri[]> pendingChooser;
    private String helperSource;
    private ActivityResultLauncher<Intent> chooserLauncher;
    private final Handler main = new Handler(Looper.getMainLooper());

    @Override
    public void load() {
        // Registered while the activity is being created, as the result API requires.
        chooserLauncher = getActivity().registerForActivityResult(new ActivityResultContracts.StartActivityForResult(), result -> {
            if (pendingChooser == null) return;
            pendingChooser.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(result.getResultCode(), result.getData()));
            pendingChooser = null;
        });
    }

    // ── public methods ───────────────────────────────────────────────────────

    @PluginMethod
    public void open(PluginCall call) {
        String url = secure(call.getString("url", ""));
        if (!isWeb(url)) { call.reject("Only web application links can be opened."); return; }
        String title = call.getString("title", "");
        main.post(() -> {
            try {
                ensureOverlay();
                titleView.setText(title.isEmpty() ? hostOf(url) : title);
                setStatus("Loading " + hostOf(url) + "…", true);
                fillButton.setEnabled(false);
                page.loadUrl(url);
                overlay.setVisibility(View.VISIBLE);
                backCallback.setEnabled(true);
                call.resolve();
            } catch (Exception error) {
                call.reject("The application browser could not open: " + error.getMessage());
            }
        });
    }

    @PluginMethod
    public void navigate(PluginCall call) {
        String url = secure(call.getString("url", ""));
        if (!isWeb(url)) { call.reject("Only web links can be opened."); return; }
        main.post(() -> {
            if (page == null) { call.reject("The application browser is not open."); return; }
            page.loadUrl(url);
            call.resolve();
        });
    }

    @PluginMethod
    public void close(PluginCall call) {
        main.post(() -> { hide(); call.resolve(); });
    }

    @PluginMethod
    public void setStatus(PluginCall call) {
        String text = call.getString("text", "");
        boolean busy = Boolean.TRUE.equals(call.getBoolean("busy", false));
        main.post(() -> { setStatus(text, busy); if (fillButton != null) fillButton.setEnabled(!busy); call.resolve(); });
    }

    /** The form on the page: { url, title, top, fields, frames } from fill.js read(). */
    @PluginMethod
    public void read(PluginCall call) {
        runHelper(call, "globalThis.__plainhand.read()", 20000);
    }

    /** request: { fields, answers, identity, files } exactly as the extension sends it. */
    @PluginMethod
    public void fill(PluginCall call) {
        JSObject request = call.getObject("request");
        if (request == null) { call.reject("Nothing to fill."); return; }
        runHelper(call, "globalThis.__plainhand.fill(" + request.toString() + ")", 120000);
    }

    /** The posting's company, title, url and description, for "Save this job". */
    @PluginMethod
    public void posting(PluginCall call) {
        runHelper(call, "globalThis.__plainhand.posting()", 15000);
    }

    // ── helper injection and result polling ──────────────────────────────────

    private void runHelper(PluginCall call, String expression, long timeoutMs) {
        main.post(() -> {
            if (page == null || overlay == null || overlay.getVisibility() != View.VISIBLE) { call.reject("Open the application first."); return; }
            String source;
            try { source = helper(); } catch (Exception error) { call.reject("The page helper is missing from this build."); return; }
            String key = "__plainhand_result_" + Long.toHexString(RANDOM.nextLong()) + Long.toHexString(RANDOM.nextLong());
            String script = source + "\n;(function(){var k=" + JSONObject.quote(key) + ";window[k]=null;"
                + "Promise.resolve().then(function(){return " + expression + ";})"
                + ".then(function(v){window[k]=JSON.stringify({ok:true,value:v});},"
                + "function(e){window[k]=JSON.stringify({ok:false,error:String(e&&e.message||e)});});})();";
            page.evaluateJavascript(script, ignored -> poll(call, key, System.currentTimeMillis() + timeoutMs));
        });
    }

    private void poll(PluginCall call, String key, long deadline) {
        if (page == null) { call.reject("The application browser was closed."); return; }
        String read = "(function(){var k=" + JSONObject.quote(key) + ";var v=window[k];if(v){delete window[k];}return v||null;})()";
        page.evaluateJavascript(read, raw -> {
            try {
                if (raw != null && !"null".equals(raw)) {
                    // evaluateJavascript returns the string JSON-encoded once more.
                    String json = new org.json.JSONArray("[" + raw + "]").getString(0);
                    JSObject envelope = new JSObject(json);
                    if (envelope.getBoolean("ok")) {
                        JSObject result = new JSObject();
                        Object value = envelope.opt("value");
                        result.put("value", value == null ? JSONObject.NULL : value);
                        call.resolve(result);
                    } else {
                        call.reject(envelope.getString("error", "The page helper failed."));
                    }
                    return;
                }
            } catch (Exception error) {
                call.reject("The page returned an unreadable result.");
                return;
            }
            if (System.currentTimeMillis() > deadline) { call.reject("The page took too long to answer."); return; }
            main.postDelayed(() -> poll(call, key, deadline), POLL_MS);
        });
    }

    private String helper() throws Exception {
        if (helperSource == null) helperSource = asset(ASSET_VENDOR) + "\n;\n" + asset(ASSET_FILL);
        return helperSource;
    }

    private String asset(String name) throws Exception {
        try (InputStream in = getContext().getAssets().open(name); ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            byte[] buffer = new byte[16384];
            int n;
            while ((n = in.read(buffer)) > 0) out.write(buffer, 0, n);
            return out.toString(StandardCharsets.UTF_8.name());
        }
    }

    // ── the overlay ──────────────────────────────────────────────────────────

    @SuppressLint("SetJavaScriptEnabled")
    private void ensureOverlay() {
        if (overlay != null) return;
        Activity activity = getActivity();
        ViewGroup root = activity.findViewById(android.R.id.content);

        overlay = new FrameLayout(activity);
        overlay.setBackgroundColor(Color.parseColor("#f5f6f1"));
        overlay.setClickable(true);
        LinearLayout column = new LinearLayout(activity);
        column.setOrientation(LinearLayout.VERTICAL);
        overlay.addView(column, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        LinearLayout bar = new LinearLayout(activity);
        bar.setOrientation(LinearLayout.HORIZONTAL);
        bar.setGravity(Gravity.CENTER_VERTICAL);
        bar.setBackgroundColor(Color.parseColor("#173d30"));
        bar.setPadding(dp(8), dp(6), dp(8), dp(6));
        Button done = barButton("Done", false);
        done.setContentDescription("Close the application and go back to Plainhand");
        done.setOnClickListener(v -> hide());
        titleView = new TextView(activity);
        titleView.setTextColor(Color.WHITE);
        titleView.setTypeface(Typeface.DEFAULT_BOLD);
        titleView.setSingleLine(true);
        titleView.setTextSize(TypedValue.COMPLEX_UNIT_SP, 16);
        titleView.setPadding(dp(8), 0, dp(8), 0);
        fillButton = barButton("Fill", true);
        fillButton.setContentDescription("Fill this form with your approved answers");
        fillButton.setOnClickListener(v -> {
            JSObject data = new JSObject();
            data.put("url", page == null ? "" : page.getUrl());
            notifyListeners("fillRequested", data);
        });
        bar.addView(done);
        bar.addView(titleView, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        bar.addView(fillButton);
        column.addView(bar);

        LinearLayout statusRow = new LinearLayout(activity);
        statusRow.setOrientation(LinearLayout.HORIZONTAL);
        statusRow.setGravity(Gravity.CENTER_VERTICAL);
        statusRow.setBackgroundColor(Color.parseColor("#e7ece4"));
        statusRow.setPadding(dp(12), dp(6), dp(12), dp(6));
        progress = new ProgressBar(activity, null, android.R.attr.progressBarStyleSmall);
        statusView = new TextView(activity);
        statusView.setTextColor(Color.parseColor("#173d30"));
        statusView.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
        statusView.setPadding(dp(8), 0, 0, 0);
        statusView.setOnClickListener(v -> notifyListeners("statusTapped", new JSObject()));
        statusRow.addView(progress, new LinearLayout.LayoutParams(dp(18), dp(18)));
        statusRow.addView(statusView, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        column.addView(statusRow);

        page = new WebView(activity);
        WebSettings settings = page.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setSupportMultipleWindows(false);
        settings.setJavaScriptCanOpenWindowsAutomatically(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setSafeBrowsingEnabled(true);
        settings.setMediaPlaybackRequiresUserGesture(true);
        page.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                // Application pages stay in this view; other schemes (intent:, file:, mailto:) never run.
                String target = request.getUrl().toString();
                if (isWeb(target)) return false;
                String upgraded = secure(target);
                if (isWeb(upgraded)) view.loadUrl(upgraded);
                return true;
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                if (overlay == null) return;
                setStatus("Tap Fill when the application form is showing. You submit.", false);
                fillButton.setEnabled(true);
                JSObject data = new JSObject();
                data.put("url", url);
                notifyListeners("pageLoaded", data);
            }
        });
        page.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                // The candidate's own pick, for a file Plainhand did not attach.
                if (pendingChooser != null) pendingChooser.onReceiveValue(null);
                pendingChooser = callback;
                try {
                    chooserLauncher.launch(params.createIntent());
                } catch (Exception error) {
                    pendingChooser = null;
                    return false;
                }
                return true;
            }
        });
        column.addView(page, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));

        ViewCompat.setOnApplyWindowInsetsListener(overlay, (view, insets) -> {
            Insets bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.ime());
            view.setPadding(bars.left, bars.top, bars.right, bars.bottom);
            return WindowInsetsCompat.CONSUMED;
        });

        overlay.setVisibility(View.GONE);
        root.addView(overlay, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        ViewCompat.requestApplyInsets(overlay);

        backCallback = new OnBackPressedCallback(false) {
            @Override
            public void handleOnBackPressed() {
                if (page != null && page.canGoBack()) page.goBack(); else hide();
            }
        };
        getActivity().getOnBackPressedDispatcher().addCallback(getActivity(), backCallback);
    }

    private void hide() {
        if (overlay == null || overlay.getVisibility() != View.VISIBLE) return;
        String url = page == null ? "" : page.getUrl();
        overlay.setVisibility(View.GONE);
        backCallback.setEnabled(false);
        if (page != null) page.loadUrl("about:blank");
        JSObject data = new JSObject();
        data.put("url", url == null ? "" : url);
        notifyListeners("closed", data);
    }

    private void setStatus(String text, boolean busy) {
        if (statusView == null) return;
        statusView.setText(text);
        progress.setVisibility(busy ? View.VISIBLE : View.GONE);
    }

    private Button barButton(String label, boolean primary) {
        Button button = new Button(getActivity());
        button.setText(label);
        button.setAllCaps(false);
        button.setMinHeight(dp(44));
        button.setMinimumHeight(dp(44));
        button.setTextColor(primary ? Color.parseColor("#173d30") : Color.WHITE);
        button.setBackgroundColor(primary ? Color.parseColor("#cfe8c4") : Color.TRANSPARENT);
        return button;
    }

    private int dp(int value) {
        return Math.round(TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, value, getContext().getResources().getDisplayMetrics()));
    }

    // Debug builds only: the emulator's host loopback, for the end-to-end test fixture.
    private static final String DEBUG_HOST = "http://10.0.2.2:";

    private static boolean debugFixture(String url) {
        return BuildConfig.DEBUG && url != null && url.startsWith(DEBUG_HOST);
    }

    // The app allows no cleartext traffic, so a plain http link is tried over https.
    private static String secure(String url) {
        if (debugFixture(url)) return url;
        if (url != null && url.regionMatches(true, 0, "http://", 0, 7)) return "https://" + url.substring(7);
        return url;
    }

    private static boolean isWeb(String url) {
        return url != null && (url.regionMatches(true, 0, "https://", 0, 8) || debugFixture(url));
    }

    private static String hostOf(String url) {
        try { String host = Uri.parse(url).getHost(); return host == null ? url : host.replaceFirst("^www\\.", ""); } catch (Exception e) { return url; }
    }
}
