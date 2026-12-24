"""Offline MiniMax H3 FL2VA. Supply two RGBA keyframes and return only silent RGBA frames."""
import faulthandler
import json
import os
from pathlib import Path
import sys

import torch
import numpy as np
from PIL import Image


def load_still(file):
    with Image.open(file) as im:
        if im.format != 'PNG' or not (64 <= min(im.size) and max(im.size) <= 4096) or 'A' not in im.getbands():
            raise ValueError("需要带透明通道的待机 PNG 帧，边长应在 64–4096 像素内。")
        rgba = im.convert('RGBA')
        mask = np.asarray(rgba.getchannel('A'))
        if (mask < 16).mean() < .01 or (mask > 224).mean() < .01:
            raise ValueError("待机画面缺少有效人物或透明背景，请先检查待机抠像。")
        return rgba


def choose_screen(stills):
    # Choose the less represented screen colour inside the actual silhouette.
    def score(channel):
        risk = 0
        for im in stills:
            pix = np.asarray(im, dtype=np.int16)
            rgb = pix[pix[:, :, 3] > 224, :3]
            risk += (rgb[:, channel] - np.delete(rgb, channel, axis=1).max(1) > 24).mean()
        return risk
    channel = min((1, 2), key=score)
    if score(channel) > .04:
        raise ValueError("服装同时含大面积绿色和蓝色，无法安全分离背景。")
    return channel


def separate(im, channel):
    rgb = np.array(im.convert("RGB"), dtype=np.float32)
    other = np.delete(rgb, channel, axis=2).max(2)
    spill = rgb[:, :, channel] - other
    opacity = np.clip((160 - spill) / 140, 0, 1)
    opacity = opacity * opacity * (3 - 2 * opacity)
    # Suppress spill at semi-transparent boundaries before VP9 chroma subsampling.
    rgb[:, :, channel] = np.minimum(rgb[:, :, channel], other + 12)
    rgba = np.dstack([rgb, opacity * 255])
    return np.rint(rgba).astype(np.uint8)


def main(config):
    os.environ.update(HF_HUB_OFFLINE="1", TRANSFORMERS_OFFLINE="1", MODELSCOPE_OFFLINE="1")
    root = Path(config["root"])
    # Prefer the DiffSynth wheel tested with this interpreter. Keep an offline
    # checkout as fallback, without mixing installed and source dependencies.
    import importlib.util
    if importlib.util.find_spec('diffsynth') is None:
        sys.path.insert(0, str(root / 'DiffSynth-Studio'))
    if sys.platform == 'win32':
        # Keep weight mappings alive throughout this single inference process.
        # https://github.com/modelscope/DiffSynth-Studio/issues/1563
        os.environ["DIFFSYNTH_DISK_MAP_BUFFER_SIZE"] = "200000000000"
    stills = [load_still(name) for name in ("first.png", "last.png")]
    if stills[0].size != stills[1].size:
        raise ValueError("待机首尾帧画幅不一致。")
    w, h = stills[0].size
    if max(w, h) > 3 * min(w, h):
        raise ValueError("待机画幅过窄，建议使用方形或常规横竖画幅。")
    dims = tuple(max(32, round(n * config["longEdge"] / max(w, h) / 32) * 32) for n in (w, h))
    if (w, h) == (960, 960) and dims != (960, 960):
        raise ValueError("960 方形待机必须使用原生 960 × 960 推理。")
    channel = choose_screen(stills)
    screen = (0, 255, 0) if channel == 1 else (0, 0, 255)
    color = '绿色' if channel == 1 else '蓝色'
    keys = []
    for im in stills:
        bg = Image.new("RGB", im.size, screen)
        bg.paste(im, mask=im.getchannel('A'))
        keys.append(bg if dims == bg.size else bg.resize(dims, Image.Resampling.LANCZOS))
    prompt = (
        "真实摄影，固定机位的教学演示，单个连续镜头。保持首尾帧中同一位讲师的面容、发型、服装、"
        f"光照、人物大小和构图，背景始终为均匀纯{color}幕布。讲师自然地看着镜头，嘴唇自然闭合。"
        f"开头半秒维持第一帧的待机姿态，双手缓慢起势，随后自然地完成一次动作：{config['description']}。"
        "动作在画面中段达到最明显的位置，略作停留，随后平稳收回，最后半秒已恢复尾帧的自然待机姿态，手臂放松。"
        "动作幅度适中，双手在画幅内，手指自然，身体重心稳定。无运镜、切镜、道具、文字或水印。无声。"
    )
    from diffsynth.pipelines.minimax_h3_audio_video import MiniMaxH3Pipeline, ModelConfig
    if not torch.cuda.is_available():
        raise RuntimeError("MiniMax H3 检测不到 CUDA，请检查显卡驱动。")
    free = torch.cuda.mem_get_info()[0] / 2**30
    if free < 10:
        raise RuntimeError("MiniMax H3 可用显存不足 10 GiB，请等待其他显卡任务结束。")
    options = {}
    for stage in ("offload", "onload", "preparing", "computation"):
        options[stage + "_dtype"] = torch.bfloat16
        options[stage + "_device"] = "cpu" if stage in ("offload", "onload") else "cuda"
    # Use the installed torch allocator. Some Windows virtual GPUs do not support
    # expandable segments. Exercise a small allocation before mapping the weights.
    torch.ones((32, 32),device="cuda",dtype=torch.bfloat16).sum().item()
    print("Loading FL2VA", dims, file=sys.stderr, flush=True)
    # DiffSynth limits total resident GPU memory. Leave room for 960px attention and tiled VAE.
    total = torch.cuda.mem_get_info()[1] / 2**30
    pipe = MiniMaxH3Pipeline.from_pretrained(
        device="cuda", torch_dtype=torch.bfloat16,
        model_configs=[ModelConfig(path=file, **options) for file in config["weights"]],
        processor_config=ModelConfig(path=config["processor"]), vram_limit=max(4, total - 8),
    )
    print("FL2VA loaded", file=sys.stderr, flush=True)
    # DiffSynth's joint pipeline always calls both output decoders. Disable waveform
    # decoding for this process. No audio is supplied, decoded, saved or muxed.
    pipe.audio_vae.decode_audio = lambda *args, **kwargs: None
    pipe.output_audio_format_check = lambda value: None
    count = 90  # native 17n+5. Resample the whole take, including its end, to 100 frames.
    def progress(items, *args, **kwargs):
        for i, item in enumerate(items):
            Path("step.txt").write_text(str(i), encoding="ascii")
            yield item
        Path("step.txt").write_text(str(config["steps"]), encoding="ascii")

    video, _ = pipe(
        prompt=prompt, width=dims[0], height=dims[1], num_frames=count,
        num_inference_steps=config["steps"], seed=config["seed"], tiled=True, tile_size=256,
        keyframes=keys, keyframe_indices=[0, -1], progress_bar_cmd=progress,
    )
    if len(video) != count:
        raise RuntimeError("H3 返回的动作帧数不完整，请重新生成。")
    with open("frames.rgba", "wb") as f:
        for im in video:
            pixels = separate(im, channel)
            if im.size != dims or not .01 < (pixels[:, :, 3] > 127).mean() < .99:
                raise RuntimeError("动作人物或背景分离异常，请减小动作幅度后重试。")
            f.write(pixels.tobytes())
    Path("frames.json").write_text(json.dumps({"width": dims[0], "height": dims[1],
        "count": count, "canvas": [w, h]}), encoding="utf8")


if __name__ == "__main__":
    with open("native-trace.txt", "w", encoding="utf8") as trace:
        faulthandler.enable(trace, all_threads=False)
        try:
            main(json.loads(Path("motion.json").read_text(encoding="utf8")))
        finally:
            faulthandler.disable()
