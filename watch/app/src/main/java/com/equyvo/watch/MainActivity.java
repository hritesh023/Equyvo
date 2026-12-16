package com.equyvo.watch;

import android.app.Activity;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.text.InputType;
import android.text.TextUtils;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

import com.samsung.android.sdk.iap.lib.constants.HelperDefine;
import com.samsung.android.sdk.iap.lib.helper.IapHelper;
import com.samsung.android.sdk.iap.lib.listener.OnGetOwnedListListener;
import com.samsung.android.sdk.iap.lib.listener.OnGetProductsDetailsListener;
import com.samsung.android.sdk.iap.lib.listener.OnPaymentListener;
import com.samsung.android.sdk.iap.lib.vo.ErrorVo;
import com.samsung.android.sdk.iap.lib.vo.OwnedProductVo;
import com.samsung.android.sdk.iap.lib.vo.ProductVo;
import com.samsung.android.sdk.iap.lib.vo.PurchaseVo;

import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Equyvo companion interface for Samsung Galaxy Watch / Wear OS.
 *
 * Includes:
 *  - quick action hints for the full phone app
 *  - standalone Equyvo account sign-in (email + password)
 *  - Galaxy Store In-App Purchase subscriptions for the existing Equyvo plans
 *    via Samsung IAP SDK (server-side receipt verification + acknowledgment).
 */
public class MainActivity extends Activity {

    private static final String API_BASE = "https://equyvo.acronous.com/api";
    private static final String PREFS = "equyvo_watch";
    private static final String PREF_TOKEN = "token";
    private static final String PREF_EMAIL = "email";
    private static final String PREF_USER_ID = "user_id";
    private static final String PREF_PLAN = "plan_label";

    // Existing Equyvo plans - exact Seller Portal subscription Product IDs.
    private static final String[] ITEM_IDS = {
            "equyvo_plus_monthly",
            "equyvo_premium_monthly",
            "equyvo_creator_monthly",
            "equyvo_creator_pro_monthly"
    };
    private static final String[] PLAN_LABELS = {
            "Plus", "Premium", "Creator", "Creator Pro"
    };
    private static final String[] PLAN_TAGLINES = {
            "10 GB storage · more uploads",
            "30 GB storage · ad-free",
            "150 GB · creator tools",
            "500 GB · pro creator tools"
    };

    private static final int COLOR_BG = Color.BLACK;
    private static final int COLOR_PRIMARY = Color.parseColor("#E11D48");
    private static final int COLOR_TEXT = Color.WHITE;
    private static final int COLOR_MUTED = Color.parseColor("#AAAAAA");
    private static final int COLOR_CARD = Color.parseColor("#1B1B24");

    private SharedPreferences prefs;
    private IapHelper iapHelper;
    private ExecutorService io;
    private Handler mainHandler;
    private ScrollView scroller;
    private LinearLayout screen;
    private boolean showingPlans = false;
    private boolean purchaseInFlight = false;

    private TextView plansStatus;
    private TextView plansSubtitle;
    private final Map<String, Button> planButtons = new HashMap<>();
    private final Map<String, String> priceByItem = new HashMap<>();

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        prefs = getSharedPreferences(PREFS, MODE_PRIVATE);
        io = Executors.newSingleThreadExecutor();
        mainHandler = new Handler(Looper.getMainLooper());

        try {
            iapHelper = IapHelper.getInstance(this);
            iapHelper.setOperationMode(HelperDefine.OperationMode.OPERATION_MODE_PRODUCTION);
            iapHelper.setShowErrorDialog(false);
        } catch (Throwable t) {
            iapHelper = null;
        }

        scroller = new ScrollView(this);
        scroller.setFillViewport(true);
        scroller.setBackgroundColor(COLOR_BG);
        screen = new LinearLayout(this);
        screen.setOrientation(LinearLayout.VERTICAL);
        screen.setGravity(Gravity.CENTER_HORIZONTAL);
        int pad = 18;
        screen.setPadding(pad, pad, pad, pad);
        scroller.addView(screen);
        setContentView(scroller);

        showMainScreen();

        // Samsung IAP requirement: check owned subscriptions on every launch
        // (onResume runs right after onCreate, and again after checkout).
        findAndVerifyOwned();
    }

    private void findAndVerifyOwned() {
        // Always call getOwnedList() on launch (Samsung IAP requirement).
        queryOwnedProducts();
        if (hasToken()) fetchEntitlements();
    }

    @Override
    protected void onResume() {
        super.onResume();
        findAndVerifyOwned();
    }

    @Override
    protected void onDestroy() {
        try { io.shutdownNow(); } catch (Throwable ignored) {}
        super.onDestroy();
    }

    @Override
    public void onBackPressed() {
        if (showingPlans || screen != null && screen.getTag() != null) {
            showMainScreen();
        } else {
            super.onBackPressed();
        }
    }

    private void resetScreen(Object tag) {
        showingPlans = false;
        planButtons.clear();
        plansStatus = null;
        plansSubtitle = null;
        screen.removeAllViews();
        screen.setTag(tag);
    }

    // ------------------------------------------------------------------ UI

    private void showMainScreen() {
        resetScreen(null);
        addTitle("Equyvo", 22f, COLOR_TEXT);
        addSubtitle("Your feed, on your wrist");

        String email = prefs.getString(PREF_EMAIL, "");
        String plan = prefs.getString(PREF_PLAN, "Free");
        TextView account = new TextView(this);
        account.setText(hasToken()
                ? "Signed in: " + email + "\nPlan: " + (TextUtils.isEmpty(plan) ? "Free" : plan)
                : "Not signed in");
        account.setTextColor(COLOR_MUTED);
        account.setTextSize(11f);
        account.setGravity(Gravity.CENTER);
        account.setPadding(0, 6, 0, 10);
        screen.addView(account);

        addAction("Go Live", "Open Equyvo on your phone to start a live.", COLOR_PRIMARY);
        addAction("Discover", "Open Equyvo on your phone to browse.", COLOR_PRIMARY);
        addAction("Chats", "Open Equyvo on your phone to reply.", COLOR_PRIMARY);
        addAction("Notifications", "Live alerts appear here when your phone is paired.", COLOR_PRIMARY);

        addSpace(8);
        Button plans = new Button(this);
        plans.setText(hasToken() ? "Equyvo Plans" : "Sign In / Plans");
        plans.setAllCaps(false);
        plans.setTextColor(COLOR_TEXT);
        plans.setTextSize(13f);
        plans.setBackgroundColor(COLOR_CARD);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.topMargin = 8;
        plans.setLayoutParams(lp);
        plans.setOnClickListener(v -> {
            if (hasToken()) showPlansScreen();
            else showLoginScreen();
        });
        screen.addView(plans);
    }

    private void showLoginScreen() {
        resetScreen("login");
        addTitle("Sign in to Equyvo", 20f, COLOR_TEXT);
        addSubtitle("Use your existing Equyvo account to subscribe and sync your plan.");

        EditText email = new EditText(this);
        email.setHint("Email");
        email.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_EMAIL_ADDRESS);
        email.setTextColor(COLOR_TEXT);
        email.setHintTextColor(Color.parseColor("#777788"));
        email.setBackgroundColor(COLOR_CARD);
        email.setPadding(16, 8, 16, 8);
        email.setSingleLine(true);
        email.setText(prefs.getString(PREF_EMAIL, ""));
        screen.addView(email, fieldParams());

        EditText password = new EditText(this);
        password.setHint("Password");
        password.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD);
        password.setTextColor(COLOR_TEXT);
        password.setHintTextColor(Color.parseColor("#777788"));
        password.setBackgroundColor(COLOR_CARD);
        password.setPadding(16, 8, 16, 8);
        password.setSingleLine(true);
        screen.addView(password, fieldParams());

        TextView status = new TextView(this);
        status.setTextColor(COLOR_MUTED);
        status.setTextSize(11f);
        status.setGravity(Gravity.CENTER);
        status.setPadding(0, 8, 0, 2);
        screen.addView(status);

        Button login = addButton("Sign In", COLOR_PRIMARY, 12);
        login.setOnClickListener(v -> {
            String em = email.getText().toString().trim();
            String pw = password.getText().toString();
            if (TextUtils.isEmpty(em) || TextUtils.isEmpty(pw)) {
                status.setText("Enter your email and password.");
                return;
            }
            login.setEnabled(false);
            status.setText("Signing in…");
            io.execute(() -> {
                try {
                    JSONObject body = new JSONObject();
                    body.put("email", em);
                    body.put("password", pw);
                    JSONObject resp = httpJson("POST", "/auth/login", body, null);
                    JSONObject user = resp.optJSONObject("user");
                    String token = resp.optString("token", "");
                    String userId = user != null ? user.optString("id", "") : "";
                    String userEmail = user != null ? user.optString("email", em) : em;
                    if (token.isEmpty()) throw new Exception("Invalid email or password.");
                    prefs.edit()
                            .putString(PREF_TOKEN, token)
                            .putString(PREF_EMAIL, userEmail)
                            .putString(PREF_USER_ID, userId)
                            .apply();
                    fetchEntitlementsBlocking();
                    mainHandler.post(() -> {
                        queryOwnedProducts();
                        Toast.makeText(this, "Signed in", Toast.LENGTH_SHORT).show();
                        showPlansScreen();
                    });
                } catch (Exception e) {
                    mainHandler.post(() -> {
                        login.setEnabled(true);
                        status.setText(friendlyError(e));
                    });
                }
            });
        });

        Button back = addButton("Back", COLOR_CARD, 8);
        back.setOnClickListener(v -> showMainScreen());
    }

    private void showPlansScreen() {
        resetScreen("plans");
        showingPlans = true;

        addTitle("Equyvo Plans", 20f, COLOR_TEXT);
        plansSubtitle = new TextView(this);
        plansSubtitle.setText(planAccountText());
        plansSubtitle.setTextColor(COLOR_MUTED);
        plansSubtitle.setTextSize(12f);
        plansSubtitle.setGravity(Gravity.CENTER);
        plansSubtitle.setPadding(0, 2, 0, 4);
        screen.addView(plansSubtitle);

        plansStatus = new TextView(this);
        plansStatus.setTextColor(COLOR_MUTED);
        plansStatus.setTextSize(11f);
        plansStatus.setGravity(Gravity.CENTER);
        plansStatus.setPadding(0, 4, 0, 8);
        plansStatus.setText("Loading Galaxy Store prices…");
        screen.addView(plansStatus);

        for (int i = 0; i < ITEM_IDS.length; i++) {
            final String itemId = ITEM_IDS[i];
            Button button = new Button(this);
            button.setAllCaps(false);
            button.setTextColor(COLOR_TEXT);
            button.setTextSize(13f);
            button.setBackgroundColor(COLOR_PRIMARY);
            button.setText(PLAN_LABELS[i] + "\n" + PLAN_TAGLINES[i]);
            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            lp.topMargin = 8;
            button.setLayoutParams(lp);
            button.setEnabled(false);
            button.setOnClickListener(v -> startPurchase(itemId));
            planButtons.put(itemId, button);
            screen.addView(button);
        }

        Button restore = addButton("Restore Purchases", COLOR_CARD, 8);
        restore.setOnClickListener(v -> {
            setPlansStatus("Checking your Galaxy Store purchases…");
            queryOwnedProducts();
        });

        Button back = addButton("Back", COLOR_CARD, 8);
        back.setOnClickListener(v -> showMainScreen());

        loadSamsungProducts();
    }

    private void loadSamsungProducts() {
        if (iapHelper == null) {
            setPlansStatus("Galaxy Store billing is not available on this device.");
            return;
        }
        final String ids = TextUtils.join(",", ITEM_IDS);
        try {
            iapHelper.getProductsDetails(ids, new OnGetProductsDetailsListener() {
                @Override
                public void onGetProducts(ErrorVo errorVo, final ArrayList<ProductVo> products) {
                    runOnUiThread(() -> {
                        if (!showingPlans) return;
                        if (errorVo == null || errorVo.getErrorCode() != HelperDefine.IAP_ERROR_NONE
                                || products == null || products.isEmpty()) {
                            String detail = errorVo != null && !TextUtils.isEmpty(errorVo.getErrorString())
                                    ? errorVo.getErrorString() : "No subscription products found.";
                            setPlansStatus("Galaxy Store is not ready: " + detail);
                            return;
                        }
                        priceByItem.clear();
                        for (ProductVo p : products) {
                            if (p == null || TextUtils.isEmpty(p.getItemId())) continue;
                            String price = !TextUtils.isEmpty(p.getItemPriceString())
                                    ? p.getItemPriceString()
                                    : (p.getItemPrice() != null ? p.getItemPrice().toString() : "");
                            if (!TextUtils.isEmpty(price)) priceByItem.put(p.getItemId(), price);
                        }
                        boolean any = false;
                        for (int i = 0; i < ITEM_IDS.length; i++) {
                            String id = ITEM_IDS[i];
                            Button b = planButtons.get(id);
                            if (b == null) continue;
                            String price = priceByItem.get(id);
                            if (!TextUtils.isEmpty(price)) {
                                b.setText(PLAN_LABELS[i] + " — " + price + "/month\n" + PLAN_TAGLINES[i]);
                                b.setEnabled(true);
                                any = true;
                            } else {
                                b.setText(PLAN_LABELS[i] + "\nNot available in Galaxy Store");
                                b.setEnabled(false);
                            }
                        }
                        setPlansStatus(any
                                ? "Choose a plan. Payment is handled securely by Galaxy Store."
                                : "Subscription products are not active in Galaxy Store yet.");
                    });
                }
            });
        } catch (Throwable t) {
            setPlansStatus("Could not reach Galaxy Store billing.");
        }
    }

    private void startPurchase(final String itemId) {
        if (purchaseInFlight) return;
        if (!hasToken()) {
            showLoginScreen();
            return;
        }
        if (iapHelper == null) {
            setPlansStatus("Galaxy Store billing is not available on this device.");
            return;
        }
        purchaseInFlight = true;
        setPlansStatus("Opening Galaxy Store checkout…");
        String seed = prefs.getString(PREF_USER_ID, "");
        if (TextUtils.isEmpty(seed)) seed = prefs.getString(PREF_EMAIL, "equyvo");
        String obfuscatedAccountId = sha256Hex(seed).substring(0, 32);
        try {
            boolean started = iapHelper.startPayment(
                    itemId,
                    obfuscatedAccountId,
                    "",
                    new OnPaymentListener() {
                        @Override
                        public void onPayment(final ErrorVo errorVo, final PurchaseVo purchaseVo) {
                            runOnUiThread(() -> {
                                purchaseInFlight = false;
                                handlePaymentResult(itemId, errorVo, purchaseVo);
                            });
                        }
                    });
            if (!started) {
                purchaseInFlight = false;
                setPlansStatus("Could not start Galaxy Store payment. Please try again.");
            }
        } catch (Throwable t) {
            purchaseInFlight = false;
            setPlansStatus("Could not start Galaxy Store payment. Please try again.");
        }
    }

    private void handlePaymentResult(String fallbackItemId, ErrorVo errorVo, PurchaseVo purchaseVo) {
        if (errorVo != null && errorVo.getErrorCode() == HelperDefine.IAP_ERROR_NONE
                && purchaseVo != null) {
            String purchaseId = purchaseVo.getPurchaseId();
            String itemId = !TextUtils.isEmpty(purchaseVo.getItemId())
                    ? purchaseVo.getItemId() : fallbackItemId;
            if (TextUtils.isEmpty(purchaseId)) {
                setPlansStatus("Galaxy Store did not return a purchase ID. Please restore purchases.");
                return;
            }
            setPlansStatus("Verifying your purchase…");
            verifyPurchaseAsync(purchaseId, itemId, true);
        } else if (errorVo != null && errorVo.getErrorCode() == HelperDefine.IAP_PAYMENT_IS_CANCELED) {
            setPlansStatus("Purchase cancelled.");
        } else {
            String msg = errorVo != null && !TextUtils.isEmpty(errorVo.getErrorString())
                    ? errorVo.getErrorString() : "Payment failed.";
            setPlansStatus("Payment failed: " + msg);
        }
    }

    private void queryOwnedProducts() {
        if (iapHelper == null) return;
        try {
            iapHelper.getOwnedList(HelperDefine.PRODUCT_TYPE_SUBSCRIPTION, new OnGetOwnedListListener() {
                @Override
                public void onGetOwnedProducts(ErrorVo errorVo, ArrayList<OwnedProductVo> ownedProducts) {
                    if (errorVo != null && errorVo.getErrorCode() != HelperDefine.IAP_ERROR_NONE) return;
                    if (ownedProducts == null || ownedProducts.isEmpty()) return;
                    final List<String[]> pending = new ArrayList<>();
                    for (OwnedProductVo p : ownedProducts) {
                        if (p == null) continue;
                        String itemId = p.getItemId();
                        String purchaseId = p.getPurchaseId();
                        if (TextUtils.isEmpty(itemId) || TextUtils.isEmpty(purchaseId)) continue;
                        if (!priceByItem.containsKey(itemId) && !isKnownPlanItem(itemId)) continue;
                        pending.add(new String[]{purchaseId, itemId});
                    }
                    if (pending.isEmpty() || !hasToken()) return;
                    io.execute(() -> {
                        for (String[] pair : pending) {
                            try {
                                JSONObject resp = httpJson("POST", "/samsung/verify", verifyBody(pair[0], pair[1]), prefs.getString(PREF_TOKEN, ""));
                                updatePlanFromResponse(resp);
                            } catch (Throwable ignored) {}
                        }
                        mainHandler.post(() -> {
                            if (showingPlans) setPlansStatus("Purchases restored. Current plan: " + currentPlan());
                        });
                    });
                }
            });
        } catch (Throwable ignored) {}
    }

    private void verifyPurchaseAsync(final String purchaseId, final String itemId, final boolean updateStatus) {
        final String token = prefs.getString(PREF_TOKEN, "");
        io.execute(() -> {
            try {
                JSONObject resp = httpJson("POST", "/samsung/verify", verifyBody(purchaseId, itemId), token);
                String planId = resp.optJSONObject("data") != null
                        ? resp.optJSONObject("data").optString("planId", "") : "";
                String label = planLabelForId(planId);
                if (!TextUtils.isEmpty(label)) {
                    prefs.edit().putString(PREF_PLAN, label).apply();
                }
                mainHandler.post(() -> {
                    if (updateStatus) {
                        setPlansStatus("Plan activated: " + (TextUtils.isEmpty(label) ? currentPlan() : label));
                        if (plansSubtitle != null) plansSubtitle.setText(planAccountText());
                    }
                });
            } catch (Exception e) {
                mainHandler.post(() -> {
                    if (updateStatus) setPlansStatus(friendlyError(e));
                });
            }
        });
    }

    private JSONObject verifyBody(String purchaseId, String itemId) throws Exception {
        JSONObject body = new JSONObject();
        body.put("purchaseId", purchaseId);
        body.put("itemId", itemId);
        return body;
    }

    private void updatePlanFromResponse(JSONObject resp) {
        JSONObject data = resp.optJSONObject("data");
        if (data == null) return;
        String label = planLabelForId(data.optString("planId", ""));
        if (!TextUtils.isEmpty(label)) prefs.edit().putString(PREF_PLAN, label).apply();
    }

    private void fetchEntitlements() {
        if (!hasToken()) return;
        io.execute(() -> {
            try { fetchEntitlementsBlocking(); } catch (Throwable ignored) {}
        });
    }

    private void fetchEntitlementsBlocking() {
        try {
            JSONObject resp = httpJson("GET", "/entitlements", null, prefs.getString(PREF_TOKEN, ""));
            JSONObject data = resp.optJSONObject("data");
            if (data != null) {
                String label = planLabelForId(data.optString("planId", ""));
                if (TextUtils.isEmpty(label)) label = data.optString("planLabel", "Free");
                if (!TextUtils.isEmpty(label)) prefs.edit().putString(PREF_PLAN, label).apply();
            }
        } catch (Throwable ignored) {}
    }

    private boolean isKnownPlanItem(String itemId) {
        for (String id : ITEM_IDS) if (id.equals(itemId)) return true;
        return false;
    }

    private String currentPlan() {
        String p = prefs.getString(PREF_PLAN, "Free");
        return TextUtils.isEmpty(p) ? "Free" : p;
    }

    private String planAccountText() {
        return "Signed in as " + prefs.getString(PREF_EMAIL, "") + " · Current plan: " + currentPlan();
    }

    private String planLabelForId(String planId) {
        if ("eq_plus".equals(planId)) return "Plus";
        if ("eq_premium".equals(planId)) return "Premium";
        if ("eq_creator".equals(planId)) return "Creator";
        if ("eq_creator_pro".equals(planId)) return "Creator Pro";
        if ("eq_free".equals(planId)) return "Free";
        return "";
    }

    private boolean hasToken() {
        return !TextUtils.isEmpty(prefs.getString(PREF_TOKEN, ""));
    }

    private void setPlansStatus(String text) {
        if (plansStatus != null) plansStatus.setText(text);
    }

    // -------------------------------------------------------------- network

    private JSONObject httpJson(String method, String path, JSONObject body, String token) throws Exception {
        URL url = new URL(API_BASE + path);
        HttpURLConnection conn = (HttpURLConnection) url.openConnection();
        try {
            conn.setRequestMethod(method);
            conn.setConnectTimeout(20000);
            conn.setReadTimeout(25000);
            conn.setRequestProperty("Accept", "application/json");
            if (!TextUtils.isEmpty(token)) {
                conn.setRequestProperty("Authorization", "Bearer " + token);
            }
            if (body != null) {
                conn.setDoOutput(true);
                byte[] bytes = body.toString().getBytes(StandardCharsets.UTF_8);
                conn.setRequestProperty("Content-Type", "application/json; charset=utf-8");
                conn.setFixedLengthStreamingMode(bytes.length);
                try (OutputStream os = conn.getOutputStream()) {
                    os.write(bytes);
                }
            }
            int code = conn.getResponseCode();
            InputStream stream = code >= 200 && code < 400 ? conn.getInputStream() : conn.getErrorStream();
            StringBuilder sb = new StringBuilder();
            if (stream != null) {
                try (BufferedReader br = new BufferedReader(new InputStreamReader(stream, StandardCharsets.UTF_8))) {
                    String line;
                    while ((line = br.readLine()) != null) sb.append(line);
                }
            }
            String text = sb.toString();
            JSONObject json;
            try {
                json = text.isEmpty() ? new JSONObject() : new JSONObject(text);
            } catch (Exception parse) {
                throw new Exception("Server returned an invalid response.");
            }
            if (code < 200 || code >= 300) {
                String err = json.optString("error", "Request failed (" + code + ")");
                throw new Exception(err);
            }
            return json;
        } finally {
            conn.disconnect();
        }
    }

    private String friendlyError(Exception e) {
        String msg = e.getMessage();
        return TextUtils.isEmpty(msg) ? "Something went wrong. Please try again." : msg;
    }

    private static String sha256Hex(String input) {
        try {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            byte[] digest = md.digest(input.getBytes(StandardCharsets.UTF_8));
            StringBuilder sb = new StringBuilder();
            for (byte b : digest) sb.append(String.format("%02x", b));
            return sb.toString();
        } catch (Throwable t) {
            return Integer.toHexString(input.hashCode());
        }
    }

    // ---------------------------------------------------------------- views

    private LinearLayout.LayoutParams fieldParams() {
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.topMargin = 8;
        return lp;
    }

    private void addTitle(String text, float size, int color) {
        TextView title = new TextView(this);
        title.setText(text);
        title.setTextColor(color);
        title.setTextSize(size);
        title.setGravity(Gravity.CENTER);
        screen.addView(title);
    }

    private void addSubtitle(String text) {
        TextView subtitle = new TextView(this);
        subtitle.setText(text);
        subtitle.setTextColor(COLOR_MUTED);
        subtitle.setTextSize(12f);
        subtitle.setGravity(Gravity.CENTER);
        subtitle.setPadding(0, 2, 0, 4);
        screen.addView(subtitle);
    }

    private void addSpace(int px) {
        View spacer = new View(this);
        spacer.setLayoutParams(new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, px));
        screen.addView(spacer);
    }

    private void addAction(String label, String hint, int color) {
        Button button = addButton(label, color, 10);
        button.setOnClickListener(v -> Toast.makeText(this, hint, Toast.LENGTH_LONG).show());
    }

    private Button addButton(String label, int color, int topMarginPx) {
        Button button = new Button(this);
        button.setText(label);
        button.setAllCaps(false);
        button.setTextColor(COLOR_TEXT);
        button.setTextSize(13f);
        button.setBackgroundColor(color);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.topMargin = topMarginPx;
        button.setLayoutParams(lp);
        screen.addView(button);
        return button;
    }
}
