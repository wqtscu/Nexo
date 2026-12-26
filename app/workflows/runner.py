"""Execute a single workflow step inside the host's restricted subprocess."""

import contextlib
from importlib.metadata import PackageNotFoundError, version
import json
from pathlib import Path
import resource
import sys
import traceback


class LogTail:
    def __init__(self):
        self.text = ''

    def write(self, text):
        self.text = (self.text + text[-1800:])[-1800:]
        return len(text)

    def flush(self):
        pass


def main(stdout, stderr):
    resource.setrlimit(resource.RLIMIT_FSIZE, (24 * 1024**2, 24 * 1024**2))
    resource.setrlimit(resource.RLIMIT_CPU, (18, 20))
    soft, hard = resource.getrlimit(resource.RLIMIT_NOFILE)
    resource.setrlimit(resource.RLIMIT_NOFILE, (min(128, soft), hard))
    request = json.load(sys.stdin)
    for dependency in request['requires']:
        package, expected = dependency.split('==')
        try:
            installed = version(package)
        except PackageNotFoundError:
            installed = None
        if installed != expected:
            raise ValueError(f'运行环境需要 {dependency}，当前版本为 {installed or "未安装"}')
    source = Path(__file__).with_name('step.py').read_text(encoding='utf-8')
    scope = {'__name__': 'workflow_step'}
    with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
        exec(compile(source, 'step.py', 'exec'), scope)
        result = scope['run'](request['inputs'])
    return result


if __name__ == '__main__':
    stdout, stderr = LogTail(), LogTail()
    try:
        print(json.dumps({'ok': True, 'result': main(stdout, stderr)}, allow_nan=False))
    except Exception as error:
        frames = [{'function': frame.name, 'line': frame.lineno}
                  for frame in traceback.extract_tb(error.__traceback__) if frame.filename == 'step.py']
        print(json.dumps({'ok': False, 'error': f'{type(error).__name__}: {error}'[:1200],
                          'diagnostics': {'stdout': stdout.text, 'stderr': stderr.text, 'frames': frames[-8:]}}))
        sys.exit(1)
