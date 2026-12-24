// voice-helper — captures the microphone outside CEF and sends frames to the
// gamemode's voip-service.
//
// Why this process exists: the SkyMP client's embedded browser (CEF) does not
// allow `getUserMedia`. The Chromium flag that allowed it was deliberately
// removed in SkyrimPlatform 2.1, and reverting that change would expose the
// player's microphone to any SkyMP server they connected to afterward — the
// client opens whatever URL the server tells it to. See
// docs/technical/VOICE_NATIVE_HELPER.md.
//
// Capture happens outside the browser, and so does playback when the
// player's headset opens: the browser cannot pick an output device, and the
// player picks both in the game (player panel, Voice tab; the choice is kept
// in voice-helper.ini). The server acts as a relay: it receives audio from
// this process, works out who can hear it and how loud, and forwards it to
// their helper (or their game, when their helper cannot play).
//
// Started by the launcher with the ticket the game hands it; Ctrl+C to exit.

#ifndef NOMINMAX
#define NOMINMAX
#endif
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <windows.h>

#include <algorithm>
#include <atomic>
#include <chrono>
#include <condition_variable>
#include <csignal>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <deque>
#include <fstream>
#include <map>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

#define MINIAUDIO_IMPLEMENTATION
#include <miniaudio.h>

#include <ixwebsocket/IXNetSystem.h>
#include <ixwebsocket/IXWebSocket.h>

#include <nlohmann/json.hpp>

#include <rnnoise.h>

#include <opus.h>

namespace {

    // Wire format — must match AUDIO_* in skymp/gamemode/voip-service.js
    // and RELAY_SAMPLE_RATE in skymp/ui/index.html. Three locations, one sample
    // rate and one frame size; if any of them differ, the audio plays at the
    // wrong speed instead of failing cleanly.
    //
    // By default, `data` contains Opus (with the `codec:"opus"` label in the
    // JSON), or raw PCM s16le when using `--pcm`. The server does not inspect the
    // bytes; the listener chooses the decoder based on the label. Opus at 48kHz
    // mono, with 20ms frames.
    constexpr ma_uint32 kSampleRate = 48000;
    constexpr ma_uint32 kChannels = 1;
    constexpr ma_uint32 kFrameMs = 20;
    constexpr ma_uint32 kSamplesPerFrame = kSampleRate / 1000 * kFrameMs;  // 960

    // Opus. 24 kbit/s is the point at which voice becomes transparent
    // (libopus VOIP); built-in FEC + a declared 10% packet loss provide robustness
    // against network jitter without requiring anything on the decoder side.
    // Generous packet size limit — a 20ms frame at 24k is nowhere near 200 bytes,
    // but Opus can produce larger packets during transients.
    constexpr opus_int32 kOpusBitrate = 24000;
    constexpr int kOpusMaxPacket = 1500;

    // RNNoise processes frames of 480 samples (10ms @ 48kHz) — the fixed value
    // returned by `rnnoise_get_frame_size()`. Our wire frame (20ms) must be an
    // exact multiple of this, otherwise a portion of each frame would go
    // through without denoising.
    constexpr ma_uint32 kDenoiseFrame = 480;
    static_assert(kSamplesPerFrame% kDenoiseFrame == 0,
        "wire frame must be a multiple of the RNNoise frame size");

    // Maximum size of the queue between the audio and network threads, in frames
    // (~1 second).
    //
    // This is not an optimization: the miniaudio callback runs on a real-time
    // thread and cannot block while waiting for the network. If the socket stalls,
    // the queue grows; when it reaches the limit, we discard the OLDEST frame.
    // In a conversation, old audio has no value — delivering it late is worse
    // than not delivering it at all.
    constexpr size_t kMaxQueuedFrames = 50;

    std::atomic<bool> g_running{ true };

    void OnSignal(int) { g_running = false; }

    // ── base64 ────────────────────────────────────────────────────────────────
    // Written by hand instead of adding another dependency: it's 20 lines and
    // this is the only use of base64 in the entire program.
    const char kB64[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

    std::string Base64Encode(const uint8_t* data, size_t len) {
        std::string out;
        out.reserve(((len + 2) / 3) * 4);
        size_t i = 0;
        for (; i + 2 < len; i += 3) {
            const uint32_t n = (data[i] << 16) | (data[i + 1] << 8) | data[i + 2];
            out.push_back(kB64[(n >> 18) & 63]);
            out.push_back(kB64[(n >> 12) & 63]);
            out.push_back(kB64[(n >> 6) & 63]);
            out.push_back(kB64[n & 63]);
        }
        if (i < len) {
            uint32_t n = data[i] << 16;
            const bool two = (i + 1 < len);
            if (two) n |= data[i + 1] << 8;
            out.push_back(kB64[(n >> 18) & 63]);
            out.push_back(kB64[(n >> 12) & 63]);
            out.push_back(two ? kB64[(n >> 6) & 63] : '=');
            out.push_back('=');
        }
        return out;
    }

    // ── noise suppression (RNNoise) ──────────────────────────────────────────
    // Runs in the send loop, not in the audio callback: this keeps the real-time
    // callback doing only the minimum, and RNNoise's processing cost (a few µs
    // per 10ms frame) fits comfortably within the network loop's 20ms budget.
    //
    // State is maintained between calls and frames must arrive in order. If the
    // network stalls and FrameQueue discards an old frame (§ kMaxQueuedFrames),
    // RNNoise sees a discontinuity — a brief click, not a failure. This is the
    // same trade-off that already exists for raw audio.
    //
    // RNNoise expects float samples on the SAME scale as int16
    // (-32768..32767), not normalized to [-1,1].
    class Denoiser {
    public:
        Denoiser() : state_(rnnoise_create(nullptr)) {}
        ~Denoiser() {
            if (state_ != nullptr) rnnoise_destroy(state_);
        }
        Denoiser(const Denoiser&) = delete;
        Denoiser& operator=(const Denoiser&) = delete;

        bool ok() const { return state_ != nullptr; }

        // Filters the frame in place. frame.size() must be a multiple of kDenoiseFrame.
        void Process(std::vector<int16_t>& frame) {
            if (state_ == nullptr) return;
            float buf[kDenoiseFrame];
            for (size_t off = 0; off + kDenoiseFrame <= frame.size(); off += kDenoiseFrame) {
                for (ma_uint32 i = 0; i < kDenoiseFrame; ++i) {
                    buf[i] = static_cast<float>(frame[off + i]);
                }
                rnnoise_process_frame(state_, buf, buf);
                for (ma_uint32 i = 0; i < kDenoiseFrame; ++i) {
                    float s = buf[i];
                    if (s > 32767.0f) s = 32767.0f;
                    else if (s < -32768.0f) s = -32768.0f;
                    frame[off + i] = static_cast<int16_t>(s < 0.0f ? s - 0.5f : s + 0.5f);
                }
            }
        }

    private:
        DenoiseState* state_;
    };

    // ── codec (Opus) ─────────────────────────────────────────────────────────
    // Runs in the send loop, alongside denoising: the audio callback continues
    // to only accumulate samples. One encoder, fed in order, one 20ms frame at
    // a time.
    //
    // `--pcm` skips this and sends raw PCM s16le — the historical wire format,
    // used by the `frame-probe.js` probe, and the mode for isolating defects
    // (the same PCM-vs-codec logic as §3 of the document: if the voice sounds
    // broken, `--pcm` tells us whether the problem is Opus or the transport).
    class OpusEncoderWrap {
    public:
        OpusEncoderWrap() {
            int err = OPUS_OK;
            enc_ = opus_encoder_create(static_cast<opus_int32>(kSampleRate),
                static_cast<int>(kChannels),
                OPUS_APPLICATION_VOIP, &err);
            if (err != OPUS_OK || enc_ == nullptr) {
                enc_ = nullptr;
                return;
            }
            opus_encoder_ctl(enc_, OPUS_SET_BITRATE(kOpusBitrate));
            opus_encoder_ctl(enc_, OPUS_SET_INBAND_FEC(1));
            opus_encoder_ctl(enc_, OPUS_SET_PACKET_LOSS_PERC(10));
            opus_encoder_ctl(enc_, OPUS_SET_SIGNAL(OPUS_SIGNAL_VOICE));
        }
        ~OpusEncoderWrap() {
            if (enc_ != nullptr) opus_encoder_destroy(enc_);
        }
        OpusEncoderWrap(const OpusEncoderWrap&) = delete;
        OpusEncoderWrap& operator=(const OpusEncoderWrap&) = delete;

        bool ok() const { return enc_ != nullptr; }

        // Returns the packet size in bytes, or -1 on error. `frame` must contain
        // exactly kSamplesPerFrame samples.
        int Encode(const std::vector<int16_t>& frame, uint8_t* out, int max_out) {
            if (enc_ == nullptr) return -1;
            const int n = opus_encode(enc_, frame.data(),
                static_cast<int>(kSamplesPerFrame), out, max_out);
            return n < 0 ? -1 : n;
        }

    private:
        OpusEncoder* enc_ = nullptr;
    };

    // ── queue between the audio and network threads ───────────────────────────
    class FrameQueue {
    public:
        void Push(std::vector<int16_t>&& frame) {
            {
                std::lock_guard<std::mutex> lock(mutex_);
                if (queue_.size() >= kMaxQueuedFrames) {
                    queue_.pop_front();
                    ++dropped_;
                }
                queue_.push_back(std::move(frame));
            }
            cv_.notify_one();
        }

        // Returns false when it is time to shut down.
        bool Pop(std::vector<int16_t>& out) {
            std::unique_lock<std::mutex> lock(mutex_);
            cv_.wait_for(lock, std::chrono::milliseconds(100),
                [this] { return !queue_.empty() || !g_running; });
            if (queue_.empty()) return g_running.load();
            out = std::move(queue_.front());
            queue_.pop_front();
            return true;
        }

        void Wake() { cv_.notify_all(); }
        uint64_t dropped() const { return dropped_; }

    private:
        std::mutex mutex_;
        std::condition_variable cv_;
        std::deque<std::vector<int16_t>> queue_;
        std::atomic<uint64_t> dropped_{ 0 };
    };

    // State shared with the audio callback. Stored as a pointer in
    // ma_device_config::pUserData; nothing here allocates on the hot path beyond
    // the vector for a completed frame.
    struct CaptureState {
        FrameQueue* queue = nullptr;
        std::vector<int16_t> accumulator;  // remainder between callbacks
    };

    // Called by miniaudio on a real-time thread. Rule: no network, no I/O, no
    // lengthy locks. Only accumulates samples and pushes frames to the queue.
    void OnCapture(ma_device* device, void* /*output*/, const void* input,
        ma_uint32 frameCount) {
        auto* state = static_cast<CaptureState*>(device->pUserData);
        if (state == nullptr || input == nullptr) return;

        const int16_t* samples = static_cast<const int16_t*>(input);
        state->accumulator.insert(state->accumulator.end(), samples, samples + frameCount);

        // The WASAPI buffer size is not a multiple of 20ms, so there is almost
        // always a remainder — it stays in the accumulator for the next callback.
        // Discarding the remainder would produce periodic clicks.
        while (state->accumulator.size() >= kSamplesPerFrame) {
            std::vector<int16_t> frame(state->accumulator.begin(),
                state->accumulator.begin() + kSamplesPerFrame);
            state->accumulator.erase(state->accumulator.begin(),
                state->accumulator.begin() + kSamplesPerFrame);
            state->queue->Push(std::move(frame));
        }
    }

    // ── base64 decode (audio from the relay) ─────────────────────────────────
    bool Base64Decode(const std::string& in, std::vector<uint8_t>& out) {
        static int8_t table[256];
        static bool ready = false;
        if (!ready) {
            for (int i = 0; i < 256; ++i) table[i] = -1;
            for (int i = 0; i < 64; ++i) table[static_cast<uint8_t>(kB64[i])] = static_cast<int8_t>(i);
            ready = true;
        }
        out.clear();
        out.reserve(in.size() / 4 * 3);
        uint32_t acc = 0;
        int bits = 0;
        for (const char c : in) {
            if (c == '=') break;
            const int8_t v = table[static_cast<uint8_t>(c)];
            if (v < 0) return false;
            acc = (acc << 6) | static_cast<uint32_t>(v);
            bits += 6;
            if (bits >= 8) {
                bits -= 8;
                out.push_back(static_cast<uint8_t>((acc >> bits) & 0xFF));
            }
        }
        return true;
    }

    // ── devices and the player's choice ──────────────────────────────────────
    // The player picks a microphone and a headset in the game (player panel,
    // Voice tab). The choice travels game -> server -> this process and is
    // kept in voice-helper.ini next to the exe, so the next session opens the
    // same devices. An empty name, or one no longer plugged in, means the
    // Windows default.
    struct DeviceEntry {
        std::string name;
        ma_device_id id;
    };

    struct DeviceLists {
        std::vector<DeviceEntry> inputs;
        std::vector<DeviceEntry> outputs;
    };

    DeviceLists ListDevices(ma_context* ctx) {
        DeviceLists lists;
        ma_device_info* playback = nullptr;
        ma_device_info* capture = nullptr;
        ma_uint32 playback_count = 0;
        ma_uint32 capture_count = 0;
        if (ma_context_get_devices(ctx, &playback, &playback_count, &capture, &capture_count) != MA_SUCCESS) {
            return lists;
        }
        for (ma_uint32 i = 0; i < capture_count; ++i) lists.inputs.push_back({ capture[i].name, capture[i].id });
        for (ma_uint32 i = 0; i < playback_count; ++i) lists.outputs.push_back({ playback[i].name, playback[i].id });
        return lists;
    }

    const ma_device_id* FindDevice(const std::vector<DeviceEntry>& list, const std::string& name) {
        if (name.empty()) return nullptr;
        for (const auto& d : list) {
            if (d.name == name) return &d.id;
        }
        return nullptr;
    }

    std::string SettingsPath() {
        char buf[MAX_PATH] = { 0 };
        const DWORD n = GetModuleFileNameA(nullptr, buf, MAX_PATH);
        std::string path(buf, n);
        const size_t slash = path.find_last_of("\\/");
        return (slash == std::string::npos ? std::string() : path.substr(0, slash + 1)) + "voice-helper.ini";
    }

    struct DeviceChoice {
        std::string input;
        std::string output;
    };

    DeviceChoice LoadChoice() {
        DeviceChoice c;
        std::ifstream f(SettingsPath());
        std::string line;
        while (std::getline(f, line)) {
            if (!line.empty() && line.back() == '\r') line.pop_back();
            if (line.rfind("input=", 0) == 0) c.input = line.substr(6);
            else if (line.rfind("output=", 0) == 0) c.output = line.substr(7);
        }
        return c;
    }

    void SaveChoice(const DeviceChoice& c) {
        std::ofstream f(SettingsPath(), std::ios::trunc);
        f << "input=" << c.input << "\n" << "output=" << c.output << "\n";
    }

    // ── playback: everyone in range, mixed, on the chosen headset ────────────
    // The game's browser cannot choose an output device, so the voices the
    // relay sends play here. One stream per speaker; each starts once 60ms is
    // queued (a little jitter cushion) and keeps at most 400ms (old speech is
    // worth less than none). The audio callback holds the lock only to copy.
    class Mixer {
    public:
        void Push(uint32_t peer, const int16_t* pcm, size_t n, float volume) {
            std::lock_guard<std::mutex> lock(mutex_);
            Stream& s = streams_[peer];
            for (size_t i = 0; i < n; ++i) s.samples.push_back(pcm[i] / 32768.0f * volume);
            while (s.samples.size() > kMaxQueued) s.samples.pop_front();
            if (s.samples.size() >= kPrime) s.primed = true;
        }

        void Remove(uint32_t peer) {
            std::lock_guard<std::mutex> lock(mutex_);
            streams_.erase(peer);
        }

        void Mix(float* out, ma_uint32 frames) {
            std::memset(out, 0, sizeof(float) * frames);
            std::lock_guard<std::mutex> lock(mutex_);
            for (auto& [peer, s] : streams_) {
                if (!s.primed) continue;
                const size_t n = std::min<size_t>(frames, s.samples.size());
                for (size_t i = 0; i < n; ++i) {
                    out[i] += s.samples.front();
                    s.samples.pop_front();
                }
                if (s.samples.empty()) s.primed = false;
            }
            for (ma_uint32 i = 0; i < frames; ++i) {
                if (out[i] > 1.0f) out[i] = 1.0f;
                else if (out[i] < -1.0f) out[i] = -1.0f;
            }
        }

    private:
        static constexpr size_t kPrime = kSampleRate / 1000 * 60;
        static constexpr size_t kMaxQueued = kSampleRate / 1000 * 400;
        struct Stream {
            std::deque<float> samples;
            bool primed = false;
        };
        std::mutex mutex_;
        std::map<uint32_t, Stream> streams_;
    };

    void OnPlayback(ma_device* device, void* output, const void* /*input*/, ma_uint32 frameCount) {
        auto* mixer = static_cast<Mixer*>(device->pUserData);
        if (mixer == nullptr || output == nullptr) return;
        mixer->Mix(static_cast<float*>(output), frameCount);
    }

    // One Opus decoder per speaker: a decoder carries state between frames.
    class Decoders {
    public:
        ~Decoders() {
            for (auto& [peer, dec] : decoders_) opus_decoder_destroy(dec);
        }

        // Decodes into `pcm`; returns the sample count, or -1.
        int Decode(uint32_t peer, const std::vector<uint8_t>& packet, std::vector<int16_t>& pcm) {
            OpusDecoder*& dec = decoders_[peer];
            if (dec == nullptr) {
                int err = OPUS_OK;
                dec = opus_decoder_create(static_cast<opus_int32>(kSampleRate), static_cast<int>(kChannels), &err);
                if (err != OPUS_OK) { dec = nullptr; decoders_.erase(peer); return -1; }
            }
            pcm.resize(5760);
            return opus_decode(dec, packet.data(), static_cast<opus_int32>(packet.size()), pcm.data(), 5760, 0);
        }

        void Remove(uint32_t peer) {
            auto it = decoders_.find(peer);
            if (it == decoders_.end()) return;
            opus_decoder_destroy(it->second);
            decoders_.erase(it);
        }

    private:
        std::map<uint32_t, OpusDecoder*> decoders_;
    };

    struct Options {
        uint32_t actor_id = 0;
        std::string ticket;
        std::string host = "127.0.0.1";
        uint16_t port = 7778;
        bool denoise = true;
        bool pcm = false;  // sends raw PCM instead of Opus
        bool valid = false;
    };

    void PrintUsage(const char* argv0) {
        std::fprintf(stderr,
            "voice-helper — captures the microphone and sends audio to SkyMP's voip-service\n"
            "\n"
            "Usage:\n"
            "  %s --actor-id <id> --ticket <token> [--host <host>] [--port <port>]\n"
            "\n"
            "  --actor-id  actor FormID, decimal or 0x-hex (e.g. 0xFF000A12)\n"
            "  --ticket    single-use token issued by the server (/voz command)\n"
            "  --host      voip-service host (default: 127.0.0.1)\n"
            "  --port      voip-service port (default: 7778)\n"
            "  --no-denoise disables noise suppression (RNNoise); enabled by default\n"
            "  --pcm       sends raw PCM s16le instead of Opus (for debugging/probing)\n"
            "\n"
            "The ticket is valid for 30 seconds and can only be used once. In Phase 1,\n"
            "it must be passed manually — there is no automatic handoff between the game\n"
            "and the helper.\n"
            "See voice-helper/README.md.\n",
            argv0);
    }

    Options ParseArgs(int argc, char** argv) {
        Options opt;
        for (int i = 1; i < argc; ++i) {
            const std::string arg = argv[i];
            const bool has_next = (i + 1 < argc);
            if (arg == "--actor-id" && has_next) {
                // stoul base 0: accepts 0xFF000A12 and decimal. FormIDs can exceed 2^31,
                // so the type must be unsigned — with int, 0xFF000A12 overflows.
                try {
                    opt.actor_id = static_cast<uint32_t>(std::stoul(argv[++i], nullptr, 0));
                }
                catch (const std::exception&) {
                    std::fprintf(stderr, "[helper] Invalid --actor-id: %s\n", argv[i]);
                    return opt;
                }
            }
            else if (arg == "--ticket" && has_next) {
                opt.ticket = argv[++i];
            }
            else if (arg == "--host" && has_next) {
                opt.host = argv[++i];
            }
            else if (arg == "--port" && has_next) {
                opt.port = static_cast<uint16_t>(std::stoul(argv[++i]));
            }
            else if (arg == "--no-denoise") {
                opt.denoise = false;
            }
            else if (arg == "--pcm") {
                opt.pcm = true;
            }
            else if (arg == "--help" || arg == "-h") {
                return opt;
            }
            else {
                std::fprintf(stderr, "[helper] Unknown argument: %s\n", arg.c_str());
                return opt;
            }
        }
        opt.valid = (opt.actor_id != 0 && !opt.ticket.empty());
        return opt;
    }

}  // namespace

int main(int argc, char** argv) {
    const Options opt = ParseArgs(argc, argv);
    if (!opt.valid) {
        PrintUsage(argv[0]);
        return 2;
    }

    std::signal(SIGINT, OnSignal);
    std::signal(SIGTERM, OnSignal);

    ix::initNetSystem();

    // ── noise suppression ──────────────────────────────────────────────────
    // If RNNoise fails to initialize, the helper keeps sending raw audio:
    // losing denoising is a degradation, not a failure.
    Denoiser denoiser;
    bool denoise = opt.denoise && denoiser.ok();
    if (opt.denoise && !denoiser.ok()) {
        std::fprintf(stderr,
            "[helper] RNNoise failed to initialize; continuing with raw audio.\n");
    }
    std::printf("[helper] Noise suppression: %s\n", denoise ? "enabled" : "disabled");

    // ── codec ───────────────────────────────────────────────────────────────
    OpusEncoderWrap encoder;
    bool use_opus = !opt.pcm && encoder.ok();
    if (!opt.pcm && !encoder.ok()) {
        std::fprintf(stderr,
            "[helper] Opus encoder failed to initialize; sending raw PCM.\n");
    }
    std::printf("[helper] Codec: %s\n", use_opus ? "opus" : "pcm");

    ma_context context;
    if (ma_context_init(nullptr, 0, nullptr, &context) != MA_SUCCESS) {
        std::fprintf(stderr, "[helper] Could not reach the audio system.\n");
        ix::uninitNetSystem();
        return 1;
    }

    FrameQueue queue;
    CaptureState capture_state;
    capture_state.queue = &queue;
    capture_state.accumulator.reserve(kSamplesPerFrame * 4);
    Mixer mixer;

    DeviceChoice choice = LoadChoice();
    DeviceLists lists = ListDevices(&context);

    // ── microphone (WASAPI shared mode) ─────────────────────────────────────
    // Shared, not exclusive: exclusive mode would take the device from
    // Discord, the browser and everything else while playing.
    ma_device capture;
    bool capture_open = false;
    auto open_capture = [&]() -> bool {
        if (capture_open) { ma_device_uninit(&capture); capture_open = false; }
        capture_state.accumulator.clear();
        ma_device_config config = ma_device_config_init(ma_device_type_capture);
        config.capture.format = ma_format_s16;
        config.capture.channels = kChannels;
        config.capture.shareMode = ma_share_mode_shared;
        config.capture.pDeviceID = FindDevice(lists.inputs, choice.input);
        config.sampleRate = kSampleRate;
        config.dataCallback = OnCapture;
        config.pUserData = &capture_state;
        if (ma_device_init(&context, &config, &capture) != MA_SUCCESS) {
            // The chosen one may be gone: fall back to the Windows default.
            config.capture.pDeviceID = nullptr;
            if (ma_device_init(&context, &config, &capture) != MA_SUCCESS) return false;
        }
        capture_open = true;
        if (ma_device_start(&capture) != MA_SUCCESS) {
            ma_device_uninit(&capture);
            capture_open = false;
            return false;
        }
        std::printf("[helper] Microphone: %s\n", capture.capture.name);
        return true;
    };

    // ── headset ─────────────────────────────────────────────────────────────
    ma_device playback;
    bool playback_open = false;
    auto open_playback = [&]() -> bool {
        if (playback_open) { ma_device_uninit(&playback); playback_open = false; }
        ma_device_config config = ma_device_config_init(ma_device_type_playback);
        config.playback.format = ma_format_f32;
        config.playback.channels = kChannels;
        config.playback.shareMode = ma_share_mode_shared;
        config.playback.pDeviceID = FindDevice(lists.outputs, choice.output);
        config.sampleRate = kSampleRate;
        config.dataCallback = OnPlayback;
        config.pUserData = &mixer;
        if (ma_device_init(&context, &config, &playback) != MA_SUCCESS) {
            config.playback.pDeviceID = nullptr;
            if (ma_device_init(&context, &config, &playback) != MA_SUCCESS) return false;
        }
        playback_open = true;
        if (ma_device_start(&playback) != MA_SUCCESS) {
            ma_device_uninit(&playback);
            playback_open = false;
            return false;
        }
        std::printf("[helper] Headset: %s\n", playback.playback.name);
        return true;
    };

    if (!open_capture()) {
        std::fprintf(stderr, "[helper] Failed to open a microphone.\n");
        ma_context_uninit(&context);
        ix::uninitNetSystem();
        return 1;
    }
    if (!open_playback()) {
        std::fprintf(stderr, "[helper] Failed to open a headset; the game plays voices instead.\n");
    }

    // ── WebSocket ───────────────────────────────────────────────────────────
    const std::string url = "ws://" + opt.host + ":" + std::to_string(opt.port);
    ix::WebSocket ws;
    ws.setUrl(url);
    ws.disableAutomaticReconnection();  // ticket is single-use: automatic reconnection would fail

    std::atomic<bool> authed{ false };
    std::atomic<bool> auth_failed{ false };

    // Device changes asked for by the player, applied on the main thread
    // (never inside the socket callback).
    std::mutex change_mutex;
    bool change_pending = false;
    DeviceChoice change_to;

    // What the game shows in the Voice tab: every device, and which ones are
    // in use. `plays` tells the server to send the voices here.
    auto send_devices = [&]() {
        nlohmann::json inputs = nlohmann::json::array();
        nlohmann::json outputs = nlohmann::json::array();
        for (const auto& d : lists.inputs) inputs.push_back(d.name);
        for (const auto& d : lists.outputs) outputs.push_back(d.name);
        nlohmann::json out{ {"type", "devices"},
                            {"inputs", inputs},
                            {"outputs", outputs},
                            {"input", capture_open ? std::string(capture.capture.name) : std::string()},
                            {"output", playback_open ? std::string(playback.playback.name) : std::string()},
                            {"plays", playback_open} };
        ws.send(out.dump());
    };

    Decoders decoders;  // used only on the socket thread
    std::vector<uint8_t> packet;
    std::vector<int16_t> pcm;

    ws.setOnMessageCallback([&](const ix::WebSocketMessagePtr& msg) {
        if (msg->type == ix::WebSocketMessageType::Open) {
            std::printf("[helper] Connected to %s; authenticating as sender.\n", url.c_str());
            // `role: "sender"` lets this process share the player's slot with
            // the game's own connection (the listener). Tickets are per role.
            nlohmann::json auth{ {"type", "auth"},
                                {"actorId", opt.actor_id},
                                {"ticket", opt.ticket},
                                {"role", "sender"} };
            ws.send(auth.dump());
        }
        else if (msg->type == ix::WebSocketMessageType::Message) {
            nlohmann::json parsed = nlohmann::json::parse(msg->str, nullptr, false);
            if (parsed.is_discarded() || !parsed.contains("type") || !parsed["type"].is_string()) return;
            const std::string type = parsed["type"].get<std::string>();
            if (type == "auth_ok") {
                authed = true;
                std::printf("[helper] Authenticated. Capturing; press Ctrl+C to exit.\n");
                send_devices();
            }
            else if (type == "auth_failed") {
                auth_failed = true;
                std::fprintf(stderr,
                    "[helper] Authentication rejected. The ticket is valid for 30s and can only be used once.\n");
                g_running = false;
                queue.Wake();
            }
            else if (type == "audio_frame") {
                if (!playback_open || !parsed.contains("data") || !parsed["data"].is_string()) return;
                const uint32_t from = parsed.value("fromActorId", 0u);
                const float volume = parsed.value("volume", 0.0f);
                if (from == 0 || volume <= 0.0f) return;
                if (!Base64Decode(parsed["data"].get<std::string>(), packet)) return;
                if (parsed.value("codec", std::string()) == "opus") {
                    const int n = decoders.Decode(from, packet, pcm);
                    if (n > 0) mixer.Push(from, pcm.data(), static_cast<size_t>(n), volume);
                }
                else {
                    mixer.Push(from, reinterpret_cast<const int16_t*>(packet.data()), packet.size() / 2, volume);
                }
            }
            else if (type == "peer_left") {
                const uint32_t who = parsed.value("actorId", 0u);
                mixer.Remove(who);
                decoders.Remove(who);
            }
            else if (type == "set_devices") {
                std::lock_guard<std::mutex> lock(change_mutex);
                change_to.input = parsed.value("input", std::string());
                change_to.output = parsed.value("output", std::string());
                change_pending = true;
                queue.Wake();
            }
        }
        else if (msg->type == ix::WebSocketMessageType::Error) {
            std::fprintf(stderr, "[helper] Socket error: %s\n",
                msg->errorInfo.reason.c_str());
            g_running = false;
            queue.Wake();
        }
        else if (msg->type == ix::WebSocketMessageType::Close) {
            std::fprintf(stderr, "[helper] Connection closed by the server.\n");
            g_running = false;
            queue.Wake();
        }
        });

    ws.start();

    // ── send loop ───────────────────────────────────────────────────────────
    uint64_t seq = 0;
    uint64_t sent = 0;
    std::vector<int16_t> frame;

    while (g_running) {
        {
            std::unique_lock<std::mutex> lock(change_mutex);
            if (change_pending) {
                change_pending = false;
                DeviceChoice wanted = change_to;
                lock.unlock();
                lists = ListDevices(&context);
                const bool input_changed = wanted.input != choice.input;
                const bool output_changed = wanted.output != choice.output;
                choice = wanted;
                SaveChoice(choice);
                if (input_changed && !open_capture()) {
                    std::fprintf(stderr, "[helper] Could not open that microphone.\n");
                }
                if (output_changed && !open_playback()) {
                    std::fprintf(stderr, "[helper] Could not open that headset; the game plays voices instead.\n");
                }
                if (authed) send_devices();
            }
        }

        if (!queue.Pop(frame) || frame.empty()) continue;

        // Frames captured before auth_ok are discarded: the server would
        // ignore them, and keeping them would only add latency.
        if (!authed) { frame.clear(); continue; }

        if (denoise) denoiser.Process(frame);

        std::string data;
        if (use_opus) {
            uint8_t out_packet[kOpusMaxPacket];
            const int n = encoder.Encode(frame, out_packet, kOpusMaxPacket);
            if (n < 0) {
                frame.clear();
                continue;
            }
            data = Base64Encode(out_packet, static_cast<size_t>(n));
        }
        else {
            data = Base64Encode(reinterpret_cast<const uint8_t*>(frame.data()),
                frame.size() * sizeof(int16_t));
        }

        nlohmann::json out{ {"type", "audio_frame"}, {"seq", seq++}, {"data", data} };
        if (use_opus) out["codec"] = "opus";
        ws.send(out.dump());
        frame.clear();

        if (++sent % 250 == 0) {  // ~5s
            std::printf("[helper] %llu frames sent (%llu dropped from the queue).\n",
                static_cast<unsigned long long>(sent),
                static_cast<unsigned long long>(queue.dropped()));
            std::fflush(stdout);
        }
    }

    std::printf("[helper] Shutting down. %llu frames sent.\n",
        static_cast<unsigned long long>(sent));

    if (capture_open) ma_device_uninit(&capture);
    if (playback_open) ma_device_uninit(&playback);
    ws.stop();
    ma_context_uninit(&context);
    ix::uninitNetSystem();
    return auth_failed ? 1 : 0;
}
