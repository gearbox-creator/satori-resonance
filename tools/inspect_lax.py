#!/usr/bin/env python3
"""Read-only Laxman (.lax / .rax) session inspector and byte-for-byte round-trip tester.

Implements the LaxEdit v0.62 / file format v0.42 binary specification:
  - Header:
      [0..3]    4 bytes   ASCII version ("0.42")
      [4..53]   50 bytes  Display name (ISO-8859-1 / Latin-1, NUL-padded)
      [54..55]  uint16 LE MP3 filename byte length (0 if no linked MP3)
      [56..56+L-1] L bytes MP3 basename (local 8-bit / CP1252, no NUL)
      [+0..+3]  uint32 LE Total session duration in deciseconds (0.1 s)
      [+4..+5]  uint16 LE Segment count (N)
  - Segments (N * 23 bytes, little-endian packed `<HBBHBBBBBBBBIIB`):
      +0x00  uint16  hue              HSV Hue (0..359 degrees)
      +0x02  uint8   saturation       HSV Saturation (0..255; 0 = white)
      +0x03  uint8   value            HSV Value (0..255; normally 255)
      +0x04  uint16  freq_deci_hz     Modulation/strobe frequency in 0.1 Hz units
      +0x06  uint8   sound_intensity  Sound intensity (0..255 <-> round(pct * 2.55))
      +0x07  uint8   light_intensity  Light intensity (0..255 <-> round(pct * 2.55))
      +0x08  uint8   sound_contrast   Deprecated/unused (hardcoded 0x00 on save)
      +0x09  uint8   light_contrast   Light contrast (0..255 <-> round(pct * 2.55))
      +0x0A  uint8   crossfade        Crossfade flag (0 = off, 1 = on)
      +0x0B  uint8   reserved_0b      Unused/reserved flag (always 0x00 on load/save)
      +0x0C  uint8   audio_pulse      0=Off, 1=Standard, 2=Hemicircle, 3=Binaural Beats
      +0x0D  uint8   pitch_index      0..48 chromatic pitch index ("C," .. "c''")
      +0x0E  uint32  start_ds         Segment start time in deciseconds (0.1 s)
      +0x12  uint32  duration_ds      Segment duration in deciseconds (0.1 s)
      +0x16  uint8   start_editable   0 for segment 0 (locked at 0.0 s), 1 for segments 1..N-1
  - Trailer (12 bytes, `<III`):
      +0x00  uint32  mp3_reserved_0   Always 0x00000000 in LaxEdit 0.62
      +0x04  uint32  mp3_duration_ds  Linked MP3 duration in deciseconds (0 if no MP3)
      +0x08  uint32  mp3_sample_rate  Linked MP3 sample rate in Hz (e.g. 44100; 0 if no MP3)

This script is strictly read-only and never modifies any session files.
"""

from __future__ import annotations

import argparse
import colorsys
import json
import math
import struct
import sys
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Dict, List, Optional, Tuple

SUPPORTED_VERSION = b"0.42"
TITLE_FIELD_SIZE = 50
SEGMENT_STRUCT = struct.Struct("<HBBHBBBBBBBBIIB")
TRAILER_STRUCT = struct.Struct("<III")

assert SEGMENT_STRUCT.size == 23
assert TRAILER_STRUCT.size == 12

AUDIO_PULSE_NAMES: Dict[int, str] = {
    0: "Off",
    1: "Standard",
    2: "Hemicircle",
    3: "Binaural Beats",
}

# Exact 49-note Helmholtz pitch table embedded in LaxEdit.exe (indices 0..48).
PITCH_NAMES: Tuple[str, ...] = (
    "C,", "C,#", "D,", "D,#", "E,", "F,", "F,#", "G,", "G,#", "A,", "A,#", "B,",
    "C",  "C#",  "D",  "D#",  "E",  "F",  "F#",  "G",  "G#",  "A",  "A#",  "B",
    "c",  "c#",  "d",  "d#",  "e",  "f",  "f#",  "g",  "g#",  "a",  "a#",  "b",
    "c'", "c#'", "d'", "d#'", "e'", "f'", "f#'", "g'", "g#'", "a'", "a#'", "b'",
    "c''",
)


def c_round(value: float) -> int:
    """Match C99 round() (half away from zero) as implemented in LaxEdit.exe."""
    return int(math.floor(value + 0.5)) if value >= 0.0 else int(math.ceil(value - 0.5))


def u8_to_pct(raw: int) -> int:
    """Convert raw 0..255 byte to LaxEdit UI percentage (0..100)."""
    return c_round(raw * 100.0 / 255.0)


def pct_to_u8(pct: int) -> int:
    """Convert LaxEdit UI percentage (0..100) to raw 0..255 byte using IEEE-754 double * 2.55."""
    return max(0, min(255, c_round(pct * 2.55)))


def format_ds(deciseconds: int) -> str:
    """Format deciseconds (0.1 s) as HH:MM:SS.d."""
    tenths = deciseconds % 10
    total_sec = deciseconds // 10
    sec = total_sec % 60
    minutes = (total_sec // 60) % 60
    hours = total_sec // 3600
    return f"{hours:02d}:{minutes:02d}:{sec:02d}.{tenths}"


def hsv_to_rgb_hex(hue_deg: int, sat_u8: int, val_u8: int) -> Tuple[int, int, int, str]:
    """Convert LaxEdit HSV (H: 0..359, S: 0..255, V: 0..255) to 8-bit RGB and #RRGGBB."""
    h = (hue_deg % 360) / 360.0
    s = max(0, min(255, sat_u8)) / 255.0
    v = max(0, min(255, val_u8)) / 255.0
    rf, gf, bf = colorsys.hsv_to_rgb(h, s, v)
    r, g, b = c_round(rf * 255.0), c_round(gf * 255.0), c_round(bf * 255.0)
    return r, g, b, f"#{r:02X}{g:02X}{b:02X}"


@dataclass
class LaxSegment:
    hue: int
    saturation: int
    value: int
    freq_deci_hz: int
    sound_intensity_raw: int
    light_intensity_raw: int
    sound_contrast_raw: int
    light_contrast_raw: int
    crossfade: int
    reserved_0b: int
    audio_pulse: int
    pitch_index: int
    start_ds: int
    duration_ds: int
    start_editable: int

    @property
    def frequency_hz(self) -> float:
        return self.freq_deci_hz / 10.0

    @property
    def sound_intensity_pct(self) -> int:
        return u8_to_pct(self.sound_intensity_raw)

    @property
    def light_intensity_pct(self) -> int:
        return u8_to_pct(self.light_intensity_raw)

    @property
    def light_contrast_pct(self) -> int:
        return u8_to_pct(self.light_contrast_raw)

    @property
    def audio_pulse_name(self) -> str:
        return AUDIO_PULSE_NAMES.get(self.audio_pulse, f"Unknown({self.audio_pulse})")

    @property
    def pitch_name(self) -> str:
        if 0 <= self.pitch_index < len(PITCH_NAMES):
            return PITCH_NAMES[self.pitch_index]
        return f"Unknown({self.pitch_index})"

    @property
    def pitch_hz(self) -> float:
        # Index 45 = a' = A4 = 440.0 Hz (12-TET)
        return 440.0 * (2.0 ** ((self.pitch_index - 45) / 12.0))

    @property
    def rgb(self) -> Tuple[int, int, int]:
        r, g, b, _ = hsv_to_rgb_hex(self.hue, self.saturation, self.value)
        return (r, g, b)

    @property
    def hex_color(self) -> str:
        return hsv_to_rgb_hex(self.hue, self.saturation, self.value)[3]


@dataclass
class LaxSession:
    version: str
    title: str
    title_raw_50: bytes
    mp3_filename: str
    mp3_filename_raw: bytes
    total_duration_ds: int
    segments: List[LaxSegment]
    mp3_reserved_0: int
    mp3_duration_ds: int
    mp3_sample_rate: int
    trailing_bytes: bytes = b""

    @property
    def has_mp3(self) -> bool:
        return len(self.mp3_filename_raw) > 0

    @property
    def uses_audio_pulse(self) -> bool:
        return any(seg.audio_pulse != 0 for seg in self.segments)

    @property
    def mode_summary(self) -> str:
        if self.has_mp3 and self.uses_audio_pulse:
            return "MP3+Pulse"
        if self.has_mp3:
            return "MP3/Ambient"
        if self.uses_audio_pulse:
            return "Pulse/Synth"
        return "Visual-Only"


def parse_lax_bytes(data: bytes) -> LaxSession:
    """Parse raw bytes of a v0.42 .lax / .rax file into a LaxSession."""
    min_header_size = 4 + TITLE_FIELD_SIZE + 2 + 4 + 2 + TRAILER_STRUCT.size
    if len(data) < min_header_size:
        raise ValueError(f"File too short ({len(data)} bytes; minimum {min_header_size})")

    ver_raw = data[0:4]
    if ver_raw != SUPPORTED_VERSION:
        raise ValueError(f"Unsupported format version {ver_raw!r}; expected {SUPPORTED_VERSION!r}")

    title_raw_50 = data[4 : 4 + TITLE_FIELD_SIZE]
    nul_idx = title_raw_50.find(b"\x00")
    title_trimmed = title_raw_50[:nul_idx] if nul_idx != -1 else title_raw_50
    title = title_trimmed.decode("latin-1")

    mp3_len = struct.unpack_from("<H", data, 54)[0]
    mp3_start = 56
    mp3_end = mp3_start + mp3_len
    if mp3_end + 6 + TRAILER_STRUCT.size > len(data):
        raise ValueError(f"MP3 filename length ({mp3_len}) exceeds file bounds ({len(data)} bytes)")

    mp3_raw = data[mp3_start:mp3_end]
    mp3_filename = mp3_raw.decode("cp1252", errors="replace")

    total_duration_ds, seg_count = struct.unpack_from("<IH", data, mp3_end)
    seg_start = mp3_end + 6
    seg_end = seg_start + seg_count * SEGMENT_STRUCT.size
    trailer_end = seg_end + TRAILER_STRUCT.size
    if trailer_end > len(data):
        raise ValueError(
            f"Truncated file: expected at least {trailer_end} bytes for {seg_count} segments, got {len(data)}"
        )

    segments: List[LaxSegment] = []
    for i in range(seg_count):
        fields = SEGMENT_STRUCT.unpack_from(data, seg_start + i * SEGMENT_STRUCT.size)
        segments.append(LaxSegment(*fields))

    mp3_reserved_0, mp3_duration_ds, mp3_sample_rate = TRAILER_STRUCT.unpack_from(data, seg_end)
    trailing_bytes = data[trailer_end:]

    return LaxSession(
        version=ver_raw.decode("ascii"),
        title=title,
        title_raw_50=title_raw_50,
        mp3_filename=mp3_filename,
        mp3_filename_raw=mp3_raw,
        total_duration_ds=total_duration_ds,
        segments=segments,
        mp3_reserved_0=mp3_reserved_0,
        mp3_duration_ds=mp3_duration_ds,
        mp3_sample_rate=mp3_sample_rate,
        trailing_bytes=trailing_bytes,
    )


def serialize_lax_bytes(session: LaxSession, *, via_ui_units: bool = False) -> bytes:
    """Serialize a LaxSession back to v0.42 binary bytes.

    When via_ui_units=False, writes the parsed raw integer fields directly.
    When via_ui_units=True, re-encodes title/MP3 strings, frequency (Hz -> 0.1 Hz),
    and sound/light intensity & contrast (0..100% -> 0..255) using LaxEdit's exact formulas.
    """
    out = bytearray()
    out.extend(session.version.encode("ascii"))

    if via_ui_units:
        title_bytes = session.title.encode("latin-1")[:TITLE_FIELD_SIZE]
        title_padded = title_bytes.ljust(TITLE_FIELD_SIZE, b"\x00")
        mp3_bytes = session.mp3_filename.encode("cp1252")
    else:
        title_padded = session.title_raw_50
        mp3_bytes = session.mp3_filename_raw

    if len(title_padded) != TITLE_FIELD_SIZE:
        raise ValueError(f"Title field must be {TITLE_FIELD_SIZE} bytes, got {len(title_padded)}")

    out.extend(title_padded)
    out.extend(struct.pack("<H", len(mp3_bytes)))
    out.extend(mp3_bytes)
    out.extend(struct.pack("<IH", session.total_duration_ds, len(session.segments)))

    for seg in session.segments:
        if via_ui_units:
            freq_u16 = int(seg.frequency_hz * 10.0 + 0.5)
            snd_i = pct_to_u8(seg.sound_intensity_pct)
            lgt_i = pct_to_u8(seg.light_intensity_pct)
            snd_c = 0
            lgt_c = pct_to_u8(seg.light_contrast_pct)
            res_0b = 0
        else:
            freq_u16 = seg.freq_deci_hz
            snd_i = seg.sound_intensity_raw
            lgt_i = seg.light_intensity_raw
            snd_c = seg.sound_contrast_raw
            lgt_c = seg.light_contrast_raw
            res_0b = seg.reserved_0b

        out.extend(
            SEGMENT_STRUCT.pack(
                seg.hue,
                seg.saturation,
                seg.value,
                freq_u16,
                snd_i,
                lgt_i,
                snd_c,
                lgt_c,
                seg.crossfade,
                res_0b,
                seg.audio_pulse,
                seg.pitch_index,
                seg.start_ds,
                seg.duration_ds,
                seg.start_editable,
            )
        )

    out.extend(
        TRAILER_STRUCT.pack(
            session.mp3_reserved_0,
            session.mp3_duration_ds,
            session.mp3_sample_rate,
        )
    )
    if not via_ui_units and session.trailing_bytes:
        out.extend(session.trailing_bytes)

    return bytes(out)


def first_diff_offset(a: bytes, b: bytes) -> Optional[int]:
    """Return index of the first differing byte between a and b, or None if identical."""
    if a == b:
        return None
    limit = min(len(a), len(b))
    for i in range(limit):
        if a[i] != b[i]:
            return i
    return limit


def validate_invariants(session: LaxSession) -> List[str]:
    """Return a list of structural warnings/anomalies (empty if clean)."""
    notes: List[str] = []
    if session.trailing_bytes:
        notes.append(f"extra_trailing_bytes={len(session.trailing_bytes)}")

    nul_idx = session.title_raw_50.find(b"\x00")
    if nul_idx != -1 and any(b != 0 for b in session.title_raw_50[nul_idx:]):
        notes.append("nonzero_title_padding")

    cursor = 0
    for idx, seg in enumerate(session.segments):
        if seg.start_ds != cursor:
            notes.append(f"seg[{idx}].start_ds={seg.start_ds}!=expected({cursor})")
        cursor += seg.duration_ds
        if seg.sound_contrast_raw != 0:
            notes.append(f"seg[{idx}].sound_contrast_raw={seg.sound_contrast_raw}")
        if seg.reserved_0b != 0:
            notes.append(f"seg[{idx}].reserved_0b={seg.reserved_0b}")
        if idx == 0 and seg.start_editable != 0:
            notes.append(f"seg[0].start_editable={seg.start_editable}")
        if idx > 0 and seg.start_editable != 1:
            notes.append(f"seg[{idx}].start_editable={seg.start_editable}")
        if seg.hue >= 360:
            notes.append(f"seg[{idx}].hue={seg.hue}")
        if seg.audio_pulse not in AUDIO_PULSE_NAMES:
            notes.append(f"seg[{idx}].audio_pulse={seg.audio_pulse}")
        if not (0 <= seg.pitch_index < len(PITCH_NAMES)):
            notes.append(f"seg[{idx}].pitch_index={seg.pitch_index}")

    if cursor != session.total_duration_ds:
        notes.append(f"sum(dur)={cursor}!=total_duration_ds={session.total_duration_ds}")
    if session.mp3_reserved_0 != 0:
        notes.append(f"mp3_reserved_0={session.mp3_reserved_0}")
    return notes


def collect_session_files(target: Path) -> List[Path]:
    if target.is_file():
        return [target]
    if target.is_dir():
        return sorted(
            p for p in target.iterdir() if p.is_file() and p.suffix.lower() in (".lax", ".rax")
        )
    raise FileNotFoundError(f"Path not found: {target}")


def session_to_json_dict(path: Path, session: LaxSession, raw_ok: bool, ui_ok: bool, notes: List[str]) -> dict:
    return {
        "file": path.name,
        "path": str(path),
        "version": session.version,
        "title": session.title,
        "mode": session.mode_summary,
        "mp3_filename": session.mp3_filename or None,
        "total_duration_ds": session.total_duration_ds,
        "total_duration_formatted": format_ds(session.total_duration_ds),
        "segment_count": len(session.segments),
        "trailer": {
            "mp3_reserved_0": session.mp3_reserved_0,
            "mp3_duration_ds": session.mp3_duration_ds,
            "mp3_sample_rate": session.mp3_sample_rate,
        },
        "round_trip": {
            "raw_byte_exact": raw_ok,
            "ui_units_byte_exact": ui_ok,
        },
        "anomalies": notes,
        "segments": [
            {
                "index": idx,
                "start_ds": seg.start_ds,
                "start_formatted": format_ds(seg.start_ds),
                "duration_ds": seg.duration_ds,
                "duration_formatted": format_ds(seg.duration_ds),
                "hue": seg.hue,
                "saturation": seg.saturation,
                "value": seg.value,
                "rgb": list(seg.rgb),
                "hex_color": seg.hex_color,
                "frequency_hz": seg.frequency_hz,
                "sound_intensity_pct": seg.sound_intensity_pct,
                "sound_intensity_raw": seg.sound_intensity_raw,
                "light_intensity_pct": seg.light_intensity_pct,
                "light_intensity_raw": seg.light_intensity_raw,
                "sound_contrast_raw": seg.sound_contrast_raw,
                "light_contrast_pct": seg.light_contrast_pct,
                "light_contrast_raw": seg.light_contrast_raw,
                "crossfade": bool(seg.crossfade),
                "reserved_0b": seg.reserved_0b,
                "audio_pulse": seg.audio_pulse,
                "audio_pulse_name": seg.audio_pulse_name,
                "pitch_index": seg.pitch_index,
                "pitch_name": seg.pitch_name,
                "pitch_hz": round(seg.pitch_hz, 2),
                "start_editable": bool(seg.start_editable),
            }
            for idx, seg in enumerate(session.segments)
        ],
    }


def print_segments_table(session: LaxSession) -> None:
    print(
        "  Idx  Start       Dur         HSV (H,S,V)   Hex      Freq(Hz)  Snd%  Lgt%  Cnt%  XFade  Pulse           Pitch       Edit"
    )
    print("  " + "-" * 118)
    for idx, seg in enumerate(session.segments):
        print(
            f"  {idx:3d}  {format_ds(seg.start_ds)}  {format_ds(seg.duration_ds)}  "
            f"({seg.hue:3d},{seg.saturation:3d},{seg.value:3d})  {seg.hex_color}  "
            f"{seg.frequency_hz:6.1f}    {seg.sound_intensity_pct:3d}%  {seg.light_intensity_pct:3d}%  "
            f"{seg.light_contrast_pct:3d}%   {'Yes' if seg.crossfade else 'No ':3s}   "
            f"{seg.audio_pulse_name:<14s}  {seg.pitch_name:<4s} ({seg.pitch_hz:6.1f})  {seg.start_editable}"
        )


def main(argv: Optional[List[str]] = None) -> int:
    default_sessions_dir = Path(__file__).resolve().parents[2] / "Sessions"

    parser = argparse.ArgumentParser(
        description="Read-only Laxman (.lax / .rax) session parser and byte-for-byte round-trip tester."
    )
    parser.add_argument(
        "target",
        nargs="?",
        type=Path,
        default=default_sessions_dir,
        help=f"Session file or directory to inspect (default: {default_sessions_dir})",
    )
    parser.add_argument(
        "-s", "--segments", action="store_true", help="Print decoded segment tables for each file."
    )
    parser.add_argument(
        "--json", action="store_true", help="Emit machine-readable JSON output to stdout."
    )
    args = parser.parse_args(argv)

    files = collect_session_files(args.target)
    if not files:
        print(f"No .lax or .rax files found in {args.target}", file=sys.stderr)
        return 1

    json_results = []
    raw_failures = 0
    ui_failures = 0
    total_segments = 0

    if not args.json:
        print(f"Inspecting {len(files)} session file(s) in: {args.target}")
        print(
            f"{'File':<22} {'Bytes':>5} {'Ver':<4} {'Mode':<11} {'Dur':<10} {'Segs':>4} "
            f"{'Freq(Hz)':<11} {'MP3 Trailer (r0,dur,Hz)':<23} {'RawRT':<5} {'UiRT':<5} {'Title / MP3'}"
        )
        print("-" * 138)

    for path in files:
        original = path.read_bytes()
        session = parse_lax_bytes(original)
        total_segments += len(session.segments)

        re_raw = serialize_lax_bytes(session, via_ui_units=False)
        re_ui = serialize_lax_bytes(session, via_ui_units=True)

        raw_diff = first_diff_offset(original, re_raw)
        ui_diff = first_diff_offset(original, re_ui)
        raw_ok = raw_diff is None
        ui_ok = ui_diff is None

        if not raw_ok:
            raw_failures += 1
        if not ui_ok:
            ui_failures += 1

        notes = validate_invariants(session)

        if args.json:
            json_results.append(session_to_json_dict(path, session, raw_ok, ui_ok, notes))
            continue

        freqs = [seg.frequency_hz for seg in session.segments]
        freq_str = f"{min(freqs):.1f}-{max(freqs):.1f}" if freqs else "-"
        trailer_str = f"({session.mp3_reserved_0},{session.mp3_duration_ds},{session.mp3_sample_rate})"
        label = session.title
        if session.mp3_filename:
            label += f"  [mp3: {session.mp3_filename}]"
        if notes:
            label += f"  WARN:{','.join(notes)}"

        print(
            f"{path.name:<22} {len(original):>5} {session.version:<4} {session.mode_summary:<11} "
            f"{format_ds(session.total_duration_ds):<10} {len(session.segments):>4} "
            f"{freq_str:<11} {trailer_str:<23} "
            f"{'PASS' if raw_ok else f'@{raw_diff}':<5} {'PASS' if ui_ok else f'@{ui_diff}':<5} {label}"
        )

        if args.segments:
            print_segments_table(session)
            print()

    if args.json:
        print(json.dumps(json_results, indent=2))
    else:
        print("-" * 138)
        print(
            f"Summary: {len(files)} files, {total_segments} total segments | "
            f"Raw round-trip: {len(files) - raw_failures}/{len(files)} PASS | "
            f"UI-unit round-trip: {len(files) - ui_failures}/{len(files)} PASS"
        )

    return 0 if (raw_failures == 0 and ui_failures == 0) else 2


if __name__ == "__main__":
    raise SystemExit(main())
