export interface EncodedMp3Result {
  blob: Blob;
  bytes: Uint8Array;
  durationSec: number;
  durationDs: number;
  sampleRate: number;
  kbps: number;
}

/**
 * Convert Float32 PCM (-1..1) to Int16 PCM with gentle soft-limiting headroom (-0.3 dB)
 * to guarantee zero harsh digital clipping in exported Laxman 44.1 kHz MP3s.
 */
function floatToInt16(input: Float32Array): Int16Array {
  const out = new Int16Array(input.length);
  for (let i = 0; i < input.length; i++) {
    let s = input[i];
    // Soft saturation above 0.94
    if (s > 0.94) s = 0.94 + Math.tanh((s - 0.94) * 4) * 0.05;
    else if (s < -0.94) s = -0.94 + Math.tanh((s + 0.94) * 4) * 0.05;
    const clamped = Math.max(-1, Math.min(1, s));
    out[i] = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
  }
  return out;
}

/**
 * Pure client-side 44,100 Hz stereo CBR MP3 encoder using @breezystack/lamejs.
 * Yields periodically to keep the UI responsive during long meditation renders.
 */
export async function encodeAudioBufferToMp3(
  buffer: AudioBuffer,
  options: {
    kbps?: number;
    onProgress?: (pct: number) => void;
    signal?: AbortSignal;
  } = {}
): Promise<EncodedMp3Result> {
  const kbps = options.kbps ?? 192;
  const sampleRate = buffer.sampleRate;
  const leftFloat = buffer.getChannelData(0);
  const rightFloat = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : leftFloat;

  const leftPcm = floatToInt16(leftFloat);
  const rightPcm = buffer.numberOfChannels > 1 ? floatToInt16(rightFloat) : leftPcm;

  const { Mp3Encoder } = await import('@breezystack/lamejs');
  const encoder = new Mp3Encoder(2, sampleRate, kbps);
  const blockSize = 1152;
  const chunks: Uint8Array[] = [];
  const totalSamples = leftPcm.length;
  let totalByteLen = 0;
  let frameCounter = 0;

  for (let i = 0; i < totalSamples; i += blockSize) {
    if (options.signal?.aborted) {
      throw new DOMException('MP3 export cancelled', 'AbortError');
    }
    const leftChunk = leftPcm.subarray(i, Math.min(i + blockSize, totalSamples));
    const rightChunk = rightPcm.subarray(i, Math.min(i + blockSize, totalSamples));
    const mp3buf = encoder.encodeBuffer(leftChunk, rightChunk);
    if (mp3buf.length > 0) {
      const copy = new Uint8Array(mp3buf);
      chunks.push(copy);
      totalByteLen += copy.length;
    }

    frameCounter++;
    if (frameCounter % 160 === 0) {
      options.onProgress?.(Math.min(98, Math.round((i / totalSamples) * 100)));
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  }

  const tail = encoder.flush();
  if (tail.length > 0) {
    const copy = new Uint8Array(tail);
    chunks.push(copy);
    totalByteLen += copy.length;
  }

  const merged = new Uint8Array(totalByteLen);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.length;
  }

  options.onProgress?.(100);

  const durationSec = buffer.length / sampleRate;
  // Matches LaxEdit's `floor(mpg123_length / rate) * 10` decisecond precision
  const durationDs = Math.floor(durationSec) * 10;

  return {
    blob: new Blob([merged], { type: 'audio/mpeg' }),
    bytes: merged,
    durationSec,
    durationDs,
    sampleRate,
    kbps,
  };
}

/** Extract normalized peak waveform amplitudes (0..1) for UI timeline visualization. */
export function extractWaveformPeaks(buffer: AudioBuffer, buckets = 240): number[] {
  const ch0 = buffer.getChannelData(0);
  const ch1 = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : ch0;
  const total = ch0.length;
  const step = Math.max(1, Math.floor(total / buckets));
  const peaks: number[] = [];
  let maxPeak = 0.001;

  for (let b = 0; b < buckets; b++) {
    const start = b * step;
    const end = Math.min(total, start + step);
    const stride = Math.max(1, Math.floor((end - start) / 64));
    let peak = 0;
    for (let i = start; i < end; i += stride) {
      const v = (Math.abs(ch0[i]) + Math.abs(ch1[i])) * 0.5;
      if (v > peak) peak = v;
    }
    peaks.push(peak);
    if (peak > maxPeak) maxPeak = peak;
  }

  return peaks.map((p) => p / maxPeak);
}

/**
 * Extract a normalized RMS energy envelope (0..1) across the audio track
 * for audio-reactive Laxman light choreography (detecting swells and quiet breaks).
 */
export function extractRmsEnvelope(buffer: AudioBuffer, buckets = 180): number[] {
  const ch0 = buffer.getChannelData(0);
  const ch1 = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : ch0;
  const total = ch0.length;
  const step = Math.max(1, Math.floor(total / buckets));
  const rawRms: number[] = [];
  let maxRms = 0.0001;

  for (let b = 0; b < buckets; b++) {
    const start = b * step;
    const end = Math.min(total, start + step);
    const stride = Math.max(1, Math.floor((end - start) / 128));
    let sumSq = 0;
    let count = 0;
    for (let i = start; i < end; i += stride) {
      const m = (ch0[i] + ch1[i]) * 0.5;
      sumSq += m * m;
      count++;
    }
    const rms = count > 0 ? Math.sqrt(sumSq / count) : 0;
    rawRms.push(rms);
    if (rms > maxRms) maxRms = rms;
  }

  return rawRms.map((v) => Math.max(0, Math.min(1, v / maxRms)));
}

/**
 * Pure Float32 equal-power crossfade stitcher for 1..10 tracks (full meditation albums).
 * Blends overlap regions using sin/cos equal-power curves (cos^2 + sin^2 = 1)
 * so stitched ambient movements have zero volume dip at transitions.
 */
export function stitchStereoChannelsEqualPower(
  tracks: Array<{ left: Float32Array; right: Float32Array }>,
  sampleRate: number,
  crossfadeSec: number
): { left: Float32Array<ArrayBuffer>; right: Float32Array<ArrayBuffer>; totalSamples: number; appliedFadesSec: number[] } {
  if (tracks.length === 0) {
    return {
      left: new Float32Array(new ArrayBuffer(0)),
      right: new Float32Array(new ArrayBuffer(0)),
      totalSamples: 0,
      appliedFadesSec: [],
    };
  }
  if (tracks.length === 1) {
    const l = new Float32Array(new ArrayBuffer(tracks[0].left.length * 4));
    const r = new Float32Array(new ArrayBuffer(tracks[0].right.length * 4));
    l.set(tracks[0].left);
    r.set(tracks[0].right);
    return {
      left: l,
      right: r,
      totalSamples: tracks[0].left.length,
      appliedFadesSec: [],
    };
  }

  const requestedFadeSamples = Math.max(0, Math.round(crossfadeSec * sampleRate));
  const fades: number[] = [];
  let totalSamples = tracks[0].left.length;

  for (let i = 1; i < tracks.length; i++) {
    const prevLen = tracks[i - 1].left.length;
    const curLen = tracks[i].left.length;
    // Clamp crossfade to at most 40% of the shorter adjacent track
    const safeFade = Math.min(requestedFadeSamples, Math.floor(Math.min(prevLen, curLen) * 0.4));
    fades.push(safeFade);
    totalSamples += curLen - safeFade;
  }

  const outL = new Float32Array(new ArrayBuffer(totalSamples * 4));
  const outR = new Float32Array(new ArrayBuffer(totalSamples * 4));

  // Copy track 0
  outL.set(tracks[0].left, 0);
  outR.set(tracks[0].right, 0);
  let writeCursor = tracks[0].left.length;

  for (let i = 1; i < tracks.length; i++) {
    const fadeLen = fades[i - 1];
    const inL = tracks[i].left;
    const inR = tracks[i].right;
    const overlapStart = writeCursor - fadeLen;

    // Equal-power crossfade region
    for (let k = 0; k < fadeLen; k++) {
      const t = fadeLen > 1 ? k / (fadeLen - 1) : 1;
      const gOut = Math.cos(t * Math.PI * 0.5);
      const gIn = Math.sin(t * Math.PI * 0.5);
      const dst = overlapStart + k;
      outL[dst] = outL[dst] * gOut + inL[k] * gIn;
      outR[dst] = outR[dst] * gOut + inR[k] * gIn;
    }

    // Remaining non-overlapping body of track i
    if (fadeLen < inL.length) {
      outL.set(inL.subarray(fadeLen), writeCursor);
      outR.set(inR.subarray(fadeLen), writeCursor);
    }
    writeCursor += inL.length - fadeLen;
  }

  return {
    left: outL,
    right: outR,
    totalSamples,
    appliedFadesSec: fades.map((f) => f / sampleRate),
  };
}

/**
 * Stitch 1..10 decoded AudioBuffers (resampling if needed to target sample rate)
 * into a single continuous equal-power crossfaded stereo AudioBuffer.
 */
export function stitchAudioBuffersEqualPower(
  ctx: BaseAudioContext,
  buffers: AudioBuffer[],
  crossfadeSec: number
): AudioBuffer {
  const sampleRate = buffers[0]?.sampleRate || ctx.sampleRate;
  const stereoInputs = buffers.map((buf) => {
    const l = buf.getChannelData(0);
    const r = buf.numberOfChannels > 1 ? buf.getChannelData(1) : l;
    if (buf.sampleRate === sampleRate) {
      return { left: l, right: r };
    }
    // Lightweight linear resampler when mixing e.g. 48 kHz + 44.1 kHz files
    const ratio = sampleRate / buf.sampleRate;
    const outLen = Math.max(1, Math.round(l.length * ratio));
    const rl = new Float32Array(outLen);
    const rr = new Float32Array(outLen);
    for (let i = 0; i < outLen; i++) {
      const srcPos = i / ratio;
      const i0 = Math.floor(srcPos);
      const i1 = Math.min(l.length - 1, i0 + 1);
      const frac = srcPos - i0;
      rl[i] = l[i0] * (1 - frac) + l[i1] * frac;
      rr[i] = r[i0] * (1 - frac) + r[i1] * frac;
    }
    return { left: rl, right: rr };
  });

  const stitched = stitchStereoChannelsEqualPower(stereoInputs, sampleRate, crossfadeSec);
  const outBuf = ctx.createBuffer(2, Math.max(1, stitched.totalSamples), sampleRate);
  outBuf.copyToChannel(stitched.left, 0);
  outBuf.copyToChannel(stitched.right, 1);
  return outBuf;
}
