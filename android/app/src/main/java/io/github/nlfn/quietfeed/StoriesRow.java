package io.github.nlfn.quietfeed;

import android.graphics.Rect;
import android.net.Uri;
import android.os.SystemClock;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewConfiguration;
import android.view.ViewGroup.LayoutParams;
import android.webkit.WebView;
import android.widget.FrameLayout;

import androidx.webkit.WebViewCompat;

import org.json.JSONException;
import org.json.JSONObject;

import java.util.Set;

/**
 * The stories row at the top of the feed.
 *
 * Instagram's Following feed has no stories, but its normal home page does. This
 * keeps that page open in a second view, which rules/filter.js cuts down to the
 * stories row. The row sits over a gap that the rules leave above the first post,
 * and moves with the feed as you scroll. Opening a story fills the screen.
 */
class StoriesRow {
    private static final String PAGE = MainActivity.SITE + "/";
    private static final long REFRESH_AFTER = 5 * 60 * 1000L;
    private static final long PAUSE = 20 * 1000L; // never reload more often than this

    final WebView view;
    private final WebView feed;
    private final float density;
    private final int touchSlop;

    // Measurements from the two pages, in page pixels.
    private double rowHeight; // 0 until the row has loaded
    private double gapTop = -1; // -1 while the feed is not on screen
    private double gapHeight;
    private double barBottom; // lower edge of Instagram's fixed top bar

    private boolean open; // a story fills the screen
    private long loadedAt;
    private boolean feedRefreshed; // so refresh the stories too

    StoriesRow(WebView feed, WebView view) {
        this.feed = feed;
        this.view = view;
        density = view.getResources().getDisplayMetrics().density;
        touchSlop = ViewConfiguration.get(view.getContext()).getScaledTouchSlop();
        listen(feed);
        listen(view);
        view.setVerticalScrollBarEnabled(false);
        view.setOnTouchListener(new ScrollThrough());
        feed.setOnScrollChangeListener((v, x, y, oldX, oldY) -> place());
        place();
    }

    /** The size before the row's real height is known. */
    FrameLayout.LayoutParams rowSize() {
        int height = rowHeight > 0 ? pixels(rowHeight) : pixels(140);
        return new FrameLayout.LayoutParams(LayoutParams.MATCH_PARENT, height);
    }

    boolean isOpen() {
        return open;
    }

    private int pixels(double pagePixels) {
        return (int) Math.round(pagePixels * density);
    }

    // ---- Messages from rules/filter.js ----

    private void listen(WebView page) {
        WebViewCompat.addWebMessageListener(page, "quietFeedApp", Set.of(MainActivity.SITE),
            (sender, message, origin, isMainFrame, reply) -> {
                if (!isMainFrame) return;
                try {
                    onFacts(sender, new JSONObject(String.valueOf(message.getData())));
                } catch (JSONException e) {
                    // Not one of our messages.
                }
            });
    }

    private void onFacts(WebView sender, JSONObject facts) {
        if (sender == view) {
            rowHeight = facts.optDouble("storiesHeight", 0);
            if (!open) view.setLayoutParams(rowSize());
        } else {
            gapTop = facts.optDouble("gapTop", -1);
            gapHeight = facts.optDouble("gap", 0);
            barBottom = facts.optDouble("barBottom", 0);
        }
        if (gapTop >= 0) {
            loadIfNeeded();
            if (gapHeight != rowHeight) {
                feed.evaluateJavascript("window.QuietFeed?.page?.setStoriesHeight(" + rowHeight + ")", null);
            }
        }
        place();
    }

    /** Called once the feed shows posts, so only after you are logged in. */
    private void loadIfNeeded() {
        if (open) return;
        long age = SystemClock.elapsedRealtime() - loadedAt;
        boolean wanted = feedRefreshed || rowHeight == 0 || age > REFRESH_AFTER;
        if (loadedAt == 0 || (wanted && age > PAUSE)) {
            feedRefreshed = false;
            loadedAt = SystemClock.elapsedRealtime();
            view.loadUrl(PAGE);
        }
    }

    void onFeedLoading() {
        feedRefreshed = true;
        gapTop = -1;
        place();
    }

    // ---- Opening and closing a story ----

    void onAddress(Uri address) {
        String path = String.valueOf(address.getPath());
        if (path.startsWith("/stories/")) {
            setOpen(true);
        } else if (path.isEmpty() || path.equals("/")) {
            setOpen(false);
        } else if (!path.startsWith("/accounts/") && !path.startsWith("/challenge/")) {
            // Something else, such as a profile tapped in a story: show it in the main view.
            feed.loadUrl(address.toString());
            close();
        }
    }

    void goBack() {
        if (view.canGoBack()) view.goBack();
        else close();
    }

    /** Goes back to the row from wherever the stories view is. */
    void close() {
        if (open) view.loadUrl(PAGE);
        setOpen(false);
    }

    private void setOpen(boolean nowOpen) {
        if (open == nowOpen) return;
        open = nowOpen;
        view.setLayoutParams(open
            ? new FrameLayout.LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT)
            : rowSize());
        // Hiding the feed also pauses any video in it.
        feed.setVisibility(open ? View.INVISIBLE : View.VISIBLE);
        (open ? view : feed).requestFocus();
        place();
    }

    /** Lines the row up with the gap in the feed, and tucks it under Instagram's top bar. */
    private void place() {
        if (open) {
            view.setTranslationY(0);
            view.setClipBounds(null);
            return;
        }
        int height = rowSize().height;
        boolean ready = rowHeight > 0 && gapTop >= 0 && gapHeight == rowHeight;
        // When there is nothing to show, park the row above the screen.
        int top = ready ? pixels(gapTop) - feed.getScrollY() : -2 * height;
        int hidden = Math.min(height, Math.max(0, pixels(barBottom) - top));
        view.setTranslationY(top);
        view.setClipBounds(new Rect(0, hidden, feed.getWidth(), height));
    }

    /** Lets an up or down swipe that starts on the row scroll the feed behind it. */
    private class ScrollThrough implements View.OnTouchListener {
        private MotionEvent start;
        private boolean decided;
        private boolean passing;

        @Override
        public boolean onTouch(View v, MotionEvent event) {
            if (open) return false;
            switch (event.getActionMasked()) {
                case MotionEvent.ACTION_DOWN:
                    if (start != null) start.recycle();
                    start = MotionEvent.obtain(event);
                    decided = passing = false;
                    return false;
                case MotionEvent.ACTION_MOVE:
                    if (!decided && start != null) {
                        float across = Math.abs(event.getRawX() - start.getRawX());
                        float along = Math.abs(event.getRawY() - start.getRawY());
                        decided = Math.max(across, along) > touchSlop;
                        passing = decided && along > across;
                        if (passing) {
                            MotionEvent cancel = MotionEvent.obtain(event);
                            cancel.setAction(MotionEvent.ACTION_CANCEL);
                            view.onTouchEvent(cancel);
                            cancel.recycle();
                            passToFeed(start);
                        }
                    }
                    break;
                default:
                    break;
            }
            if (passing) passToFeed(event);
            return passing;
        }

        private void passToFeed(MotionEvent event) {
            MotionEvent copy = MotionEvent.obtain(event);
            // The row moves while you drag, so use where the finger is on the screen.
            int[] origin = new int[2];
            feed.getLocationOnScreen(origin);
            copy.setLocation(event.getRawX() - origin[0], event.getRawY() - origin[1]);
            feed.dispatchTouchEvent(copy);
            copy.recycle();
        }
    }
}
