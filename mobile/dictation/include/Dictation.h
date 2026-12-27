#pragma once
#include <stdint.h>
#include <stddef.h>

const char *dictation_catalog(void);

// A single recording. Serialize all calls, including destruction. The UTF-8
// result is borrowed until the next call. NULL indicates recognition failure.
typedef struct DictationSession DictationSession;
DictationSession *dictation_open(const char *model_path, const char *vad_path, const char *language);
const char *dictation_push(DictationSession *session, const uint8_t *pcm16le, size_t bytes);
const char *dictation_finish(DictationSession *session);
// Bytes at the start of the last result that recognition has committed; it may
// still revise the rest.
size_t dictation_stable(const DictationSession *session);
void dictation_close(DictationSession *session);
