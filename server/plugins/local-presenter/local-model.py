"""Run the server's installed models with their bundled Python environments."""
import argparse
import ipaddress
import os
from pathlib import Path
import sys


def configure(root):
    python_dir = Path(sys.executable).parent
    libraries = [python_dir, python_dir / "Scripts", python_dir / "ffmpeg" / "bin",
                 python_dir / "Lib" / "site-packages" / "torch" / "lib", python_dir / "Library" / "bin"]
    os.environ["PATH"] = os.pathsep.join(map(str, libraries)) + os.pathsep + os.environ["PATH"]
    os.environ.update(HF_HOME=str(root / "hf_download"), HF_HUB_OFFLINE="1", TRANSFORMERS_OFFLINE="1",
                      HF_DATASETS_OFFLINE="1", HF_HUB_DISABLE_TELEMETRY="1", GRADIO_ANALYTICS_ENABLED="False",
                      DO_NOT_TRACK="1", PYTHONDONTWRITEBYTECODE="1", NO_PROXY="127.0.0.1,localhost,::1")
    for name in ("HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY"):
        os.environ[name] = "http://127.0.0.1:9"
    sys.dont_write_bytecode = True
    sys.path.insert(0, str(root))
    os.chdir(root)

    def local_connections(event, args):
        if event not in ("socket.connect", "socket.getaddrinfo"):
            return
        address = args[1] if event == "socket.connect" else args[0]
        if isinstance(address, tuple):
            address = address[0]
        if address in (None, "localhost", b"localhost"):
            return
        try:
            if ipaddress.ip_address(address).is_loopback:
                return
        except ValueError:
            pass
        raise PermissionError("Local inference only accepts loopback connections")

    sys.addaudithook(local_connections)


def load_speech(root):
    hub = str(root / "hf_download" / "hub")
    os.environ.update(HF_HUB_CACHE=hub, HUGGINGFACE_HUB_CACHE=hub)
    # This distribution sets a relative cache in infer_v2 at import time.
    import huggingface_hub.constants
    from indextts.infer_v2 import IndexTTS2
    os.environ.update(HF_HUB_CACHE=hub, HUGGINGFACE_HUB_CACHE=hub)
    model_dir = root / "checkpoints"
    return IndexTTS2(model_dir=str(model_dir), cfg_path=str(model_dir / "config.yaml"),
                      is_fp16=True, use_cuda_kernel=False)


def speech(model, voice, text_file, output):
    model.infer(spk_audio_prompt=str(voice), text=text_file.read_text(encoding="utf-8-sig"),
                output_path=str(output))

def speech_worker(root):
    import json
    model = load_speech(root)
    for line in sys.stdin:
        request = json.loads(line)
        try:
            output = Path(request["output"])
            speech(model, Path(request["voice"]), Path(request["textFile"]), output)
            if not output.is_file() or not output.stat().st_size:
                raise RuntimeError("IndexTTS returned empty audio")
            reply = {"id": request["id"], "ok": True}
        except Exception as error:
            reply = {"id": request["id"], "ok": False, "error": str(error)[:400]}
        print("\n@@MOOC_TTS@@" + json.dumps(reply, ensure_ascii=True), flush=True)


def heygem(root, video, audio, output):
    import asyncio
    import shutil
    from urllib.parse import unquote, urlsplit

    # Keep HeyGem's logs, face caches and generated clips inside this job. Only
    # link the package's installed code and model weights into its working dir.
    work = output.parent / "heygem-work"
    work.mkdir(exist_ok=True)
    read_only = ("audio-separator-models", "face_attr_detect", "face_detect_utils", "face_lib",
                 "h_utils", "model_lib", "pretrain_models", "py39",
                 "service", "wenet", "y_utils")
    import atexit
    linked = []
    def detach_links():
        for dest, original in linked:
            if dest.exists() and dest.resolve() == original.resolve():
                if sys.platform == "win32":
                    dest.rmdir()  # remove this junction, never recurse into the installed model
                else:
                    dest.unlink()
    atexit.register(detach_links)
    def link_directory(source, dest):
        if source.is_dir() and not dest.exists():
            if sys.platform == "win32":
                import _winapi
                _winapi.CreateJunction(str(source), str(dest))
            else:
                dest.symlink_to(source, target_is_directory=True)
        if source.is_dir() and dest.exists() and dest.resolve() == source.resolve():
            linked.append((dest, source))
    for name in read_only:
        link_directory(root / name, work / name)

    # The predictor writes checkpoints/test/opt.txt while loading. Give it a
    # private settings directory while sharing the existing inference weights.
    landmark = "landmark2face_wy"
    (work / landmark / "checkpoints" / "test").mkdir(parents=True, exist_ok=True)
    for entry in (root / landmark).iterdir():
        if entry.is_dir() and entry.name not in ("checkpoints", "__pycache__"):
            link_directory(entry, work / landmark / entry.name)
        elif entry.is_file() and entry.suffix == ".py":
            shutil.copyfile(entry, work / landmark / entry.name)
    link_directory(root / landmark / "checkpoints" / "anylang", work / landmark / "checkpoints" / "anylang")
    for name in ("change", "face_cache", "flagged", "log", "output", "pre_save", "result",
                 "save", "temp", "tmp", "生成结果", "批量任务"):
        (work / name).mkdir(exist_ok=True)
    shutil.copytree(root / "config", work / "config", dirs_exist_ok=True)
    os.chdir(work)
    os.environ["GRADIO_TEMP_DIR"] = str(work / "tmp")
    os.environ["XFORMERS_FORCE_DISABLE_TRITON"] = "1"
    # The Windows spawn worker imports this extension by its top-level module name.
    sys.path.insert(0, str(root / "service"))
    os.environ["PYTHONPATH"] = os.pathsep.join((str(root), str(root / "service")))
    os.environ["PYTHONIOENCODING"] = "utf-8"
    os.environ["PYTHONUTF8"] = "1"
    from cy_app import VideoProcessor, setup_fastapi_app
    import httpx

    # Call the packaged ASGI route in process, without publishing a model service.
    processor = VideoProcessor()
    # A cold Windows worker can take more than the package's ten seconds to
    # return its first face measurement. Extend only this job's reply queue.
    face_reply = processor.task.init_wh_queue_output
    read_face_reply = face_reply.get
    def wait_for_face(block=True, timeout=None):
        if block and timeout is not None and 0 < timeout <= 10:
            timeout = 180
        return read_face_reply(block=block, timeout=timeout)
    face_reply.get = wait_for_face
    app = setup_fastapi_app(processor)

    generated = work / "generated.mp4"

    async def generate():
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app),
                                     base_url="http://127.0.0.1:8000", trust_env=False,
                                     timeout=None, follow_redirects=False) as client:
            response = await client.post("/", json={"audio_file": str(audio), "video_file": str(video),
                                                    "if_gfpgan": False})
            response.raise_for_status()
            data = response.json()
            if data.get("status") != "success":
                raise RuntimeError("HeyGem: " + str(data.get("message", "generation failed"))[:400])
            uri = urlsplit(data.get("output_video_url", ""))
            name = Path(unquote(uri.path)).name
            if not name or not name.lower().endswith(".mp4"):
                raise RuntimeError("HeyGem returned no MP4 file")
            local = work / "生成结果" / name
            if local.is_file():
                shutil.copyfile(local, generated)
                return
            # Some editions serve their result through a mounted ASGI static path.
            if not uri.path.startswith("/") or uri.path.startswith("//"):
                raise RuntimeError("Invalid HeyGem output path")
            async with client.stream("GET", uri.path) as result:
                result.raise_for_status()
                with generated.open("wb") as fp:
                    async for chunk in result.aiter_bytes():
                        fp.write(chunk)

    asyncio.run(generate())

    # The bundled model renders at 24 fps and may resize the reference to 720p.
    # Return to the reference canvas and use the original narration as the clock.
    import json
    import subprocess
    probe = os.environ.get("FFPROBE_PATH") or "ffprobe"
    ffmpeg = os.environ.get("FFMPEG_PATH") or "ffmpeg"
    def media_info(file):
        raw = subprocess.check_output([probe, "-v", "error", "-show_streams", "-show_format",
                                       "-of", "json", str(file)])
        return json.loads(raw)

    source = next(s for s in media_info(video)["streams"] if s["codec_type"] == "video")
    width, height = source["width"], source["height"]
    rotation = next((side.get("rotation", 0) for side in source.get("side_data_list", [])
                     if "rotation" in side), source.get("tags", {}).get("rotate", 0))
    if abs(int(rotation)) % 180 == 90:
        width, height = height, width
    duration = float(media_info(audio)["format"]["duration"])
    actual = float(media_info(generated)["format"]["duration"])
    if actual + 0.4 < duration or actual <= 0:
        raise RuntimeError(f"HeyGem rendered {actual:.2f}s for {duration:.2f}s of narration")
    filters = f"scale={width}:{height}:flags=lanczos,setsar=1,fps=25,tpad=stop_mode=clone:stop_duration=0.4"
    subprocess.run([ffmpeg, "-nostdin", "-y", "-v", "error", "-i", str(generated), "-i", str(audio),
                    "-map", "0:v:0", "-map", "1:a:0", "-vf", filters, "-t", f"{duration:.6f}",
                    "-c:v", "libx264", "-preset", "fast", "-pix_fmt", "yuv420p", "-c:a", "aac",
                    "-movflags", "+faststart", str(output)], check=True)


def main():
    for stream in (sys.stdout, sys.stderr):
        stream.reconfigure(encoding="utf-8", errors="replace")
    parser = argparse.ArgumentParser()
    commands = parser.add_subparsers(dest="operation", required=True)
    for name, inputs in (("tts", ("voice", "text-file")), ("heygem", ("video", "audio"))):
        sub = commands.add_parser(name)
        for key in ("root", "output", *inputs):
            sub.add_argument("--" + key, required=True, type=lambda value: Path(value).resolve())
    worker = commands.add_parser("tts-worker")
    worker.add_argument("--root", required=True, type=lambda value: Path(value).resolve())
    args = parser.parse_args()
    # Bundled inference libraries parse argv again inside their worker processes.
    sys.argv = [sys.argv[0]]
    configure(args.root)
    if args.operation == "tts-worker":
        sys.stdin.reconfigure(encoding="utf-8")
        speech_worker(args.root)
        return
    if args.operation == "tts":
        speech(load_speech(args.root), args.voice, args.text_file, args.output)
    else:
        heygem(args.root, args.video, args.audio, args.output)
    if not args.output.is_file() or not args.output.stat().st_size:
        raise RuntimeError("Model produced no output")


if __name__ == "__main__":
    main()
