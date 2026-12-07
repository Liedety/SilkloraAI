package com.silklora.ai;

import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.BufferedInputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

@CapacitorPlugin(name = "AppUpdater")
public class AppUpdaterPlugin extends Plugin {
    private static final ExecutorService DOWNLOAD_EXECUTOR = Executors.newSingleThreadExecutor();
    private static final int MAX_REDIRECTS = 6;

    private boolean isAllowedInitialHost(String host) {
        if (host == null) return false;
        String low = host.toLowerCase(Locale.US);
        return low.equals("github.com")
            || low.endsWith(".github.com")
            || low.equals("githubusercontent.com")
            || low.endsWith(".githubusercontent.com");
    }

    private String sanitizeFileName(String raw) {
        String name = raw == null ? "" : raw.trim();
        name = name.replaceAll("[^a-zA-Z0-9._-]", "_");
        if (name.isEmpty()) {
            name = "silklora-ai.apk";
        }
        if (!name.toLowerCase(Locale.US).endsWith(".apk")) {
            name = name + ".apk";
        }
        return name;
    }

    private void emitProgress(String stage, Integer percent, long downloaded, long total, String message) {
        JSObject data = new JSObject();
        data.put("stage", stage);
        if (percent != null) {
            data.put("percent", percent);
        } else {
            data.put("percent", JSONObject_NULL());
        }
        data.put("downloadedBytes", downloaded);
        data.put("totalBytes", total);
        if (message != null) {
            data.put("message", message);
        }
        notifyListeners("downloadProgress", data);
    }

    private Object JSONObject_NULL() {
        return org.json.JSONObject.NULL;
    }

    @PluginMethod
    public void downloadAndInstall(final PluginCall call) {
        final String rawUrl = call.getString("url", "");
        final String safeName = sanitizeFileName(call.getString("fileName", "silklora-ai.apk"));

        final Uri parsed;
        try {
            parsed = Uri.parse(rawUrl);
        } catch (Exception e) {
            call.reject("Invalid APK URL");
            return;
        }

        if (parsed == null || !"https".equalsIgnoreCase(parsed.getScheme()) || !isAllowedInitialHost(parsed.getHost())) {
            call.reject("Only HTTPS GitHub release URLs are permitted");
            return;
        }

        final Context ctx = getContext();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !ctx.getPackageManager().canRequestPackageInstalls()) {
            try {
                Intent permIntent = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES);
                permIntent.setData(Uri.parse("package:" + ctx.getPackageName()));
                permIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                ctx.startActivity(permIntent);
            } catch (Exception e) {
                call.reject("Unable to open install permission settings: " + e.getMessage());
                return;
            }
            emitProgress("permission_required", null, 0, 0, "Install unknown apps permission required");
            JSObject result = new JSObject();
            result.put("status", "permission_required");
            call.resolve(result);
            return;
        }

        DOWNLOAD_EXECUTOR.execute(() -> {
            HttpURLConnection conn = null;
            File tmpFile = null;
            try {
                File updatesDir = new File(ctx.getCacheDir(), "updates");
                if (!updatesDir.exists() && !updatesDir.mkdirs()) {
                    throw new IllegalStateException("Cannot create updates cache directory");
                }
                File apkFile = new File(updatesDir, safeName);
                tmpFile = new File(updatesDir, safeName + ".part");
                if (tmpFile.exists()) {
                    //noinspection ResultOfMethodCallIgnored
                    tmpFile.delete();
                }

                String currentUrl = rawUrl;
                int redirects = 0;
                while (true) {
                    URL url = new URL(currentUrl);
                    if (!"https".equalsIgnoreCase(url.getProtocol())) {
                        throw new SecurityException("Blocked non-HTTPS redirect");
                    }
                    conn = (HttpURLConnection) url.openConnection();
                    conn.setInstanceFollowRedirects(false);
                    conn.setConnectTimeout(15000);
                    conn.setReadTimeout(30000);
                    conn.setRequestProperty("User-Agent", "SilkloraAI-Android-Updater");
                    int code = conn.getResponseCode();
                    if (code == HttpURLConnection.HTTP_MOVED_PERM
                        || code == HttpURLConnection.HTTP_MOVED_TEMP
                        || code == HttpURLConnection.HTTP_SEE_OTHER
                        || code == 307
                        || code == 308) {
                        String loc = conn.getHeaderField("Location");
                        conn.disconnect();
                        conn = null;
                        if (loc == null || loc.isEmpty() || redirects >= MAX_REDIRECTS) {
                            throw new IllegalStateException("Too many redirects while downloading update");
                        }
                        URL nextUrl = new URL(url, loc);
                        currentUrl = nextUrl.toString();
                        redirects++;
                        continue;
                    }
                    if (code < 200 || code >= 300) {
                        throw new IllegalStateException("Download failed with HTTP " + code);
                    }
                    break;
                }

                long totalBytes = conn.getContentLengthLong();
                long downloaded = 0;
                int lastPct = -1;
                long lastEmitMs = 0;

                emitProgress("downloading", totalBytes > 0 ? 0 : null, 0, Math.max(0, totalBytes), null);

                try (InputStream in = new BufferedInputStream(conn.getInputStream());
                     FileOutputStream out = new FileOutputStream(tmpFile)) {
                    byte[] buf = new byte[16384];
                    int read;
                    while ((read = in.read(buf)) != -1) {
                        out.write(buf, 0, read);
                        downloaded += read;
                        long now = System.currentTimeMillis();
                        Integer pct = totalBytes > 0
                            ? (int) Math.min(100, Math.round((downloaded * 100.0) / totalBytes))
                            : null;
                        boolean pctChanged = pct != null && pct != lastPct;
                        if (pctChanged || (now - lastEmitMs) >= 180) {
                            if (pct != null) lastPct = pct;
                            lastEmitMs = now;
                            emitProgress("downloading", pct, downloaded, Math.max(0, totalBytes), null);
                        }
                    }
                    out.flush();
                }

                if (apkFile.exists()) {
                    //noinspection ResultOfMethodCallIgnored
                    apkFile.delete();
                }
                if (!tmpFile.renameTo(apkFile)) {
                    throw new IllegalStateException("Failed to finalize downloaded APK");
                }

                emitProgress("installing", 100, downloaded, Math.max(downloaded, totalBytes), null);

                Uri contentUri = FileProvider.getUriForFile(ctx, ctx.getPackageName() + ".fileprovider", apkFile);
                Intent installIntent = new Intent(Intent.ACTION_VIEW);
                installIntent.setDataAndType(contentUri, "application/vnd.android.package-archive");
                installIntent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
                ctx.startActivity(installIntent);

                JSObject res = new JSObject();
                res.put("status", "installing");
                call.resolve(res);
            } catch (Exception e) {
                if (tmpFile != null && tmpFile.exists()) {
                    //noinspection ResultOfMethodCallIgnored
                    tmpFile.delete();
                }
                emitProgress("error", null, 0, 0, e.getMessage());
                call.reject("Update download failed: " + e.getMessage(), e);
            } finally {
                if (conn != null) {
                    conn.disconnect();
                }
            }
        });
    }
}
