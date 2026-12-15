package com.equyvo.app;

import android.os.Handler;
import android.os.Looper;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;

import com.amazon.device.iap.PurchasingListener;
import com.amazon.device.iap.PurchasingService;
import com.amazon.device.iap.model.FulfillmentResult;
import com.amazon.device.iap.model.Product;
import com.amazon.device.iap.model.ProductDataResponse;
import com.amazon.device.iap.model.PurchaseResponse;
import com.amazon.device.iap.model.PurchaseUpdatesResponse;
import com.amazon.device.iap.model.Receipt;
import com.amazon.device.iap.model.UserData;
import com.amazon.device.iap.model.UserDataResponse;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.HashSet;
import java.util.Map;
import java.util.Set;

/**
 * JavaScript bridge for Amazon In-App Purchasing.
 *
 * The Amazon Appstore build (VITE_STORE_CHANNEL=amazon) is the only build that
 * uses it: the web layer calls window.AmazonIap.* and listens for the
 * "amazonIap" CustomEvent. Responses are forwarded to the WebView as JSON so
 * no purchase receipt ever has to be parsed in Java.
 *
 * The Amazon Appstore client performs the actual purchase UI and payment -
 * Equyvo never sees card data.
 */
public class AmazonIapBridge implements PurchasingListener {

    private final MainActivity activity;
    private final Handler main = new Handler(Looper.getMainLooper());
    private volatile WebView webView;

    public AmazonIapBridge(MainActivity activity) {
        this.activity = activity;
    }

    public void setWebView(WebView view) {
        this.webView = view;
    }

    /** Forward one JSON event to window "amazonIap" listeners in the WebView. */
    private void emit(String type, JSONObject payload) {
        final String js;
        try {
            JSONObject detail = new JSONObject();
            detail.put("type", type);
            detail.put("payload", payload == null ? new JSONObject() : payload);
            js = "window.dispatchEvent(new CustomEvent('amazonIap',{detail:" + detail + "}));";
        } catch (Throwable t) {
            return;
        }
        main.post(() -> {
            try {
                WebView wv = webView;
                if (wv != null) wv.evaluateJavascript(js, null);
            } catch (Throwable ignored) {
            }
        });
    }

    private static JSONObject receiptToJson(Receipt r) {
        JSONObject o = new JSONObject();
        if (r == null) return o;
        try {
            o.put("receiptId", r.getReceiptId());
            o.put("sku", r.getSku());
            o.put("productType", String.valueOf(r.getProductType()));
            o.put("purchaseDate", r.getPurchaseDate() == null ? 0L : r.getPurchaseDate().getTime());
            o.put("cancelDate", r.getCancelDate() == null ? JSONObject.NULL : r.getCancelDate().getTime());
            o.put("termSku", r.getTermSku() == null ? "" : r.getTermSku());
        } catch (Throwable ignored) {
        }
        return o;
    }

    // ── PurchasingListener callbacks ────────────────────────────────────────

    @Override
    public void onUserDataResponse(UserDataResponse response) {
        JSONObject p = new JSONObject();
        try {
            p.put("status", String.valueOf(response.getRequestStatus()));
            UserData u = response.getUserData();
            if (u != null) {
                p.put("userId", u.getUserId());
                p.put("marketplace", u.getMarketplace());
            }
        } catch (Throwable ignored) {
        }
        emit("userData", p);
    }

    @Override
    public void onProductDataResponse(ProductDataResponse response) {
        JSONObject p = new JSONObject();
        try {
            p.put("status", String.valueOf(response.getRequestStatus()));
            JSONObject products = new JSONObject();
            Map<String, Product> data = response.getProductData();
            if (data != null) {
                for (Map.Entry<String, Product> entry : data.entrySet()) {
                    Product prod = entry.getValue();
                    JSONObject o = new JSONObject();
                    o.put("sku", prod.getSku());
                    o.put("productType", String.valueOf(prod.getProductType()));
                    o.put("price", prod.getPrice());
                    o.put("title", prod.getTitle());
                    o.put("description", prod.getDescription());
                    o.put("smallIconUrl", prod.getSmallIconUrl());
                    products.put(entry.getKey(), o);
                }
            }
            p.put("products", products);
            JSONArray unavailable = new JSONArray();
            if (response.getUnavailableSkus() != null) {
                for (String sku : response.getUnavailableSkus()) unavailable.put(sku);
            }
            p.put("unavailableSkus", unavailable);
        } catch (Throwable ignored) {
        }
        emit("productData", p);
    }

    @Override
    public void onPurchaseResponse(PurchaseResponse response) {
        JSONObject p = new JSONObject();
        try {
            p.put("status", String.valueOf(response.getRequestStatus()));
            p.put("requestId", String.valueOf(response.getRequestId()));
            UserData u = response.getUserData();
            if (u != null) {
                p.put("userId", u.getUserId());
                p.put("marketplace", u.getMarketplace());
            }
            p.put("receipt", receiptToJson(response.getReceipt()));
        } catch (Throwable ignored) {
        }
        emit("purchase", p);
    }

    @Override
    public void onPurchaseUpdatesResponse(PurchaseUpdatesResponse response) {
        JSONObject p = new JSONObject();
        try {
            p.put("status", String.valueOf(response.getRequestStatus()));
            p.put("hasMore", response.hasMore());
            JSONArray receipts = new JSONArray();
            if (response.getReceipts() != null) {
                for (Receipt r : response.getReceipts()) receipts.put(receiptToJson(r));
            }
            p.put("receipts", receipts);
        } catch (Throwable ignored) {
        }
        emit("purchaseUpdates", p);
    }

    // ── Methods called from JavaScript ─────────────────────────────────────

    @JavascriptInterface
    public void getUserData() {
        try { PurchasingService.getUserData(); } catch (Throwable ignored) { }
    }

    @JavascriptInterface
    public void getProductData(String skusJson) {
        try {
            JSONArray arr = new JSONArray(skusJson);
            Set<String> skus = new HashSet<>();
            for (int i = 0; i < arr.length(); i++) skus.add(arr.getString(i));
            PurchasingService.getProductData(skus);
        } catch (Throwable ignored) {
        }
    }

    @JavascriptInterface
    public void purchase(String sku) {
        try { PurchasingService.purchase(sku); } catch (Throwable ignored) { }
    }

    @JavascriptInterface
    public void getPurchaseUpdates(boolean reset) {
        try { PurchasingService.getPurchaseUpdates(reset); } catch (Throwable ignored) { }
    }

    @JavascriptInterface
    public void notifyFulfillment(String receiptId, String result) {
        try {
            PurchasingService.notifyFulfillment(receiptId, FulfillmentResult.valueOf(result));
        } catch (Throwable ignored) {
        }
    }
}
