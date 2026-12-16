package com.equyvo.watch;

import android.app.Activity;
import android.graphics.Color;
import android.os.Bundle;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

/**
 * Equyvo companion interface for Samsung Galaxy Watch / Wear OS.
 * The watch surfaces quick actions and deep-link hints; media playback and
 * live capture continue on the phone, which is where the full app runs.
 */
public class MainActivity extends Activity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        ScrollView scroller = new ScrollView(this);
        scroller.setFillViewport(true);
        scroller.setBackgroundColor(Color.BLACK);
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setGravity(Gravity.CENTER_HORIZONTAL);
        int pad = 20;
        root.setPadding(pad, pad, pad, pad);

        TextView title = new TextView(this);
        title.setText("Equyvo");
        title.setTextColor(Color.WHITE);
        title.setTextSize(22f);
        title.setGravity(Gravity.CENTER);
        root.addView(title);

        TextView subtitle = new TextView(this);
        subtitle.setText("Your feed, on your wrist");
        subtitle.setTextColor(Color.parseColor("#AAAAAA"));
        subtitle.setTextSize(13f);
        subtitle.setGravity(Gravity.CENTER);
        root.addView(subtitle);

        addSpace(root, 14);
        addAction(root, "Go Live", "Open Equyvo on your phone to start a live.");
        addAction(root, "Discover", "Open Equyvo on your phone to browse.");
        addAction(root, "Chats", "Open Equyvo on your phone to reply.");
        addAction(root, "Notifications", "Live alerts appear here when your phone is paired.");

        // Attach the UI to the window. Without this the activity launches to a
        // blank black screen (Galaxy Store rejected it as "Unable to run APP").
        scroller.addView(root);
        setContentView(scroller);
    }

    private void addSpace(LinearLayout root, int px) {
        View spacer = new View(this);
        spacer.setLayoutParams(new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, px));
        root.addView(spacer);
    }

    private void addAction(LinearLayout root, String label, String hint) {
        Button button = new Button(this);
        button.setText(label);
        button.setTextColor(Color.WHITE);
        button.setBackgroundColor(Color.parseColor("#E11D48"));
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.topMargin = 10;
        button.setLayoutParams(lp);
        button.setOnClickListener(v -> Toast.makeText(this, hint, Toast.LENGTH_LONG).show());
        root.addView(button);
    }
}
