import soundfile as sf
import numpy as np

# ============================================================
# AUDIO CLIP VALIDATION
# ============================================================

def frame_rms_db(audio, sample_rate, frame_ms=20, hop_ms=10):
    frame_size = int(sample_rate * frame_ms / 1000)
    hop_size = int(sample_rate * hop_ms / 1000)

    if len(audio) == 0:
        return np.array([])

    if len(audio) < frame_size:
        rms = np.sqrt(np.mean(audio ** 2))
        return np.array([20 * np.log10(rms + 1e-10)])

    levels = []

    for start in range(0, len(audio) - frame_size + 1, hop_size):
        frame = audio[start:start + frame_size]
        rms = np.sqrt(np.mean(frame ** 2))
        levels.append(20 * np.log10(rms + 1e-10))

    return np.array(levels)


def contains_speech(audio_path):
    try:
        audio, sample_rate = sf.read(audio_path, dtype="float32")

    except Exception as e:
        print(f"Could not read {audio_path}: {e}")
        return True  # Preserve unreadable clips rather than accidentally discarding them.

    if audio.ndim == 2:
        audio = audio.mean(axis=1)

    if len(audio) == 0:
        return True

    levels = frame_rms_db(audio, sample_rate)

    if len(levels) == 0:
        return True

    # Calculate signal levels.
    p10 = np.percentile(levels, 10)
    p50 = np.percentile(levels, 50)
    p95 = np.percentile(levels, 95)
    peak = np.max(levels)

    # Estimate background noise using the 10th percentile.
    noise_floor = p10

    # Identify frames significantly louder than the estimated noise floor.
    activity_threshold = noise_floor + 10
    active_frames = levels > activity_threshold

    activity_ratio = np.mean(active_frames)

    # Check for at least 50 ms of consecutive activity.
    min_active_frames = 5
    consecutive_activity = False
    run_length = 0

    for active in active_frames:
        if active:
            run_length += 1

            if run_length >= min_active_frames:
                consecutive_activity = True
                break
        else:
            run_length = 0

    # Reject only recordings with very little activity and no sustained activity.
    reject = activity_ratio < 0.04 and not consecutive_activity


    # status = "REJECTED" if reject else "KEPT"
    #
    # if(reject):
    #     print(
    #         f"{audio_path} | "
    #         f"P10: {p10:.2f} dB | "
    #         f"P50: {p50:.2f} dB | "
    #         f"P95: {p95:.2f} dB | "
    #         f"Peak: {peak:.2f} dB | "
    #         f"Activity: {activity_ratio:.2%} | "
    #         f"{status}"
    #     )

    return not reject





