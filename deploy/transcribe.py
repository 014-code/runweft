"""One bounded recording, CPU inference, one JSON result. No external calls."""
import json
import subprocess
import sys
import numpy as np
from faster_whisper import WhisperModel

try:
    audio = subprocess.run(['ffmpeg', '-nostdin', '-v', 'error', '-i', sys.argv[1], '-t', '121', '-ac', '1', '-ar', '16000', '-f', 's16le', '-'],
                           check=True, capture_output=True, timeout=20).stdout
    samples = np.frombuffer(audio, dtype=np.int16).astype(np.float32) / 32768.0
    if not len(samples) or len(samples) > 120 * 16000:
        raise ValueError('Recording must contain audio and be at most 120 seconds')
    model = WhisperModel('/opt/runweft-speech/model', device='cpu', compute_type='int8', cpu_threads=2, local_files_only=True)
    segments, _ = model.transcribe(samples, language='zh', beam_size=5, vad_filter=True, condition_on_previous_text=False)
    text = ''.join(segment.text for segment in segments).strip()
    print(json.dumps({'text': text, 'duration': round(len(samples) / 16000, 2), 'language': 'zh', 'engine': 'whisper-base'}, ensure_ascii=False))
except Exception as error:
    print(json.dumps({'error': str(error)}, ensure_ascii=False), file=sys.stderr)
    sys.exit(1)
