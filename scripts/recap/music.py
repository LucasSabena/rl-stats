"""Synthesizes the soundtrack and effects of the yearly recap.

    python3 scripts/recap/music.py [mixdown.wav]

Everything is generated here, no samples: four stems of the same 16-bar loop
(the player brings them in and out as the story moves) plus a few one-shots.
Writes `src/assets/recap/audio/*.opus`; needs numpy and ffmpeg.
"""

import os
import subprocess
import sys

import numpy as np

SR = 48000
BPM = 124
BARS = 16
BEAT = 60 / BPM
STEP = BEAT / 4
LOOP = BARS * 4 * BEAT
# Extra audio after the loop point, so rounding in the codec is never heard.
PAD = 0.25
ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
OUT = os.path.join(ROOT, "src", "assets", "recap", "audio")
rng = np.random.default_rng(2026)

N = int(round(LOOP * SR))


def hz(note):
    return 440.0 * 2 ** ((note - 69) / 12)


def silence(seconds):
    return np.zeros((2, int(seconds * SR)))


def blep(phase, dt):
    out = np.zeros_like(phase)
    low = phase < dt
    t = phase[low] / dt[low] if isinstance(dt, np.ndarray) else phase[low] / dt
    out[low] = t + t - t * t - 1
    high = phase > 1 - dt
    t = (phase[high] - 1) / (dt[high] if isinstance(dt, np.ndarray) else dt)
    out[high] = t * t + t + t + 1
    return out


def saw(freq, n, start=0.0):
    dt = freq / SR
    phase = (start + dt * np.arange(n)) % 1.0
    return 2 * phase - 1 - blep(phase, dt)


def sine(freq, n, start=0.0):
    return np.sin(2 * np.pi * (start + freq / SR * np.arange(n)))


def env(n, attack, decay, sustain=0.0, release=0.02, hold=None):
    """ADSR where the note lasts `hold` seconds (default: until the release)."""
    t = np.arange(n) / SR
    hold = n / SR - release if hold is None else hold
    out = np.minimum(1, t / max(attack, 1e-4))
    after = np.maximum(0, t - attack)
    out = out * (sustain + (1 - sustain) * np.exp(-after / max(decay, 1e-4)))
    return out * np.clip(1 - (t - hold) / release, 0, 1)


def shape(x, low=None, high=None, order=2):
    """Zero-phase low/high pass, done in one FFT."""
    spectrum = np.fft.rfft(x, axis=-1)
    f = np.fft.rfftfreq(x.shape[-1], 1 / SR)
    if low:
        spectrum = spectrum / np.sqrt(1 + (f / low) ** (2 * order))
    if high:
        spectrum = spectrum / np.sqrt(1 + (high / np.maximum(f, 1e-3)) ** (2 * order))
    return np.fft.irfft(spectrum, x.shape[-1], axis=-1)


def sweep(x, cutoff, order=2, size=1024):
    """Low pass whose cutoff changes over time (`cutoff` in Hz per sample)."""
    hop = size // 4
    window = np.hanning(size)
    x = np.atleast_2d(x)
    padded = np.pad(x, ((0, 0), (size, size)))
    out = np.zeros_like(padded)
    norm = np.zeros(padded.shape[1])
    f = np.fft.rfftfreq(size, 1 / SR)
    for start in range(0, padded.shape[1] - size, hop):
        at = min(max(start - size // 2, 0), len(cutoff) - 1)
        gain = 1 / np.sqrt(1 + (f / cutoff[at]) ** (2 * order))
        frame = np.fft.rfft(padded[:, start : start + size] * window, axis=1) * gain
        out[:, start : start + size] += np.fft.irfft(frame, size, axis=1) * window
        norm[start : start + size] += window**2
    return (out / np.maximum(norm, 1e-6))[:, size:-size]


def put(track, sound, at, gain=1.0, pan=0.0):
    sound = np.atleast_2d(sound)
    if sound.shape[0] == 1:
        sound = np.vstack([sound * np.sqrt((1 - pan) / 2), sound * np.sqrt((1 + pan) / 2)]) * 1.2
    start = int(round(at * SR))
    index = (start + np.arange(sound.shape[1])) % track.shape[1]
    # `add.at` lets tails wrap over the loop point.
    np.add.at(track[0], index, sound[0] * gain)
    np.add.at(track[1], index, sound[1] * gain)


def reverb(x, seconds, mix, bright=5000, wrap=True):
    n = int(seconds * SR)
    t = np.arange(n) / SR
    ir = rng.standard_normal((2, n)) * np.exp(-t * 6.0 / seconds) * np.minimum(1, t / 0.012)
    ir = shape(ir, low=bright, high=220)
    ir /= np.sqrt((ir**2).sum(axis=1, keepdims=True))
    if wrap:
        wet = np.fft.irfft(np.fft.rfft(x, axis=1) * np.fft.rfft(ir, x.shape[1], axis=1), x.shape[1], axis=1)
    else:
        size = x.shape[1] + n
        wet = np.fft.irfft(np.fft.rfft(x, size, axis=1) * np.fft.rfft(ir, size, axis=1), size, axis=1)[:, : x.shape[1]]
    return x + wet * mix


def supersaw(note, seconds, voices=7, spread=0.16):
    n = int(seconds * SR)
    out = np.zeros((2, n))
    for i in range(voices):
        offset = (i / (voices - 1) - 0.5) * 2 if voices > 1 else 0
        tone = saw(hz(note + offset * spread), n, rng.random())
        pan = offset * 0.8 * (1 if i % 2 else -1)
        out += np.vstack([tone * np.sqrt((1 - pan) / 2), tone * np.sqrt((1 + pan) / 2)])
    return out / np.sqrt(voices)


def duck(depth=0.8, release=0.13):
    """Volume dip on every kick: the pump that glues the whole loop."""
    t = np.arange(N) / SR % BEAT
    return 1 - depth * np.exp(-((t / release) ** 1.6))


# Db major. Two four-chord phrases, each played twice; one chord per bar.
CHORDS = {
    "Bbm9": (46, [58, 65, 68, 72, 73]),
    "Gbmaj9": (42, [54, 61, 65, 68, 70]),
    "Dbadd9": (49, [56, 61, 65, 68, 75]),
    "Ab": (44, [56, 60, 63, 68, 75]),
    "Absus": (44, [56, 61, 63, 68, 75]),
    "Db/F": (41, [56, 61, 65, 68, 73]),
}
PROGRESSION = (
    ["Bbm9", "Gbmaj9", "Dbadd9", "Ab"] * 2 + ["Gbmaj9", "Ab", "Bbm9", "Db/F"] + ["Gbmaj9", "Ab", "Dbadd9", "Absus"]
)

# (16th step, midi note, length in 16ths)
HOOK_A = [
    [(0, 77, 3), (3, 80, 3), (6, 82, 4), (10, 80, 2), (12, 77, 4)],
    [(0, 75, 3), (3, 77, 3), (6, 80, 4), (10, 85, 6)],
    [(0, 84, 4), (4, 80, 4), (8, 77, 3), (11, 75, 5)],
    [(2, 72, 2), (4, 75, 4), (8, 77, 4), (12, 80, 4)],
]
HOOK_B = [
    [(0, 82, 3), (3, 80, 3), (6, 77, 2), (8, 80, 4), (12, 82, 4)],
    [(0, 84, 6), (6, 82, 2), (8, 80, 4), (12, 75, 4)],
    [(0, 77, 3), (3, 80, 3), (6, 85, 6), (12, 84, 4)],
    [(0, 80, 6), (6, 77, 2), (8, 75, 8)],
]
HOOK = HOOK_A + HOOK_A[:3] + [[(0, 80, 4), (4, 82, 4), (8, 84, 4), (12, 85, 4)]] + HOOK_B + HOOK_B


def pad_stem():
    track = np.zeros((2, N))
    for bar, name in enumerate(PROGRESSION):
        _, notes = CHORDS[name]
        seconds = 4 * BEAT + 0.5
        n = int(seconds * SR)
        chord = sum(supersaw(note, seconds, 5, 0.09) for note in notes)
        chord *= env(n, 0.28, 1.0, 1.0, 0.5, hold=4 * BEAT)
        t = np.arange(n) / SR
        chord = sweep(chord, 700 + 900 * np.sin(np.pi * np.clip(t / (4 * BEAT), 0, 1)) ** 2)
        put(track, chord, bar * 4 * BEAT, 0.10)
    # A bell arpeggio over the pad: what you hear on the cover.
    for bar, name in enumerate(PROGRESSION):
        _, notes = CHORDS[name]
        line = [notes[i] + 12 for i in (1, 3, 4, 2, 3, 1, 4, 3)]
        for i, note in enumerate(line):
            n = int(1.4 * SR)
            f = hz(note)
            index = 2.2 * np.exp(-np.arange(n) / SR / 0.12)
            bell = np.sin(2 * np.pi * f / SR * np.arange(n) + index * sine(f * 3.5, n))
            bell *= env(n, 0.002, 0.32, 0, 0.3)
            put(track, bell, bar * 4 * BEAT + i * 2 * STEP, 0.10 * (1 if i % 4 == 0 else 0.7), 0.55 * (-1) ** i)
    return reverb(track, 2.6, 0.75) * duck(0.35, 0.16)


def beat_stem():
    track = np.zeros((2, N))
    n = int(0.42 * SR)
    t = np.arange(n) / SR
    pitch = 47 + 150 * np.exp(-t / 0.028)
    kick = np.sin(2 * np.pi * np.cumsum(pitch) / SR) * env(n, 0.001, 0.16, 0, 0.08)
    click = shape(rng.standard_normal(n), high=2500) * np.exp(-t / 0.004) * 0.35
    kick = np.tanh((kick + click) * 1.8)

    n = int(0.30 * SR)
    t = np.arange(n) / SR
    burst = sum(np.where(t >= d, np.exp(-(t - d) / (0.007 if d < 0.028 else 0.075)), 0) for d in (0, 0.011, 0.021, 0.030))
    clap = shape(rng.standard_normal((2, n)), low=7000, high=950) * burst

    def hat(length, bright=8000):
        m = int((length * 4 + 0.02) * SR)
        return shape(rng.standard_normal((2, m)), high=bright, order=4) * np.exp(-np.arange(m) / SR / length)

    closed, opened = hat(0.022), hat(0.085, 6500)
    m = int(0.10 * SR)
    rim = np.sin(2 * np.pi * 1750 * np.arange(m) / SR) * np.exp(-np.arange(m) / SR / 0.009)

    swing = 0.12 * STEP
    for bar in range(BARS):
        at = bar * 4 * BEAT
        last = bar % 8 == 7
        for beat in range(4):
            if not (last and beat == 3):
                put(track, kick, at + beat * BEAT, 0.92)
            put(track, opened, at + (beat + 0.5) * BEAT, 0.15)
        for beat in (1, 3):
            put(track, clap, at + beat * BEAT, 0.60)
        for step in range(16):
            late = swing if step % 2 else 0
            accent = (1.0, 0.45, 0.7, 0.55)[step % 4]
            put(track, closed, at + step * STEP + late, 0.13 * accent, 0.25 * (-1) ** step)
        for step in (3, 6, 11, 14) if bar % 2 else (3, 10, 13):
            put(track, rim, at + step * STEP + (swing if step % 2 else 0), 0.16, -0.4)
        if last:
            for i, step in enumerate((8, 10, 12, 13, 14, 15)):
                put(track, clap, at + step * STEP, 0.22 + 0.07 * i)
    n = int(2.6 * SR)
    crash = shape(rng.standard_normal((2, n)), high=4200) * np.exp(-np.arange(n) / SR / 0.7)
    put(track, crash, 0, 0.16)
    put(track, crash, 8 * 4 * BEAT, 0.12)
    return reverb(track, 0.9, 0.10, 7000)


def bass_stem():
    track = np.zeros((2, N))
    pattern = [(0, 0, 3), (3, 0, 2), (6, 12, 2), (8, 0, 2), (11, 0, 2), (13, 12, 1), (14, 7, 2)]
    for bar, name in enumerate(PROGRESSION):
        root, _ = CHORDS[name]
        for step, up, length in pattern:
            seconds = length * STEP * 0.95 + 0.04
            n = int(seconds * SR)
            low = sine(hz(root), n) if up != 12 else sine(hz(root + 12), n)
            tone = saw(hz(root + up), n) + 0.7 * saw(hz(root + up + 0.08), n, 0.3)
            t = np.arange(n) / SR
            growl = sweep(tone, 260 + 2600 * np.exp(-t / 0.075), 3)[0]
            note = (0.85 * low + 0.42 * np.tanh(growl * 1.6)) * env(n, 0.004, 0.5, 0.75, 0.035)
            put(track, note, (bar * 16 + step) * STEP, 0.52)
    mono = track.mean(axis=0)
    # Sub stays in the center, only the bite is wide.
    side = shape(track - mono, high=300)
    return (np.vstack([mono, mono]) + side) * duck(0.92, 0.12)


def lead_stem():
    stabs = np.zeros((2, N))
    rhythm = [(0, 3, 1.0), (3, 3, 0.85), (6, 3, 0.95), (10, 2, 0.8), (12, 2, 0.9), (14, 2, 0.7)]
    for bar, name in enumerate(PROGRESSION):
        _, notes = CHORDS[name]
        voiced = notes[1:] + [notes[1] + 12]
        for step, length, level in rhythm:
            seconds = length * STEP * 0.86 + 0.05
            n = int(seconds * SR)
            chord = sum(supersaw(note, seconds, 7, 0.17) for note in voiced)
            chord = sweep(chord, 900 + 6500 * level * np.exp(-np.arange(n) / SR / 0.16), 2)
            put(stabs, chord * env(n, 0.006, 0.5, 0.7, 0.05), (bar * 16 + step) * STEP, 0.105 * level)
    stabs = reverb(shape(stabs, high=180), 1.4, 0.28, 7000) * duck(0.85, 0.14)

    hook = np.zeros((2, N))
    for bar, notes in enumerate(HOOK):
        for step, note, length in notes:
            seconds = length * STEP + 0.12
            n = int(seconds * SR)
            t = np.arange(n) / SR
            vibrato = 1 + 0.004 * np.sin(2 * np.pi * 5.6 * t) * np.clip((t - 0.14) / 0.2, 0, 1)
            phase = np.cumsum(hz(note) * vibrato) / SR
            square = np.tanh(3.2 * np.sin(2 * np.pi * phase)) * 0.55
            body = square + 0.5 * np.sin(2 * np.pi * phase) + 0.25 * np.sin(4 * np.pi * phase)
            put(hook, body * env(n, 0.005, 0.35, 0.55, 0.09), (bar * 16 + step) * STEP, 0.17)
    echo = np.zeros_like(hook)
    for i in range(1, 5):
        shifted = np.roll(hook, int(3 * STEP * i * SR), axis=1)[:: (-1) ** i]
        echo += shape(shifted, low=4200) * 0.42**i
    hook = reverb(shape(hook, low=8500) + echo, 1.8, 0.30, 6000) * duck(0.3, 0.12)
    return stabs + hook


def master(x, peak_db=-3.0):
    x = np.tanh(x * 1.05)
    return x / np.abs(x).max() * 10 ** (peak_db / 20)


def effects():
    out = {}

    n = int(0.75 * SR)
    t = np.arange(n) / SR
    noise = rng.standard_normal((2, n))
    curve = 400 + 7000 * np.exp(-(((t - 0.30) / 0.13) ** 2))
    swell = np.exp(-(((t - 0.30) / 0.13) ** 2))
    out["whoosh"] = shape(sweep(noise, curve, 2), high=250) * swell * 0.9

    n = int(1.1 * SR)
    t = np.arange(n) / SR
    thump = np.sin(2 * np.pi * np.cumsum(52 + 210 * np.exp(-t / 0.022)) / SR) * np.exp(-t / 0.16)
    slap = shape(rng.standard_normal(n), low=3800, high=350) * np.exp(-t / 0.018)
    metal = sum(np.sin(2 * np.pi * f * t) * np.exp(-t / d) for f, d in ((612, 0.22), (1043, 0.15), (1689, 0.10), (2417, 0.06)))
    hit = np.tanh(1.6 * thump + 0.9 * slap) + 0.10 * metal
    out["hit"] = reverb(np.vstack([hit, hit]), 1.0, 0.25, wrap=False)

    n = int(3.6 * SR)
    t = np.arange(n) / SR
    boom = np.sin(2 * np.pi * np.cumsum(34 + 110 * np.exp(-t / 0.11)) / SR) * np.exp(-t / 0.75)
    blast = sweep(rng.standard_normal((2, n)), 300 + 9000 * np.exp(-t / 0.30), 2) * np.exp(-t / 0.55)
    crowd = shape(rng.standard_normal((2, n)), low=2300, high=480, order=3)
    crowd *= np.clip(t / 0.5, 0, 1) * np.exp(-np.maximum(0, t - 0.9) / 0.75) * (1 + 0.25 * np.sin(2 * np.pi * 6.3 * t))
    goal = np.tanh(1.5 * boom + 0.0 * t) * 0.9 + 0.55 * blast + 0.55 * crowd
    for i, note in enumerate((73, 77, 80, 85, 89, 92)):
        m = int(1.6 * SR)
        chime = supersaw(note, 1.6, 3, 0.06) * env(m, 0.004, 0.35, 0, 0.2)
        put(goal, chime, 0.07 * i + 0.05, 0.12)
    out["goal"] = reverb(goal, 2.0, 0.22, wrap=False) * np.clip((3.6 - t) / 0.5, 0, 1)

    n = int(0.05 * SR)
    t = np.arange(n) / SR
    out["tick"] = np.vstack([np.sin(2 * np.pi * 1900 * t) * np.exp(-t / 0.006)] * 2) * 0.8

    n = int(0.22 * SR)
    t = np.arange(n) / SR
    pop = np.sin(2 * np.pi * np.cumsum(420 + 520 * np.clip(t / 0.05, 0, 1)) / SR) * np.exp(-t / 0.05)
    out["pop"] = np.vstack([pop, pop])

    def melody(notes, gap, decay, tone):
        m = int((gap * len(notes) + decay * 5) * SR)
        x = np.zeros((2, m))
        for i, note in enumerate(notes):
            k = int(decay * 4.5 * SR)
            put(x, tone(note, k) * env(k, 0.003, decay, 0, 0.05), i * gap, 0.4)
        return reverb(x, 1.2, 0.3, wrap=False)

    bright = lambda note, k: sine(hz(note), k) + 0.4 * sine(hz(note) * 2, k) + 0.2 * sine(hz(note) * 3, k)
    dull = lambda note, k: shape(saw(hz(note), k), low=900)
    out["right"] = melody((73, 80, 85, 89), 0.075, 0.24, bright)
    out["wrong"] = melody((56, 51), 0.16, 0.20, dull)

    # Boost while a button is held; loops, so its ends have to match.
    n = int(1.2 * SR)
    t = np.arange(n) / SR
    roar = shape(rng.standard_normal((2, n)), low=1500, high=120)
    roar *= 1 + 0.3 * np.sin(2 * np.pi * 30 * t)
    fade = int(0.12 * SR)
    ramp = np.linspace(0, 1, fade)
    roar[:, :fade] = roar[:, :fade] * np.sqrt(ramp) + roar[:, -fade:] * np.sqrt(1 - ramp)
    out["boost"] = roar[:, :-fade]
    return out


def write(name, x, rate="96k"):
    path = os.path.join(OUT, f"{name}.opus")
    raw = (np.clip(x, -1, 1).T * 32767).astype("<i2").tobytes()
    subprocess.run(
        ["ffmpeg", "-y", "-loglevel", "error", "-f", "s16le", "-ar", str(SR), "-ac", "2", "-i", "-",
         "-c:a", "libopus", "-b:a", rate, "-map_metadata", "-1", path],
        input=raw, check=True,
    )
    rms = 20 * np.log10(np.sqrt((x**2).mean()) + 1e-9)
    print(f"{name:8} {x.shape[1] / SR:6.2f}s peak {np.abs(x).max():.2f} rms {rms:6.1f} dB {os.path.getsize(path) // 1024} KB")


if __name__ == "__main__":
    os.makedirs(OUT, exist_ok=True)
    print(f"loop {LOOP:.6f}s at {BPM} bpm")
    stems = {"pad": (pad_stem, -8), "beat": (beat_stem, -4), "bass": (bass_stem, -7), "lead": (lead_stem, -6)}
    mix = np.zeros((2, N))
    for name, (build, level) in stems.items():
        stem = master(build(), level)
        mix += stem
        write(name, np.concatenate([stem, stem[:, : int(PAD * SR)]], axis=1))
    for name, sound in effects().items():
        write(name, master(sound, -2.0), "80k")
    if len(sys.argv) > 1:
        x = np.tanh(mix)
        spectrum = (np.abs(np.fft.rfft(x.mean(axis=0))) ** 2)
        f = np.fft.rfftfreq(N, 1 / SR)
        total = spectrum.sum()
        for low, high in ((20, 60), (60, 150), (150, 400), (400, 1000), (1000, 3000), (3000, 8000), (8000, 20000)):
            print(f"{low:5}-{high:5} Hz {10 * np.log10(spectrum[(f >= low) & (f < high)].sum() / total):6.1f} dB")
        raw = (x.T * 32000).astype("<i2").tobytes()
        subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-f", "s16le", "-ar", str(SR), "-ac", "2", "-i", "-", sys.argv[1]], input=raw, check=True)
