import { useEffect } from 'react';

const THEME_FAVICON_PALETTES = {
  clarity: { bg: '#ffffff', border: '#d4d4d8', fg: '#09090b' },
  original: { bg: '#121215', border: '#27272a', fg: '#ffffff' },
  amber: { bg: '#1b1e25', border: '#393e4a', fg: '#e06c67' },
};

function buildChessPawnFaviconSvg({ bg, border, fg }) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">
  <rect x="1" y="1" width="30" height="30" rx="7" fill="${bg}" stroke="${border}" stroke-width="1.5"/>
  <g fill="${fg}">
    <circle cx="16" cy="9.5" r="3.2"/>
    <path d="M12.8 13.8h6.4c.5 0 .8.5.6.9-.9 1.6-1.2 3.3-.6 5.1.3.9 1.1 1.7 2 2.3.5.3.8.9.8 1.5v1.4H10v-1.4c0-.6.3-1.2.8-1.5.9-.6 1.7-1.4 2-2.3.6-1.8.3-3.5-.6-5.1-.2-.4.1-.9.6-.9z"/>
    <rect x="8.5" y="25.2" width="15" height="2.3" rx="1"/>
  </g>
</svg>`;
}

/**
 * Updates the browser tab's <link rel="icon"> to a chess pawn matching the active theme.
 * @param {string} currentTheme
 */
export function useThemeFavicon(currentTheme) {
  useEffect(() => {
    if (typeof document === 'undefined') return;
    const palette = THEME_FAVICON_PALETTES[currentTheme] || THEME_FAVICON_PALETTES.original;
    const svg = buildChessPawnFaviconSvg(palette);
    const dataUri = `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;

    let link = document.querySelector('link[rel="icon"]');
    if (!link) {
      link = document.createElement('link');
      link.rel = 'icon';
      document.head.appendChild(link);
    }
    link.type = 'image/svg+xml';
    link.href = dataUri;
  }, [currentTheme]);
}
