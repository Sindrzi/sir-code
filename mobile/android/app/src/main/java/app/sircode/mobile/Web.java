package app.sircode.mobile;

import java.io.IOException;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.Proxy;
import java.net.SocketTimeoutException;
import java.net.UnknownHostException;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.TimeUnit;
import java.util.function.Predicate;
import javax.net.ssl.SSLException;
import okhttp3.Call;
import okhttp3.Callback;
import okhttp3.Dispatcher;
import okhttp3.Dns;
import okhttp3.HttpUrl;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;
import okio.Buffer;
import okio.BufferedSource;

/**
 * The way out of an agent that works in the phone. The web view would refuse
 * most of the services it asks, which answer no page of another site. Nothing
 * of the person's own network can be reached here: a name counts as what it
 * stands for, and that very address is the one connected to.
 *
 * An answer comes in pieces as it is written, so that a reply can be read
 * while it is made. Where a redirect leads is the caller's to follow.
 */
final class Web {

    /** The most of one answer that waits here, and the most handed over at once. */
    private static final int WAITING = 1 << 20;
    private static final int PIECE = 1 << 18;

    interface Heard<T> {
        void said(T value);

        /** One of: private, unknown, secure, time, lost, wrong. Nothing of the address, which may hold a key. */
        void failed(String why);
    }

    static final class Head {

        final int status;
        final List<String[]> headers = new ArrayList<>();

        Head(Response response) {
            status = response.code();
            for (int i = 0; i < response.headers().size(); i++) headers.add(new String[] { response.headers().name(i), response.headers().value(i) });
        }
    }

    private static final class PrivateAddress extends UnknownHostException {}

    private final Predicate<InetAddress> mayAsk;
    private final boolean secure;
    private final OkHttpClient client;
    private final Map<String, Flow> flows = new ConcurrentHashMap<>();

    Web() {
        this(Web::isPublic, true);
    }

    /** With rules of its own only for the tests. */
    Web(Predicate<InetAddress> mayAsk, boolean secure) {
        this.mayAsk = mayAsk;
        this.secure = secure;
        Dispatcher dispatcher = new Dispatcher();
        dispatcher.setMaxRequests(64);
        // Several replies and their helpers often ask the same service.
        dispatcher.setMaxRequestsPerHost(32);
        client = new OkHttpClient.Builder()
            .dispatcher(dispatcher)
            .dns(this::lookUp)
            .proxy(Proxy.NO_PROXY)
            .followRedirects(false)
            .followSslRedirects(false)
            .connectTimeout(20, TimeUnit.SECONDS)
            .writeTimeout(60, TimeUnit.SECONDS)
            // A model can think for minutes without a word. Who asks has limits of its own.
            .readTimeout(10, TimeUnit.MINUTES)
            .pingInterval(30, TimeUnit.SECONDS)
            .build();
    }

    private List<InetAddress> lookUp(String host) throws UnknownHostException {
        List<InetAddress> found = new ArrayList<>();
        for (InetAddress address : Dns.SYSTEM.lookup(host)) if (mayAsk.test(address)) found.add(address);
        if (found.isEmpty()) throw new PrivateAddress();
        return found;
    }

    /** An address on the internet itself, and not in a home, an office or the phone. */
    static boolean isPublic(InetAddress address) {
        byte[] raw = address.getAddress();
        if (address instanceof Inet4Address) return isPublic4(raw, 0);
        int first = ((raw[0] & 255) << 8) | (raw[1] & 255);
        int second = ((raw[2] & 255) << 8) | (raw[3] & 255);
        // 64:ff9b::/96 is how a mobile network without IPv4 reaches an IPv4 address.
        if (first == 0x64 && second == 0xff9b) {
            for (int i = 4; i < 12; i++) if (raw[i] != 0) return false;
            return isPublic4(raw, 12);
        }
        return first >= 0x2000 && first < 0x4000 && first != 0x2002 && !(first == 0x2001 && (second < 0x200 || second == 0xdb8));
    }

    private static boolean isPublic4(byte[] raw, int at) {
        int a = raw[at] & 255;
        int b = raw[at + 1] & 255;
        int c = raw[at + 2] & 255;
        return !(
            a == 0 ||
            a == 10 ||
            a == 127 ||
            a >= 224 ||
            (a == 100 && b >= 64 && b < 128) ||
            (a == 169 && b == 254) ||
            (a == 172 && b >= 16 && b < 32) ||
            (a == 192 && (b == 168 || (b == 0 && (c == 0 || c == 2)))) ||
            (a == 198 && (b == 18 || b == 19 || (b == 51 && c == 100))) ||
            (a == 203 && b == 0 && c == 113)
        );
    }

    void open(String id, String address, String method, Map<String, String> headers, byte[] body, Heard<Head> heard) {
        Request request;
        try {
            HttpUrl url = HttpUrl.get(address);
            if (secure && !url.isHttps()) throw new IllegalArgumentException();
            // A name is looked up through lookUp; an address that is written out is not.
            if (url.host().indexOf(':') >= 0 || url.host().matches("[0-9.]+")) {
                if (!mayAsk.test(InetAddress.getByName(url.host()))) throw new PrivateAddress();
            }
            boolean needsBody = method.equals("POST") || method.equals("PUT") || method.equals("PATCH");
            boolean takesBody = !method.equals("GET") && !method.equals("HEAD");
            Request.Builder builder = new Request.Builder()
                .url(url)
                .method(method, takesBody && (body != null || needsBody) ? RequestBody.create(body == null ? new byte[0] : body) : null);
            for (Map.Entry<String, String> header : headers.entrySet()) builder.header(header.getKey(), header.getValue());
            request = builder.build();
        } catch (UnknownHostException error) {
            heard.failed(reason(error));
            return;
        } catch (IllegalArgumentException error) {
            heard.failed("wrong");
            return;
        }
        Flow flow = new Flow(id, client.newCall(request), heard);
        Flow before = flows.put(id, flow);
        if (before != null) before.close();
        flow.call.enqueue(flow);
    }

    /** The next piece of an answer, as soon as there is one; null at its end. */
    void read(String id, Heard<byte[]> heard) {
        Flow flow = flows.get(id);
        if (flow == null) heard.failed("lost");
        else flow.read(heard);
    }

    void close(String id) {
        Flow flow = flows.remove(id);
        if (flow != null) flow.close();
    }

    void closeAll() {
        for (String id : flows.keySet()) close(id);
    }

    private static String reason(IOException error) {
        if (error instanceof PrivateAddress) return "private";
        if (error instanceof UnknownHostException) return "unknown";
        if (error instanceof SSLException) return "secure";
        if (error instanceof SocketTimeoutException) return "time";
        return "lost";
    }

    private final class Flow implements Callback {

        final Call call;
        private final String id;
        private final Heard<Head> opened;
        private final Buffer waiting = new Buffer();
        private Heard<byte[]> reader;
        private boolean ended = false;
        private boolean closed = false;
        private String broken;

        Flow(String id, Call call, Heard<Head> opened) {
            this.id = id;
            this.call = call;
            this.opened = opened;
        }

        @Override
        public void onFailure(Call call, IOException error) {
            flows.remove(id, this);
            opened.failed(reason(error));
        }

        @Override
        public void onResponse(Call call, Response response) {
            opened.said(new Head(response));
            String why = null;
            try (response) {
                BufferedSource source = response.body().source();
                Buffer piece = new Buffer();
                while (source.read(piece, 8192) >= 0) {
                    synchronized (this) {
                        waiting.writeAll(piece);
                    }
                    give();
                    synchronized (this) {
                        while (waiting.size() >= WAITING && !closed) wait();
                    }
                }
            } catch (IOException error) {
                why = reason(error);
            } catch (InterruptedException error) {
                why = "lost";
            }
            synchronized (this) {
                ended = true;
                broken = why;
            }
            give();
        }

        void read(Heard<byte[]> heard) {
            synchronized (this) {
                reader = heard;
            }
            give();
        }

        /** Whoever waits is told outside the lock: it may ask for more at once. */
        private void give() {
            Heard<byte[]> to;
            byte[] piece = null;
            String why = null;
            synchronized (this) {
                if (reader == null || (waiting.size() == 0 && !ended && !closed)) return;
                to = reader;
                reader = null;
                if (closed) why = "lost";
                else if (waiting.size() > 0) {
                    try {
                        piece = waiting.readByteArray(Math.min(PIECE, waiting.size()));
                    } catch (IOException never) {
                        why = "lost";
                    }
                    notifyAll();
                } else {
                    why = broken;
                    flows.remove(id, this);
                }
            }
            if (why != null) to.failed(why);
            else to.said(piece);
        }

        void close() {
            synchronized (this) {
                closed = true;
                notifyAll();
            }
            call.cancel();
            give();
        }
    }
}
