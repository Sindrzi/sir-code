package app.sircode.mobile;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyPermanentlyInvalidatedException;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.security.UnrecoverableKeyException;
import javax.crypto.AEADBadTagException;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/**
 * Small secrets, encrypted with a key that never leaves the Android Keystore.
 * The app's private files hold only the encrypted text.
 */
final class Keys {

    private static final String STORE = "AndroidKeyStore";
    private static final String ALIAS = "sircode.phone";
    private static final int IV = 12;

    private final SharedPreferences saved;

    Keys(Context context) {
        saved = context.getSharedPreferences("keys", Context.MODE_PRIVATE);
    }

    private SecretKey key(boolean create) throws Exception {
        KeyStore store = KeyStore.getInstance(STORE);
        store.load(null);
        SecretKey key = null;
        try {
            key = (SecretKey) store.getKey(ALIAS, null);
        } catch (UnrecoverableKeyException broken) {
            // Pairing again must be able to repair it; only reading must not delete.
            if (!create) throw broken;
            store.deleteEntry(ALIAS);
        }
        if (key != null || !create) return key;
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, STORE);
        generator.init(
            new KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setKeySize(256)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .build()
        );
        return generator.generateKey();
    }

    /** Null when nothing is saved, or when the phone lost the key to it: then it pairs again. */
    String get(String name) throws Exception {
        String text = saved.getString(name, null);
        SecretKey key = text == null ? null : key(false);
        if (key == null) return null;
        try {
            byte[] box = Base64.decode(text, Base64.NO_WRAP);
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(128, box, 0, IV));
            // Tied to its name, so one saved value cannot be put in another's place.
            cipher.updateAAD(name.getBytes(StandardCharsets.UTF_8));
            return new String(cipher.doFinal(box, IV, box.length - IV), StandardCharsets.UTF_8);
        } catch (AEADBadTagException | KeyPermanentlyInvalidatedException lost) {
            return null;
        }
    }

    void set(String name, String value) throws Exception {
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.ENCRYPT_MODE, key(true));
        cipher.updateAAD(name.getBytes(StandardCharsets.UTF_8));
        byte[] body = cipher.doFinal(value.getBytes(StandardCharsets.UTF_8));
        byte[] iv = cipher.getIV();
        byte[] box = new byte[IV + body.length];
        System.arraycopy(iv, 0, box, 0, IV);
        System.arraycopy(body, 0, box, IV, body.length);
        save(saved.edit().putString(name, Base64.encodeToString(box, Base64.NO_WRAP)));
    }

    void remove(String name) throws Exception {
        save(saved.edit().remove(name));
    }

    /** Written before we answer: a pairing the phone then forgets would lock it out. */
    private void save(SharedPreferences.Editor editor) throws Exception {
        if (!editor.commit()) throw new java.io.IOException("not written");
    }
}
