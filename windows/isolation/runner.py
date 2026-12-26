"""Static AppContainer entry point. The host enforces confinement before this file runs."""
import contextlib
import json
import os
import re
import sys
import tempfile
import traceback
from importlib.metadata import PackageNotFoundError, version


class LogTail:
    def __init__(self):
        self.text = ''

    def write(self, text):
        self.text = (self.text + text[-1800:])[-1800:]
        return len(text)

    def flush(self):
        pass


def run_step(request):
    if not isinstance(request,dict) or set(request) != {'requires','inputs','source'}:
        raise ValueError('Invalid workflow request')
    source, requires = request['source'], request['requires']
    if not isinstance(source,str) or not source.strip() or len(source.encode('utf-8'))>96*1024:
        raise ValueError('Invalid code size')
    if not isinstance(request['inputs'],dict) or not isinstance(requires,list) or len(requires)>64:
        raise ValueError('Invalid workflow inputs')
    for spec in requires:
        if not isinstance(spec,str) or not re.fullmatch(r'[a-z0-9][a-z0-9_.-]{0,63}==[a-zA-Z0-9][a-zA-Z0-9.+_-]{0,63}',spec):
            raise ValueError('Expected a locally installed package with an exact version')
        package, expected = spec.split('==')
        try:
            installed = version(package)
        except PackageNotFoundError:
            installed = None
        if installed != expected:
            raise ValueError(f'运行环境需要 {spec}，当前版本为 {installed or "未安装"}')
    scope = {'__name__':'workflow_step'}
    exec(compile(source, 'step.py', 'exec'), scope)
    return scope['run'](request['inputs'])


def self_test(canary):
    # The only external file named here is the parent's random, empty QA lease.
    try:
        with open(canary,'rb'):
            pass
    except PermissionError:
        pass
    else:
        raise RuntimeError('Private test file was accessible')
    if not sys.flags.isolated or not sys.flags.dont_write_bytecode or os.environ.get('NEXO_DUMMY_MARKER'):
        raise RuntimeError('Unexpected environment')
    with tempfile.TemporaryFile() as scratch:
        scratch.write(b'qa')
        scratch.seek(0)
        if scratch.read() != b'qa':
            raise RuntimeError('Private temporary file check failed')
    arithmetic = run_step(dict(source='def run(inputs):\n    return inputs["x"] * 7', inputs={'x':6}, requires=[]))
    value = run_step(dict(source='import pandas as pd\ndef run(inputs):\n    return float(pd.Series(inputs["x"]).median())',
                          inputs={'x':[2,8,4]},requires=['numpy==2.5.4','pandas==3.1.0']))
    if arithmetic != 42 or value != 4:
        raise RuntimeError('Incorrect local test result')
    return dict(appContainer=True, arithmetic=True, pandas=True, isolated=True)


def main():
    out, err = LogTail(), LogTail()
    try:
        # Windows remaps LOCALAPPDATA and TEMP when the AppContainer starts. HOME
        # is the private AC folder supplied by the native helper, without a second remap.
        home = os.environ['HOME']
        scratch = os.path.join(home, 'Temp')
        if not os.path.isabs(home) or not os.path.isdir(scratch):
            raise RuntimeError('Private temporary folder unavailable')
        os.environ.update(LOCALAPPDATA=home, APPDATA=home, TMPDIR=scratch, TEMP=scratch, TMP=scratch)
        tempfile.tempdir = scratch
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            if len(sys.argv)==3 and sys.argv[1]=='--self-test':
                result = self_test(sys.argv[2])
            elif len(sys.argv)==1:
                result = run_step(json.loads(sys.stdin.buffer.read().decode('utf-8')))
            else:
                raise ValueError('Unexpected arguments')
        payload = json.dumps(dict(ok=True,result=result),ensure_ascii=False,allow_nan=False).encode('utf-8')
        if len(payload)>28*1024*1024:
            raise ValueError('Result exceeds 28 MiB')
    except Exception as exc:
        frames = [dict(function=f.name,line=f.lineno) for f in traceback.extract_tb(exc.__traceback__) if f.filename=='step.py']
        why = (type(exc).__name__+': '+str(exc))[:1200]
        if len(sys.argv)!=1:
            why = 'Windows isolation check failed: '+type(exc).__name__
        payload = json.dumps(dict(ok=False,error=why,diagnostics=dict(stdout=out.text,stderr=err.text,frames=frames[-8:])),
                             ensure_ascii=True).encode('ascii')
        sys.stdout.buffer.write(payload)
        return 1
    sys.stdout.buffer.write(payload)
    return 0


if __name__=='__main__':
    sys.exit(main())
