package app.sircode.mobile;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.concurrent.Callable;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;

/** Copies of photos other apps shared, kept in the cache until the screens read them. */
final class Shares {

    static final int MOST = 10;
    static final long MAX_BYTES = 25L * 1024 * 1024;
    static final long MAX_TOTAL = 60L * 1024 * 1024;
    /** For one share, however many photos it has. */
    static final int SECONDS = 30;

    static final class Kept {

        final String path;
        final String type;
        final long bytes;

        Kept(String path, String type, long bytes) {
            this.path = path;
            this.type = type;
            this.bytes = bytes;
        }
    }

    private final File folder;

    Shares(File cache) {
        folder = new File(cache, "shared");
    }

    /**
     * Only pictures another app hands over. A link to our own files is refused:
     * any app can send one, and it would put private files into a message.
     */
    static boolean accepts(String scheme, String authority, String type, String ownPackage) {
        if (!"content".equals(scheme) || authority == null || type == null || !type.startsWith("image/")) return false;
        // "0@app.name.provider" names the same provider for user 0.
        String host = authority.substring(authority.lastIndexOf('@') + 1);
        return !host.equals(ownPackage) && !host.startsWith(ownPackage + ".");
    }

    /** The answer, or an error when it takes longer: another app may never finish. */
    static <T> T within(ExecutorService pool, long nanos, Callable<T> work) throws Exception {
        Future<T> future = pool.submit(work);
        try {
            return future.get(Math.max(0, nanos), TimeUnit.NANOSECONDS);
        } finally {
            future.cancel(true);
        }
    }

    Kept keep(InputStream input, String type) throws IOException {
        if (input == null) throw new IOException("empty");
        folder.mkdirs();
        File file = File.createTempFile("photo", null, folder);
        long total = 0;
        try (OutputStream output = new FileOutputStream(file)) {
            byte[] buffer = new byte[64 * 1024];
            for (int read; (read = input.read(buffer)) > 0;) {
                total += read;
                if (total > MAX_BYTES) throw new IOException("too large");
                if (Thread.interrupted()) throw new IOException("too slow");
                output.write(buffer, 0, read);
            }
        } catch (IOException error) {
            file.delete();
            throw error;
        }
        return new Kept(file.getAbsolutePath(), type, total);
    }

    void clear(long before) {
        File[] files = folder.listFiles();
        if (files != null) for (File file : files) if (file.lastModified() < before) file.delete();
    }
}
