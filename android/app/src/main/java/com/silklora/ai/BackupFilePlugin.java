package com.silklora.ai;

import android.content.ContentResolver;
import android.content.ContentValues;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;

@CapacitorPlugin(name = "BackupFile")
public class BackupFilePlugin extends Plugin {
    private static class WriteSession {
        final OutputStream stream;
        final Uri mediaUri;
        final File legacyFile;
        final String relativePath;

        WriteSession(OutputStream stream, Uri mediaUri, File legacyFile, String relativePath) {
            this.stream = stream;
            this.mediaUri = mediaUri;
            this.legacyFile = legacyFile;
            this.relativePath = relativePath;
        }
    }

    private final Map<String, WriteSession> sessions = new ConcurrentHashMap<>();

    @PluginMethod
    public void begin(PluginCall call) {
        String rawName = call.getString("fileName", "silklora-backup.zip");
        String fileName = (rawName == null || rawName.trim().isEmpty())
            ? "silklora-backup.zip"
            : rawName.replaceAll("[/\\\\]+", "_");
        String mimeType = call.getString("mimeType", "application/zip");
        String sessionId = UUID.randomUUID().toString();

        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                ContentResolver resolver = getContext().getContentResolver();
                ContentValues values = new ContentValues();
                String relDir = Environment.DIRECTORY_DOWNLOADS + "/SilkloraAI";
                values.put(MediaStore.Downloads.DISPLAY_NAME, fileName);
                values.put(MediaStore.Downloads.MIME_TYPE, mimeType);
                values.put(MediaStore.Downloads.RELATIVE_PATH, relDir);
                values.put(MediaStore.Downloads.IS_PENDING, 1);

                Uri uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
                if (uri == null) {
                    call.reject("Unable to create MediaStore download entry");
                    return;
                }
                OutputStream os = resolver.openOutputStream(uri);
                if (os == null) {
                    resolver.delete(uri, null, null);
                    call.reject("Unable to open MediaStore output stream");
                    return;
                }
                sessions.put(sessionId, new WriteSession(os, uri, null, relDir + "/" + fileName));
            } else {
                File baseDir = getContext().getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
                if (baseDir == null) {
                    baseDir = getContext().getFilesDir();
                }
                File subDir = new File(baseDir, "SilkloraAI");
                if (!subDir.exists() && !subDir.mkdirs()) {
                    call.reject("Unable to create backup directory");
                    return;
                }
                File target = new File(subDir, fileName);
                OutputStream os = new FileOutputStream(target, false);
                sessions.put(sessionId, new WriteSession(os, null, target, target.getAbsolutePath()));
            }

            JSObject ret = new JSObject();
            ret.put("sessionId", sessionId);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("Failed to start backup file write: " + e.getMessage(), e);
        }
    }

    @PluginMethod
    public void append(PluginCall call) {
        String sessionId = call.getString("sessionId");
        String dataB64 = call.getString("data");
        if (sessionId == null || !sessions.containsKey(sessionId)) {
            call.reject("Invalid backup write session");
            return;
        }
        if (dataB64 == null || dataB64.isEmpty()) {
            call.resolve();
            return;
        }

        WriteSession session = sessions.get(sessionId);
        try {
            byte[] decoded = Base64.decode(dataB64, Base64.DEFAULT);
            synchronized (session.stream) {
                session.stream.write(decoded);
            }
            call.resolve();
        } catch (Exception e) {
            call.reject("Failed to write backup chunk: " + e.getMessage(), e);
        }
    }

    @PluginMethod
    public void finish(PluginCall call) {
        String sessionId = call.getString("sessionId");
        WriteSession session = sessionId != null ? sessions.remove(sessionId) : null;
        if (session == null) {
            call.reject("Unknown backup write session");
            return;
        }

        try {
            synchronized (session.stream) {
                session.stream.flush();
                session.stream.close();
            }

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && session.mediaUri != null) {
                ContentValues done = new ContentValues();
                done.put(MediaStore.Downloads.IS_PENDING, 0);
                getContext().getContentResolver().update(session.mediaUri, done, null, null);
            }

            JSObject ret = new JSObject();
            ret.put("uri", session.mediaUri != null ? session.mediaUri.toString() : "");
            ret.put("relativePath", session.relativePath);
            call.resolve(ret);
        } catch (IOException e) {
            call.reject("Failed to finalize backup file: " + e.getMessage(), e);
        }
    }

    @PluginMethod
    public void abort(PluginCall call) {
        String sessionId = call.getString("sessionId");
        WriteSession session = sessionId != null ? sessions.remove(sessionId) : null;
        if (session == null) {
            call.resolve();
            return;
        }
        try {
            session.stream.close();
        } catch (Exception ignored) {
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && session.mediaUri != null) {
            try {
                getContext().getContentResolver().delete(session.mediaUri, null, null);
            } catch (Exception ignored) {
            }
        } else if (session.legacyFile != null && session.legacyFile.exists()) {
            //noinspection ResultOfMethodCallIgnored
            session.legacyFile.delete();
        }
        call.resolve();
    }
}
