//! Microphone capture (cpal) → RMS level ~30×/s → voice activity detection.
//!
//! A single worker thread owns the cpal stream (not `Send` on every host) and
//! processes everything: commands from the frontend, RMS frames from the audio
//! callback, and stream errors. The realtime callback only accumulates squared
//! samples and `try_send`s one small message per ~33 ms — it never blocks or
//! allocates.
//!
//! The mic is opened only while some window actually needs it (voice mode and
//! the prompter or editor on screen), so the macOS mic indicator is off otherwise.

use std::collections::HashSet;
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, SyncSender};
use std::time::{Duration, Instant};

use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::{FromSample, SampleFormat, SizedSample};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter};

pub const EVT_MIC_LEVEL: &str = "cue:mic-level";
pub const EVT_MIC_STATUS: &str = "cue:mic-status";

const FRAMES_PER_SEC: f32 = 30.0;
const SILENCE_DB: f32 = -100.0;

// ---------- voice activity detection ----------

#[derive(Debug, Clone, Copy, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct VadConfig {
    /// 0–100; higher triggers on quieter speech.
    pub sensitivity: f32,
    pub attack_ms: f32,
    pub release_ms: f32,
}

impl Default for VadConfig {
    fn default() -> Self {
        Self { sensitivity: 50.0, attack_ms: 100.0, release_ms: 600.0 }
    }
}

/// Energy-based VAD with an adaptive noise floor, attack and release (hangover).
///
/// A frame counts as "voiced" when its level exceeds both the sensitivity
/// threshold and the noise floor plus a margin. The noise floor uses minimum
/// statistics: the quietest level seen over the last few seconds. Speech always
/// has dips between words and syllables, so talking keeps the floor low, while
/// steady background noise (fan, hum, HVAC) lifts it and stops counting as speech.
#[derive(Debug, Clone)]
pub struct Vad {
    pub config: VadConfig,
    /// Per-second minimum levels, newest last.
    minima: std::collections::VecDeque<f32>,
    current_min: f32,
    current_ms: f32,
    voiced_ms: f32,
    unvoiced_ms: f32,
    pub speaking: bool,
}

/// How far above the noise floor speech must be.
const FLOOR_MARGIN_DB: f32 = 10.0;
/// Seconds of history for the noise-floor minimum.
const FLOOR_WINDOW_S: usize = 6;
/// Cap so that very loud noise can't push the threshold above normal speech.
const FLOOR_MAX_DB: f32 = -32.0;

impl Vad {
    pub fn new(config: VadConfig) -> Self {
        Self {
            config,
            minima: std::collections::VecDeque::with_capacity(FLOOR_WINDOW_S + 1),
            current_min: f32::INFINITY,
            current_ms: 0.0,
            voiced_ms: 0.0,
            unvoiced_ms: 0.0,
            speaking: false,
        }
    }

    /// Fixed threshold from the sensitivity slider: 0 → −20 dBFS, 50 → −42, 100 → −64.
    pub fn base_threshold_db(&self) -> f32 {
        -20.0 - 0.44 * self.config.sensitivity.clamp(0.0, 100.0)
    }

    pub fn noise_floor_db(&self) -> f32 {
        let m = self.minima.iter().copied().fold(self.current_min, f32::min);
        if m.is_finite() { m.min(FLOOR_MAX_DB) } else { -90.0 }
    }

    pub fn threshold_db(&self) -> f32 {
        self.base_threshold_db().max(self.noise_floor_db() + FLOOR_MARGIN_DB)
    }

    /// Feed one frame (`dt_ms` long) at `level_db`; returns the speaking state.
    pub fn process(&mut self, level_db: f32, dt_ms: f32) -> bool {
        self.current_min = self.current_min.min(level_db);
        self.current_ms += dt_ms;
        if self.current_ms >= 1000.0 {
            self.minima.push_back(self.current_min);
            if self.minima.len() > FLOOR_WINDOW_S {
                self.minima.pop_front();
            }
            self.current_min = f32::INFINITY;
            self.current_ms = 0.0;
        }

        let voiced = level_db > self.threshold_db();
        if voiced {
            self.voiced_ms += dt_ms;
            self.unvoiced_ms = 0.0;
            if !self.speaking && self.voiced_ms >= self.config.attack_ms {
                self.speaking = true;
            }
        } else {
            self.unvoiced_ms += dt_ms;
            // Brief dips during attack are tolerated rather than restarting it.
            self.voiced_ms = (self.voiced_ms - dt_ms).max(0.0);
            if self.speaking && self.unvoiced_ms >= self.config.release_ms {
                self.speaking = false;
                self.voiced_ms = 0.0;
            }
        }
        self.speaking
    }

    /// Forget detection state (keeps nothing from a previous stream).
    pub fn reset(&mut self) {
        *self = Self::new(self.config);
    }
}

// ---------- events ----------

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct LevelPayload {
    db: f32,
    threshold_db: f32,
    speaking: bool,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct StatusPayload {
    /// off | starting | running | denied | restricted | error
    pub state: &'static str,
    pub message: Option<String>,
    pub device: Option<String>,
}

// ---------- worker ----------

enum Msg {
    Want { source: String, wanted: bool },
    Config(VadConfig),
    Frame(f32),
    StreamError(String),
    PermissionAnswered,
    Query(mpsc::Sender<StatusPayload>),
}

/// Handle stored in Tauri state; cheap to clone.
#[derive(Clone)]
pub struct Audio {
    tx: SyncSender<Msg>,
}

impl Audio {
    pub fn start(app: AppHandle) -> Self {
        let (tx, rx) = mpsc::sync_channel::<Msg>(256);
        let worker_tx = tx.clone();
        std::thread::Builder::new()
            .name("cue-audio".into())
            .spawn(move || Worker::new(app, worker_tx).run(rx))
            .expect("spawn audio thread");
        Self { tx }
    }

    pub fn set_wanted(&self, source: String, wanted: bool) {
        let _ = self.tx.send(Msg::Want { source, wanted });
    }

    pub fn set_config(&self, config: VadConfig) {
        let _ = self.tx.send(Msg::Config(config));
    }

    pub fn status(&self) -> Option<StatusPayload> {
        let (tx, rx) = mpsc::channel();
        self.tx.send(Msg::Query(tx)).ok()?;
        rx.recv_timeout(Duration::from_secs(2)).ok()
    }
}

struct Worker {
    app: AppHandle,
    tx: SyncSender<Msg>,
    wanted_by: HashSet<String>,
    stream: Option<cpal::Stream>,
    vad: Vad,
    status: StatusPayload,
    retry_at: Option<Instant>,
    awaiting_permission: bool,
}

impl Worker {
    fn new(app: AppHandle, tx: SyncSender<Msg>) -> Self {
        Self {
            app,
            tx,
            wanted_by: HashSet::new(),
            stream: None,
            vad: Vad::new(VadConfig::default()),
            status: StatusPayload { state: "off", message: None, device: None },
            retry_at: None,
            awaiting_permission: false,
        }
    }

    fn run(mut self, rx: Receiver<Msg>) {
        loop {
            let msg = match rx.recv_timeout(Duration::from_millis(500)) {
                Ok(m) => Some(m),
                Err(RecvTimeoutError::Timeout) => None,
                Err(RecvTimeoutError::Disconnected) => return,
            };
            match msg {
                Some(Msg::Want { source, wanted }) => {
                    if wanted {
                        self.wanted_by.insert(source);
                    } else {
                        self.wanted_by.remove(&source);
                    }
                    self.reconcile();
                }
                Some(Msg::Config(c)) => self.vad.config = c,
                Some(Msg::Frame(rms)) => self.on_frame(rms),
                Some(Msg::StreamError(e)) => {
                    // Typically the device went away (AirPods disconnected, etc.).
                    // Drop the stream and reopen the (new) default device shortly.
                    self.stream = None;
                    self.set_status("error", Some(format!("Microphone error: {e}. Retrying…")), None);
                    self.retry_at = Some(Instant::now() + Duration::from_secs(2));
                }
                Some(Msg::PermissionAnswered) => {
                    self.awaiting_permission = false;
                    self.reconcile();
                }
                Some(Msg::Query(reply)) => {
                    let _ = reply.send(self.status.clone());
                }
                None => {}
            }
            if self.retry_at.is_some_and(|t| Instant::now() >= t) {
                self.retry_at = None;
                self.reconcile();
            }
        }
    }

    fn set_status(&mut self, state: &'static str, message: Option<String>, device: Option<String>) {
        let next = StatusPayload { state, message, device };
        if next != self.status {
            self.status = next;
            let _ = self.app.emit(EVT_MIC_STATUS, &self.status);
        }
    }

    fn on_frame(&mut self, rms: f32) {
        if self.stream.is_none() {
            return;
        }
        let db = if rms > 1e-5 { 20.0 * rms.log10() } else { SILENCE_DB };
        let speaking = self.vad.process(db, 1000.0 / FRAMES_PER_SEC);
        let _ = self.app.emit(
            EVT_MIC_LEVEL,
            LevelPayload { db, threshold_db: self.vad.threshold_db(), speaking },
        );
    }

    /// Open or close the stream to match what the windows want.
    fn reconcile(&mut self) {
        let want = !self.wanted_by.is_empty();
        if !want {
            if self.stream.take().is_some() || self.status.state != "off" {
                self.vad.reset();
                let _ = self.app.emit(EVT_MIC_LEVEL, LevelPayload { db: SILENCE_DB, threshold_db: self.vad.threshold_db(), speaking: false });
                self.set_status("off", None, None);
            }
            self.retry_at = None;
            return;
        }
        if self.stream.is_some() || self.awaiting_permission {
            return;
        }

        #[cfg(debug_assertions)]
        if std::env::var_os("CUE_DEBUG_FAKE_MIC").is_some() {
            self.start_fake_mic();
            return;
        }

        match permission::status() {
            permission::Status::Authorized => {}
            permission::Status::NotDetermined => {
                self.awaiting_permission = true;
                self.set_status("starting", Some("Waiting for microphone permission…".into()), None);
                let tx = self.tx.clone();
                permission::request(move || {
                    let _ = tx.send(Msg::PermissionAnswered);
                });
                return;
            }
            permission::Status::Denied => {
                self.set_status(
                    "denied",
                    Some("Microphone access is turned off for Cue. Enable it in System Settings → Privacy & Security → Microphone, then try again.".into()),
                    None,
                );
                // Re-check periodically so enabling access in System Settings
                // takes effect without restarting Cue.
                self.retry_at = Some(Instant::now() + Duration::from_secs(3));
                return;
            }
            permission::Status::Restricted => {
                self.set_status("restricted", Some("Microphone access is restricted on this Mac (e.g. by a device profile).".into()), None);
                return;
            }
        }

        match self.open_stream() {
            Ok((stream, name)) => {
                self.stream = Some(stream);
                self.vad.reset();
                self.set_status("running", None, Some(name));
            }
            Err(e) => {
                self.set_status("error", Some(e), None);
                self.retry_at = Some(Instant::now() + Duration::from_secs(3));
            }
        }
    }

    /// Dev aid: synthetic levels (3 s of syllable-like speech, 2 s of silence)
    /// through the real VAD/event path, without touching the microphone.
    #[cfg(debug_assertions)]
    fn start_fake_mic(&mut self) {
        let host = cpal::default_host();
        let device = host.default_output_device().expect("an output device for the fake stream");
        // A real (output) stream keeps `self.stream` meaningful; its callback is silent.
        let config = device.default_output_config().expect("output config").config();
        let stream = device
            .build_output_stream::<f32, _, _>(config, |d: &mut [f32], _| d.fill(0.0), |_| {}, None)
            .expect("fake stream");
        self.stream = Some(stream);
        self.vad.reset();
        self.set_status("running", None, Some("Fake microphone (CUE_DEBUG_FAKE_MIC)".into()));
        let tx = self.tx.clone();
        std::thread::spawn(move || {
            let mut t = 0u32;
            loop {
                std::thread::sleep(Duration::from_millis(33));
                t += 33;
                let cycle = t % 5000;
                let db: f32 = if cycle < 3000 { if cycle % 240 < 180 { -24.0 } else { -48.0 } } else { -62.0 };
                if tx.send(Msg::Frame(10f32.powf(db / 20.0))).is_err() {
                    return;
                }
            }
        });
    }

    fn open_stream(&self) -> Result<(cpal::Stream, String), String> {
        let host = cpal::default_host();
        let device = host.default_input_device().ok_or("No microphone found.")?;
        let name = device.description().map(|d| d.to_string()).unwrap_or_else(|_| "Microphone".into());
        let supported = device.default_input_config().map_err(|e| format!("Could not read microphone format: {e}"))?;
        let config = supported.config();
        let channels = config.channels.max(1) as usize;
        let hop = ((config.sample_rate as f32 / FRAMES_PER_SEC) as usize).max(64);

        let stream = match supported.sample_format() {
            SampleFormat::F32 => build::<f32>(&device, config, channels, hop, self.tx.clone()),
            SampleFormat::I16 => build::<i16>(&device, config, channels, hop, self.tx.clone()),
            SampleFormat::I32 => build::<i32>(&device, config, channels, hop, self.tx.clone()),
            SampleFormat::U16 => build::<u16>(&device, config, channels, hop, self.tx.clone()),
            SampleFormat::F64 => build::<f64>(&device, config, channels, hop, self.tx.clone()),
            other => return Err(format!("Unsupported microphone sample format {other:?}.")),
        }
        .map_err(|e| format!("Could not open microphone: {e}"))?;
        stream.play().map_err(|e| format!("Could not start microphone: {e}"))?;
        Ok((stream, name))
    }
}

fn build<T>(
    device: &cpal::Device,
    config: cpal::StreamConfig,
    channels: usize,
    hop: usize,
    tx: SyncSender<Msg>,
) -> Result<cpal::Stream, cpal::Error>
where
    T: SizedSample,
    f32: FromSample<T>,
{
    let err_tx = tx.clone();
    let mut sum_sq = 0.0f32;
    let mut count = 0usize;
    device.build_input_stream::<T, _, _>(
        config,
        move |data: &[T], _| {
            for frame in data.chunks(channels) {
                // Mix to mono.
                let mut s = 0.0f32;
                for &x in frame {
                    s += f32::from_sample_(x);
                }
                s /= frame.len() as f32;
                sum_sq += s * s;
                count += 1;
                if count >= hop {
                    let _ = tx.try_send(Msg::Frame((sum_sq / count as f32).sqrt()));
                    sum_sq = 0.0;
                    count = 0;
                }
            }
        },
        move |e| {
            let _ = err_tx.try_send(Msg::StreamError(e.to_string()));
        },
        None,
    )
}

// ---------- permission ----------

#[cfg(target_os = "macos")]
mod permission {
    use block2::RcBlock;
    use objc2::runtime::Bool;
    use objc2_av_foundation::{AVAuthorizationStatus, AVCaptureDevice, AVMediaTypeAudio};

    pub enum Status {
        NotDetermined,
        Restricted,
        Denied,
        Authorized,
    }

    pub fn status() -> Status {
        let Some(media) = (unsafe { AVMediaTypeAudio }) else { return Status::Authorized };
        match unsafe { AVCaptureDevice::authorizationStatusForMediaType(media) } {
            AVAuthorizationStatus::Authorized => Status::Authorized,
            AVAuthorizationStatus::Denied => Status::Denied,
            AVAuthorizationStatus::Restricted => Status::Restricted,
            _ => Status::NotDetermined,
        }
    }

    /// Shows the system prompt; `done` runs (on an arbitrary thread) once answered.
    pub fn request(done: impl Fn() + Send + 'static) {
        let Some(media) = (unsafe { AVMediaTypeAudio }) else {
            done();
            return;
        };
        let block = RcBlock::new(move |_granted: Bool| done());
        unsafe { AVCaptureDevice::requestAccessForMediaType_completionHandler(media, &block) };
    }
}

#[cfg(not(target_os = "macos"))]
mod permission {
    pub enum Status {
        #[allow(dead_code)]
        NotDetermined,
        #[allow(dead_code)]
        Restricted,
        #[allow(dead_code)]
        Denied,
        Authorized,
    }
    pub fn status() -> Status {
        Status::Authorized
    }
    pub fn request(done: impl Fn() + Send + 'static) {
        done();
    }
}

// ---------- tests ----------

#[cfg(test)]
mod tests {
    use super::*;

    const DT: f32 = 1000.0 / FRAMES_PER_SEC;

    /// Feed `ms` of a constant level; return the time (ms) at which state first
    /// became `target`, if it did.
    fn feed(vad: &mut Vad, db: f32, ms: f32, target: bool) -> Option<f32> {
        let mut t = 0.0;
        let mut hit = None;
        while t < ms {
            t += DT;
            if vad.process(db, DT) == target && hit.is_none() {
                hit = Some(t);
            }
        }
        hit
    }

    #[test]
    fn default_threshold_is_moderate() {
        let vad = Vad::new(VadConfig::default());
        assert_eq!(vad.base_threshold_db(), -42.0);
    }

    #[test]
    fn speech_starts_after_attack_and_stops_after_release() {
        let mut vad = Vad::new(VadConfig::default());
        feed(&mut vad, -65.0, 2000.0, true); // quiet room
        let on = feed(&mut vad, -25.0, 1000.0, true).expect("should detect speech");
        assert!((90.0..=140.0).contains(&on), "attack took {on} ms");
        let off = feed(&mut vad, -65.0, 2000.0, false).expect("should detect silence");
        assert!((590.0..=640.0).contains(&off), "release took {off} ms");
        // Well within the "pause within ~1 s" requirement even with UI easing.
        assert!(off < 1000.0);
    }

    #[test]
    fn short_gaps_between_words_do_not_stop_scrolling() {
        let mut vad = Vad::new(VadConfig::default());
        feed(&mut vad, -65.0, 1000.0, true);
        feed(&mut vad, -25.0, 500.0, true);
        // 300 ms gap between words, then speech again.
        assert!(feed(&mut vad, -65.0, 300.0, false).is_none());
        assert!(vad.speaking);
        feed(&mut vad, -25.0, 300.0, true);
        assert!(vad.speaking);
    }

    #[test]
    fn clicks_shorter_than_attack_are_ignored() {
        let mut vad = Vad::new(VadConfig::default());
        feed(&mut vad, -65.0, 1000.0, true);
        assert!(feed(&mut vad, -20.0, 60.0, true).is_none());
        assert!(feed(&mut vad, -65.0, 500.0, true).is_none());
    }

    #[test]
    fn light_background_noise_is_ignored() {
        let mut vad = Vad::new(VadConfig::default());
        // Fan / HVAC / keyboard-in-another-room: -50 dBFS, below the -42 default.
        assert!(feed(&mut vad, -50.0, 5000.0, true).is_none());
    }

    /// Syllable-like envelope: loud for 180 ms, dip for 60 ms, repeated.
    fn talk(vad: &mut Vad, ms: f32, loud: f32, dip: f32) -> bool {
        let mut t = 0.0;
        let mut always = true;
        while t < ms {
            let phase = t % 240.0;
            let db = if phase < 180.0 { loud } else { dip };
            if !vad.process(db, DT) && t > 300.0 {
                always = false;
            }
            t += DT;
        }
        always
    }

    #[test]
    fn continuous_speech_keeps_scrolling() {
        let mut vad = Vad::new(VadConfig::default());
        feed(&mut vad, -62.0, 2000.0, true);
        // 20 s of talking with dips between syllables down to -50 dB.
        assert!(talk(&mut vad, 20_000.0, -26.0, -50.0), "speech should never drop out");
    }

    #[test]
    fn noisy_room_raises_the_bar() {
        let mut vad = Vad::new(VadConfig { sensitivity: 100.0, ..VadConfig::default() });
        // Loud steady noise at -45 dBFS: at max sensitivity (-64 dB base) this
        // would trigger, but the noise floor adapts and it stops counting.
        feed(&mut vad, -45.0, 30_000.0, true);
        assert!(!vad.speaking, "steady noise should not count as speech");
        assert!(vad.threshold_db() > -45.0);
        // Speech clearly above the noise still triggers.
        assert!(feed(&mut vad, -28.0, 500.0, true).is_some());
    }
}
