package app.sircode.mobile;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import java.io.DataOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.file.Files;
import java.security.MessageDigest;
import java.util.Arrays;
import org.junit.Before;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

public class MirrorTest {

    @Rule
    public TemporaryFolder folder = new TemporaryFolder();

    private Mirror mirror;

    @Before
    public void start() throws IOException {
        mirror = again();
    }

    private Mirror again() throws IOException {
        Mirror next = new Mirror(new File(folder.getRoot(), "agent"));
        next.start();
        return next;
    }

    private static byte[] block(int value, int length) {
        byte[] data = new byte[length];
        Arrays.fill(data, (byte) value);
        return data;
    }

    @Test
    public void takesAllChangesOfOneMomentOrNone() throws IOException {
        assertEquals(0, mirror.size());
        mirror.put(true, 0, block(1, Mirror.BLOCK));
        mirror.put(false, Mirror.BLOCK, block(2, 100));
        assertEquals(0, mirror.size());
        mirror.commit(Mirror.BLOCK + 100);
        assertEquals(Mirror.BLOCK + 100, mirror.size());

        // The app ends before the rest came.
        mirror.put(true, 0, block(9, Mirror.BLOCK));
        mirror = again();
        assertArrayEquals(block(1, 10), mirror.read(0, 10));

        // What did not become whole is not in the next one.
        mirror.put(true, 0, block(8, 10));
        mirror.put(true, Mirror.BLOCK, block(3, 50));
        mirror.commit(Mirror.BLOCK + 50);
        assertArrayEquals(block(1, 10), mirror.read(0, 10));
        assertArrayEquals(block(3, 50), mirror.read(Mirror.BLOCK, 1000));
    }

    @Test
    public void finishesChangesThatWereInterrupted() throws IOException {
        mirror.put(true, 0, block(1, 300));
        mirror.commit(300);
        try (DataOutputStream out = new DataOutputStream(new FileOutputStream(new File(folder.getRoot(), "agent/chats.changes")))) {
            out.writeLong(100);
            out.writeInt(100);
            out.write(block(5, 100));
            out.writeLong(-1);
            out.writeLong(200);
        }
        mirror = again();
        assertEquals(200, mirror.size());
        assertArrayEquals(block(1, 100), mirror.read(0, 100));
        assertArrayEquals(block(5, 100), mirror.read(100, 100));
        assertEquals(1, new File(folder.getRoot(), "agent").list().length);
    }

    @Test
    public void aBlockWrittenTwiceIsTheLaterOne() throws IOException {
        mirror.put(true, 0, block(1, 100));
        mirror.put(false, 0, block(2, 100));
        mirror.commit(100);
        assertArrayEquals(block(2, 100), mirror.read(0, 100));
    }

    @Test
    public void sumsEachBlock() throws Exception {
        mirror.put(true, 0, block(1, Mirror.BLOCK));
        mirror.put(false, Mirror.BLOCK, block(2, 7));
        mirror.commit(Mirror.BLOCK + 7);
        byte[] sums = mirror.sums();
        assertEquals(2 * Mirror.SUM, sums.length);
        byte[] last = MessageDigest.getInstance("SHA-256").digest(block(2, 7));
        assertArrayEquals(Arrays.copyOf(last, Mirror.SUM), Arrays.copyOfRange(sums, Mirror.SUM, 2 * Mirror.SUM));
    }

    @Test
    public void clearsEverything() throws IOException {
        mirror.put(true, 0, block(1, 100));
        mirror.commit(100);
        mirror.put(true, 0, block(1, 100));
        mirror.clear();
        assertEquals(0, mirror.size());
        assertEquals(0, new File(folder.getRoot(), "agent").list().length);
        assertFalse(Files.exists(new File(folder.getRoot(), "agent/chats.db").toPath()));
        assertTrue(again().size() == 0);
    }
}
