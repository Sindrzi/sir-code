package app.sircode.mobile;

import android.util.Base64;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.util.HashMap;
import java.util.Iterator;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONArray;
import org.json.JSONObject;

/** What an agent that works in the phone itself (mobile/src/engine.ts) needs from Android: the way out, and a second copy of its database. */
@CapacitorPlugin(name = "Agent")
public class AgentPlugin extends Plugin {

    private final ExecutorService files = Executors.newSingleThreadExecutor();
    private final Web web = new Web();
    private Mirror mirror;

    @Override
    public void load() {
        mirror = new Mirror(new File(getContext().getNoBackupFilesDir(), "agent"));
    }

    @Override
    protected void handleOnDestroy() {
        web.closeAll();
        files.shutdown();
        super.handleOnDestroy();
    }

    private static String text(byte[] data) {
        return Base64.encodeToString(data, Base64.NO_WRAP);
    }

    // ---- the way out ----

    @PluginMethod
    public void webOpen(PluginCall call) {
        Map<String, String> headers = new HashMap<>();
        JSObject given = call.getObject("headers", new JSObject());
        for (Iterator<String> names = given.keys(); names.hasNext(); ) {
            String name = names.next();
            headers.put(name, given.getString(name, ""));
        }
        String body = call.getString("body");
        web.open(
            call.getString("id", ""),
            call.getString("url", ""),
            call.getString("method", "GET"),
            headers,
            body == null ? null : Base64.decode(body, Base64.DEFAULT),
            new Web.Heard<Web.Head>() {
                @Override
                public void said(Web.Head head) {
                    JSArray all = new JSArray();
                    for (String[] header : head.headers) all.put(new JSArray().put(header[0]).put(header[1]));
                    call.resolve(new JSObject().put("status", head.status).put("headers", all));
                }

                @Override
                public void failed(String why) {
                    call.resolve(new JSObject().put("failed", why));
                }
            }
        );
    }

    @PluginMethod
    public void webRead(PluginCall call) {
        web.read(
            call.getString("id", ""),
            new Web.Heard<byte[]>() {
                @Override
                public void said(byte[] piece) {
                    call.resolve(piece == null ? new JSObject().put("done", true) : new JSObject().put("data", text(piece)));
                }

                @Override
                public void failed(String why) {
                    call.resolve(new JSObject().put("failed", why));
                }
            }
        );
    }

    /** One answer nobody reads any more, or all of them when a new engine starts. */
    @PluginMethod
    public void webClose(PluginCall call) {
        String id = call.getString("id");
        if (id == null) web.closeAll();
        else web.close(id);
        call.resolve();
    }

    // ---- the second copy ----

    private interface Work {
        JSObject run() throws Exception;
    }

    private void withCopy(PluginCall call, Work work) {
        files.execute(() -> {
            try {
                call.resolve(work.run());
            } catch (Exception error) {
                call.reject("The copy in the app's files did not work (" + error.getClass().getSimpleName() + ").");
            }
        });
    }

    /** The first call of every engine. */
    @PluginMethod
    public void copyStart(PluginCall call) {
        withCopy(call, () -> {
            mirror.start();
            return new JSObject().put("size", mirror.size()).put("head", text(mirror.size() > 0 ? mirror.read(0, 100) : new byte[0]));
        });
    }

    @PluginMethod
    public void copySums(PluginCall call) {
        withCopy(call, () -> new JSObject().put("sums", text(mirror.sums())));
    }

    @PluginMethod
    public void copyRead(PluginCall call) {
        withCopy(call, () -> new JSObject().put("data", text(mirror.read(call.getLong("at", 0L), call.getInt("length", 0)))));
    }

    /** `blocks` are [place, data]. With `size` they were the last of one moment. */
    @PluginMethod
    public void copyPut(PluginCall call) {
        withCopy(call, () -> {
            JSONArray blocks = call.getArray("blocks");
            boolean fresh = call.getBoolean("fresh", false);
            for (int i = 0; i < blocks.length(); i++) {
                JSONArray block = blocks.getJSONArray(i);
                mirror.put(fresh && i == 0, block.getLong(0), Base64.decode(block.getString(1), Base64.DEFAULT));
            }
            Object size = call.getData().opt("size");
            if (size != null && size != JSONObject.NULL) mirror.commit(((Number) size).longValue());
            return new JSObject();
        });
    }

    @PluginMethod
    public void copyClear(PluginCall call) {
        withCopy(call, () -> {
            mirror.clear();
            return new JSObject();
        });
    }
}
