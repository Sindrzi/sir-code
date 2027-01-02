package app.sircode.mobile;

import java.io.BufferedInputStream;
import java.io.DataInputStream;
import java.io.DataOutputStream;
import java.io.EOFException;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.RandomAccessFile;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;

/**
 * A second copy of the database of an agent that works in the phone. The first
 * is in the web view's storage, which Android empties on its own when the phone
 * is almost full, and these chats are nowhere else.
 *
 * It is always the whole database as it was at one moment: changes are written
 * beside it first, and only once all of them are there do they go in. What was
 * interrupted then is finished at the next start.
 */
final class Mirror {

    static final int BLOCK = 1 << 16;
    /** Of each block's hash. */
    static final int SUM = 16;
    private static final long END = -1;

    private final File copy;
    /** Changes that still come. */
    private final File coming;
    /** All changes of one moment, to be written into the copy. */
    private final File whole;
    private DataOutputStream out;
    private FileOutputStream file;

    Mirror(File folder) {
        copy = new File(folder, "chats.db");
        coming = new File(folder, "chats.coming");
        whole = new File(folder, "chats.changes");
    }

    /** Before anything else. */
    void start() throws IOException {
        File folder = copy.getParentFile();
        if (!folder.isDirectory() && !folder.mkdirs()) throw new IOException("folder");
        drop();
        if (whole.exists()) apply();
    }

    long size() {
        return copy.length();
    }

    byte[] read(long at, int length) throws IOException {
        try (RandomAccessFile input = new RandomAccessFile(copy, "r")) {
            byte[] data = new byte[(int) Math.max(0, Math.min(length, input.length() - at))];
            input.seek(at);
            input.readFully(data);
            return data;
        }
    }

    /** The start of the SHA-256 of each block, one after the other. */
    byte[] sums() throws IOException {
        int blocks = (int) ((copy.length() + BLOCK - 1) / BLOCK);
        byte[] sums = new byte[blocks * SUM];
        byte[] data = new byte[BLOCK];
        try (FileInputStream input = new FileInputStream(copy)) {
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            for (int block = 0; block < blocks; block++) {
                int have = 0;
                for (int more; have < BLOCK && (more = input.read(data, have, BLOCK - have)) > 0; ) have += more;
                digest.update(data, 0, have);
                System.arraycopy(digest.digest(), 0, sums, block * SUM, SUM);
            }
        } catch (NoSuchAlgorithmException never) {
            throw new IOException(never);
        }
        return sums;
    }

    /** Takes a change. With `fresh` those before it, which never became whole, are dropped. */
    void put(boolean fresh, long at, byte[] data) throws IOException {
        if (fresh) drop();
        if (at < 0) throw new IOException("place");
        if (out == null) {
            file = new FileOutputStream(coming);
            out = new DataOutputStream(new java.io.BufferedOutputStream(file, BLOCK));
        }
        out.writeLong(at);
        out.writeInt(data.length);
        out.write(data);
    }

    /** That was all of them: the copy is now as the database was, `size` bytes long. */
    void commit(long size) throws IOException {
        if (out == null) throw new IOException("empty");
        out.writeLong(END);
        out.writeLong(size);
        out.flush();
        file.getFD().sync();
        out.close();
        out = null;
        if (!coming.renameTo(whole)) throw new IOException("rename");
        apply();
    }

    void clear() throws IOException {
        drop();
        for (File each : new File[] { whole, copy }) if (each.exists() && !each.delete()) throw new IOException("delete");
    }

    private void drop() throws IOException {
        if (out != null) {
            out.close();
            out = null;
        }
        if (coming.exists() && !coming.delete()) throw new IOException("delete");
    }

    /** Can be done again from the start when it was interrupted. */
    private void apply() throws IOException {
        try (DataInputStream input = new DataInputStream(new BufferedInputStream(new FileInputStream(whole), BLOCK)); RandomAccessFile output = new RandomAccessFile(copy, "rw")) {
            byte[] data = new byte[BLOCK];
            for (long at; (at = input.readLong()) != END; ) {
                int left = input.readInt();
                output.seek(at);
                while (left > 0) {
                    int got = input.read(data, 0, Math.min(BLOCK, left));
                    if (got < 0) throw new EOFException();
                    output.write(data, 0, got);
                    left -= got;
                }
            }
            output.setLength(input.readLong());
            output.getFD().sync();
        }
        if (!whole.delete()) throw new IOException("delete");
    }
}
