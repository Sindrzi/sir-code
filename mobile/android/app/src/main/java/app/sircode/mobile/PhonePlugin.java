package app.sircode.mobile;

import android.app.Activity;
import android.app.KeyguardManager;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.Context;
import android.content.Intent;
import android.content.res.AssetFileDescriptor;
import android.content.res.Configuration;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.os.CancellationSignal;
import android.view.View;
import android.view.Window;
import android.widget.Toast;
import androidx.activity.result.ActivityResult;
import androidx.annotation.NonNull;
import androidx.biometric.BiometricManager.Authenticators;
import androidx.biometric.BiometricPrompt;
import androidx.core.content.ContextCompat;
import androidx.core.content.IntentCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.SynchronousQueue;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;

/** What the screens need from Android and no maintained plugin offers. */
@CapacitorPlugin(name = "Phone")
public class PhonePlugin extends Plugin {

    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    // Files of other apps can be slow, or never come, so keys do not wait behind
    // them. Any app can send a share: past four threads, more are turned away.
    private final ExecutorService files = new ThreadPoolExecutor(0, 4, 30, TimeUnit.SECONDS, new SynchronousQueue<>());
    private Keys keys;
    private Shares shares;
    private boolean asking = false;
    private Boolean dark = null;

    @Override
    public void load() {
        keys = new Keys(getContext());
        shares = new Shares(getContext().getCacheDir());
        // Photos of the last run have been read or were never wanted. The margin
        // spares one that arrives with this start.
        long before = System.currentTimeMillis() - 2_000;
        files.execute(() -> shares.clear(before));
    }

    @Override
    protected void handleOnDestroy() {
        worker.shutdown();
        files.shutdownNow();
        super.handleOnDestroy();
    }

    /**
     * Nothing of a waiting call is kept if Android ends the app meanwhile: it
     * would put a whole exported chat into the activity's state, which may hold
     * about 1 MB, and crash.
     */
    @Override
    protected Bundle saveInstanceState() {
        return null;
    }

    // ---- keys ----

    private interface Work {
        JSObject run(String name) throws Exception;
    }

    private void withKey(PluginCall call, Work work) {
        String name = call.getString("name");
        if (name == null || name.isEmpty()) {
            call.reject("A name is needed.");
            return;
        }
        worker.execute(() -> {
            try {
                call.resolve(work.run(name));
            } catch (Exception error) {
                // The message stays out: it could quote what was being stored.
                call.reject("The phone's key store did not answer (" + error.getClass().getSimpleName() + ").");
            }
        });
    }

    @PluginMethod
    public void getKey(PluginCall call) {
        withKey(call, name -> new JSObject().put("value", keys.get(name)));
    }

    @PluginMethod
    public void setKey(PluginCall call) {
        String value = call.getString("value");
        if (value == null) {
            call.reject("A value is needed.");
            return;
        }
        withKey(call, name -> {
            keys.set(name, value);
            return new JSObject();
        });
    }

    @PluginMethod
    public void removeKey(PluginCall call) {
        withKey(call, name -> {
            keys.remove(name);
            return new JSObject();
        });
    }

    // ---- the person ----

    /** Answers "yes", "no", or "unlocked" on a phone that has no lock to ask for. */
    @PluginMethod
    public void confirmPerson(PluginCall call) {
        KeyguardManager lock = (KeyguardManager) getContext().getSystemService(Context.KEYGUARD_SERVICE);
        if (!lock.isDeviceSecure()) {
            answer(call, "unlocked");
            return;
        }
        String reason = call.getString("reason", "");
        getActivity().runOnUiThread(() -> {
            // Behind another app the question could not appear, and would never be answered.
            if (asking || getActivity().getSupportFragmentManager().isStateSaved()) {
                answer(call, "no");
                return;
            }
            asking = true;
            try {
                BiometricPrompt prompt = new BiometricPrompt(
                    getActivity(),
                    ContextCompat.getMainExecutor(getContext()),
                    new BiometricPrompt.AuthenticationCallback() {
                        @Override
                        public void onAuthenticationSucceeded(@NonNull BiometricPrompt.AuthenticationResult result) {
                            asking = false;
                            answer(call, "yes");
                        }

                        @Override
                        public void onAuthenticationError(int code, @NonNull CharSequence message) {
                            asking = false;
                            boolean closed =
                                code == BiometricPrompt.ERROR_USER_CANCELED ||
                                code == BiometricPrompt.ERROR_NEGATIVE_BUTTON ||
                                code == BiometricPrompt.ERROR_CANCELED;
                            // Too many tries, for example: otherwise the button would seem dead.
                            if (!closed) Toast.makeText(getContext(), message, Toast.LENGTH_LONG).show();
                            answer(call, "no");
                        }
                    }
                );
                prompt.authenticate(
                    new BiometricPrompt.PromptInfo.Builder()
                        .setTitle("Confirm it is you")
                        .setSubtitle(reason)
                        // With the phone's own PIN allowed there is no Cancel button to name.
                        .setAllowedAuthenticators(Authenticators.BIOMETRIC_WEAK | Authenticators.DEVICE_CREDENTIAL)
                        .build()
                );
            } catch (RuntimeException error) {
                asking = false;
                answer(call, "no");
            }
        });
    }

    private void answer(PluginCall call, String value) {
        call.resolve(new JSObject().put("answer", value));
    }

    // ---- photos from other apps ----

    @Override
    protected void handleOnNewIntent(Intent intent) {
        super.handleOnNewIntent(intent);
        String action = intent.getAction();
        boolean one = Intent.ACTION_SEND.equals(action);
        if (!one && !Intent.ACTION_SEND_MULTIPLE.equals(action)) return;
        // Opening the app from the recent list repeats the old intent.
        if ((intent.getFlags() & Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0) return;
        List<Uri> uris = new ArrayList<>();
        try {
            if (one) {
                Uri uri = IntentCompat.getParcelableExtra(intent, Intent.EXTRA_STREAM, Uri.class);
                if (uri != null) uris.add(uri);
            } else {
                List<Uri> many = IntentCompat.getParcelableArrayListExtra(intent, Intent.EXTRA_STREAM, Uri.class);
                if (many != null) uris.addAll(many);
            }
        } catch (RuntimeException error) {
            return;
        }
        if (uris.isEmpty() && intent.getClipData() != null) {
            ClipData clip = intent.getClipData();
            for (int i = 0; i < clip.getItemCount(); i++) uris.add(clip.getItemAt(i).getUri());
        }
        intent.setAction(Intent.ACTION_MAIN);
        try {
            files.execute(() -> take(uris));
        } catch (RejectedExecutionException busy) {
            tellShared(new JSArray(), uris.size());
        }
    }

    private void take(List<Uri> uris) {
        JSArray taken = new JSArray();
        long until = System.nanoTime() + TimeUnit.SECONDS.toNanos(Shares.SECONDS);
        long room = Shares.MAX_TOTAL;
        for (Uri uri : uris) {
            if (taken.length() >= Shares.MOST) break;
            CancellationSignal signal = new CancellationSignal();
            try {
                Shares.Kept kept = Shares.within(files, until - System.nanoTime(), () -> copy(uri, signal));
                if (kept.bytes > room) continue;
                room -= kept.bytes;
                taken.put(new JSObject().put("path", kept.path).put("type", kept.type));
            } catch (Exception error) {
                signal.cancel();
            }
        }
        tellShared(taken, uris.size() - taken.length());
    }

    private Shares.Kept copy(Uri uri, CancellationSignal signal) throws IOException {
        String type = uri == null ? null : getContext().getContentResolver().getType(uri);
        if (uri == null || !Shares.accepts(uri.getScheme(), uri.getAuthority(), type, getContext().getPackageName())) throw new IOException("refused");
        try (
            AssetFileDescriptor file = getContext().getContentResolver().openAssetFileDescriptor(uri, "r", signal);
            InputStream input = file == null ? null : file.createInputStream()
        ) {
            return shares.keep(input, type);
        }
    }

    /** Kept until the screens listen: a share can be what starts the app. */
    private void tellShared(JSArray taken, int missed) {
        notifyListeners("share", new JSObject().put("files", taken).put("missed", missed), true);
    }

    // ---- files to keep ----

    /** Android's own save page: the person picks the place, so no permission is needed. */
    @PluginMethod
    public void saveText(PluginCall call) {
        Intent page = new Intent(Intent.ACTION_CREATE_DOCUMENT)
            .addCategory(Intent.CATEGORY_OPENABLE)
            .setType(call.getString("name", "").endsWith(".json") ? "application/json" : "text/markdown")
            .putExtra(Intent.EXTRA_TITLE, call.getString("name", "chat.md"));
        try {
            startActivityForResult(call, page, "textPlaceChosen");
        } catch (ActivityNotFoundException error) {
            call.reject("This phone has no app to save files with.");
        }
    }

    @ActivityCallback
    private void textPlaceChosen(PluginCall call, ActivityResult result) {
        if (call == null) return;
        Uri place = result.getResultCode() == Activity.RESULT_OK && result.getData() != null ? result.getData().getData() : null;
        if (place == null) {
            call.resolve(new JSObject().put("saved", false));
            return;
        }
        // Another app answers here: a file: address could name one of our own files.
        if (!"content".equals(place.getScheme())) {
            call.reject("The file could not be saved there.");
            return;
        }
        try {
            files.execute(() -> {
                try (OutputStream output = getContext().getContentResolver().openOutputStream(place, "wt")) {
                    if (output == null) throw new IOException("closed");
                    output.write(call.getString("text", "").getBytes(StandardCharsets.UTF_8));
                    call.resolve(new JSObject().put("saved", true));
                } catch (Exception error) {
                    call.reject("The file could not be saved there.");
                }
            });
        } catch (RejectedExecutionException busy) {
            call.reject("The phone is busy with other files. Try again.");
        }
    }

    // ---- the system bars ----

    /** The bars follow the theme chosen in the app, which can differ from the phone's. */
    @PluginMethod
    public void setDark(PluginCall call) {
        dark = call.getBoolean("dark", false);
        getActivity().runOnUiThread(() -> {
            paintBars();
            call.resolve();
        });
    }

    @Override
    protected void handleOnConfigurationChanged(Configuration config) {
        super.handleOnConfigurationChanged(config);
        // Capacitor repaints them for the phone's theme in its own post; ours goes after it.
        View view = getActivity().getWindow().getDecorView();
        view.post(() -> view.post(this::paintBars));
    }

    private void paintBars() {
        if (dark == null) return;
        Window window = getActivity().getWindow();
        WindowInsetsControllerCompat bars = WindowCompat.getInsetsController(window, window.getDecorView());
        bars.setAppearanceLightStatusBars(!dark);
        bars.setAppearanceLightNavigationBars(!dark);
        window.getDecorView().setBackgroundColor(Color.parseColor(dark ? "#201E1A" : "#F8F7F3"));
    }
}
