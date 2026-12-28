"""Loopback-only companion UI built from pinned workflow ports."""
import base64
import hmac
from importlib.metadata import version
import json
import os
from pathlib import Path
import re
import secrets
import subprocess
import sys
import time
from uuid import uuid4


def component(gr, spec, output=False, slider=None, initial=None):
    label = spec['label']
    kind = spec['type']
    if kind == 'file':
        suffixes = [f'.{ext}' for ext in spec.get('extensions', [])]
        if output and suffixes and all(s in ('.png', '.jpeg', '.jpg', '.webp') for s in suffixes):
            return gr.Image(label=label, interactive=False, format='png', buttons=['download','fullscreen'])
        return gr.File(label=label, file_types=suffixes or None, interactive=not output)
    if kind in ('integer', 'number'):
        if slider is not None:
            return gr.Slider(minimum=slider['min'], maximum=slider['max'], step=slider['step'],
                             value=initial if initial is not None and slider['min'] <= initial <= slider['max'] else slider['min'],
                             precision=0 if kind == 'integer' else None, label=label)
        return gr.Number(label=label, value=initial if initial is not None else 0,
                         precision=0 if kind == 'integer' else None, interactive=not output)
    if kind == 'boolean':
        return gr.Checkbox(label=label, value=bool(initial), interactive=not output)
    if not output and kind == 'string' and spec.get('choices'):
        return gr.Dropdown(label=label, choices=spec['choices'],
                           value=initial if initial in spec['choices'] else None, interactive=True)
    if kind in ('object', 'array') and output:
        return gr.JSON(label=label)
    if kind in ('object', 'array') and initial is not None:
        initial = json.dumps(initial, ensure_ascii=False, indent=2)
    return gr.Textbox(label=label, value=initial, interactive=not output, lines=3 if kind in ('object','array') else 1)


def install_browser_handoff(app, origin, password):
    from fastapi import Request
    from fastapi.responses import HTMLResponse, Response
    import httpx

    used = {}
    headers = {'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer',
               'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY'}

    @app.get('/nexo-open', include_in_schema=False)
    def open_application():
        nonce = secrets.token_urlsafe(18)
        return HTMLResponse(f"""<!doctype html>
<html lang="zh-CN"><meta charset="utf-8"><title>Nexo</title>
<p id="status">正在打开 Nexo 扩展…</p><script nonce="{nonce}">
const ticket = location.hash.slice(1);
history.replaceState(null, "", location.pathname);
if (ticket) {{
  fetch(location.pathname, {{method: "POST", headers: {{"Content-Type":"text/plain"}}, body: ticket}})
    .then(response => {{
      if (!response.ok) throw new Error();
      location.replace("/");
    }})
    .catch(() => document.getElementById("status").textContent = "请从 Nexo 重新打开应用。");
}} else {{
  location.replace("/");
}}
</script></html>""", headers={**headers,
            'Content-Security-Policy': f"default-src 'none'; script-src 'nonce-{nonce}'; connect-src 'self'; frame-ancestors 'none'"})

    @app.post('/nexo-open', include_in_schema=False)
    async def redeem_application_ticket(request: Request):
        if request.headers.get('origin') != origin:
            return Response(status_code=403, headers=headers)
        match = re.fullmatch(rb'([0-9]{1,12}\.[a-f0-9]{48})\.([a-f0-9]{64})', await request.body())
        if not match:
            return Response(status_code=403, headers=headers)
        message, signature = match.groups()
        expires = int(message.split(b'.', 1)[0])
        now = time.time()
        expected = hmac.digest(password.encode(), message, 'sha256').hex().encode()
        if expires < now or expires > now + 90 or not hmac.compare_digest(expected, signature):
            return Response(status_code=403, headers=headers)
        for prior, deadline in list(used.items()):
            if deadline < now:
                del used[prior]
        if message in used:
            return Response(status_code=403, headers=headers)
        used[message] = expires

        # Use Gradio's own login so the browser receives its normal session cookies.
        try:
            async with httpx.AsyncClient(timeout=5, trust_env=False) as client:
                login = await client.post(origin+'/login', data={'username':'nexo', 'password':password})
            login.raise_for_status()
        except httpx.HTTPError:
            return Response(status_code=502, headers=headers)
        response = Response(status_code=204, headers=headers)
        for cookie in login.headers.get_list('set-cookie'):
            response.headers.append('set-cookie', cookie)
        return response


def main():
    if sys.version_info[:3] != (3, 11, 8) or version('gradio') != '6.8.0':
        raise ValueError('需要 Python 3.11.8 和 Gradio 6.8.0')
    import gradio as gr

    spec = json.loads(sys.stdin.readline())
    presentation = spec.get('presentation') or {}
    input_order = presentation.get('inputOrder', list(spec['inputs']))
    hidden_outputs = set(presentation.get('hiddenOutputs', []))
    output_order = [name for name in presentation.get('outputOrder', spec['outputs']) if name not in hidden_outputs]
    sliders = presentation.get('sliders', {})
    initial = spec.get('initial', {})
    configured_files = set(spec.get('configuredFiles', ()))
    cache = Path.cwd().resolve()
    adapter = Path(__file__).with_name('application-run.cjs').resolve()
    worker_env = None
    if os.name == 'nt':
        # The native isolation helper resolves LocalApplicationData via USERPROFILE.
        # Keep the UI in its temporary home and restore the launcher profile only for the worker.
        worker_env = {k: os.environ[k] for k in ('SYSTEMROOT','WINDIR','TEMP','TMP') if k in os.environ}
        for key in ('USERPROFILE', 'LOCALAPPDATA'):
            worker_env[key] = spec['windowsProfile'][key]
        worker_env['PATH'] = str(Path(worker_env['SYSTEMROOT']) / 'System32')

    def execute(*values):
        parameters, files = {}, {}
        validation_errors = []
        for name, value in zip(input_order, values):
            port = spec['inputs'][name]
            if port['type'] == 'file':
                if value is None and name in configured_files:
                    continue
                file = Path(value).resolve() if value else None
                if file is None or not file.is_relative_to(cache) or not file.is_file():
                    validation_errors.append(f"{port['label']}：请选择本次应用上传的输入文件")
                else:
                    files[name] = str(file)
            elif port['type'] in ('array', 'object'):
                try:
                    parameters[name] = json.loads(value)
                except (TypeError, ValueError):
                    validation_errors.append(f"{port['label']}：需要有效的 JSON")
            else:
                parameters[name] = value
        request = {**{key: spec[key] for key in ('directory', 'root', 'ref')},
                   'draft': spec.get('draft'),
                   'parameters': parameters, 'files': files,
                   'validationError': '\n'.join(validation_errors) or None}
        result = subprocess.run([spec['node'], '--no-warnings', str(adapter)],
                                input=json.dumps(request), capture_output=True, encoding='utf-8', env=worker_env,
                                creationflags=subprocess.CREATE_NO_WINDOW if os.name == 'nt' else 0,
                                timeout=900 if os.name == 'nt' else 110)
        reply = json.loads(result.stdout)
        if result.returncode or reply.get('error'):
            raise gr.Error(reply.get('error', '工作流运行失败'))
        if not output_order:
            return None
        out = cache / uuid4().hex
        out.mkdir(mode=0o700)
        answers = []
        for name in output_order:
            port = spec['outputs'][name]
            value = reply['outputs'][name]
            if port['type'] == 'file':
                # Different result ports can intentionally export the same filename.
                port_dir = out / name
                port_dir.mkdir(mode=0o700)
                destination = port_dir / Path(value['name']).name
                destination.write_bytes(base64.b64decode(value['base64'], validate=True))
                value = str(destination)
            answers.append(value)
        return answers[0] if len(answers) == 1 else answers

    with gr.Blocks(title=spec['title'], analytics_enabled=False, delete_cache=(300, 1800)) as demo:
        gr.Markdown('# ' + spec['title'] + '\n\n' + spec['description'], sanitize_html=True)
        layout = gr.Row if presentation.get('layout') == 'columns' else gr.Column
        with layout():
            with gr.Column():
                inputs = [component(gr, spec['inputs'][key], slider=sliders.get(key), initial=initial.get(key)) for key in input_order]
                run = gr.Button(presentation.get('runLabel', '运行'), variant='primary')
            outputs = []
            if output_order:
                with gr.Column():
                    outputs = [component(gr, spec['outputs'][key], output=True) for key in output_order]
        run.click(execute, inputs=inputs, outputs=outputs, api_name='run', concurrency_limit=1)

    app, url, _ = demo.launch(server_name='127.0.0.1', share=False, prevent_thread_lock=True,
        inbrowser=False, quiet=True, auth=('nexo', spec['password']), max_file_size=spec['maxFile'],
        blocked_paths=[str(Path(spec['root']).resolve() / 'runtime')], enable_monitoring=False, show_error=True,
        footer_links=[], theme=gr.themes.Soft(primary_hue=presentation.get('accent', 'teal'),
            font=['system-ui', 'sans-serif'], font_mono=['ui-monospace', 'monospace']), strict_cors=True)
    install_browser_handoff(app, url.rstrip('/'), spec['password'])
    print('NEXO_APP ' + url.split(':')[-1].rstrip('/'), flush=True)
    for _ in sys.stdin:
        pass
    demo.close()


if __name__ == '__main__':
    main()
