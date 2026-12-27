package io.mywallet.n.utils;

public final class NativeDictation {
    static {
        System.loadLibrary("tinyasr");
    }

    private NativeDictation() {}

    public static native String catalog();
    public static native long open(String model, String vad, String language);
    public static native byte[] push(long handle, byte[] pcm);
    public static native byte[] finish(long handle);
    /** Bytes at the start of the last result that recognition has committed; it may still revise the rest */
    public static native int stable(long handle);
    public static native void close(long handle);
}
