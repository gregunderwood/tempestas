// The page a deck is published as: every slide in one file, shown one at a time, and printed one a page.

export const DECK_PAGE_FILE = 'index.html';
export const DECK_STYLESHEET_FILE = 'deck.css';
export const SLIDE_WIDTH = 1920;
export const SLIDE_HEIGHT = 1080;
// Play all holds a slide with nothing to play this long, so the cover and any muted slide can still be read.
export const SILENT_SLIDE_MILLISECONDS = 4000;
export const NARROW_SCREEN_PIXELS = 480;

// Inter and JetBrains Mono are the reel player's faces; Space Grotesk is the deck's headline face.
export const DECK_FONTS_URL =
  'https://fonts.googleapis.com/css2?family=Inter:wght@400;600&family=JetBrains+Mono:wght@400;600&family=Space+Grotesk:wght@400..700&display=swap';

const PLAYER_CSS = `:root {
  --player-ink: #0f151e;
  --player-panel: #18212d;
  --player-text: #f4f6f8;
  --player-muted: #a9b4c2;
  --player-accent: #f2b33d;
  --slide-scale: 0.5;
}

html,
body {
  margin: 0;
  background: var(--player-ink);
  color: var(--player-text);
}

.player {
  min-height: 100vh;
  min-height: 100dvh;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 16px;
  padding: 16px;
  box-sizing: border-box;
}

.stage {
  position: relative;
  width: calc(${SLIDE_WIDTH}px * var(--slide-scale));
  height: calc(${SLIDE_HEIGHT}px * var(--slide-scale));
  overflow: hidden;
  border-radius: 8px;
  box-shadow: 0 12px 40px rgba(0, 0, 0, 0.45);
  touch-action: pan-y;
}

.stage > section {
  position: absolute;
  top: 0;
  left: 0;
  transform: scale(var(--slide-scale));
  transform-origin: 0 0;
}

.stage > section:not(.is-current) {
  display: none;
}

section > aside {
  display: none;
}

.controls,
.narration-controls {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  align-items: center;
  gap: 12px;
}

.controls {
  max-width: 100%;
  font-family: 'Inter', system-ui, sans-serif;
  font-size: 15px;
}

.controls button {
  min-width: 44px;
  min-height: 44px;
  padding: 0 16px;
  border: 1px solid #2b3747;
  border-radius: 8px;
  background: var(--player-panel);
  color: var(--player-text);
  font: inherit;
  white-space: nowrap;
  cursor: pointer;
}

.controls button:focus-visible {
  outline: 2px solid var(--player-accent);
  outline-offset: 2px;
}

.controls button[aria-pressed='true'] {
  border-color: var(--player-accent);
  color: var(--player-accent);
}

.position {
  min-width: 72px;
  text-align: center;
  color: var(--player-muted);
  font-variant-numeric: tabular-nums;
}

.audio-status {
  margin: 0;
  color: var(--player-muted);
  font-family: 'Inter', system-ui, sans-serif;
  font-size: 15px;
}

.notes {
  width: min(100%, 960px);
  box-sizing: border-box;
  padding: 16px 20px;
  border-radius: 8px;
  background: var(--player-panel);
  font-family: 'Inter', system-ui, sans-serif;
  font-size: 17px;
  line-height: 1.5;
}

.keys {
  color: var(--player-muted);
  font-family: 'Inter', system-ui, sans-serif;
  font-size: 13px;
}

@media (max-width: ${NARROW_SCREEN_PIXELS}px) {
  .controls,
  .narration-controls {
    gap: 8px;
  }

  .controls button {
    padding: 0 12px;
  }

  .position {
    min-width: 56px;
  }
}

@media print {
  @page {
    size: ${SLIDE_WIDTH}px ${SLIDE_HEIGHT}px;
    margin: 0;
  }

  html,
  body {
    background: none;
  }

  .player {
    display: block;
    padding: 0;
  }

  .stage {
    width: auto;
    height: auto;
    overflow: visible;
    border-radius: 0;
    box-shadow: none;
  }

  .stage > section,
  .stage > section:not(.is-current) {
    position: relative;
    display: flex;
    transform: none;
    break-after: page;
    print-color-adjust: exact;
    -webkit-print-color-adjust: exact;
  }

  .controls,
  .audio-status,
  .notes,
  .keys {
    display: none;
  }
}
`;

const NARRATION_CONTROLS = `<span class="narration-controls" role="group" aria-label="Narration">
<button type="button" data-action="listen" aria-pressed="false" hidden>Listen</button>
<button type="button" data-action="play-all" aria-pressed="false">Play all</button>
</span>
`;

const NARRATION_ELEMENTS = `<audio class="narration-audio" preload="none"></audio>
<p class="audio-status" role="status" hidden></p>
`;

export function renderDeckPage({
  title,
  slides,
  isNarrated = false,
  silentSlideMilliseconds = SILENT_SLIDE_MILLISECONDS,
}) {
  const keysHelp = isNarrated
    ? 'Arrow keys or a swipe move between slides; Listen reads this slide aloud and Play all reads the deck through; N shows the speaker notes; print to save a PDF.'
    : 'Arrow keys or a swipe move between slides; N shows the speaker notes; print to save a PDF.';
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="stylesheet" href="${DECK_FONTS_URL}">
<link rel="stylesheet" href="${DECK_STYLESHEET_FILE}">
<style>
${PLAYER_CSS}</style>
</head>
<body>
<main class="player">
<div class="stage" aria-roledescription="slide deck" aria-live="polite">
${slides.join('')}</div>
<nav class="controls" aria-label="Slides">
<button type="button" data-action="previous" aria-label="Previous slide">←</button>
<span class="position" aria-live="polite"></span>
<button type="button" data-action="next" aria-label="Next slide">→</button>
<button type="button" data-action="notes" aria-pressed="false">Notes</button>
${isNarrated ? NARRATION_CONTROLS : ''}</nav>
${isNarrated ? NARRATION_ELEMENTS : ''}<div class="notes" hidden></div>
<p class="keys">${keysHelp}</p>
</main>
<script>
(${runDeckPlayer.toString()})(${SLIDE_WIDTH}, ${SLIDE_HEIGHT}, ${silentSlideMilliseconds});
</script>
</body>
</html>
`;
}

// Runs in the browser, serialized into the page, so it can use nothing from this module.
export function runDeckPlayer(
  slideWidth,
  slideHeight,
  silentSlideMilliseconds,
) {
  const SWIPE_PIXELS_AT_LEAST = 50;
  const NEXT_KEYS = ['ArrowRight', 'ArrowDown', 'PageDown', ' '];
  const PREVIOUS_KEYS = ['ArrowLeft', 'ArrowUp', 'PageUp'];
  const VIDEO_KEYS = [' ', 'ArrowLeft', 'ArrowRight'];
  const NOTES_KEYS = ['n', 'N'];
  const stage = document.querySelector('.stage');
  const slides = [...stage.querySelectorAll(':scope > section')];
  const position = document.querySelector('.position');
  const notes = document.querySelector('.notes');
  const notesButton = document.querySelector('[data-action="notes"]');
  const narrationAudio = document.querySelector('.narration-audio');
  const listenButton = document.querySelector('[data-action="listen"]');
  const playAllButton = document.querySelector('[data-action="play-all"]');
  const audioStatus = document.querySelector('.audio-status');
  const AUDIO_BLOCKED_MESSAGE =
    'This browser blocked the sound, so the words are in the notes: press N.';
  const CLIP_MISSING_MESSAGE =
    'This slide’s narration did not load; its words are in the notes.';
  let currentIndex = findSlideIndex(window.location.hash.slice(1));
  let swipeStartX = null;
  let isPlayingAll = false;
  let isListening = false;
  let silentSlideTimer = null;
  const mediaStillPlaying = new Set();

  function findSlideIndex(slideId) {
    const index = slides.findIndex((slide) => slide.id === slideId);
    return Math.max(index, 0);
  }

  function fitStageToWindow() {
    const controlsHeight =
      document.querySelector('.controls').offsetHeight +
      document.querySelector('.keys').offsetHeight +
      (notes.hidden ? 0 : notes.offsetHeight);
    const room = {
      width: document.documentElement.clientWidth - 32,
      height: window.innerHeight - controlsHeight - 64,
    };
    const scale = Math.min(room.width / slideWidth, room.height / slideHeight);
    document.documentElement.style.setProperty(
      '--slide-scale',
      String(Math.max(scale, 0.1)),
    );
  }

  function showSlide(index) {
    currentIndex = Math.min(Math.max(index, 0), slides.length - 1);
    slides.forEach((slide, slideIndex) => {
      const isCurrent = slideIndex === currentIndex;
      slide.classList.toggle('is-current', isCurrent);
      if (!isCurrent) pauseVideos(slide);
    });
    const currentSlide = slides[currentIndex];
    position.textContent = `${currentIndex + 1} / ${slides.length}`;
    notes.textContent = currentSlide.querySelector('aside')?.textContent ?? '';
    window.history.replaceState(null, '', `#${currentSlide.id}`);
    stopNarration();
    if (isPlayingAll) playCurrentSlide();
  }

  function pauseVideos(slide) {
    slide.querySelectorAll('video').forEach((video) => video.pause());
  }

  function hasNarration(slide) {
    return Boolean(narrationAudio && slide.dataset.narration);
  }

  function setPressed(button, isPressed) {
    button?.setAttribute('aria-pressed', String(isPressed));
  }

  function showAudioStatus(message) {
    audioStatus.textContent = message;
    audioStatus.hidden = false;
  }

  function stopNarration() {
    clearTimeout(silentSlideTimer);
    mediaStillPlaying.clear();
    if (!narrationAudio) return;
    narrationAudio.pause();
    isListening = false;
    setPressed(listenButton, false);
    listenButton.hidden = !hasNarration(slides[currentIndex]);
  }

  function startClip(slide) {
    narrationAudio.src = slide.dataset.narration;
    isListening = true;
    setPressed(listenButton, true);
    playMedia(narrationAudio);
  }

  function playMedia(media) {
    mediaStillPlaying.add(media);
    Promise.resolve()
      .then(() => media.play())
      .catch((error) => handleRefusedMedia(media, error));
  }

  function isAudioBlocked(error) {
    return error?.name === 'NotAllowedError';
  }

  function isInterruptedByNextSlide(error) {
    return error?.name === 'AbortError';
  }

  function handleRefusedMedia(media, error) {
    if (isInterruptedByNextSlide(error)) return;
    if (media === narrationAudio && isAudioBlocked(error)) {
      stopPlayingAll();
      showAudioStatus(AUDIO_BLOCKED_MESSAGE);
      return;
    }
    finishMedia(media);
  }

  function finishMedia(media) {
    if (media === narrationAudio) {
      isListening = false;
      setPressed(listenButton, false);
    }
    if (!mediaStillPlaying.delete(media)) return;
    if (isPlayingAll && mediaStillPlaying.size === 0) moveOnWhilePlayingAll();
  }

  function toggleListening() {
    if (isListening || isPlayingAll) {
      stopPlayingAll();
      return;
    }
    audioStatus.hidden = true;
    startClip(slides[currentIndex]);
  }

  // A walkthrough slide turns only once its narration and its video have both ended.
  function playCurrentSlide() {
    const slide = slides[currentIndex];
    if (hasNarration(slide)) startClip(slide);
    slide.querySelectorAll('video').forEach((video) => {
      video.currentTime = 0;
      playMedia(video);
    });
    if (mediaStillPlaying.size === 0) {
      silentSlideTimer = setTimeout(
        moveOnWhilePlayingAll,
        silentSlideMilliseconds,
      );
    }
  }

  function moveOnWhilePlayingAll() {
    if (currentIndex === slides.length - 1) {
      stopPlayingAll();
      return;
    }
    showSlide(currentIndex + 1);
  }

  function startPlayingAll() {
    isPlayingAll = true;
    setPressed(playAllButton, true);
    audioStatus.hidden = true;
    stopNarration();
    playCurrentSlide();
  }

  function stopPlayingAll() {
    if (isPlayingAll) pauseVideos(slides[currentIndex]);
    isPlayingAll = false;
    setPressed(playAllButton, false);
    stopNarration();
  }

  function togglePlayingAll() {
    if (isPlayingAll) stopPlayingAll();
    else startPlayingAll();
  }

  if (narrationAudio) {
    narrationAudio.addEventListener('ended', () => finishMedia(narrationAudio));
    narrationAudio.addEventListener('error', () => {
      if (!narrationAudio.getAttribute('src')) return;
      showAudioStatus(CLIP_MISSING_MESSAGE);
      finishMedia(narrationAudio);
    });
    stage
      .querySelectorAll('video')
      .forEach((video) =>
        video.addEventListener('ended', () => finishMedia(video)),
      );
  }

  function toggleNotes() {
    notes.hidden = !notes.hidden;
    notesButton.setAttribute('aria-pressed', String(!notes.hidden));
    fitStageToWindow();
  }

  function isKeyForFocusedControl(event) {
    if (event.target.closest('video')) return VIDEO_KEYS.includes(event.key);
    return event.target.closest('button') && event.key === ' ';
  }

  document.addEventListener('keydown', (event) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    if (isKeyForFocusedControl(event)) return;
    if (NEXT_KEYS.includes(event.key)) showSlide(currentIndex + 1);
    else if (PREVIOUS_KEYS.includes(event.key)) showSlide(currentIndex - 1);
    else if (event.key === 'Home') showSlide(0);
    else if (event.key === 'End') showSlide(slides.length - 1);
    else if (NOTES_KEYS.includes(event.key)) toggleNotes();
    else return;
    event.preventDefault();
  });

  function startsOnVideo(event) {
    return Boolean(event.target.closest('video'));
  }

  function forgetSwipe() {
    swipeStartX = null;
  }

  stage.addEventListener('pointerdown', (event) => {
    forgetSwipe();
    if (startsOnVideo(event)) return;
    swipeStartX = event.clientX;
  });
  stage.addEventListener('pointercancel', forgetSwipe);
  stage.addEventListener('pointerleave', forgetSwipe);
  stage.addEventListener('pointerup', (event) => {
    if (swipeStartX === null) return;
    const swipeDistance = event.clientX - swipeStartX;
    swipeStartX = null;
    if (Math.abs(swipeDistance) < SWIPE_PIXELS_AT_LEAST) return;
    showSlide(currentIndex + (swipeDistance < 0 ? 1 : -1));
  });

  document.querySelector('.controls').addEventListener('click', (event) => {
    const action = event.target.closest('button')?.dataset.action;
    if (action === 'next') showSlide(currentIndex + 1);
    if (action === 'previous') showSlide(currentIndex - 1);
    if (action === 'notes') toggleNotes();
    if (action === 'listen') toggleListening();
    if (action === 'play-all') togglePlayingAll();
  });

  window.addEventListener('hashchange', () =>
    showSlide(findSlideIndex(window.location.hash.slice(1))),
  );
  window.addEventListener('resize', fitStageToWindow);
  fitStageToWindow();
  showSlide(currentIndex);
}
