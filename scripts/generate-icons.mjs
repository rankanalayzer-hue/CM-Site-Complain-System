// Generates the PWA icons in public/icons from inline SVG (run once: node scripts/generate-icons.mjs).
import sharp from "sharp";
import { mkdirSync } from "node:fs";

mkdirSync("public/icons", { recursive: true });

// Clipboard-with-exclamation mark on the app's navy colour.
const glyph = (scale = 1, color = "#ffffff") => `
  <g transform="translate(256 256) scale(${scale}) translate(-256 -256)" fill="none" stroke="${color}" stroke-width="28" stroke-linecap="round" stroke-linejoin="round">
    <rect x="146" y="120" width="220" height="290" rx="28"/>
    <rect x="206" y="92" width="100" height="56" rx="14" fill="${color}"/>
    <line x1="256" y1="200" x2="256" y2="300"/>
    <circle cx="256" cy="350" r="6" fill="${color}"/>
  </g>`;

const full = (radius, scale) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><rect width="512" height="512" rx="${radius}" fill="#12263f"/>${glyph(scale)}</svg>`;
// Monochrome status-bar badge (Android uses only the alpha channel).
const badge = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">${glyph(1.25)}</svg>`;

const out = [
  ["icon-192.png", full(96, 1), 192],
  ["icon-512.png", full(96, 1), 512],
  ["maskable-512.png", full(0, 0.72), 512], // safe zone for adaptive icons
  ["apple-touch-icon.png", full(0, 0.85), 180],
  ["badge-96.png", badge, 96],
];
for (const [name, svg, size] of out) {
  await sharp(Buffer.from(svg)).resize(size, size).png().toFile(`public/icons/${name}`);
  console.log("wrote public/icons/" + name);
}
