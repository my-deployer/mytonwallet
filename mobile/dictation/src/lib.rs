//! One native TinyASR stream for both Air clients. Calls run on the client's recognition queue.
use std::ffi::{CStr, CString, c_char, c_int, c_void};
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::ptr;
use std::sync::Arc;
use tinyasr::{Event, Files, Models, Options, Session, Word};

// Classic and both native clients use the same trusted catalog.
#[unsafe(no_mangle)]
pub extern "C" fn dictation_catalog() -> *const c_char {
    concat!(
        include_str!("../../../src/api/dictation/catalog.json"),
        "\0"
    )
    .as_ptr()
    .cast()
}

// The mobile OSes provide zlib. Only open files verified against the catalog's SHA-256.
#[link(name = "z")]
unsafe extern "C" {
    fn gzopen(path: *const c_char, mode: *const c_char) -> *mut c_void;
    fn gzread(file: *mut c_void, data: *mut u8, len: u32) -> c_int;
    fn gzclose(file: *mut c_void) -> c_int;
}

fn unpack(path: &CStr) -> Option<Vec<u8>> {
    let file = unsafe { gzopen(path.as_ptr(), c"rb".as_ptr()) };
    if file.is_null() {
        return None;
    }
    let mut bytes = Vec::new();
    let mut block = [0u8; 32768];
    let ok = loop {
        let n = unsafe { gzread(file, block.as_mut_ptr(), block.len() as u32) };
        if n <= 0 {
            break n == 0;
        }
        if bytes.len() + n as usize > 128 * 1024 * 1024 {
            break false;
        }
        bytes.extend_from_slice(&block[..n as usize]);
    };
    let status = unsafe { gzclose(file) };
    (ok && status == 0).then_some(bytes)
}

pub struct DictationSession {
    // Drop order matters: the stream borrows the pinned allocation below.
    stream: Session<'static>,
    _models: Arc<Models>,
    committed: String,
    preview: String,
    result: CString,
    // Bytes at the start of `result` that the stream has committed
    stable: usize,
}

fn append(text: &mut String, words: Vec<Word>) {
    for word in words {
        if !word.join && !text.is_empty() {
            text.push(' ');
        }
        text.push_str(&word.text);
    }
}

impl DictationSession {
    fn recognize(&mut self, pcm: Option<&[u8]>) -> *const c_char {
        let events = match pcm {
            Some(bytes) => {
                let samples: Vec<_> = bytes
                    .chunks_exact(2)
                    .map(|b| i16::from_le_bytes([b[0], b[1]]) as f32 / 32768.0)
                    .collect();
                self.stream.push(&samples)
            }
            None => self.stream.finish(),
        };
        for event in events {
            match event {
                Event::Commit(words) => {
                    append(&mut self.committed, words);
                    self.preview.clone_from(&self.committed);
                }
                Event::Replace(words) => {
                    self.committed.clear();
                    append(&mut self.committed, words);
                    self.preview.clone_from(&self.committed);
                }
                Event::Partial { open, tail } => {
                    self.preview.clone_from(&self.committed);
                    append(&mut self.preview, open);
                    append(&mut self.preview, tail);
                }
                Event::Language(_) | Event::Eou { .. } => {}
            }
        }
        let text = if pcm.is_some() {
            &self.preview
        } else {
            &self.committed
        };
        let result = text.trim();
        // Every preview starts with the committed words, which the rest follows
        let leading = text.len() - text.trim_start().len();
        let committed = self.committed.trim_end().len();
        self.stable = committed.saturating_sub(leading).min(result.len());
        self.result = match CString::new(result) {
            Ok(s) => s,
            Err(_) => return ptr::null(),
        };
        self.result.as_ptr()
    }
}

/// # Safety
/// All three strings must be NUL-terminated and valid for this call.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn dictation_open(
    model: *const c_char,
    vad: *const c_char,
    language: *const c_char,
) -> *mut DictationSession {
    catch_unwind(|| {
        let lang = unsafe { CStr::from_ptr(language) }.to_str().ok()?;
        let mut models = Models::load(Files {
            asr: &unpack(unsafe { CStr::from_ptr(model) })?,
            vad: &unpack(unsafe { CStr::from_ptr(vad) })?,
        })
        .ok()?;
        if !models.langs().contains(&lang) {
            return None;
        }
        models.set_threads(2);
        let models = Arc::new(models);
        // The allocation stays at this address until the stream has been dropped.
        let stream = Session::new(
            unsafe { &*Arc::as_ptr(&models) },
            &[lang],
            Options {
                beam: 4,
                ..Default::default()
            },
        );
        Some(Box::into_raw(Box::new(DictationSession {
            stream,
            _models: models,
            committed: String::new(),
            preview: String::new(),
            result: CString::default(),
            stable: 0,
        })))
    })
    .ok()
    .flatten()
    .unwrap_or(ptr::null_mut())
}

/// # Safety
/// The caller owns the stream exclusively and supplies `len` readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn dictation_push(
    session: *mut DictationSession,
    pcm: *const u8,
    len: usize,
) -> *const c_char {
    if pcm.is_null() || len % 2 != 0 {
        return ptr::null();
    }
    let bytes = unsafe { std::slice::from_raw_parts(pcm, len) };
    catch_unwind(AssertUnwindSafe(|| unsafe {
        (*session).recognize(Some(bytes))
    }))
    .unwrap_or(ptr::null())
}

/// # Safety
/// The caller owns the stream exclusively, as for `dictation_push`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn dictation_stable(session: *const DictationSession) -> usize {
    if session.is_null() {
        0
    } else {
        unsafe { (*session).stable }
    }
}

/// # Safety
/// The caller owns the stream exclusively and closes it after this call.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn dictation_finish(session: *mut DictationSession) -> *const c_char {
    catch_unwind(AssertUnwindSafe(|| unsafe { (*session).recognize(None) })).unwrap_or(ptr::null())
}

/// # Safety
/// The pointer came from dictation_open and is no longer in use.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn dictation_close(session: *mut DictationSession) {
    if !session.is_null() {
        drop(unsafe { Box::from_raw(session) });
    }
}
