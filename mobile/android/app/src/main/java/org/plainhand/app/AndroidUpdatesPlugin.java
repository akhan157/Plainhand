package org.plainhand.app;

import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.net.Uri;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import javax.net.ssl.HttpsURLConnection;

@CapacitorPlugin(name = "AndroidUpdates")
public class AndroidUpdatesPlugin extends Plugin {
    private static final String API = "https://api.github.com/repos/akhan157/Plainhand/releases?per_page=20";
    private static final String RELEASES = "https://github.com/akhan157/Plainhand/releases/tag/";
    private static final Pattern TAG = Pattern.compile("v(0|[1-9][0-9]{0,2})\\.(0|[1-9][0-9]?)\\.(0|[1-9][0-9]?)");
    private static final int MAX_RESPONSE_BYTES = 512 * 1024;
    private final AtomicBoolean checking = new AtomicBoolean();
    private volatile String availableTag;

    @PluginMethod
    public void check(PluginCall call) {
        JSObject result = new JSObject();
        result.put("installedVersion", BuildConfig.VERSION_NAME);
        if (BuildConfig.DEBUG) {
            result.put("status", "debug");
            call.resolve(result);
            return;
        }
        if (!checking.compareAndSet(false, true)) {
            call.reject("An update check is already running.");
            return;
        }
        new Thread(() -> {
            try {
                availableTag = null;
                String tag = newestApk(readReleases());
                if (tag == null) {
                    result.put("status", "no-release");
                } else if (versionCode(tag) > BuildConfig.VERSION_CODE) {
                    availableTag = tag;
                    result.put("status", "available");
                    result.put("version", tag.substring(1));
                } else {
                    result.put("status", "current");
                }
                call.resolve(result);
            } catch (Exception error) {
                call.reject("Could not check GitHub for an update. Try again later.");
            } finally {
                checking.set(false);
            }
        }, "plainhand-update-check").start();
    }

    @PluginMethod
    public void openRelease(PluginCall call) {
        String tag = availableTag;
        if (tag == null || BuildConfig.DEBUG) {
            call.reject("Check for an available update first.");
            return;
        }
        getActivity().runOnUiThread(() -> {
            try {
                getActivity().startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(RELEASES + tag)));
                call.resolve();
            } catch (ActivityNotFoundException error) {
                call.reject("No browser could open the GitHub release.");
            }
        });
    }

    private static JSONArray readReleases() throws Exception {
        HttpsURLConnection conn = (HttpsURLConnection) new URL(API).openConnection();
        try {
            conn.setConnectTimeout(5000);
            conn.setReadTimeout(5000);
            conn.setInstanceFollowRedirects(false);
            conn.setRequestProperty("Accept", "application/vnd.github+json");
            conn.setRequestProperty("User-Agent", "Plainhand-Android");
            if (conn.getResponseCode() != 200) throw new IllegalStateException("GitHub returned an error");
            try (InputStream input = conn.getInputStream(); ByteArrayOutputStream data = new ByteArrayOutputStream()) {
                byte[] buffer = new byte[8192];
                for (int count; (count = input.read(buffer)) != -1; ) {
                    if (data.size() + count > MAX_RESPONSE_BYTES) throw new IllegalStateException("GitHub response is too large");
                    data.write(buffer, 0, count);
                }
                return new JSONArray(data.toString(StandardCharsets.UTF_8.name()));
            }
        } finally {
            conn.disconnect();
        }
    }

    static String newestApk(JSONArray releases) {
        String newest = null;
        for (int i = 0; i < releases.length(); i++) {
            JSONObject release = releases.optJSONObject(i);
            if (release == null || release.optBoolean("draft") || release.optBoolean("prerelease")) continue;
            String tag = release.optString("tag_name");
            if (versionCode(tag) <= versionCode(newest)) continue;
            JSONArray assets = release.optJSONArray("assets");
            if (assets == null) continue;
            String filename = "Plainhand-" + tag.substring(1) + ".apk";
            for (int j = 0; j < assets.length(); j++) {
                JSONObject asset = assets.optJSONObject(j);
                if (asset != null && filename.equals(asset.optString("name")) && "uploaded".equals(asset.optString("state"))) {
                    newest = tag;
                    break;
                }
            }
        }
        return newest;
    }

    static int versionCode(String tag) {
        if (tag == null) return 0;
        Matcher match = TAG.matcher(tag);
        if (!match.matches()) return 0;
        return Integer.parseInt(match.group(1)) * 10000 + Integer.parseInt(match.group(2)) * 100 + Integer.parseInt(match.group(3));
    }
}
