package io.github.nlfn.quietfeed;

import android.app.Activity;
import android.app.AlertDialog;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.SharedPreferences;
import android.content.pm.PackageInstaller;
import android.os.Build;
import android.widget.Toast;

import androidx.core.content.ContextCompat;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Looks for a newer release on GitHub and installs it over this one.
 * Releases are tagged v1, v2, v3 and so on, matching the build number, with one
 * APK attached. Android refuses an update that is not signed with the same key.
 */
class Updater {
    private static final String INSTALL_RESULT = "io.github.nlfn.quietfeed.INSTALL_RESULT";
    private static final long DAY = 24 * 60 * 60 * 1000L;

    private final Activity activity;
    private final SharedPreferences prefs;
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private final BroadcastReceiver installResult = new BroadcastReceiver() {
        @Override
        @SuppressWarnings("deprecation")
        public void onReceive(Context context, Intent intent) {
            int status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE);
            if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
                activity.startActivity((Intent) intent.getParcelableExtra(Intent.EXTRA_INTENT));
            } else if (status != PackageInstaller.STATUS_SUCCESS && status != PackageInstaller.STATUS_FAILURE_ABORTED) {
                say("Update failed: " + intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE));
            }
        }
    };

    Updater(Activity activity, SharedPreferences prefs) {
        this.activity = activity;
        this.prefs = prefs;
        ContextCompat.registerReceiver(activity, installResult,
            new IntentFilter(INSTALL_RESULT), ContextCompat.RECEIVER_NOT_EXPORTED);
    }

    static boolean isEnabled() {
        return !BuildConfig.UPDATE_REPO.isEmpty();
    }

    void close() {
        activity.unregisterReceiver(installResult);
        worker.shutdownNow();
    }

    void checkDaily() {
        if (isEnabled() && System.currentTimeMillis() - prefs.getLong("lastUpdateCheck", 0) > DAY) check(false);
    }

    void checkNow() {
        check(true);
    }

    private void check(boolean asked) {
        worker.execute(() -> {
            try {
                JSONObject release = latestRelease();
                prefs.edit().putLong("lastUpdateCheck", System.currentTimeMillis()).apply();
                String url = release == null ? null : apkUrl(release);
                if (url != null && buildNumber(release) > BuildConfig.VERSION_CODE) offer(url, release.optString("body"));
                else if (asked) say("You have the latest version");
            } catch (Exception e) {
                if (asked) say("Could not check for updates");
            }
        });
    }

    private static JSONObject latestRelease() throws Exception {
        HttpURLConnection http = (HttpURLConnection) new URL(
            "https://api.github.com/repos/" + BuildConfig.UPDATE_REPO + "/releases/latest").openConnection();
        http.setConnectTimeout(15000);
        http.setReadTimeout(15000);
        try {
            if (http.getResponseCode() == 404) return null; // nothing released yet
            try (InputStream in = http.getInputStream()) {
                java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream();
                copy(in, out);
                return new JSONObject(new String(out.toByteArray(), StandardCharsets.UTF_8));
            }
        } finally {
            http.disconnect();
        }
    }

    private static int buildNumber(JSONObject release) {
        String tag = release.optString("tag_name");
        return tag.matches("v\\d{1,9}") ? Integer.parseInt(tag.substring(1)) : 0;
    }

    private static String apkUrl(JSONObject release) throws Exception {
        JSONArray assets = release.getJSONArray("assets");
        for (int i = 0; i < assets.length(); i++) {
            if (assets.getJSONObject(i).getString("name").endsWith(".apk")) {
                return assets.getJSONObject(i).getString("browser_download_url");
            }
        }
        return null;
    }

    private void offer(String url, String notes) {
        activity.runOnUiThread(() -> {
            if (activity.isFinishing() || activity.isDestroyed()) return;
            new AlertDialog.Builder(activity)
                .setTitle("Update available")
                .setMessage(notes)
                .setNegativeButton("Later", null)
                .setPositiveButton("Update", (d, w) -> {
                    say("Downloading update");
                    worker.execute(() -> install(url));
                })
                .show();
        });
    }

    private void install(String url) {
        PackageInstaller installer = activity.getPackageManager().getPackageInstaller();
        PackageInstaller.SessionParams params =
            new PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL);
        params.setAppPackageName(activity.getPackageName());
        if (Build.VERSION.SDK_INT >= 31) {
            params.setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED);
        }
        try {
            int id = installer.createSession(params);
            try (PackageInstaller.Session session = installer.openSession(id)) {
                try (InputStream in = new URL(url).openStream();
                     OutputStream out = session.openWrite("update.apk", 0, -1)) {
                    copy(in, out);
                    session.fsync(out);
                } catch (IOException e) {
                    session.abandon();
                    throw e;
                }
                int flags = PendingIntent.FLAG_UPDATE_CURRENT
                    | (Build.VERSION.SDK_INT >= 31 ? PendingIntent.FLAG_MUTABLE : 0);
                Intent result = new Intent(INSTALL_RESULT).setPackage(activity.getPackageName());
                session.commit(PendingIntent.getBroadcast(activity, id, result, flags).getIntentSender());
            }
        } catch (IOException e) {
            say("Update failed. Check your connection and try again.");
        }
    }

    private static void copy(InputStream in, OutputStream out) throws IOException {
        byte[] buffer = new byte[65536];
        for (int n; (n = in.read(buffer)) > 0; ) out.write(buffer, 0, n);
    }

    private void say(String message) {
        activity.runOnUiThread(() -> Toast.makeText(activity, message, Toast.LENGTH_LONG).show());
    }
}
