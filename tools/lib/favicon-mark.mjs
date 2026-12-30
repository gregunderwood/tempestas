export const FAVICON_PALETTES = {
  web: {
    tileStart: '#001b3e',
    tileEnd: '#2f5594',
    cloud: '#d6e3ff',
    bolt: '#ffa64d',
  },
  'hub-web': {
    tileStart: '#eef3ff',
    tileEnd: '#a9c7ff',
    cloud: '#001b3e',
    bolt: '#ff8a1f',
  },
};

export const ROUNDED_TILE_CORNER_RADIUS = 14;
export const SQUARE_TILE_CORNER_RADIUS = 0;

export function drawFaviconMark(palette, tileCornerRadius) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <defs>
    <linearGradient id="tile" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="${palette.tileStart}" />
      <stop offset="1" stop-color="${palette.tileEnd}" />
    </linearGradient>
  </defs>
  <rect width="64" height="64" rx="${tileCornerRadius}" fill="url(#tile)" />
  <g fill="${palette.cloud}">
    <circle cx="22" cy="28" r="9" />
    <circle cx="35" cy="22" r="12" />
    <circle cx="45" cy="29" r="8" />
    <rect x="10" y="24" width="44" height="16" rx="8" />
  </g>
  <path
    d="M36 27 23 45h9l-4 14 16-20h-9l5-12z"
    fill="${palette.bolt}"
    stroke="${palette.tileEnd}"
    stroke-width="2.5"
    stroke-linejoin="round"
    paint-order="stroke"
  />
</svg>
`;
}
