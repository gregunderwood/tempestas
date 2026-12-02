# Sourced by the tools that encode video; the caller defines fail.

readonly SHOWCASE_GIF_FILTER="fps=8,scale=800:-1:flags=lanczos,split[frames][copy];[frames]palettegen=max_colors=128[palette];[copy][palette]paletteuse=dither=bayer"

find_ffmpeg() {
  if [[ -n "${FFMPEG:-}" ]]; then
    [[ -x "$FFMPEG" ]] || fail "FFMPEG is set to $FFMPEG, which is not an executable file"
    echo "$FFMPEG"
  elif command -v ffmpeg >/dev/null; then
    command -v ffmpeg
  else
    fail "found no ffmpeg on the PATH. Install it with: sudo apt install ffmpeg (or set FFMPEG to one)"
  fi
}

# ffprobe ships beside ffmpeg, so the one next to the ffmpeg in use is preferred over the PATH's.
find_ffprobe() {
  local ffmpeg_path=$1
  local beside_ffmpeg
  beside_ffmpeg="$(dirname "$ffmpeg_path")/ffprobe"
  if [[ -n "${FFPROBE:-}" ]]; then
    [[ -x "$FFPROBE" ]] || fail "FFPROBE is set to $FFPROBE, which is not an executable file"
    echo "$FFPROBE"
  elif [[ -x "$beside_ffmpeg" ]]; then
    echo "$beside_ffmpeg"
  elif command -v ffprobe >/dev/null; then
    command -v ffprobe
  else
    fail "found no ffprobe beside $ffmpeg_path or on the PATH. It comes with ffmpeg: sudo apt install ffmpeg (or set FFPROBE to one)"
  fi
}
