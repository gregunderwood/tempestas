export function findButton(
  page: HTMLElement,
  buttonText: string,
): HTMLButtonElement {
  const button = Array.from(page.querySelectorAll('button')).find(
    (candidate) => candidate.textContent?.trim() === buttonText,
  );
  if (!button) throw new Error(`No "${buttonText}" button on the page`);
  return button;
}
