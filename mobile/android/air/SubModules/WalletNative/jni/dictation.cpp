#include <jni.h>
#include <cstring>

extern "C" {
#include "Dictation.h"

// TinyASR emits standard UTF-8. NewStringUTF expects JNI's modified UTF-8.
static jbyteArray bytes(JNIEnv *env, const char *text) {
    if (!text) return nullptr;
    const auto size = static_cast<jsize>(strlen(text));
    auto result = env->NewByteArray(size);
    if (result) env->SetByteArrayRegion(result, 0, size, reinterpret_cast<const jbyte *>(text));
    return result;
}

JNIEXPORT jstring JNICALL
Java_io_mywallet_n_utils_NativeDictation_catalog(JNIEnv *env, jclass) {
    return env->NewStringUTF(dictation_catalog());
}

JNIEXPORT jlong JNICALL
Java_io_mywallet_n_utils_NativeDictation_open(JNIEnv *env, jclass, jstring model, jstring vad, jstring lang) {
    const char *path = env->GetStringUTFChars(model, nullptr);
    if (!path) return 0;
    const char *detector = env->GetStringUTFChars(vad, nullptr);
    const char *language = detector ? env->GetStringUTFChars(lang, nullptr) : nullptr;
    auto session = language ? dictation_open(path, detector, language) : nullptr;
    if (language) env->ReleaseStringUTFChars(lang, language);
    if (detector) env->ReleaseStringUTFChars(vad, detector);
    env->ReleaseStringUTFChars(model, path);
    return reinterpret_cast<jlong>(session);
}

JNIEXPORT jbyteArray JNICALL
Java_io_mywallet_n_utils_NativeDictation_push(JNIEnv *env, jclass, jlong handle, jbyteArray pcm) {
    auto size = env->GetArrayLength(pcm);
    auto data = env->GetByteArrayElements(pcm, nullptr);
    if (!data) return nullptr;
    auto text = dictation_push(reinterpret_cast<DictationSession *>(handle),
                               reinterpret_cast<const uint8_t *>(data), size);
    env->ReleaseByteArrayElements(pcm, data, JNI_ABORT);
    return bytes(env, text);
}

JNIEXPORT jbyteArray JNICALL
Java_io_mywallet_n_utils_NativeDictation_finish(JNIEnv *env, jclass, jlong handle) {
    return bytes(env, dictation_finish(reinterpret_cast<DictationSession *>(handle)));
}

JNIEXPORT jint JNICALL
Java_io_mywallet_n_utils_NativeDictation_stable(JNIEnv *, jclass, jlong handle) {
    return static_cast<jint>(dictation_stable(reinterpret_cast<DictationSession *>(handle)));
}

JNIEXPORT void JNICALL
Java_io_mywallet_n_utils_NativeDictation_close(JNIEnv *, jclass, jlong handle) {
    dictation_close(reinterpret_cast<DictationSession *>(handle));
}
}
