"""Render an MP4 and local presentation kit. No network or image inputs."""
import argparse
from pathlib import Path
import shutil
import subprocess
import time

import imageio_ffmpeg
import skia as sk

from design import ROOT
from scenes import Film

HERE = Path(__file__).resolve().parent
DURATION = 64


def render(out, width, fps, music, nvenc):
    if music and not music.is_file():
        raise FileNotFoundError(music)
    out.mkdir(exist_ok=True, parents=True)
    film = Film(width)
    size = '%dx%d' % film.size
    cmd = [imageio_ffmpeg.get_ffmpeg_exe(), '-hide_banner', '-loglevel', 'error',
           '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', size, '-r', str(fps), '-i', 'pipe:0']
    if music:
        cmd.extend(['-i', str(music), '-af', 'volume=2dB,afade=t=out:st=58:d=1.9,apad',
                    '-c:a', 'aac', '-b:a', '256k', '-ar', '48000'])
    if nvenc:
        cmd.extend(['-c:v', 'h264_nvenc', '-preset', 'p6', '-tune', 'hq', '-rc', 'vbr',
                    '-cq', '17', '-b:v', '0', '-maxrate', '50M', '-bufsize', '75M'])
    else:
        cmd.extend(['-c:v', 'libx264', '-preset', 'medium', '-crf', '17'])
    cmd.extend(['-t', str(DURATION), '-vf', 'scale=out_color_matrix=bt709:out_range=tv,format=yuv420p',
                '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709',
                '-g', str(2*fps), '-movflags', '+faststart', '-metadata', 'title=Nexo',
                '-y', str(out / 'Nexo.mp4')])
    start = time.monotonic()
    with subprocess.Popen(cmd, stdin=subprocess.PIPE) as encoder:
        for frame in range(fps * DURATION):
            pixels = film.frame(frame / fps)
            if frame == 6*fps:
                film.surface.makeImageSnapshot().save(str(out / 'Nexo.jpg'), sk.kJPEG, 96)
            encoder.stdin.write(pixels)
            if frame % (4*fps) == 0:
                print(f'{frame//fps:2d}s / {DURATION}s    elapsed {time.monotonic()-start:.1f}s', flush=True)
        encoder.stdin.close()
        if encoder.wait():
            raise RuntimeError('FFmpeg did not complete')
    shutil.copyfile(HERE / 'roadshow.html', out / 'Nexo.html')
    paper = ROOT / 'resources/samples/cycling-comparison-paper.pdf'
    shutil.copyfile(paper, out / paper.name)
    print(f'Rendered {fps*DURATION} frames in {time.monotonic()-start:.1f}s')


def share(out):
    subprocess.run([
        imageio_ffmpeg.get_ffmpeg_exe(), '-v', 'error', '-i', str(out / 'Nexo.mp4'),
        '-vf', 'fps=30,scale=1920:1080:flags=lanczos,format=yuv420p',
        '-c:v', 'libx264', '-threads', '10', '-preset', 'medium', '-crf', '18',
        '-maxrate', '7800k', '-bufsize', '15600k', '-tune', 'film', '-profile:v', 'high',
        '-level:v', '4.1', '-g', '60', '-color_primaries', 'bt709', '-color_trc', 'bt709',
        '-colorspace', 'bt709', '-c:a', 'copy', '-movflags', '+faststart',
        '-y', str(out / 'Nexo-1080p.mp4')], check=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--out', type=Path, default=ROOT / 'build/Nexo-Vision')
    parser.add_argument('--music', type=Path, help='Optional local instrumental score')
    parser.add_argument('--width', type=int, choices=(960, 1280, 1920, 2560, 3840), default=2560)
    parser.add_argument('--fps', type=int, choices=(24, 30, 60), default=60)
    parser.add_argument('--nvenc', action='store_true')
    parser.add_argument('--share', action='store_true', help='Also export a smaller 1080p30 copy')
    opts = parser.parse_args()
    render(opts.out, opts.width, opts.fps, opts.music, opts.nvenc)
    if opts.share:
        share(opts.out)
