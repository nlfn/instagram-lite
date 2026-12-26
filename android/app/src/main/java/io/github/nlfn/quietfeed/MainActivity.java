package io.github.nlfn.quietfeed;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Bitmap;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.SystemClock;
import android.view.View;
import android.view.WindowInsets;
import android.webkit.CookieManager;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.Toast;

import androidx.webkit.ScriptHandler;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.Set;

/** Shows the real instagram.com with the Quiet Feed rules loaded into every page. */
public class MainActivity extends Activity {
    private static final String HOME = "https://www.instagram.com/?variant=following";
    private static final String SETTINGS_ACTION = "io.github.nlfn.quietfeed.SETTINGS";
    private static final int PICK_FILES = 1;

    // Setting names used by rules/filter.js, with the wording shown to people.
    private static final String[] OPTION_KEYS = {
        "followingFeed", "hideSuggested", "hideFeedReels", "blockReels", "blockExplore"};
    private static final String[] OPTION_LABELS = {
        "Always open the Following feed",
        "Hide ads and suggestions",
        "Hide reels in the feed, even from people I follow",
        "Block the Reels tab and reel scrolling",
        "Block Explore"};

    private static long lastPageCrash;

    private FrameLayout root;
    private WebView web;
    private SharedPreferences prefs;
    private ScriptHandler rules;
    private ValueCallback<Uri[]> pendingFiles;
    private View fullscreen;
    private Updater updater;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        prefs = getSharedPreferences("settings", MODE_PRIVATE);
        root = new FrameLayout(this);
        web = new WebView(this);
        web.setBackgroundColor(getColor(R.color.page));
        root.addView(web);
        setContentView(root);
        keepClearOfSystemBars();

        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        // Present the page as mobile Chrome so Instagram serves its normal phone site.
        settings.setUserAgentString(settings.getUserAgentString()
            .replace("; wv)", ")").replace("Version/4.0 ", ""));
        web.setWebViewClient(new PageClient());
        web.setWebChromeClient(new ChromeClient());
        loadRules();

        updater = new Updater(this, prefs);
        if (state == null || web.restoreState(state) == null) {
            Uri link = instagramLink(getIntent());
            web.loadUrl(link != null ? link.toString() : HOME);
        }
        if (state == null) {
            if (SETTINGS_ACTION.equals(getIntent().getAction())) showSettings();
            updater.checkDaily();
        }
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        Uri link = instagramLink(intent);
        if (link != null) web.loadUrl(link.toString());
        if (SETTINGS_ACTION.equals(intent.getAction())) showSettings();
    }

    /** The https Instagram address an intent carries, or null. */
    private static Uri instagramLink(Intent intent) {
        Uri uri = intent.getData();
        return Intent.ACTION_VIEW.equals(intent.getAction()) && uri != null && staysInApp(uri) ? uri : null;
    }

    private static boolean staysInApp(Uri uri) {
        String host = uri.getHost();
        if (host == null || !"https".equals(uri.getScheme())) return false;
        // l.instagram.com is the wrapper around links to other websites.
        if (host.equals("l.instagram.com")) return false;
        return host.equals("instagram.com") || host.endsWith(".instagram.com")
            // Meta sends some sign-in and security checks through these.
            || host.equals("accountscenter.meta.com") || host.equals("auth.meta.com");
    }

    private void keepClearOfSystemBars() {
        root.setOnApplyWindowInsetsListener((view, insets) -> {
            if (Build.VERSION.SDK_INT >= 30) {
                android.graphics.Insets bars = insets.getInsets(
                    WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
                view.setPadding(bars.left, bars.top, bars.right, bars.bottom);
            } else {
                view.setPadding(insets.getSystemWindowInsetLeft(), insets.getSystemWindowInsetTop(),
                    insets.getSystemWindowInsetRight(), insets.getSystemWindowInsetBottom());
            }
            return Build.VERSION.SDK_INT >= 30 ? WindowInsets.CONSUMED : insets.consumeSystemWindowInsets();
        });
    }

    // ---- Rules ----

    private String rulesScript() {
        try (InputStream in = getAssets().open("filter.js")) {
            JSONObject choices = new JSONObject();
            for (String key : OPTION_KEYS) choices.put(key, prefs.getBoolean(key, true));
            String filter = new String(readAll(in), StandardCharsets.UTF_8);
            return "if (window === top && location.hostname === 'www.instagram.com' && !window.QuietFeed) {"
                + filter + "\nQuietFeed.start(" + choices + ");}";
        } catch (IOException | JSONException e) {
            throw new IllegalStateException("The filtering rules are missing from the app", e);
        }
    }

    private static byte[] readAll(InputStream in) throws IOException {
        java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream();
        byte[] buffer = new byte[16384];
        for (int n; (n = in.read(buffer)) > 0; ) out.write(buffer, 0, n);
        return out.toByteArray();
    }

    private static boolean canPreload() {
        return WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT);
    }

    /** Registers the rules to run before Instagram's own code on every page. */
    private void loadRules() {
        if (!canPreload()) return; // PageClient adds them a little later instead
        if (rules != null) rules.remove();
        rules = WebViewCompat.addDocumentStartJavaScript(
            web, rulesScript(), Set.of("https://www.instagram.com"));
    }

    void showSettings() {
        boolean[] checked = new boolean[OPTION_KEYS.length];
        for (int i = 0; i < checked.length; i++) checked[i] = prefs.getBoolean(OPTION_KEYS[i], true);
        AlertDialog.Builder dialog = new AlertDialog.Builder(this)
            .setTitle("Quiet Feed " + BuildConfig.VERSION_NAME)
            .setMultiChoiceItems(OPTION_LABELS, checked, (d, i, on) -> checked[i] = on)
            .setNegativeButton("Cancel", null)
            .setPositiveButton("Save", (d, w) -> {
                SharedPreferences.Editor edit = prefs.edit();
                for (int i = 0; i < checked.length; i++) edit.putBoolean(OPTION_KEYS[i], checked[i]);
                edit.apply();
                loadRules();
                web.reload();
            });
        if (Updater.isEnabled()) dialog.setNeutralButton("Check for update", (d, w) -> updater.checkNow());
        dialog.show();
    }

    // ---- Page events ----

    private class PageClient extends WebViewClient {
        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            Uri uri = request.getUrl();
            if (staysInApp(uri)) return false;
            // Open other websites in the browser. Ignore "open the Instagram app" links.
            if (request.isForMainFrame() && String.valueOf(uri.getScheme()).matches("https?|mailto|tel")) {
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, uri));
                } catch (ActivityNotFoundException e) {
                    Toast.makeText(MainActivity.this, "No app can open that link", Toast.LENGTH_SHORT).show();
                }
            }
            return request.isForMainFrame();
        }

        @Override
        public void onPageStarted(WebView view, String url, Bitmap icon) {
            if (!canPreload()) view.evaluateJavascript(rulesScript(), null);
        }

        @Override
        public boolean onRenderProcessGone(WebView view, android.webkit.RenderProcessGoneDetail detail) {
            // Android reclaimed the page's memory, or the page crashed. Start again,
            // but give up if it happens twice in a row so the app never gets stuck.
            long now = SystemClock.elapsedRealtime();
            if (lastPageCrash != 0 && now - lastPageCrash < 60000) {
                Toast.makeText(MainActivity.this, "Instagram keeps crashing. Please try again later.", Toast.LENGTH_LONG).show();
                finish();
            } else {
                recreate();
            }
            lastPageCrash = now;
            return true;
        }
    }

    private class ChromeClient extends WebChromeClient {
        @Override
        public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
            if (pendingFiles != null) pendingFiles.onReceiveValue(null);
            pendingFiles = callback;
            Intent pick = params.createIntent();
            pick.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE);
            try {
                startActivityForResult(pick, PICK_FILES);
            } catch (ActivityNotFoundException e) {
                pendingFiles = null;
                return false;
            }
            return true;
        }

        @Override
        public void onShowCustomView(View view, CustomViewCallback callback) {
            fullscreen = view;
            root.addView(view);
            web.setVisibility(View.GONE);
        }

        @Override
        public void onHideCustomView() {
            root.removeView(fullscreen);
            fullscreen = null;
            web.setVisibility(View.VISIBLE);
        }
    }

    @Override
    protected void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request, result, data);
        if (request != PICK_FILES || pendingFiles == null) return;
        Uri[] files = null;
        if (result == RESULT_OK && data != null) {
            ClipData many = data.getClipData();
            if (many != null) {
                files = new Uri[many.getItemCount()];
                for (int i = 0; i < files.length; i++) files[i] = many.getItemAt(i).getUri();
            } else if (data.getData() != null) {
                files = new Uri[] {data.getData()};
            }
        }
        pendingFiles.onReceiveValue(files);
        pendingFiles = null;
    }

    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        if (fullscreen != null) web.getWebChromeClient().onHideCustomView();
        else if (web.canGoBack()) web.goBack();
        else super.onBackPressed();
    }

    @Override
    protected void onSaveInstanceState(Bundle state) {
        super.onSaveInstanceState(state);
        web.saveState(state);
    }

    @Override
    protected void onPause() {
        super.onPause();
        web.onPause(); // stops video and sound
        CookieManager.getInstance().flush(); // keeps you signed in
    }

    @Override
    protected void onResume() {
        super.onResume();
        web.onResume();
    }

    @Override
    protected void onDestroy() {
        updater.close();
        root.removeAllViews();
        web.destroy();
        super.onDestroy();
    }
}
