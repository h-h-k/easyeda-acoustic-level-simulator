"""用明确的文件列表打包公开资料，不扫描项目或用户目录。"""
import hashlib
import io
import json
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED

root = Path(__file__).resolve().parents[1]
dist = root / 'build' / 'dist'
config = json.loads((root / 'extension.json').read_text('utf-8'))
version = config['version']
stem = f"noise-level-simulator_v{version}"
package = f'build/dist/{stem}.eext'
public = [
    package, 'README.md', 'CHANGELOG.md', 'AI_API.md', 'LICENSE', 'iframe/index.html',
    'build/dist/noise-copilot.js', 'build/dist/noise-rpc.js',
    'build/dist/preview.png', 'build/dist/快速使用.md',
    'ai/sampling.json', 'ai/analyze.json', 'ai/read.json', 'ai/sweep.json', 'ai/universal.json',
    'ai/calibration.json', 'ai/calibrated.json'
]
runtime = {'README.md', 'CHANGELOG.md', 'AI_API.md', 'extension.json', 'images/logo.png', 'LICENSE', 'dist/index.js', 'iframe/index.html'}


def source(name):
    path = root / name
    if not path.is_file() or path.resolve() != path:
        raise ValueError(f'无效的发布文件 {name}')
    return path.read_bytes()


def verify(data, expected):
    with ZipFile(io.BytesIO(data)) as z:
        names = [f for f in z.namelist() if not f.endswith('/')]
        if sorted(names) != sorted(expected) or z.testzip() is not None:
            raise ValueError('文件清单或 CRC 错误')
        for f in names:
            if z.read(f) != source(f):
                raise ValueError(f'文件不同步 {f}')


verify(source(package), runtime)
out = io.BytesIO()
with ZipFile(out, 'w', ZIP_DEFLATED) as z:
    for name in public:
        z.writestr(name, source(name))
verify(out.getvalue(), public)
target = dist / (stem + '_with_AI.zip')
target.write_bytes(out.getvalue())
print(target, len(public), 'files')
print('SHA256', hashlib.sha256(source(package)).hexdigest())
