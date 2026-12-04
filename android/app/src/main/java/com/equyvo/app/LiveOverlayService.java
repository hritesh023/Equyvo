package com.equyvo.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.graphics.Color;
import android.graphics.PixelFormat;
import android.graphics.SurfaceTexture;
import android.hardware.Camera;
import android.os.Build;
import android.os.IBinder;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.Surface;
import android.view.TextureView;
import android.view.View;
import android.view.WindowManager;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;

/**
 * Floating windows used ONLY during a screen live with the camera option on.
 *
 * The camera window is a TextureView inside a separate, non-secure overlay
 * window: it renders reliably over other apps and the OS screen recorder
 * captures it together with the screen (one video with the camera in it).
 * A foreground notification keeps both windows alive after the creator
 * leaves Equyvo.
 *
 * The LIVE badge is a separate FLAG_SECURE window: visible to the creator,
 * invisible to the screen recording.
 */
public class LiveOverlayService extends Service {
    public static final String ACTION_START = "com.equyvo.app.LIVE_OVERLAY_START";
    public static final String ACTION_STOP = "com.equyvo.app.LIVE_OVERLAY_STOP";

    private static volatile boolean cameraReady = false;
    public static boolean isCameraReady() { return cameraReady; }

    private WindowManager windowManager;
    private View cameraWindow;
    private View liveWindow;
    private TextureView cameraTexture;
    private Camera camera;
    private boolean expanded = false;
    private boolean usingFront = true;
    private int startX = 40;
    private int startY = 220;

    @Override
    public void onCreate() {
        super.onCreate();
        windowManager = (WindowManager) getSystemService(WINDOW_SERVICE);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && ACTION_STOP.equals(intent.getAction())) {
            stopSelf();
            return START_NOT_STICKY;
        }
        boolean withCamera = intent != null && intent.getBooleanExtra("withCamera", true);
        startAsForeground();
        try {
            if (withCamera) addCameraWindow();
            addLiveBadge();
        } catch (Throwable t) {
            removeViews();
        }
        return START_STICKY;
    }

    private void startAsForeground() {
        try {
            Notification notification;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                NotificationChannel channel = new NotificationChannel(
                        "equyvo_live", "Equyvo Live", NotificationManager.IMPORTANCE_LOW);
                NotificationManager manager = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
                if (manager != null) manager.createNotificationChannel(channel);
                notification = new Notification.Builder(this, "equyvo_live")
                        .setContentTitle("Equyvo live")
                        .setContentText("Your screen live session is still running")
                        .setSmallIcon(android.R.drawable.ic_menu_camera)
                        .setOngoing(true)
                        .build();
            } else {
                notification = new Notification();
            }
            if (Build.VERSION.SDK_INT >= 34) {
                startForeground(88, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION);
            } else {
                startForeground(88, notification);
            }
        } catch (Throwable ignored) {
            // The screen-recorder service still keeps the process alive.
        }
    }

    private int statusBarHeight() {
        try {
            int id = getResources().getIdentifier("status_bar_height", "dimen", "android");
            return id > 0 ? getResources().getDimensionPixelSize(id) : 24;
        } catch (Throwable t) {
            return 24;
        }
    }

    private WindowManager.LayoutParams baseParams(int w, int h, int extraFlags) {
        int type = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                ? WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
                : WindowManager.LayoutParams.TYPE_PHONE;
        WindowManager.LayoutParams p = new WindowManager.LayoutParams(
                w, h, type,
                WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE | extraFlags,
                PixelFormat.TRANSLUCENT);
        p.gravity = Gravity.TOP | Gravity.START;
        p.x = startX;
        p.y = startY;
        return p;
    }

    private void addCameraWindow() {
        if (cameraWindow != null) return;
        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(Color.BLACK);

        cameraTexture = new TextureView(this);
        cameraTexture.setLayoutParams(new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        root.addView(cameraTexture);
        cameraTexture.setSurfaceTextureListener(new TextureView.SurfaceTextureListener() {
            @Override
            public void onSurfaceTextureAvailable(SurfaceTexture surface, int w, int h) {
                openCamera(surface);
            }
            @Override
            public void onSurfaceTextureSizeChanged(SurfaceTexture surface, int w, int h) { }
            @Override
            public boolean onSurfaceTextureDestroyed(SurfaceTexture surface) {
                closeCamera();
                return true;
            }
            @Override
            public void onSurfaceTextureUpdated(SurfaceTexture surface) { }
        });

        LinearLayout controls = new LinearLayout(this);
        controls.setOrientation(LinearLayout.HORIZONTAL);
        FrameLayout.LayoutParams btnLp = new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.WRAP_CONTENT, FrameLayout.LayoutParams.WRAP_CONTENT,
                Gravity.TOP | Gravity.END);
        // Keep controls below the status / notification bar when expanded.
        btnLp.topMargin = statusBarHeight() + 6;
        controls.setLayoutParams(btnLp);

        TextView rotate = new TextView(this);
        rotate.setText("↻");
        rotate.setTextColor(Color.WHITE);
        rotate.setTextSize(20f);
        rotate.setBackgroundColor(0x99000000);
        rotate.setPadding(16, 6, 16, 6);
        rotate.setOnClickListener(v -> switchCamera());
        controls.addView(rotate);

        TextView expand = new TextView(this);
        expand.setText("⤢");
        expand.setTextColor(Color.WHITE);
        expand.setTextSize(20f);
        expand.setBackgroundColor(0x99000000);
        expand.setPadding(16, 6, 16, 6);
        expand.setOnClickListener(v -> toggleExpanded());
        controls.addView(expand);
        root.addView(controls);

        cameraWindow = root;
        windowManager.addView(root, baseParams(360, 300, 0));

        root.setOnTouchListener(new View.OnTouchListener() {
            float dx, dy;
            @Override
            public boolean onTouch(View v, MotionEvent e) {
                if (e.getAction() == MotionEvent.ACTION_DOWN) {
                    dx = e.getRawX() - startX;
                    dy = e.getRawY() - startY;
                } else if (e.getAction() == MotionEvent.ACTION_MOVE) {
                    startX = (int) (e.getRawX() - dx);
                    startY = (int) (e.getRawY() - dy);
                    try {
                        WindowManager.LayoutParams lp = (WindowManager.LayoutParams) root.getLayoutParams();
                        lp.x = startX;
                        lp.y = startY;
                        windowManager.updateViewLayout(root, lp);
                    } catch (Throwable ignored) {}
                }
                return false;
            }
        });
    }

    private void toggleExpanded() {
        if (cameraWindow == null) return;
        expanded = !expanded;
        try {
            WindowManager.LayoutParams lp = (WindowManager.LayoutParams) cameraWindow.getLayoutParams();
            lp.width = expanded ? WindowManager.LayoutParams.MATCH_PARENT : 360;
            lp.height = expanded ? WindowManager.LayoutParams.MATCH_PARENT : 300;
            lp.x = 0;
            lp.y = expanded ? statusBarHeight() : 0;
            windowManager.updateViewLayout(cameraWindow, lp);
        } catch (Throwable ignored) {}
    }

    private void openCamera(SurfaceTexture surface) {
        closeCamera();
        try {
            int cameraId = 0;
            boolean front = usingFront;
            Camera.CameraInfo info = new Camera.CameraInfo();
            for (int i = 0; i < Camera.getNumberOfCameras(); i++) {
                Camera.getCameraInfo(i, info);
                boolean isFront = info.facing == Camera.CameraInfo.CAMERA_FACING_FRONT;
                if (isFront == front) { cameraId = i; break; }
            }
            camera = Camera.open(cameraId);
            Camera.Parameters params = camera.getParameters();
            params.setPreviewSize(640, 480);
            camera.setParameters(params);
            int degrees = 0;
            int rotation = windowManager.getDefaultDisplay().getRotation();
            if (rotation == Surface.ROTATION_90) degrees = 90;
            else if (rotation == Surface.ROTATION_180) degrees = 180;
            else if (rotation == Surface.ROTATION_270) degrees = 270;
            camera.setDisplayOrientation(front
                    ? (360 - (info.orientation + degrees) % 360) % 360
                    : (info.orientation + degrees) % 360);
            camera.setPreviewTexture(surface);
            camera.startPreview();
            cameraReady = true;
        } catch (Throwable t) {
            cameraReady = false;
            closeCamera();
        }
    }

    private void switchCamera() {
        usingFront = !usingFront;
        if (cameraTexture != null && cameraTexture.getSurfaceTexture() != null) {
            openCamera(cameraTexture.getSurfaceTexture());
        } else {
            closeCamera();
        }
    }

    private void closeCamera() {
        cameraReady = false;
        try {
            if (camera != null) {
                camera.stopPreview();
                camera.release();
            }
        } catch (Throwable ignored) {}
        camera = null;
    }

    private void addLiveBadge() {
        if (liveWindow != null) return;
        TextView badge = new TextView(this);
        badge.setText("● LIVE");
        badge.setTextColor(Color.WHITE);
        badge.setBackgroundColor(0xCCE11D48);
        badge.setPadding(20, 10, 20, 10);
        badge.setTextSize(14f);
        liveWindow = badge;
        WindowManager.LayoutParams lp = baseParams(
                WindowManager.LayoutParams.WRAP_CONTENT, WindowManager.LayoutParams.WRAP_CONTENT,
                WindowManager.LayoutParams.FLAG_SECURE);
        lp.y = statusBarHeight() + 8;
        lp.gravity = Gravity.TOP | Gravity.CENTER_HORIZONTAL;
        windowManager.addView(badge, lp);
        badge.setOnClickListener(v -> {
            Intent open = new Intent(this, MainActivity.class);
            open.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
            try { startActivity(open); } catch (Throwable ignored) {}
        });
    }

    private void removeViews() {
        closeCamera();
        try { if (cameraWindow != null) windowManager.removeView(cameraWindow); } catch (Throwable ignored) {}
        try { if (liveWindow != null) windowManager.removeView(liveWindow); } catch (Throwable ignored) {}
        cameraWindow = null;
        liveWindow = null;
        cameraTexture = null;
        stopForeground(true);
    }

    @Override
    public void onDestroy() {
        removeViews();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
