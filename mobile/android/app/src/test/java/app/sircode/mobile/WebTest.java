package app.sircode.mobile;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.BlockingQueue;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.TimeUnit;
import org.junit.After;
import org.junit.Before;
import org.junit.Test;

public class WebTest {

    /** One answer, or why there is none. */
    private static final class Said<T> implements Web.Heard<T> {

        private final BlockingQueue<Object[]> all = new LinkedBlockingQueue<>();

        @Override
        public void said(T value) {
            all.add(new Object[] { value, null });
        }

        @Override
        public void failed(String why) {
            all.add(new Object[] { null, why });
        }

        Object[] next() throws InterruptedException {
            Object[] next = all.poll(10, TimeUnit.SECONDS);
            if (next == null) throw new AssertionError("No answer came.");
            return next;
        }

        @SuppressWarnings("unchecked")
        T value() throws InterruptedException {
            Object[] next = next();
            assertNull(next[1]);
            return (T) next[0];
        }

        String why() throws InterruptedException {
            return (String) next()[1];
        }
    }

    private ServerSocket server;
    private final Web web = new Web(address -> true, false);

    @Before
    public void listen() throws IOException {
        server = new ServerSocket(0, 50, InetAddress.getLoopbackAddress());
    }

    @After
    public void stop() throws IOException {
        web.closeAll();
        server.close();
    }

    private String at(String path) {
        return "http://127.0.0.1:" + server.getLocalPort() + path;
    }

    /** What a caller sent, up to the end of its headers and, with a length, its body. */
    private static String heard(Socket socket) throws IOException {
        InputStream input = socket.getInputStream();
        ByteArrayOutputStream all = new ByteArrayOutputStream();
        int length = 0;
        while (true) {
            int next = input.read();
            if (next < 0) break;
            all.write(next);
            String text = all.toString("ISO-8859-1");
            int end = text.indexOf("\r\n\r\n");
            if (end < 0) continue;
            for (String line : text.substring(0, end).split("\r\n")) if (line.toLowerCase().startsWith("content-length:")) length = Integer.parseInt(line.substring(15).trim());
            if (text.length() >= end + 4 + length) return text;
        }
        return all.toString("ISO-8859-1");
    }

    private static void say(Socket socket, String text) throws IOException {
        OutputStream output = socket.getOutputStream();
        output.write(text.getBytes(StandardCharsets.ISO_8859_1));
        output.flush();
    }

    private static String chunk(String text) {
        return Integer.toHexString(text.length()) + "\r\n" + text + "\r\n";
    }

    private Said<byte[]> read(String id) {
        Said<byte[]> said = new Said<>();
        web.read(id, said);
        return said;
    }

    @Test
    public void givesAnAnswerWhileItIsWritten() throws Exception {
        Map<String, String> headers = new HashMap<>();
        headers.put("authorization", "Bearer key");
        headers.put("content-type", "application/json");
        Said<Web.Head> head = new Said<>();
        web.open("a", at("/v1/chat?x=1"), "POST", headers, "{\"ż\":1}".getBytes(StandardCharsets.UTF_8), head);
        try (Socket socket = server.accept()) {
            String asked = heard(socket);
            assertTrue(asked, asked.startsWith("POST /v1/chat?x=1 HTTP/1.1\r\n"));
            assertTrue(asked.toLowerCase().contains("authorization: bearer key\r\n"));
            assertTrue(asked.toLowerCase().contains("content-type: application/json\r\n"));
            assertTrue(new String(asked.getBytes(StandardCharsets.ISO_8859_1), StandardCharsets.UTF_8).endsWith("{\"ż\":1}"));
            say(socket, "HTTP/1.1 429 Slow\r\nset-cookie: a=1\r\nset-cookie: b=2\r\ntransfer-encoding: chunked\r\n\r\n");
            Web.Head got = head.value();
            assertEquals(429, got.status);
            assertEquals(2, got.headers.stream().filter(header -> header[0].equalsIgnoreCase("set-cookie")).count());

            say(socket, chunk("one"));
            assertEquals("one", new String(read("a").value()));
            Said<byte[]> later = read("a");
            Thread.sleep(50);
            assertTrue(later.all.isEmpty());
            say(socket, chunk("two"));
            assertEquals("two", new String(later.value()));
            say(socket, "0\r\n\r\n");
            assertNull(read("a").value());
            assertEquals("lost", read("a").why());
        }
    }

    @Test
    public void tellsThatAnAnswerBroke() throws Exception {
        Said<Web.Head> head = new Said<>();
        web.open("a", at("/"), "GET", Collections.emptyMap(), null, head);
        try (Socket socket = server.accept()) {
            heard(socket);
            say(socket, "HTTP/1.1 200 OK\r\ntransfer-encoding: chunked\r\n\r\n" + chunk("half"));
            head.value();
            assertEquals("half", new String(read("a").value()));
        }
        assertEquals("lost", read("a").why());
    }

    @Test
    public void closingEndsTheRequestAndWhoeverWaits() throws Exception {
        Said<Web.Head> head = new Said<>();
        web.open("a", at("/"), "GET", Collections.emptyMap(), null, head);
        try (Socket socket = server.accept()) {
            heard(socket);
            say(socket, "HTTP/1.1 200 OK\r\ntransfer-encoding: chunked\r\n\r\n");
            head.value();
            Said<byte[]> waiting = read("a");
            web.close("a");
            assertEquals("lost", waiting.why());
            socket.setSoTimeout(10_000);
            assertEquals(-1, socket.getInputStream().read());
        }
        // One that nobody answered yet.
        Said<Web.Head> silent = new Said<>();
        web.open("b", at("/"), "GET", Collections.emptyMap(), null, silent);
        try (Socket socket = server.accept()) {
            heard(socket);
            web.closeAll();
            assertEquals("lost", silent.why());
        }
    }

    @Test
    public void aLongAnswerIsWholeAlsoWhenItIsReadLate() throws Exception {
        byte[] large = new byte[5_000_000];
        for (int i = 0; i < large.length; i++) large[i] = (byte) (i * 31 + (i >> 8));
        Said<Web.Head> head = new Said<>();
        web.open("a", at("/"), "GET", Collections.emptyMap(), null, head);
        try (Socket socket = server.accept()) {
            heard(socket);
            Thread sending = new Thread(() -> {
                try {
                    say(socket, "HTTP/1.1 200 OK\r\ncontent-length: " + large.length + "\r\n\r\n");
                    socket.getOutputStream().write(large);
                } catch (IOException error) {
                    throw new RuntimeException(error);
                }
            });
            sending.start();
            head.value();
            Thread.sleep(200);
            assertTrue("The rest waits at the other end.", sending.isAlive());
            ByteArrayOutputStream all = new ByteArrayOutputStream();
            for (byte[] piece; (piece = read("a").value()) != null; ) all.write(piece);
            assertArrayEquals(large, all.toByteArray());
        }
    }

    @Test
    public void aRedirectIsTheAnswer() throws Exception {
        Said<Web.Head> head = new Said<>();
        web.open("a", at("/"), "GET", Collections.emptyMap(), null, head);
        try (Socket socket = server.accept()) {
            heard(socket);
            say(socket, "HTTP/1.1 302 Found\r\nlocation: https://example.com/\r\ncontent-length: 0\r\n\r\n");
            Web.Head got = head.value();
            assertEquals(302, got.status);
            assertTrue(got.headers.stream().anyMatch(header -> header[1].equals("https://example.com/")));
        }
    }

    private static String opening(Web web, String url, Map<String, String> headers) throws InterruptedException {
        Said<Web.Head> head = new Said<>();
        web.open("x", url, "GET", headers, null, head);
        return head.why();
    }

    @Test
    public void asksOnlyTheInternetAndOnlySecurely() throws Exception {
        Web real = new Web();
        Map<String, String> none = Collections.emptyMap();
        for (String url : Arrays.asList("https://127.0.0.1/", "https://192.168.1.1/", "https://[::1]/", "https://[::ffff:10.0.0.1]/", "https://[fe80::1]/", "https://localhost/")) assertEquals(url, "private", opening(real, url, none));
        for (String url : Arrays.asList("http://example.com/", "file:///etc/hosts", "nonsense", "")) assertEquals(url, "wrong", opening(real, url, none));
        assertEquals("wrong", opening(real, "https://example.com/", Collections.singletonMap("authorization", "a\nb")));
    }

    private static InetAddress ip(String text) throws IOException {
        return InetAddress.getByName(text);
    }

    @Test
    public void knowsWhatIsPublic() throws Exception {
        for (String text : Arrays.asList("8.8.8.8", "1.1.1.1", "172.32.0.1", "100.128.0.1", "2606:4700::1111", "2001:4860:4860::8888", "64:ff9b::808:808")) assertTrue(text, Web.isPublic(ip(text)));
        for (String text : Arrays.asList(
            "0.0.0.0", "10.1.2.3", "100.64.0.1", "127.0.0.1", "169.254.169.254", "172.16.0.1", "172.31.255.255", "192.0.0.1", "192.168.0.1", "198.18.0.1", "203.0.113.9", "224.0.0.1", "255.255.255.255",
            "::", "::1", "fc00::1", "fd12::1", "fe80::1", "ff02::1", "2001:db8::1", "2001::1", "2002:a00:1::1", "64:ff9b::a00:1", "64:ff9b:1::808:808"
        )) assertFalse(text, Web.isPublic(ip(text)));
    }
}
