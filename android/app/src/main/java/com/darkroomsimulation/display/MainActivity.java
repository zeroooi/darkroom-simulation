package com.darkroomsimulation.display;

import android.app.Activity;
import android.app.AlertDialog;
import android.graphics.Color;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.text.InputType;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.View;
import android.view.WindowManager;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.TextView;

import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.InetAddress;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;

public final class MainActivity extends Activity {
    private static final String PREFS = "darkroom-display";
    private static final String DEFAULT_HOST = "";
    private static final long POLL_MS = 500;
    private static final long HEARTBEAT_MS = 2000;
    private static final int DISCOVERY_PORT = 8766;
    private static final int CONTROL_PORT = 8765;

    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final ScheduledExecutorService network = Executors.newSingleThreadScheduledExecutor();
    private final String deviceId = "android-" + android.os.Build.MODEL.replaceAll("[^A-Za-z0-9_-]", "_");
    private View colorSurface;
    private float brightness;
    private float yellow;
    private float magenta;
    private float cyan;
    private String controllerBase = DEFAULT_HOST;
    private int networkFailures;
    private boolean startedNetwork;
    private long lastTapAt;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.P) {
            WindowManager.LayoutParams windowParams = getWindow().getAttributes();
            windowParams.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
            getWindow().setAttributes(windowParams);
        }
        getWindow().getDecorView().setSystemUiVisibility(
                View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                        | View.SYSTEM_UI_FLAG_FULLSCREEN
                        | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                        | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                        | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                        | View.SYSTEM_UI_FLAG_LAYOUT_STABLE);

        loadSavedState();
        colorSurface = new View(this);
        colorSurface.setBackgroundColor(composedColor());
        colorSurface.setOnTouchListener((view, event) -> {
            if (event.getAction() == MotionEvent.ACTION_UP) {
                long now = System.currentTimeMillis();
                if (now - lastTapAt < 650) showSettingsDialog();
                lastTapAt = now;
            }
            return true;
        });
        setContentView(colorSurface);
        applyBrightness();
        startNetworking();
    }

    private void loadSavedState() {
        android.content.SharedPreferences p = getSharedPreferences(PREFS, MODE_PRIVATE);
        brightness = p.getFloat("brightness", 100f);
        yellow = p.getFloat("yellow", p.getFloat("green", 0f));
        magenta = p.getFloat("magenta", 0f);
        cyan = p.getFloat("cyan", p.getFloat("blue", 0f));
        controllerBase = p.getString("controller", DEFAULT_HOST);
    }

    private int composedColor() {
        // Enlarger-filter model. Yellow removes blue, magenta removes green,
        // and cyan removes red from the nominal white light.
        int r = Math.round(255f * (1f - cyan / 100f));
        int g = Math.round(255f * (1f - magenta / 100f));
        int b = Math.round(255f * (1f - yellow / 100f));
        return Color.rgb(r, g, b);
    }

    private void applyBrightness() {
        WindowManager.LayoutParams attrs = getWindow().getAttributes();
        attrs.screenBrightness = Math.max(0f, Math.min(1f, brightness / 100f));
        getWindow().setAttributes(attrs);
    }

    private void updateConfig(float newBrightness, float newYellow, float newMagenta, float newCyan) {
        brightness = clamp(newBrightness);
        yellow = clamp(newYellow);
        magenta = clamp(newMagenta);
        cyan = clamp(newCyan);
        getSharedPreferences(PREFS, MODE_PRIVATE).edit()
                .putFloat("brightness", brightness)
                .putFloat("yellow", yellow)
                .putFloat("magenta", magenta)
                .putFloat("cyan", cyan)
                .remove("blue")
                .remove("green")
                .apply();
        colorSurface.setBackgroundColor(composedColor());
        applyBrightness();
    }

    private static float clamp(float value) {
        return Math.max(0f, Math.min(100f, value));
    }

    private void showSettingsDialog() {
        final EditText address = new EditText(this);
        address.setSingleLine(true);
        address.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        address.setHint("http://192.168.1.10:8765");
        address.setText(controllerBase);
        LinearLayout content = new LinearLayout(this);
        content.setOrientation(LinearLayout.VERTICAL);
        content.setPadding(dp(24), dp(4), dp(24), 0);
        TextView hint = new TextView(this);
        hint.setText("输入运行桌面控制端电脑的局域网地址。双击纯色画面可再次打开此设置。\n\n未连接时仍会保留上次颜色和亮度。连接后会自动接收新配置。 ");
        hint.setTextSize(14);
        content.addView(hint);
        content.addView(address, new LinearLayout.LayoutParams(-1, dp(54)));
        new AlertDialog.Builder(this)
                .setTitle("连接桌面控制端")
                .setView(content)
                .setNegativeButton("取消", (dialog, which) -> {})
                .setPositiveButton("连接", (dialog, which) -> {
                    String value = address.getText().toString().trim();
                    if (!value.isEmpty() && !value.matches("^[a-zA-Z][a-zA-Z0-9+.-]*://.*")) {
                        value = "http://" + value;
                    }
                    while (value.endsWith("/")) value = value.substring(0, value.length() - 1);
                    controllerBase = value;
                    getSharedPreferences(PREFS, MODE_PRIVATE).edit().putString("controller", controllerBase).apply();
                    if (!controllerBase.isEmpty()) startNetworking();
                })
                .show();
    }

    private void startNetworking() {
        if (startedNetwork) return;
        startedNetwork = true;
        network.scheduleAtFixedRate(() -> pollController(false), 0, POLL_MS, TimeUnit.MILLISECONDS);
        network.scheduleAtFixedRate(() -> pollController(true), 0, HEARTBEAT_MS, TimeUnit.MILLISECONDS);
        network.scheduleAtFixedRate(this::discoverController, 0, HEARTBEAT_MS, TimeUnit.MILLISECONDS);
    }

    private void discoverController() {
        if (!controllerBase.isEmpty()) return;

        // ADB reverse is the fastest path when the phone is USB-connected to this computer.
        if (fetchConfig("http://127.0.0.1:" + CONTROL_PORT)) {
            setDiscoveredController("http://127.0.0.1:" + CONTROL_PORT);
            return;
        }

        // On a shared LAN, broadcast discovery avoids any setup dialog or address entry.
        try (DatagramSocket socket = new DatagramSocket()) {
            socket.setBroadcast(true);
            socket.setSoTimeout(450);
            byte[] payload = "DARKROOM_DISCOVER".getBytes(StandardCharsets.UTF_8);
            DatagramPacket request = new DatagramPacket(payload, payload.length,
                    InetAddress.getByName("255.255.255.255"), DISCOVERY_PORT);
            socket.send(request);
            byte[] response = new byte[128];
            DatagramPacket packet = new DatagramPacket(response, response.length);
            socket.receive(packet);
            String message = new String(packet.getData(), packet.getOffset(), packet.getLength(), StandardCharsets.UTF_8).trim();
            int port = CONTROL_PORT;
            if (message.startsWith("DARKROOM_CONTROLLER ")) {
                try { port = Integer.parseInt(message.substring("DARKROOM_CONTROLLER ".length()).trim()); }
                catch (NumberFormatException ignored) { port = CONTROL_PORT; }
            } else if (message.startsWith("{")) {
                try { port = new JSONObject(message).optInt("port", CONTROL_PORT); }
                catch (Exception ignored) { port = CONTROL_PORT; }
            }
            String discovered = "http://" + packet.getAddress().getHostAddress() + ":" + port;
            if (fetchConfig(discovered)) setDiscoveredController(discovered);
        } catch (Exception ignored) {
            // Discovery retries in the background. The saved color remains visible meanwhile.
        }
    }

    private void setDiscoveredController(String base) {
        controllerBase = base;
        networkFailures = 0;
        getSharedPreferences(PREFS, MODE_PRIVATE).edit().putString("controller", base).apply();
    }

    private boolean fetchConfig(String base) {
        HttpURLConnection connection = null;
        try {
            connection = (HttpURLConnection) new URL(base + "/api/state").openConnection();
            connection.setConnectTimeout(450);
            connection.setReadTimeout(450);
            connection.setRequestMethod("GET");
            if (connection.getResponseCode() != 200) return false;
            JSONObject root = new JSONObject(readAll(connection.getInputStream()));
            JSONObject config = root.optJSONObject("config");
            if (config == null) return false;
            networkFailures = 0;
            float nextBrightness = number(config, "brightness", brightness);
            float nextYellow = number(config, "yellow", yellow);
            float nextMagenta = number(config, "magenta", magenta);
            float nextCyan = number(config, "cyan", cyan);
            mainHandler.post(() -> updateConfig(nextBrightness, nextYellow, nextMagenta, nextCyan));
            return true;
        } catch (Exception ignored) {
            return false;
        } finally {
            if (connection != null) connection.disconnect();
        }
    }

    private void pollController(boolean heartbeat) {
        if (controllerBase.isEmpty()) return;
        HttpURLConnection connection = null;
        try {
            URL url = new URL(controllerBase + (heartbeat ? "/api/heartbeat" : "/api/state"));
            connection = (HttpURLConnection) url.openConnection();
            connection.setConnectTimeout(1200);
            connection.setReadTimeout(1200);
            if (heartbeat) {
                connection.setRequestMethod("POST");
                connection.setDoOutput(true);
                connection.setRequestProperty("Content-Type", "application/json; charset=utf-8");
                JSONObject body = new JSONObject();
                body.put("deviceId", deviceId);
                body.put("model", android.os.Build.MODEL);
                body.put("platform", "android");
                byte[] bytes = body.toString().getBytes(StandardCharsets.UTF_8);
                connection.setFixedLengthStreamingMode(bytes.length);
                try (OutputStream out = connection.getOutputStream()) { out.write(bytes); }
                if (connection.getResponseCode() >= 200 && connection.getResponseCode() < 300) {
                    networkFailures = 0;
                } else {
                    noteNetworkFailure();
                }
            } else {
                connection.setRequestMethod("GET");
                if (connection.getResponseCode() == 200) {
                    networkFailures = 0;
                    String response = readAll(connection.getInputStream());
                    JSONObject root = new JSONObject(response);
                    JSONObject config = root.optJSONObject("config");
                    if (config != null) {
                        float nextBrightness = number(config, "brightness", brightness);
                        float nextYellow = number(config, "yellow", yellow);
                        float nextMagenta = number(config, "magenta", magenta);
                        float nextCyan = number(config, "cyan", cyan);
                        if (Math.abs(nextBrightness - brightness) > .049f
                                || Math.abs(nextYellow - yellow) > .049f
                                || Math.abs(nextMagenta - magenta) > .049f
                                || Math.abs(nextCyan - cyan) > .049f) {
                            mainHandler.post(() -> updateConfig(nextBrightness, nextYellow, nextMagenta, nextCyan));
                        }
                    }
                } else noteNetworkFailure();
            }
        } catch (Exception ignored) {
            // A lost network connection leaves the last saved color visible.
            noteNetworkFailure();
        } finally {
            if (connection != null) connection.disconnect();
        }
    }

    private void noteNetworkFailure() {
        if (controllerBase.isEmpty()) return;
        networkFailures++;
        if (networkFailures >= 8) {
            controllerBase = "";
            networkFailures = 0;
            getSharedPreferences(PREFS, MODE_PRIVATE).edit().remove("controller").apply();
        }
    }

    private float number(JSONObject object, String key, float fallback) {
        return (float) object.optDouble(key, fallback);
    }

    private String readAll(InputStream input) throws Exception {
        StringBuilder result = new StringBuilder();
        try (BufferedReader reader = new BufferedReader(new InputStreamReader(input, StandardCharsets.UTF_8))) {
            String line;
            while ((line = reader.readLine()) != null) result.append(line);
        }
        return result.toString();
    }

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }

    @Override
    protected void onDestroy() {
        super.onDestroy();
        network.shutdownNow();
    }
}
