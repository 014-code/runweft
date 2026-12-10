"""Build-time only. The inference container never downloads models."""
import sys
import hashlib
from pathlib import Path
from urllib.request import urlopen
from shutil import copyfileobj

# Mirror of Systran/faster-whisper-base, upstream revision
# ebe41f70d5b6dfa9166e2c581c45c9c0cfc57b66. Weight digest below is authoritative.
origin = 'https://modelscope.cn/models/Systran/faster-whisper-base/resolve/master'
target = Path(sys.argv[1] if len(sys.argv) > 1 else '/opt/runweft-speech/model')
target.mkdir(parents=True, exist_ok=True)
hashes = {
    'config.json': '56a6d8110d311f19c8f0471e562832c7527f146b567275bfca59fcf7c184da9a',
    'tokenizer.json': 'fb7b63191e9bb045082c79fd742a3106a12c99513ab30df4a0d47fa6cb6fd0ab',
    'vocabulary.txt': '34ce3fe1c5041027b3f8d42912270993f986dbc4bb34cf27f951e34a1e453913',
    'model.bin': 'd01c3014881c9c6f3133c182f3d2887eb6ca1c789a7538c5c007196857a0a6a9',
}
for filename, expected in hashes.items():
    with urlopen(f'{origin}/{filename}', timeout=120) as source:
        with (target / filename).open('wb') as destination:
            copyfileobj(source, destination)
    with (target / filename).open('rb') as model:
        if hashlib.file_digest(model, 'sha256').hexdigest() != expected:
            raise RuntimeError('Whisper checksum mismatch: ' + filename)
    print('Prepared verified Whisper model file:', filename, flush=True)
