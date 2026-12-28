"""Exercise the exported kit in a clean, offline Chromium profile."""
import argparse
from pathlib import Path
import subprocess

import imageio_ffmpeg
from playwright.sync_api import sync_playwright

from design import ROOT


def check(out, channel):
    errors = []
    expected = ROOT / 'resources/samples/cycling-comparison-paper.pdf'
    assert expected.read_bytes() == (out / expected.name).read_bytes()
    movies = [out / 'Nexo.mp4']
    if (out / 'Nexo-1080p.mp4').is_file():
        movies.append(out / 'Nexo-1080p.mp4')
    for movie in movies:
        subprocess.run([imageio_ffmpeg.get_ffmpeg_exe(), '-v', 'error', '-xerror',
                        '-i', str(movie), '-map', '0', '-f', 'null', '-'], check=True)
    with sync_playwright() as player:
        browser = player.chromium.launch(channel=channel, headless=True)
        page = browser.new_page(offline=True, viewport={'width': 1440, 'height': 900})
        page.on('pageerror', lambda exc: errors.append(str(exc)))
        page.on('request', lambda req: errors.append(req.url) if not req.url.startswith('file:') else None)
        page.goto((out / 'Nexo.html').as_uri())
        page.wait_for_function("document.querySelector('video').readyState >= 1")
        media = page.locator('video')
        assert media.evaluate('v => v.paused && Math.abs(v.duration-64)<0.05')
        print(media.evaluate('v => [v.videoWidth,v.videoHeight,v.duration]'))
        page.click('#full')
        page.wait_for_function('!!document.fullscreenElement')
        page.click('#full')
        page.click('#play')
        page.wait_for_function("document.querySelector('video').currentTime > 0.1")
        page.keyboard.press('m')
        assert media.evaluate('v => v.muted')
        page.wait_for_selector('main.idle')
        page.mouse.move(560, 330)
        page.click('#try')
        assert media.evaluate('v => v.paused')
        assert page.inner_text('#rate') == '80%'
        page.get_by_text('4.5 V', exact=True).click()
        assert '已列条件一致' in page.inner_text('#verdict')
        page.locator('#sample').press('End')
        assert page.inner_text('#rate') == '90%'
        page.locator('#base').press('End')
        assert page.inner_text('#rate') == '81.8%'
        with page.expect_popup() as opened:
            page.locator('.sources a').click()
        assert opened.value.url == (out / expected.name).as_uri() + '#page=1'
        opened.value.close()
        page.click('summary')
        assert page.locator('tbody tr').count() == 6
        assert page.locator('tbody tr:nth-child(4) td:last-child').inner_text() == '8'
        page.click('button[type=reset]')
        page.wait_for_function("document.querySelector('#rate').textContent === '80%'")
        page.keyboard.press('Escape')
        page.wait_for_function("!document.querySelector('video').paused")
        for n, start in enumerate([0, 8, 14, 24, 32, 40, 46, 56], 1):
            page.keyboard.press(str(n))
            page.wait_for_function('s => !document.querySelector("video").seeking && '
                                   'Math.abs(document.querySelector("video").currentTime-s)<1', arg=start)
        page.keyboard.press('k')
        assert media.evaluate('v => v.paused')
        page.set_viewport_size({'width': 390, 'height': 844})
        page.click('#try')
        assert '继续跟进' in page.inner_text('#match')
        page.get_by_text('同一批次', exact=True).click()
        assert '找到林悦' in page.inner_text('#match')
        for mode in ['跨届跟进', '核对数据']:
            page.get_by_text(mode, exact=True).click()
            assert page.locator('dialog').evaluate('el => el.scrollWidth <= el.clientWidth')
        page.click('#close')
        assert media.evaluate('v => v.paused')
        assert not page.inner_text('#error') and not errors, errors
        browser.close()
        print('Offline video, chapter seeks, pause/resume, recalculation, follow-up and mobile checks passed.')


if __name__ == '__main__':
    cli = argparse.ArgumentParser()
    cli.add_argument('--out', type=Path, default=ROOT / 'build/Nexo-Vision')
    cli.add_argument('--channel', default='chrome')
    args = cli.parse_args()
    check(args.out.resolve(), args.channel)
