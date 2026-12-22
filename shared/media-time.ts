// Project clock. Each 25 fps video frame spans exactly 1,920 samples at 48 kHz.
export const fps = 25;
export const frameMs = 1000 / fps;
export const sampleRate = 48000;
export const samplesPerFrame = sampleRate / fps;
export const maxFrameDrift = 2;
export const nearestFrames = (ms: number) => Math.max(1, Math.round(ms / frameMs));
export const pageDuration = (ms: number) => Math.max(1, Math.ceil(ms / frameMs)) * frameMs;
export const audioSamples = (ms: number) => Math.round((ms * sampleRate) / 1000);
