# Sourced by the tools that encode video; the caller defines fail.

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
