"""Composable FFT and marker steps for scalar STEM workflow images."""

import base64
import csv
import io

import numpy as np
from PIL import Image, ImageColor, ImageDraw
from scipy import fft


def file_value(name, stream):
    return {'name': name, 'base64': base64.b64encode(stream.getvalue()).decode('ascii')}


def open_data(value):
    return io.BytesIO(base64.b64decode(value['base64'], validate=True))


def png(image, name):
    stream = io.BytesIO()
    image.save(stream, format='PNG')
    return file_value(name, stream)


def denoise(inputs):
    image = np.load(open_data(inputs['image']), allow_pickle=False).astype(np.float32, copy=False)
    cutoff = float(inputs['cutoff'])
    if image.ndim != 2 or not np.isfinite(image).all() or not 0.0 < cutoff <= 0.5:
        raise ValueError('FFT 需要有限的二维灰度图与 0 到 0.5 之间的截止频率（cycles/pixel）')
    height, width = image.shape
    fy = fft.fftfreq(height).astype(np.float32)[:, None]
    fx = fft.rfftfreq(width).astype(np.float32)[None, :]
    distance_squared = fx * fx + fy * fy
    transfer = 1 / (1 + (distance_squared / cutoff**2)**3)
    filtered = fft.irfft2(fft.rfft2(image, workers=1) * transfer, s=image.shape, workers=1)
    stream = io.BytesIO()
    np.save(stream, filtered, allow_pickle=False)
    lower, upper = np.percentile(filtered, (1, 99))
    grayscale = np.clip((filtered - lower) / (upper - lower or 1), 0, 1)
    return {'image': file_value('fft-denoised.npy', stream),
            'preview': png(Image.fromarray(np.rint(grayscale * 255).astype(np.uint8)), 'fft-denoised.png')}


def mark(inputs):
    image = Image.open(open_data(inputs['image'])).convert('RGB')
    try:
        color = ImageColor.getrgb(inputs['color'].strip() or '#63e0ce')[:3]
    except ValueError as error:
        raise ValueError('原子点颜色需为 #RRGGBB 或标准颜色名称') from error
    pixels = ImageDraw.Draw(image)
    csv_input = io.TextIOWrapper(open_data(inputs['coordinates']), encoding='utf-8-sig', newline='')
    radius = max(1, round(min(image.size) / 768))
    for point in csv.DictReader(csv_input):
        x, y = round(float(point['x_px'])), round(float(point['y_px']))
        if 0 <= x < image.width and 0 <= y < image.height:
            pixels.ellipse((x - radius, y - radius, x + radius, y + radius), outline=color)
    return {'overlay': png(image, 'atomic-columns-color.png')}
