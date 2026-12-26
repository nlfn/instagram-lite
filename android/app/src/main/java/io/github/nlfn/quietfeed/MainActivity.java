package io.github.nlfn.quietfeed;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Bitmap;
import android.graphics.Color;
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
    static final String SITE = "https://www.instagram.com";
    private static final String HOME = SITE + "/?variant=following";
    private static final String SETTINGS_ACTION = "io.github.nlfn.quietfeed.SETTINGS";
    private static final int PICK_FILES = 1;

    // Setting names used by rules/filter.js, with the wording shown to people.
    private static final String[] OPTION_KEYS = {
        "followingFeed", "showStories", "hideSeenStories", "skipStoryAds",
        "hideSeenPosts", "hideSuggested", "hideFeedReels", "blockReels", "blockExplore"};
    private static final String[] OPTION_LABELS = {
        "Always open the Following feed",
        "Show stories above the Following feed",
        "Hide stories I've watched",
        "Skip ads between stories",
        "Hide posts I've scrolled past",
        "Hide ads and suggestions",
        "Hide reels in the feed, even from people I follow",
        "Block the Reels tab and reel scrolling",
        "Block Explore"};

    private static long lastPageCrash;

    private FrameLayout root;
    private WebView web;
    private StoriesRow stories; // null when switched off
    private SharedPreferences prefs;
    private ValueCallback<Uri[]> pendingFiles;
    private View fullscreen;
    private Updater updater;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        prefs = getSharedPreferences("settings", MODE_PRIVATE);
        root = new FrameLayout(this);
        web = newPage(false);
        root.addView(web);
        if (isOn("showStories") && isOn("followingFeed")
            && WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER) && canPreload()) {
            WebView row = newPage(true);
            stories = new StoriesRow(web, row);
            root.addView(row, stories.rowSize());
        }
        setContentView(root);
        keepClearOfSystemBars();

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

    /** A view on instagram.com with the rules loaded into every page. */
    private WebView newPage(boolean storiesView) {
        WebView page = new WebView(this);
        page.setBackgroundColor(getColor(R.color.page));
        WebSettings settings = page.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        // Present the page as mobile Chrome so Instagram serves its normal phone site.
        settings.setUserAgentString(settings.getUserAgentString()
            .replace("; wv)", ")").replace("Version/4.0 ", ""));
        page.setWebViewClient(new PageClient(storiesView));
        page.setWebChromeClient(new ChromeClient());
        // Runs before Instagram's own code. Without this feature, PageClient adds
        // the rules a little later instead.
        if (canPreload()) {
            WebViewCompat.addDocumentStartJavaScript(page, rulesScript(storiesView), Set.of(SITE));
        }
        return page;
    }

    private boolean isOn(String key) {
        return prefs.getBoolean(key, true);
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        Uri link = instagramLink(intent);
        if (link != null) {
            if (stories != null) stories.close();
            web.loadUrl(link.toString());
        }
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

    private String rulesScript(boolean storiesView) {
        try (InputStream in = getAssets().open("filter.js")) {
            JSONObject choices = new JSONObject();
            for (String key : OPTION_KEYS) choices.put(key, isOn(key));
            choices.put("storiesView", storiesView);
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

    void showSettings() {
        boolean[] checked = new boolean[OPTION_KEYS.length];
        for (int i = 0; i < checked.length; i++) checked[i] = isOn(OPTION_KEYS[i]);
        AlertDialog.Builder dialog = new AlertDialog.Builder(this)
            .setTitle("Quiet Feed " + BuildConfig.VERSION_NAME)
            .setMultiChoiceItems(OPTION_LABELS, checked, (d, i, on) -> checked[i] = on)
            .setNegativeButton("Cancel", null)
            .setPositiveButton("Save", (d, w) -> {
                SharedPreferences.Editor edit = prefs.edit();
                for (int i = 0; i < checked.length; i++) edit.putBoolean(OPTION_KEYS[i], checked[i]);
                edit.apply();
                recreate(); // reopens the current page with the new choices
            });
        if (Updater.isEnabled()) dialog.setNeutralButton("Check for update", (d, w) -> updater.checkNow());
        dialog.show();
    }

    // ---- Page events ----

    private class PageClient extends WebViewClient {
        private final boolean storiesView;

        PageClient(boolean storiesView) {
            this.storiesView = storiesView;
        }

        @Override
        public void doUpdateVisitedHistory(WebView view, String url, boolean isReload) {
            if (storiesView) stories.onAddress(Uri.parse(url));
        }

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
            if (!canPreload()) view.evaluateJavascript(rulesScript(storiesView), null);
            if (!storiesView && stories != null) stories.onFeedLoading();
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
            view.setBackgroundColor(Color.BLACK);
            root.addView(view);
        }

        @Override
        public void onHideCustomView() {
            root.removeView(fullscreen);
            fullscreen = null;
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
        else if (stories != null && stories.isOpen()) stories.goBack();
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
        if (stories != null) stories.view.onPause();
        CookieManager.getInstance().flush(); // keeps you signed in
    }

    @Override
    protected void onResume() {
        super.onResume();
        web.onResume();
        if (stories != null) stories.view.onResume();
    }

    @Override
    protected void onDestroy() {
        updater.close();
        root.removeAllViews();
        web.destroy();
        if (stories != null) stories.view.destroy();
        super.onDestroy();
    }
}
