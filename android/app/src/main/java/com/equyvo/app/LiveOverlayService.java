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
import android.hardware.Camera;
import android.os.Build;
import android.os.IBinder;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.Surface;
import android.view.SurfaceHolder;
import android.view.SurfaceView;
import android.view.View;
import android.view.WindowManager;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;

/**
 * Floating windows used ONLY during a screen live that has the device camera
 * enabled. The camera window is drawn on top of everything (including other
 * apps) so the creator can move it anywhere, and because it is a separate
 * non-secure window the OS screen recorder captures it together with the
 * screen — one video with the camera inside it.
 *
 * The small LIVE badge is a separate FLAG_SECURE window: the creator can see
 * it, but the screen recording never does, so no Equyvo control leaks into
 * the published video.
 */
public class LiveOverlayService extends Service {
    public static final String ACTION_START = "com.equyvo.app.LIVE_OVERLAY_START";
    public static final String ACTION_STOP = "com.equyvo.app.LIVE_OVERLAY_STOP";

    private WindowManager windowManager;
    private View cameraWindow;
    private View liveWindow;
    private SurfaceView cameraSurface;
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
        // Foreground service: the camera window and LIVE badge must stay alive
        // after the creator leaves Equyvo while the OS screen recorder runs.
        startAsForeground();
        try {
            if (withCamera) addCameraWindow();
            addLiveBadge();
        } catch (Throwable t) {
            // Overlay permission can be revoked at any time. Keep the live
            // running without the overlay rather than crashing the app.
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
            // If foreground start is blocked the service still runs while the
            // screen-recorder service keeps the process alive.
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

        cameraSurface = new SurfaceView(this);
        FrameLayout.LayoutParams surfaceLp = new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT);
        cameraSurface.setLayoutParams(surfaceLp);
        root.addView(cameraSurface);

        LinearLayout controls = new LinearLayout(this);
        controls.setOrientation(LinearLayout.HORIZONTAL);
        FrameLayout.LayoutParams btnLp = new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.WRAP_CONTENT, FrameLayout.LayoutParams.WRAP_CONTENT,
                Gravity.TOP | Gravity.END);
        controls.setLayoutParams(btnLp);

        // Rotate camera (front / rear) — mobile and tablet devices have both.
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
        cameraSurface.getHolder().addCallback(new SurfaceHolder.Callback() {
            @Override public void surfaceCreated(SurfaceHolder holder) { openCamera(holder); }
            @Override public void surfaceChanged(SurfaceHolder holder, int f, int w, int h) { }
            @Override public void surfaceDestroyed(SurfaceHolder holder) { closeCamera(); }
        });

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
            lp.y = 0;
            windowManager.updateViewLayout(cameraWindow, lp);
        } catch (Throwable ignored) {}
    }

    private void openCamera(SurfaceHolder holder) {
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
            // Upright, correctly oriented LIVE video — the previous raw
            // sensor angle showed an inverted/rotated image.
            int degrees = 0;
            int rotation = windowManager.getDefaultDisplay().getRotation();
            if (rotation == Surface.ROTATION_90) degrees = 90;
            else if (rotation == Surface.ROTATION_180) degrees = 180;
            else if (rotation == Surface.ROTATION_270) degrees = 270;
            camera.setDisplayOrientation(front
                    ? (360 - (info.orientation + degrees) % 360) % 360
                    : (info.orientation + degrees) % 360);
            camera.setPreviewDisplay(holder);
            camera.startPreview();
        } catch (Throwable t) {
            closeCamera();
        }
    }

    private void switchCamera() {
        closeCamera();
        usingFront = !usingFront;
        try {
            if (cameraSurface != null && cameraSurface.getHolder() != null) {
                openCamera(cameraSurface.getHolder());
            }
        } catch (Throwable ignored) {}
    }

    private void closeCamera() {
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
        // FLAG_SECURE makes this badge invisible to MediaProjection, so it
        // never appears in the recorded/published video.
        liveWindow = badge;
        WindowManager.LayoutParams lp = baseParams(
                WindowManager.LayoutParams.WRAP_CONTENT, WindowManager.LayoutParams.WRAP_CONTENT,
                WindowManager.LayoutParams.FLAG_SECURE);
        lp.x = 0;
        lp.y = 12;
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
        cameraSurface = null;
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
