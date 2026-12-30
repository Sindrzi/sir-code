package app.sircode.mobile;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.nio.file.Files;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeoutException;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

public class SharesTest {

    private static final String OWN = "app.sircode.mobile";

    @Rule
    public TemporaryFolder cache = new TemporaryFolder();

    @Test
    public void takesPicturesOfOtherApps() {
        assertTrue(Shares.accepts("content", "media", "image/jpeg", OWN));
        assertTrue(Shares.accepts("content", "0@com.google.android.apps.photos.contentprovider", "image/png", OWN));
    }

    @Test
    public void refusesOurOwnFilesAndEverythingElse() {
        assertFalse(Shares.accepts("content", OWN + ".fileprovider", "image/png", OWN));
        assertFalse(Shares.accepts("content", "0@" + OWN + ".fileprovider", "image/png", OWN));
        assertFalse(Shares.accepts("file", "", "image/png", OWN));
        assertFalse(Shares.accepts("content", "media", "text/html", OWN));
        assertFalse(Shares.accepts("content", null, "image/png", OWN));
        assertFalse(Shares.accepts("content", "media", null, OWN));
    }

    @Test
    public void keepsACopyAndClearsIt() throws IOException {
        Shares shares = new Shares(cache.getRoot());
        String path = shares.keep(new ByteArrayInputStream(new byte[] { 1, 2, 3 }), "image/png").path;
        assertArrayEquals(new byte[] { 1, 2, 3 }, Files.readAllBytes(new File(path).toPath()));
        shares.clear(new File(path).lastModified());
        assertTrue("one that just arrived stays", new File(path).exists());
        shares.clear(Long.MAX_VALUE);
        assertFalse(new File(path).exists());
    }

    @Test(timeout = 5000)
    public void givesUpOnAnAppThatNeverAnswers() throws Exception {
        ExecutorService pool = Executors.newSingleThreadExecutor();
        CountDownLatch stopped = new CountDownLatch(1);
        assertThrows(TimeoutException.class, () ->
            Shares.within(pool, 50_000_000, () -> {
                try {
                    Thread.sleep(60_000);
                } finally {
                    stopped.countDown();
                }
                return null;
            })
        );
        stopped.await();
        assertEquals("next", Shares.within(pool, 2_000_000_000, () -> "next"));
        pool.shutdownNow();
    }

    @Test
    public void leavesNothingBehindWhenTooLarge() {
        Shares shares = new Shares(cache.getRoot());
        InputStream endless = new InputStream() {
            @Override
            public int read() {
                return 0;
            }
        };
        assertThrows(IOException.class, () -> shares.keep(endless, "image/png"));
        assertEquals(0, new File(cache.getRoot(), "shared").listFiles().length);
    }
}
