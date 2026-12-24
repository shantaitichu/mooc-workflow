"""Match a timeline gesture to the uninterrupted idle at its actual page-relative phase."""
from contextlib import ExitStack, contextmanager
import subprocess

import cv2 as cv
import numpy as np


def smoother(x):
    x = min(1.0, max(0.0, x))
    return x * x * x * (10.0 + x * (-15.0 + 6.0 * x))


def motion_weight(index, count, marker, gesture=False):
    # Preserve an interior marked gesture even when the visible window was shortened
    # by the page or a neighbouring cue. Markers on frame zero commonly mean "action starts".
    if count <= 2:
        return float(index == min(count - 1, max(0, marker if marker is not None else count // 2)))
    peak = marker if marker is not None and 0 < marker < count - 1 else count // 2
    enter = min(peak, max(1, round(count * 0.24)), 24)
    leave = min(count - 1 - peak, max(1, round(count * 0.30)), 30)
    # A short run of genuine idle at each end preserves both position and velocity.
    if gesture:
        # Keyframe-guided takes begin and end close to idle. Complete the warp
        # before the arms separate and only return after the hands come back.
        enter, leave = min(enter, 10), min(leave, 14)
        lead, tail = min(4, enter // 2), min(4, leave // 2)
    else:
        lead = int(enter * 0.40)
        tail = int(leave * 0.44)
    if index < enter:
        return smoother((index - lead) / (enter - lead))
    remaining = count - 1 - index
    if remaining < leave:
        return smoother((remaining - tail) / (leave - tail))
    return 1.0


def planes(data, width, height):
    y = width * height
    c = y // 4
    data = np.frombuffer(data, np.uint8)
    return (
        data[:y].reshape(height, width),
        data[y:y+c].reshape(height // 2, width // 2),
        data[y+c:y+2*c].reshape(height // 2, width // 2),
        data[-y:].reshape(height, width),
    )


def remap(plane, coordinates):
    return cv.remap(plane, coordinates, None, cv.INTER_LINEAR, borderMode=cv.BORDER_REPLICATE)


def mix_frame(idle, motion, amount, solver, width, height, *, linear_alpha=False):
    left, right = planes(idle, width, height), planes(motion, width, height)
    x, y, w, h = cv.boundingRect(cv.max(left[3], right[3]))
    if not w or not h:
        return idle
    # Use even-aligned regions so that the subsampled chroma planes stay registered.
    x0, x1 = max(0, (x-30)//4*4), min(width, (x+w+33)//4*4)
    y0, y1 = max(0, (y-30)//4*4), min(height, (y+h+33)//4*4)
    roi = np.s_[y0:y1, x0:x1]
    h, w = y1-y0, x1-x0
    # Downsample only the optical-flow estimate. Warp and encode at the original resolution.
    scale = min(0.75, 720 / max(h, w))
    size = max(16, round(w*scale)), max(16, round(h*scale))

    def luma(image):
        fraction = image[3][roi].astype(np.float32) / 255
        visible = 128 + (image[0][roi].astype(np.float32) - 128) * fraction
        return cv.resize(np.uint8(np.rint(visible)), size, interpolation=cv.INTER_AREA)

    a, b = luma(left), luma(right)
    yy, xx = np.mgrid[:h, :w].astype(np.float32)
    coords = np.dstack([xx, yy])

    def inverse_map(source, dest, t):
        flow = cv.resize(solver.calc(source, dest, None), (w, h))
        flow *= [w / size[0], h / size[1]]
        result = coords - t * flow
        # Invert forward displacement at the intermediate position, not at the original pixel.
        for _ in range(2):
            result = coords - t * remap(flow, result)
        return result

    m, n = inverse_map(a, b, amount), inverse_map(b, a, 1-amount)
    # Keep opacity and warped position in sync during retiming and guided joins.
    opacity = smoother(amount)
    if linear_alpha:
        # A newly revealed sleeve or hand can have no correspondence in the
        # other frame. In those regions pick the closer warped observation,
        # including its matte, instead of drawing two translucent silhouettes.
        a0 = remap(left[3][roi], m)
        a1 = remap(right[3][roi], n)
        coverage = cv.absdiff(a0, a1).astype(np.float32)
        y0_warp = remap(left[0][roi], m)
        y1_warp = remap(right[0][roi], n)
        residual = cv.absdiff(y0_warp, y1_warp).astype(np.float32)
        residual *= cv.min(a0, a1).astype(np.float32) / 255
        error = np.maximum(coverage, residual * 2)
        uncertain = np.clip((error - 18) / 54, 0, 1)
        uncertain = cv.GaussianBlur(cv.dilate(uncertain, np.ones((7, 7), np.uint8)), (0, 0), 2)
        nearest = float(amount >= 0.5)
        opacity = amount + (nearest - amount) * uncertain
    output = [np.full_like(plane, base) for plane, base in zip(left, (16, 128, 128, 0))]

    def blend(rect, maps, alpha_a, alpha_b, channels, opacity):
        ma, mb = maps
        alpha_a = alpha_a.astype(np.float32) / 255
        alpha_b = alpha_b.astype(np.float32) / 255
        alpha = (1-opacity)*remap(alpha_a, ma) + opacity*remap(alpha_b, mb)
        if channels == (0,):
            output[3][rect] = np.uint8(np.clip(np.rint(255*alpha), 0, 255))
        den = np.maximum(alpha, 1e-6)
        for ch in channels:
            base = 16 if ch == 0 else 128
            pa = (left[ch][rect].astype(np.float32)-base) * alpha_a
            pb = (right[ch][rect].astype(np.float32)-base) * alpha_b
            mixed = base + ((1-opacity)*remap(pa, ma) + opacity*remap(pb, mb)) / den
            output[ch][rect] = np.uint8(np.clip(np.rint(mixed), 0, 255))

    blend(roi, (m, n), left[3][roi], right[3][roi], (0,), opacity)
    half_size = w//2, h//2

    def half(plane):
        return cv.resize(plane, half_size, interpolation=cv.INTER_AREA)

    # Chroma samples are centred on each 2x2 source block.
    chroma_roi = np.s_[y0//2:y1//2, x0//2:x1//2]
    blend(chroma_roi, ((half(m)-0.5)*0.5, (half(n)-0.5)*0.5),
          half(left[3][roi]), half(right[3][roi]), (1, 2), half(opacity) if linear_alpha else opacity)
    return b''.join(plane.tobytes() for plane in output)


@contextmanager
def media_process(args, **pipes):
    process = subprocess.Popen(args, **pipes)
    try:
        yield process
    finally:
        if process.poll() is None:
            process.kill()
        process.wait()
        for stream in (process.stdin, process.stdout):
            if stream is not None:
                stream.close()


def render_motion(config):
    ff = [config['ffmpeg'], '-nostdin', '-v', 'error']
    w, h, count = config['width'], config['height'], config['frames']
    frame_size = w*h*5//2
    cv.setNumThreads(2)
    solver = cv.DISOpticalFlow_create(cv.DISOPTICAL_FLOW_PRESET_MEDIUM)
    count_args = ['-an', '-frames:v', str(count), '-pix_fmt', 'yuva420p', '-f', 'rawvideo', '-']
    # Match actorTrack's seeking and filtering, including historical tempo adjustment.
    idle_args = ['-stream_loop', '-1', *config['idleInput'], '-vf',
                 config['idleFilter'] + f",trim=start_frame={config['phaseFrame']},setpts=PTS-STARTPTS"]
    action_args = ['-ss', str(config['inMs']/1000), *config['motionInput'], '-vf',
                   f"setpts={config['speed']}*(PTS-STARTPTS)," + config['motionFilter']
                   + ',tpad=stop_mode=clone:stop_duration=1']
    with ExitStack() as stack:
        idle = stack.enter_context(media_process(ff + idle_args + count_args, stdout=subprocess.PIPE))
        motion = stack.enter_context(media_process(ff + action_args + count_args, stdout=subprocess.PIPE))
        encoder = stack.enter_context(media_process(
            ff + ['-y', '-f', 'rawvideo', '-pix_fmt', 'yuva420p', '-s', f'{w}x{h}', '-r', '25',
                  '-i', '-', '-an', '-c:v', 'libvpx-vp9', '-lossless', '1', '-b:v', '0',
                  '-deadline', 'realtime', '-cpu-used', '6', '-row-mt', '1', '-threads', '4',
                  '-pix_fmt', 'yuva420p', '-auto-alt-ref', '0', config['output']], stdin=subprocess.PIPE))
        for index in range(count):
            still, action = idle.stdout.read(frame_size), motion.stdout.read(frame_size)
            if len(still) != frame_size or len(action) != frame_size:
                raise ValueError('Incomplete idle or gesture frame at index ' + str(index))
            guided = config.get('gesture', False)
            amount = motion_weight(index, count, config['anchor'], guided)
            if amount == 0:
                result = still
            elif amount == 1:
                result = action
            else:
                result = mix_frame(still, action, amount, solver, w, h, linear_alpha=guided)
            encoder.stdin.write(result)
        encoder.stdin.close()
        if idle.wait() or motion.wait() or encoder.wait():
            raise RuntimeError('FFmpeg could not finish the gesture transition')



def retime_gesture(config):
    # Keep both conditioned endpoints. Every output timestamp is evaluated in
    # source time, including times that would otherwise duplicate a frame.
    w, h, count = config['width'], config['height'], config['count']
    out_w, out_h = config['canvas']
    frame_bytes = w * h * 5 // 2
    cv.setNumThreads(2)
    solver = cv.DISOpticalFlow_create(cv.DISOPTICAL_FLOW_PRESET_MEDIUM)
    ff = [config['ffmpeg'], '-nostdin', '-v', 'error', '-f', 'rawvideo']
    with ExitStack() as stack:
        source = stack.enter_context(media_process(ff + [
            '-pix_fmt', 'rgba', '-s', f'{w}x{h}', '-r', '25', '-i', config['input'],
            '-an', '-f', 'rawvideo', '-pix_fmt', 'yuva420p', '-'], stdout=subprocess.PIPE))
        filters = [] if (w, h) == (out_w, out_h) else [
            '-vf', f'scale={out_w}:{out_h}:flags=lanczos,setsar=1']
        encoder = stack.enter_context(media_process(ff + [
            '-pix_fmt', 'yuva420p', '-s', f'{w}x{h}', '-r', '25', '-i', '-',
            *filters, '-an', '-c:v', 'libvpx-vp9', '-lossless', '1', '-b:v', '0',
            '-deadline', 'realtime', '-cpu-used', '6', '-row-mt', '1', '-threads', '4',
            '-pix_fmt', 'yuva420p', '-auto-alt-ref', '0', config['output']], stdin=subprocess.PIPE))
        left = right = None
        last = -1
        for index in range(100):
            base, fraction = divmod(index * (count - 1), 99)
            while last < min(count - 1, base + 1):
                left, right = right, source.stdout.read(frame_bytes)
                if len(right) != frame_bytes:
                    raise RuntimeError('Incomplete MiniMax H3 frames')
                last += 1
            if index == 99:
                frame = right
            elif fraction == 0:
                frame = left
            else:
                frame = mix_frame(left, right, fraction / 99, solver, w, h, linear_alpha=True)
            encoder.stdin.write(frame)
        encoder.stdin.close()
        if source.wait() or encoder.wait():
            raise RuntimeError('Could not resample MiniMax H3 frames')
