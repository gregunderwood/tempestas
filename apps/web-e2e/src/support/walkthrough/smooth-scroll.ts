export interface ScrollPacing {
  milliseconds: number;
  topClearancePixels: number;
  bottomClearancePixels: number;
}

// Runs inside the page, so it cannot use anything from outside its own body.
export function scrollIntoViewSmoothly(
  element: Element,
  { milliseconds, topClearancePixels, bottomClearancePixels }: ScrollPacing,
): Promise<boolean> {
  const isScrollable = (candidate: Element): boolean =>
    candidate.scrollHeight > candidate.clientHeight &&
    /(auto|scroll)/.test(getComputedStyle(candidate).overflowY);
  const easeInOut = (progress: number): number =>
    progress < 0.5
      ? 2 * progress * progress
      : 1 - Math.pow(-2 * progress + 2, 2) / 2;

  let scroller: Element | null = element.parentElement;
  while (scroller && !isScrollable(scroller)) scroller = scroller.parentElement;
  const scrolling = scroller ?? document.scrollingElement;
  const bounds = element.getBoundingClientRect();
  const isInView =
    bounds.top >= topClearancePixels &&
    bounds.bottom <= innerHeight - bottomClearancePixels;
  if (!scrolling || isInView) return Promise.resolve(false);

  const startTop = scrolling.scrollTop;
  const distance = bounds.top - innerHeight / 3;
  const startedAt = performance.now();
  return new Promise((resolve) => {
    const moveTowardsTarget = (now: number): void => {
      const progress = Math.min((now - startedAt) / milliseconds, 1);
      scrolling.scrollTop = startTop + distance * easeInOut(progress);
      if (progress < 1) requestAnimationFrame(moveTowardsTarget);
      else resolve(true);
    };
    requestAnimationFrame(moveTowardsTarget);
  });
}
