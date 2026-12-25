package com.equyvo.watch;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.graphics.Color;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.Bundle;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Date;
import java.util.List;
import java.util.Locale;

/**
 * Equyvo for Galaxy Watch / Wear OS — a standalone glanceable feed.
 *
 * Browses the latest PUBLIC posts, thoughts and moments from the Equyvo API
 * (https://equyvo.acronous.com/api/...) directly on the watch: no phone
 * pairing, no sign-in, no account data. Tapping an item opens a readable
 * detail view with a link into the full app. Every state (loading, empty,
 * offline) is handled in-app so the watch always explains itself.
 */
public class MainActivity extends Activity {

    private static final String BASE = "https://equyvo.acronous.com/api";
    private static final String APP_BASE = "https://equyvo.acronous.com";
    private static final int LIMIT = 20;

    private static final int COLOR_BG = Color.BLACK;
    private static final int COLOR_CARD = 0xFF17171F;
    private static final int COLOR_TEXT = 0xFFE9E9EF;
    private static final int COLOR_MUTED = 0xFF9A9AA5;
    private static final int COLOR_ACCENT = 0xFFE11D48;
    private static final int COLOR_TAB_OFF = 0xFF26262E;

    /** One public feed row, normalised defensively from the API payload. */
    private static class FeedItem {
        String id = "";
        String author = "";
        String time = "";
        String body = "";
        String badge = "Post";
        String url = "";
        int likes;
        int upvotes;
        int comments;
    }

    private LinearLayout listContainer;
    private TextView statusView;
    private Button postsTab;
    private Button thoughtsTab;
    private Button momentsTab;
    private String endpoint = "/posts?limit=" + LIMIT;
    private String feedLabel = "Posts";
    private final List<FeedItem> currentItems = new ArrayList<>();
    private int generation = 0;
    private volatile boolean destroyed = false;
    private boolean showingDetail = false;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setGravity(Gravity.CENTER_HORIZONTAL);
        int pad = dp(16);
        root.setPadding(pad, dp(20), pad, dp(24));

        TextView title = new TextView(this);
        title.setText("Equyvo");
        title.setTextColor(Color.WHITE);
        title.setTextSize(22f);
        title.setTypeface(title.getTypeface(), android.graphics.Typeface.BOLD);
        title.setGravity(Gravity.CENTER);
        root.addView(title);

        TextView subtitle = new TextView(this);
        subtitle.setText("Latest from Equyvo");
        subtitle.setTextColor(COLOR_MUTED);
        subtitle.setTextSize(12f);
        subtitle.setGravity(Gravity.CENTER);
        root.addView(subtitle);

        addSpace(root, dp(12));

        LinearLayout tabs = new LinearLayout(this);
        tabs.setOrientation(LinearLayout.HORIZONTAL);
        tabs.setLayoutParams(new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        postsTab = makeTab("Posts", "/posts?limit=" + LIMIT, "Posts");
        thoughtsTab = makeTab("Thoughts", "/thoughts?limit=" + LIMIT, "Thoughts");
        momentsTab = makeTab("Moments", "/moments?limit=" + LIMIT, "Moments");
        LinearLayout.LayoutParams tabLp = new LinearLayout.LayoutParams(
                0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        tabLp.setMargins(dp(2), 0, dp(2), 0);
        postsTab.setLayoutParams(new LinearLayout.LayoutParams(tabLp));
        thoughtsTab.setLayoutParams(new LinearLayout.LayoutParams(tabLp));
        momentsTab.setLayoutParams(new LinearLayout.LayoutParams(tabLp));
        tabs.addView(postsTab);
        tabs.addView(thoughtsTab);
        tabs.addView(momentsTab);
        root.addView(tabs);

        addSpace(root, dp(8));

        Button refresh = new Button(this);
        refresh.setText("Refresh");
        refresh.setTextColor(Color.WHITE);
        refresh.setBackground(roundRect(COLOR_TAB_OFF));
        refresh.setTextSize(13f);
        LinearLayout.LayoutParams refreshLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        refresh.setLayoutParams(refreshLp);
        refresh.setOnClickListener(v -> loadFeed(endpoint, feedLabel));
        root.addView(refresh);

        statusView = new TextView(this);
        statusView.setTextColor(COLOR_MUTED);
        statusView.setTextSize(11f);
        statusView.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams statusLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        statusLp.setMargins(0, dp(8), 0, dp(4));
        statusView.setLayoutParams(statusLp);
        root.addView(statusView);

        listContainer = new LinearLayout(this);
        listContainer.setOrientation(LinearLayout.VERTICAL);
        listContainer.setLayoutParams(new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        root.addView(listContainer);

        addSpace(root, dp(6));
        root.addView(makeAboutCard());

        ScrollView scroller = new ScrollView(this);
        scroller.setFillViewport(true);
        scroller.setBackgroundColor(COLOR_BG);
        scroller.addView(root);
        setContentView(scroller);

        updateTabStyles();
        loadFeed(endpoint, feedLabel);
    }

    @Override
    protected void onDestroy() {
        destroyed = true;
        generation++;
        super.onDestroy();
    }

    @Override
    public void onBackPressed() {
        if (showingDetail) {
            showingDetail = false;
            renderList(currentItems, "Back to " + feedLabel.toLowerCase(Locale.US));
        } else {
            super.onBackPressed();
        }
    }

    // ── Tabs / loading ──────────────────────────────────────────────────────

    private Button makeTab(String label, String ep, String name) {
        Button b = new Button(this);
        b.setText(label);
        b.setTextSize(12f);
        b.setAllCaps(false);
        b.setOnClickListener(v -> {
            endpoint = ep;
            feedLabel = name;
            showingDetail = false;
            updateTabStyles();
            loadFeed(ep, name);
        });
        return b;
    }

    private void updateTabStyles() {
        styleTab(postsTab, "Posts".equals(feedLabel));
        styleTab(thoughtsTab, "Thoughts".equals(feedLabel));
        styleTab(momentsTab, "Moments".equals(feedLabel));
    }

    private void styleTab(Button b, boolean selected) {
        if (b == null) return;
        b.setBackground(roundRect(selected ? COLOR_ACCENT : COLOR_TAB_OFF));
        b.setTextColor(selected ? Color.WHITE : COLOR_MUTED);
    }

    private void loadFeed(String ep, String name) {
        final int gen = ++generation;
        showingDetail = false;
        statusView.setText("Loading latest " + name.toLowerCase(Locale.US) + "...");
        listContainer.removeAllViews();
        listContainer.addView(messageCard("Loading..."));

        new Thread(() -> {
            List<FeedItem> items = null;
            Exception error = null;
            HttpURLConnection conn = null;
            try {
                URL url = new URL(BASE + ep);
                conn = (HttpURLConnection) url.openConnection();
                conn.setConnectTimeout(8000);
                conn.setReadTimeout(8000);
                conn.setRequestMethod("GET");
                conn.setRequestProperty("Accept", "application/json");
                conn.setRequestProperty("User-Agent", "EquyvoWatch/1.6.0 (Wear OS)");
                int code = conn.getResponseCode();
                InputStream in = (code >= 200 && code < 300)
                        ? conn.getInputStream() : conn.getErrorStream();
                StringBuilder sb = new StringBuilder();
                if (in != null) {
                    BufferedReader reader = new BufferedReader(
                            new InputStreamReader(in, StandardCharsets.UTF_8));
                    String line;
                    while ((line = reader.readLine()) != null) sb.append(line);
                    reader.close();
                }
                if (code < 200 || code >= 300) {
                    throw new IllegalStateException("HTTP " + code);
                }
                items = parseItems(sb.toString(), name);
            } catch (Exception e) {
                error = e;
            } finally {
                if (conn != null) conn.disconnect();
            }
            final List<FeedItem> result = items;
            final Exception failure = error;
            runOnUiThread(() -> {
                if (destroyed || gen != generation) return;
                if (failure != null || result == null) {
                    statusView.setText("Could not load. Check your connection, then tap Refresh.");
                    listContainer.removeAllViews();
                    listContainer.addView(messageCard(
                            "No connection\n\nTurn on Wi-Fi or Bluetooth on your watch, then tap Refresh."));
                } else {
                    currentItems.clear();
                    currentItems.addAll(result);
                    String now = new SimpleDateFormat("HH:mm", Locale.US).format(new Date());
                    renderList(result, "Updated " + now + " · " + result.size() + " shown");
                }
            });
        }).start();
    }

    // ── Rendering ───────────────────────────────────────────────────────────

    private void renderList(List<FeedItem> items, String status) {
        statusView.setText(status);
        listContainer.removeAllViews();
        if (items.isEmpty()) {
            listContainer.addView(messageCard(
                    "Nothing here yet\n\nNew public " + feedLabel.toLowerCase(Locale.US)
                            + " appear here automatically. Tap Refresh to check again."));
            return;
        }
        for (FeedItem item : items) {
            listContainer.addView(makeFeedCard(item, false));
        }
    }

    private View makeFeedCard(FeedItem item, boolean detail) {
        LinearLayout card = new LinearLayout(this);
        card.setOrientation(LinearLayout.VERTICAL);
        card.setBackground(roundRect(COLOR_CARD));
        int p = dp(12);
        card.setPadding(p, p, p, p);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.setMargins(0, 0, 0, dp(10));
        card.setLayoutParams(lp);

        TextView author = new TextView(this);
        author.setText(item.author.isEmpty() ? "Equyvo user" : item.author);
        author.setTextColor(Color.WHITE);
        author.setTextSize(14f);
        author.setTypeface(author.getTypeface(), android.graphics.Typeface.BOLD);
        card.addView(author);

        TextView meta = new TextView(this);
        StringBuilder metaText = new StringBuilder(item.badge);
        if (!item.time.isEmpty()) metaText.append(" · ").append(item.time);
        meta.setText(metaText.toString());
        meta.setTextColor(COLOR_MUTED);
        meta.setTextSize(11f);
        card.addView(meta);

        TextView body = new TextView(this);
        body.setText(truncate(item.body, detail ? 1200 : 240));
        body.setTextColor(COLOR_TEXT);
        body.setTextSize(detail ? 15f : 14f);
        LinearLayout.LayoutParams bodyLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        bodyLp.setMargins(0, dp(6), 0, 0);
        body.setLayoutParams(bodyLp);
        card.addView(body);

        TextView counts = new TextView(this);
        counts.setText(item.likes + " likes · " + item.upvotes + " upvotes · " + item.comments + " comments");
        counts.setTextColor(COLOR_MUTED);
        counts.setTextSize(11f);
        LinearLayout.LayoutParams countsLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        countsLp.setMargins(0, dp(8), 0, 0);
        counts.setLayoutParams(countsLp);
        card.addView(counts);

        if (!detail) {
            card.setClickable(true);
            card.setOnClickListener(v -> openDetail(item));
        }
        return card;
    }

    private void openDetail(FeedItem item) {
        showingDetail = true;
        statusView.setText(item.badge + " detail");
        listContainer.removeAllViews();

        Button back = new Button(this);
        back.setText("Back to feed");
        back.setTextColor(Color.WHITE);
        back.setAllCaps(false);
        back.setBackground(roundRect(COLOR_TAB_OFF));
        LinearLayout.LayoutParams backLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        backLp.setMargins(0, 0, 0, dp(10));
        back.setLayoutParams(backLp);
        back.setOnClickListener(v -> onBackPressed());
        listContainer.addView(back);

        listContainer.addView(makeFeedCard(item, true));

        if (!item.url.isEmpty()) {
            Button open = new Button(this);
            open.setText("Open in Equyvo");
            open.setTextColor(Color.WHITE);
            open.setAllCaps(false);
            open.setBackground(roundRect(COLOR_ACCENT));
            open.setLayoutParams(backLp);
            open.setOnClickListener(v -> {
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(item.url)));
                } catch (ActivityNotFoundException e) {
                    Toast.makeText(this,
                            "Open this link on your phone:\n" + item.url,
                            Toast.LENGTH_LONG).show();
                }
            });
            listContainer.addView(open);

            TextView urlText = new TextView(this);
            urlText.setText(item.url);
            urlText.setTextColor(COLOR_MUTED);
            urlText.setTextSize(10f);
            urlText.setGravity(Gravity.CENTER);
            listContainer.addView(urlText);
        }
    }

    private View messageCard(String text) {
        TextView tv = new TextView(this);
        tv.setText(text);
        tv.setTextColor(COLOR_TEXT);
        tv.setTextSize(13f);
        tv.setGravity(Gravity.CENTER);
        tv.setBackground(roundRect(COLOR_CARD));
        int p = dp(14);
        tv.setPadding(p, p, p, p);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.setMargins(0, 0, 0, dp(10));
        tv.setLayoutParams(lp);
        return tv;
    }

    private View makeAboutCard() {
        LinearLayout card = new LinearLayout(this);
        card.setOrientation(LinearLayout.VERTICAL);
        card.setBackground(roundRect(COLOR_CARD));
        int p = dp(12);
        card.setPadding(p, p, p, p);

        TextView head = new TextView(this);
        head.setText("About Equyvo");
        head.setTextColor(Color.WHITE);
        head.setTextSize(13f);
        head.setTypeface(head.getTypeface(), android.graphics.Typeface.BOLD);
        card.addView(head);

        TextView body = new TextView(this);
        body.setText("Equyvo is a social app for posts, thoughts, stories, live streams "
                + "and short moments. This watch app shows the latest public posts, "
                + "thoughts and moments. Sign in on your phone or at "
                + "equyvo.acronous.com for the full experience.\n\nEquyvo Watch 1.6.0");
        body.setTextColor(COLOR_MUTED);
        body.setTextSize(12f);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.setMargins(0, dp(6), 0, 0);
        body.setLayoutParams(lp);
        card.addView(body);
        return card;
    }

    // ── Parsing helpers (defensive: API rows have several legacy shapes) ────

    private List<FeedItem> parseItems(String json, String feedName) {
        List<FeedItem> out = new ArrayList<>();
        try {
            JSONObject root = new JSONObject(json);
            JSONArray data = root.optJSONArray("data");
            if (data == null) return out;
            for (int i = 0; i < data.length() && out.size() < LIMIT; i++) {
                JSONObject o = data.optJSONObject(i);
                if (o == null) continue;
                FeedItem item = new FeedItem();
                item.id = pick(o, "id", "_id");
                item.author = pickAuthor(o);
                item.time = pick(o, "time", "createdAt", "publishedAt", "date");
                item.body = pick(o, "content", "text", "title", "caption", "description", "body");
                String type = pick(o, "type", "contentType", "mediaType").toLowerCase(Locale.US);
                boolean hasVideo = !pick(o, "videoUrl", "video", "playbackUrl").isEmpty()
                        || "video".equals(type);
                boolean hasImage = !pick(o, "image", "thumbnail").isEmpty();
                if ("Thoughts".equals(feedName) || "thought".equals(type)) {
                    item.badge = "Thought";
                } else if ("Moments".equals(feedName) || "moment".equals(type)) {
                    item.badge = "Moment";
                } else if (hasVideo) {
                    item.badge = "Video";
                } else if (hasImage) {
                    item.badge = "Photo";
                } else {
                    item.badge = "Post";
                }
                if (item.body.isEmpty()) {
                    item.body = "Photo".equals(item.badge) ? "Photo post"
                            : "Video".equals(item.badge) || "Moment".equals(item.badge) ? "Video post"
                            : "(no text)";
                }
                item.likes = optCount(o, "likes_count", "likesCount", "likes");
                item.upvotes = optCount(o, "upvotes_count", "upvotes", "votes");
                item.comments = optCount(o, "comments_count", "commentsCount", "comments");
                item.url = item.id.isEmpty() ? "" : APP_BASE + "/app/home?post=" + item.id;
                out.add(item);
            }
        } catch (Exception ignored) {
            // Malformed payload: caller renders the handled empty/error state.
        }
        return out;
    }

    private String pickAuthor(JSONObject o) {
        String[] keys = {"user", "creator", "author", "username", "name"};
        for (String key : keys) {
            if (!o.has(key) || o.isNull(key)) continue;
            Object v = o.opt(key);
            if (v instanceof JSONObject) {
                String inner = pick((JSONObject) v, "name", "username", "displayName", "display_name");
                if (!inner.isEmpty()) return inner;
            } else if (v != null) {
                String s = String.valueOf(v).trim();
                if (!s.isEmpty()) return s;
            }
        }
        return "";
    }

    private String pick(JSONObject o, String... keys) {
        for (String key : keys) {
            if (o.has(key) && !o.isNull(key)) {
                Object v = o.opt(key);
                if (v instanceof String) {
                    String s = ((String) v).trim();
                    if (!s.isEmpty()) return s;
                } else if (v != null && !(v instanceof JSONObject) && !(v instanceof JSONArray)) {
                    String s = String.valueOf(v).trim();
                    if (!s.isEmpty()) return s;
                }
            }
        }
        return "";
    }

    private int optCount(JSONObject o, String... keys) {
        for (String key : keys) {
            if (o.has(key) && !o.isNull(key)) {
                int n = o.optInt(key, 0);
                if (n != 0) return n;
            }
        }
        return 0;
    }

    private String truncate(String s, int max) {
        if (s == null) return "";
        String t = s.trim();
        return t.length() > max ? t.substring(0, max) + "..." : t;
    }

    // ── Small view helpers ──────────────────────────────────────────────────

    private GradientDrawable roundRect(int color) {
        GradientDrawable d = new GradientDrawable();
        d.setColor(color);
        d.setCornerRadius(dp(10));
        return d;
    }

    private int dp(float v) {
        return (int) (v * getResources().getDisplayMetrics().density + 0.5f);
    }

    private void addSpace(LinearLayout parent, int px) {
        View spacer = new View(this);
        spacer.setLayoutParams(new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, px));
        parent.addView(spacer);
    }
}
